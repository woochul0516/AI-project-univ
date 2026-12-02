"""Audit the annual target and compare pooled, industry-specific, and relative-target RFs."""

import argparse
import json
import pickle
from pathlib import Path
from time import perf_counter

import numpy as np
import pandas as pd
from sklearn.metrics import mean_absolute_error, mean_squared_error, r2_score
from sklearn.model_selection import GroupKFold, GroupShuffleSplit

from optimize_randomforest import BASELINE_PARAMETERS, build_estimator
from train_single_model import load_data


ROOT = Path(__file__).resolve().parents[1]
TRAINING_DIR = ROOT / "data" / "processed" / "training"
RESULTS_DIR = ROOT / "results" / "industry_relative_rf_2026-12-02"
TARGET = "점포당_연매출_참고값"
INDUSTRY = "산업분류코드"
MIN_INDUSTRY_TRAIN_ROWS = 30
MIN_INDUSTRY_TRAIN_GROUPS = 15
BASELINE = "pooled_original_target"
INDUSTRY_CANDIDATE = "industry_specific_with_pooled_fallback"
RELATIVE_CANDIDATE = "industry_mean_relative_target"


def scores(actual, predicted):
    return {
        "r2": float(r2_score(actual, predicted)),
        "mae": float(mean_absolute_error(actual, predicted)),
        "rmse": float(np.sqrt(mean_squared_error(actual, predicted))),
    }


def audit_target(training, audit_dir):
    base = ["기준연도", "상권ID", INDUSTRY]
    quarter_key = [*base, "기준분기"]
    training = training.copy()
    for column in ["상권ID", INDUSTRY]:
        training[column] = training[column].astype(str)
    quarterly = pd.read_csv(
        audit_dir / "quarterly_market_sales.csv",
        dtype={"상권ID": str, INDUSTRY: str},
    )
    quarterly_stores = pd.read_csv(
        audit_dir / "quarterly_per_store_sales.csv",
        dtype={"상권ID": str, INDUSTRY: str},
    )
    source_audit = pd.read_csv(
        audit_dir / "annual_training_audit.csv",
        dtype={"상권ID": str, INDUSTRY: str, "특성_점포기준연월": str},
    )
    proxy = pd.read_csv(
        audit_dir / "annual_per_store_proxy.csv",
        dtype={"상권ID": str, INDUSTRY: str},
    )
    for frame in [quarterly, quarterly_stores, source_audit, proxy]:
        for column in ["상권ID", INDUSTRY]:
            frame[column] = frame[column].astype(str)

    training_keys = [*base, "분석반경_m"]
    checks = {
        "training_duplicate_keys": int(training.duplicated(training_keys).sum()),
        "audit_duplicate_keys": int(source_audit.duplicated(training_keys).sum()),
        "quarterly_sales_duplicate_keys": int(quarterly.duplicated(quarter_key).sum()),
        "quarterly_store_duplicate_keys": int(
            quarterly_stores.duplicated(quarter_key).sum()
        ),
        "training_base_keys_not_three_radii": int(
            training.groupby(base).size().ne(3).sum()
        ),
    }
    if any(checks.values()):
        raise ValueError(f"중복 또는 반경별 행 구성 오류: {checks}")

    target_by_key = training.drop_duplicates(base)
    if training.groupby(base)[TARGET].nunique().gt(1).any():
        raise ValueError("같은 연도·상권·업종의 반경별 목표값이 서로 다릅니다.")
    if source_audit["포함분기수"].ne(4).any():
        raise ValueError("연매출 목표에 4개 분기가 모두 포함되지 않은 행이 있습니다.")

    quarter_totals = quarterly.groupby(base, as_index=False).agg(
        quarterly_sum=("분기_상권업종_추정매출", "sum"),
        quarter_count=("기준분기", "nunique"),
    )
    sums = target_by_key[base].merge(
        quarter_totals, on=base, how="left", validate="one_to_one", indicator=True
    )
    if sums["_merge"].ne("both").any() or sums["quarter_count"].ne(4).any():
        raise ValueError("연매출 기준 표본에 누락된 분기 매출이 있습니다.")
    audited = source_audit.drop_duplicates(base).copy()
    annual_audit = audited.merge(
        quarter_totals, on=base, how="left", validate="one_to_one", indicator=True
    )
    if annual_audit["_merge"].ne("both").any():
        raise ValueError("분기 매출과 연매출 검산표의 키가 일치하지 않습니다.")
    sales_sum_error = float(
        (annual_audit["추정매출4분기합"] - annual_audit["quarterly_sum"])
        .abs()
        .max()
    )
    if sales_sum_error > 1e-5:
        raise ValueError(f"연간 분기 합계 검산 실패: 최대 오차 {sales_sum_error}")

    audited["기준분기"] = (
        audited["특성_점포기준연월"].str[-2:].astype(int) // 3
    ).astype(int)
    count_check = audited.merge(
        quarterly_stores[quarter_key + ["분기말_관측점포수"]],
        on=quarter_key,
        how="left",
        validate="one_to_one",
        suffixes=("_audit", "_quarterly"),
        indicator=True,
    )
    count_mismatches = (
        count_check["_merge"].ne("both")
        | count_check["분기말_관측점포수_audit"].ne(
            count_check["분기말_관측점포수_quarterly"]
        )
    )
    if count_mismatches.any():
        raise ValueError(
            f"분모 점포 수가 해당 시점의 분기 스냅샷과 다릅니다: "
            f"{int(count_mismatches.sum())}건"
        )

    target_check = audited[base + [
        "추정매출4분기합", "분기말_관측점포수"
    ]].merge(
        target_by_key[base + [TARGET]],
        on=base,
        how="left",
        validate="one_to_one",
        indicator=True,
    )
    if target_check["_merge"].ne("both").any():
        raise ValueError("연매출 검산표와 서비스 학습 목표값의 키가 다릅니다.")
    if target_check["분기말_관측점포수"].le(0).any():
        raise ValueError("연매출 목표의 분모에 0 이하 점포 수가 있습니다.")
    target_formula_error = float(
        (
            target_check[TARGET]
            - target_check["추정매출4분기합"]
            / target_check["분기말_관측점포수"]
        )
        .abs()
        .max()
    )
    if target_formula_error > 1e-5:
        raise ValueError(f"연매출 목표 산식 검산 실패: 최대 오차 {target_formula_error}")

    proxy_keys = proxy.drop_duplicates(base)
    proxy_check = target_by_key[base + [TARGET]].merge(
        proxy_keys[base + [TARGET]],
        on=base,
        how="outer",
        validate="one_to_one",
        indicator=True,
        suffixes=("_training", "_proxy"),
    )
    proxy_error = float(
        (
            proxy_check[f"{TARGET}_training"] - proxy_check[f"{TARGET}_proxy"]
        )
        .abs()
        .max()
    )
    if proxy_check["_merge"].ne("both").any() or proxy_error > 1e-5:
        raise ValueError("최종 학습표와 연매출 중간 자료가 일치하지 않습니다.")

    return {
        "training_rows": int(len(training)),
        "annual_market_industry_keys": int(len(target_by_key)),
        "quarterly_sales_keys": int(len(quarterly)),
        "quarter_count_for_target_keys": 4,
        "snapshot_months": {
            str(month): int(count)
            for month, count in audited["특성_점포기준연월"].value_counts().items()
        },
        "denominator_count_mismatches": int(count_mismatches.sum()),
        "max_quarter_sum_error": sales_sum_error,
        "max_target_formula_error": target_formula_error,
        "max_training_proxy_target_error": proxy_error,
        "target_quantiles_source_unit": {
            str(q): float(value)
            for q, value in training[TARGET].quantile([0, 0.5, 0.95, 1]).items()
        },
        "unit_note": (
            "The raw 매출금액 values are passed through without unit conversion before "
            "quarterly summation and division by store count. The included CSV schema "
            "does not state the source currency unit, so that external unit label cannot "
            "be independently verified from these repository files."
        ),
        "target_definition": (
            "Four-quarter market-industry sales sum divided by a single observed "
            "year-specific store-count snapshot; this is a per-store reference proxy, "
            "not an annual-average-store-count target."
        ),
        "checks": checks,
    }


def get_eligible_industries(x_train, groups_train):
    support = (
        x_train.assign(_group=groups_train.to_numpy())
        .groupby(INDUSTRY)
        .agg(rows=("_group", "size"), groups=("_group", "nunique"))
    )
    eligible = support.index[
        support["rows"].ge(MIN_INDUSTRY_TRAIN_ROWS)
        & support["groups"].ge(MIN_INDUSTRY_TRAIN_GROUPS)
    ].astype(str)
    return support, set(eligible)


def fit_industry_candidate(
    x_train, y_train, groups_train, x_predict, numeric, categorical, pooled=None
):
    if pooled is None:
        pooled = build_estimator(numeric, categorical, parameters=BASELINE_PARAMETERS)
        pooled.fit(x_train, y_train)
    predictions = pooled.predict(x_predict)
    support, eligible = get_eligible_industries(x_train, groups_train)
    models = {}
    for industry in sorted(eligible):
        mask = x_train[INDUSTRY].astype(str).eq(industry)
        model = build_estimator(numeric, categorical, parameters=BASELINE_PARAMETERS)
        model.fit(x_train.loc[mask], y_train.loc[mask])
        validation_mask = x_predict[INDUSTRY].astype(str).eq(industry).to_numpy()
        predictions[validation_mask] = model.predict(x_predict.loc[validation_mask])
        models[industry] = model
    return predictions, pooled, models, support


def fit_relative_candidate(x_train, y_train, x_predict, numeric, categorical):
    industry_means = y_train.groupby(x_train[INDUSTRY].astype(str)).mean()
    if industry_means.le(0).any():
        raise ValueError("상대 매출 비율 산정을 위한 학습 fold 업종 평균이 0 이하입니다.")
    train_means = x_train[INDUSTRY].astype(str).map(industry_means)
    predict_means = x_predict[INDUSTRY].astype(str).map(industry_means)
    if train_means.isna().any() or predict_means.isna().any():
        raise ValueError("학습 fold에 대응 업종 평균이 없는 행이 있습니다.")
    model = build_estimator(numeric, categorical, parameters=BASELINE_PARAMETERS)
    model.fit(x_train, y_train / train_means)
    predictions = model.predict(x_predict) * predict_means.to_numpy()
    return predictions, model, industry_means


def summarize_folds(frame):
    summary = (
        frame.groupby("experiment")
        .agg(
            folds=("fold", "count"),
            r2_mean=("r2", "mean"),
            r2_std=("r2", "std"),
            mae_mean=("mae", "mean"),
            mae_std=("mae", "std"),
            rmse_mean=("rmse", "mean"),
            rmse_std=("rmse", "std"),
        )
        .reset_index()
    )
    return summary


def main():
    experiment_started = perf_counter()
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--csv", type=Path, default=TRAINING_DIR / "annual_per_store_training.csv")
    parser.add_argument(
        "--manifest", type=Path, default=TRAINING_DIR / "annual_training_manifest.json"
    )
    parser.add_argument("--results-dir", type=Path, default=RESULTS_DIR)
    args = parser.parse_args()

    data, inputs, target, numeric, categorical = load_data(args.csv, args.manifest, TARGET)
    target_audit = audit_target(data, args.csv.parent)
    groups = data.loc[inputs.index, "상권ID"].astype(str)
    train_indices, test_indices = next(
        GroupShuffleSplit(n_splits=1, test_size=0.2, random_state=42).split(
            inputs, target, groups=groups
        )
    )
    if set(groups.iloc[train_indices]) & set(groups.iloc[test_indices]):
        raise ValueError("상권 그룹이 학습·홀드아웃 양쪽에 겹칩니다.")
    x_train = inputs.iloc[train_indices]
    y_train = target.iloc[train_indices]
    g_train = groups.iloc[train_indices]
    x_test = inputs.iloc[test_indices]
    y_test = target.iloc[test_indices]
    train_500 = x_train["분석반경_m"].eq(500)
    test_500 = x_test["분석반경_m"].eq(500)
    x_train, y_train, g_train = (
        x_train.loc[train_500],
        y_train.loc[train_500],
        g_train.loc[train_500],
    )
    x_test, y_test = x_test.loc[test_500], y_test.loc[test_500]

    fold_rows = []
    support_rows = []
    splitter = GroupKFold(n_splits=3)
    for fold, (train_pos, validation_pos) in enumerate(
        splitter.split(x_train, y_train, groups=g_train), start=1
    ):
        x_fold = x_train.iloc[train_pos]
        y_fold = y_train.iloc[train_pos]
        g_fold = g_train.iloc[train_pos]
        x_validation = x_train.iloc[validation_pos]
        y_validation = y_train.iloc[validation_pos]
        g_validation = g_train.iloc[validation_pos]

        pooled = build_estimator(numeric, categorical, parameters=BASELINE_PARAMETERS)
        pooled.fit(x_fold, y_fold)
        pooled_predictions = pooled.predict(x_validation)
        industry_predictions, _, _, support = fit_industry_candidate(
            x_fold, y_fold, g_fold, x_validation, numeric, categorical, pooled=pooled
        )
        relative_predictions, _, fold_means = fit_relative_candidate(
            x_fold, y_fold, x_validation, numeric, categorical
        )

        for name, predictions in (
            (BASELINE, pooled_predictions),
            (INDUSTRY_CANDIDATE, industry_predictions),
            (RELATIVE_CANDIDATE, relative_predictions),
        ):
            fold_rows.append({
                "experiment": name,
                "fold": fold,
                "train_rows": len(x_fold),
                "validation_rows": len(x_validation),
                "train_groups": int(g_fold.nunique()),
                "validation_groups": int(g_validation.nunique()),
                **scores(y_validation, predictions),
            })
        for industry, row in support.iterrows():
            support_rows.append({
                "fold": fold,
                INDUSTRY: str(industry),
                "train_rows": int(row["rows"]),
                "train_groups": int(row["groups"]),
                "validation_rows": int(
                    x_validation[INDUSTRY].astype(str).eq(str(industry)).sum()
                ),
                "eligible_for_separate_model": bool(
                    row["rows"] >= MIN_INDUSTRY_TRAIN_ROWS
                    and row["groups"] >= MIN_INDUSTRY_TRAIN_GROUPS
                ),
                "fold_local_relative_target_mean": float(fold_means.loc[str(industry)]),
            })

    fold_frame = pd.DataFrame(fold_rows)
    cv_summary = summarize_folds(fold_frame)
    candidate_summary = cv_summary.loc[
        cv_summary["experiment"].isin([INDUSTRY_CANDIDATE, RELATIVE_CANDIDATE])
    ]
    selected_name = str(candidate_summary.sort_values(
        ["r2_mean", "mae_mean", "rmse_mean"],
        ascending=[False, True, True],
        kind="stable",
    ).iloc[0]["experiment"])

    active_model_path = ROOT / "results" / "randomforest_model.pkl"
    with active_model_path.open("rb") as model_file:
        active_model = pickle.load(model_file)
    active_predictions = active_model.predict(x_test)
    active_metrics = scores(y_test, active_predictions)

    if selected_name == INDUSTRY_CANDIDATE:
        candidate_predictions, pooled_model, industry_models, _ = (
            fit_industry_candidate(
                x_train, y_train, g_train, x_test, numeric, categorical
            )
        )
        candidate_artifact = {
            "kind": INDUSTRY_CANDIDATE,
            "pooled_fallback": pooled_model,
            "industry_models": industry_models,
            "minimum_training_rows": MIN_INDUSTRY_TRAIN_ROWS,
            "minimum_training_groups": MIN_INDUSTRY_TRAIN_GROUPS,
        }
        candidate_industry_metadata = {
            "separate_model_codes": sorted(industry_models),
            "pooled_fallback_codes": sorted(
                set(x_train[INDUSTRY].astype(str)) - set(industry_models)
            ),
        }
        selected_parameters = BASELINE_PARAMETERS
    else:
        candidate_predictions, model, industry_means = fit_relative_candidate(
            x_train, y_train, x_test, numeric, categorical
        )
        candidate_artifact = {
            "kind": RELATIVE_CANDIDATE,
            "model": model,
            "industry_means_from_training_split_only": industry_means.to_dict(),
        }
        candidate_industry_metadata = {
            "normalization_mean_codes": sorted(industry_means.index.astype(str))
        }
        selected_parameters = BASELINE_PARAMETERS
    candidate_metrics = scores(y_test, candidate_predictions)
    cv_baseline = cv_summary.loc[cv_summary["experiment"].eq(BASELINE)].iloc[0]
    cv_candidate = cv_summary.loc[
        cv_summary["experiment"].eq(selected_name)
    ].iloc[0]
    cv_improved = bool(
        cv_candidate["r2_mean"] > cv_baseline["r2_mean"]
        and cv_candidate["mae_mean"] < cv_baseline["mae_mean"]
        and cv_candidate["rmse_mean"] < cv_baseline["rmse_mean"]
    )
    holdout_improved = bool(
        candidate_metrics["r2"] > active_metrics["r2"]
        and candidate_metrics["mae"] < active_metrics["mae"]
        and candidate_metrics["rmse"] < active_metrics["rmse"]
    )

    args.results_dir.mkdir(parents=True, exist_ok=True)
    (args.results_dir / "target_audit.json").write_text(
        json.dumps(target_audit, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )
    fold_frame.to_csv(args.results_dir / "cv_folds.csv", index=False, encoding="utf-8-sig")
    cv_summary.to_csv(args.results_dir / "cv_summary.csv", index=False, encoding="utf-8-sig")
    pd.DataFrame(support_rows).to_csv(
        args.results_dir / "industry_fold_support.csv", index=False, encoding="utf-8-sig"
    )
    holdout_metrics = pd.DataFrame([
        {"model": "active_service_model", **active_metrics},
        {"model": selected_name, **candidate_metrics},
    ])
    holdout_metrics.to_csv(
        args.results_dir / "holdout_metrics.csv", index=False, encoding="utf-8-sig"
    )
    pd.DataFrame({
        "기준연도": data.loc[x_test.index, "기준연도"].to_numpy(),
        "상권ID": data.loc[x_test.index, "상권ID"].to_numpy(),
        INDUSTRY: data.loc[x_test.index, INDUSTRY].to_numpy(),
        "y_true": y_test.to_numpy(),
        "y_pred_active": active_predictions,
        "y_pred_candidate": candidate_predictions,
    }).to_csv(
        args.results_dir / "holdout_predictions.csv", index=False, encoding="utf-8-sig"
    )
    with (args.results_dir / "selected_candidate.pkl").open("wb") as model_file:
        pickle.dump(candidate_artifact, model_file, protocol=pickle.HIGHEST_PROTOCOL)

    summary = {
        "dataset_rows": int(len(data)),
        "feature_count": int(len(inputs.columns)),
        "group_split": {
            "train_rows_all_radii": int(len(train_indices)),
            "test_rows_all_radii": int(len(test_indices)),
            "train_groups": int(g_train.nunique()),
            "test_groups": int(groups.iloc[test_indices].nunique()),
            "train_rows_500m": int(len(x_train)),
            "test_rows_500m": int(len(x_test)),
            "test_size": 0.2,
            "random_state": 42,
        },
        "cv": "3-fold GroupKFold by market ID; fold-local preprocessing and target means",
        "baseline_parameters": BASELINE_PARAMETERS,
        "industry_model_support_threshold": {
            "minimum_training_rows": MIN_INDUSTRY_TRAIN_ROWS,
            "minimum_training_groups": MIN_INDUSTRY_TRAIN_GROUPS,
            "under_supported_industries_use_pooled_fallback": True,
        },
        "selected_candidate_by_training_cv_only": selected_name,
        "selected_parameters": selected_parameters,
        "candidate_industry_metadata": candidate_industry_metadata,
        "active_holdout_metrics": active_metrics,
        "candidate_holdout_metrics": candidate_metrics,
        "cv_improved_all_three_metrics": cv_improved,
        "holdout_improved_all_three_metrics": holdout_improved,
        "eligible_for_service_replacement": bool(cv_improved and holdout_improved),
        "holdout_note": (
            "This fixed grouped holdout was evaluated in prior work and is not an "
            "independent new test. It was used here once only for final confirmation; "
            "candidate selection used training-only grouped CV."
        ),
        "service_model_changed": False,
        "experiment_seconds": round(perf_counter() - experiment_started, 2),
    }
    (args.results_dir / "summary.json").write_text(
        json.dumps(summary, ensure_ascii=False, indent=2, default=str) + "\n",
        encoding="utf-8",
    )
    print(json.dumps(summary, ensure_ascii=False, indent=2, default=str))
    print(f"CV 요약: {args.results_dir / 'cv_summary.csv'}")
    print(f"타깃 검산: {args.results_dir / 'target_audit.json'}")
    print(f"별도 후보 모델: {args.results_dir / 'selected_candidate.pkl'}")


if __name__ == "__main__":
    main()
