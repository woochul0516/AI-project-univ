"""Run leakage-safe grouped experiments for the annual-sales Random Forest."""

import argparse
import json
import pickle
from pathlib import Path
from time import perf_counter

import numpy as np
import pandas as pd
from sklearn.compose import ColumnTransformer, TransformedTargetRegressor
from sklearn.ensemble import RandomForestRegressor
from sklearn.impute import SimpleImputer
from sklearn.metrics import make_scorer, mean_absolute_error, mean_squared_error, r2_score
from sklearn.model_selection import GroupKFold, GroupShuffleSplit, RandomizedSearchCV
from sklearn.pipeline import Pipeline
from sklearn.preprocessing import FunctionTransformer, OneHotEncoder
from sklearn.base import clone

from model_features import DERIVED_FEATURES, add_derived_features, identity_features
from train_single_model import load_data


ROOT = Path(__file__).resolve().parents[1]
TRAINING_DIR = ROOT / "data" / "processed" / "training"
RESULTS_DIR = ROOT / "results" / "model_improvement_2026-12-02"
TARGET = "점포당_연매출_참고값"
BASELINE_PARAMETERS = {
    "max_depth": 6,
    "max_features": 0.7,
    "min_samples_leaf": 5,
    "min_samples_split": 2,
    "n_estimators": 100,
    "bootstrap": True,
    "max_samples": None,
}


def build_pipeline(numeric, categorical, engineered=False, parameters=None):
    parameters = parameters or {}
    category_pipeline = Pipeline([
        ("imputer", SimpleImputer(
            strategy="constant", fill_value="__MISSING__", keep_empty_features=True
        )),
        ("encoder", OneHotEncoder(handle_unknown="ignore")),
    ])
    preprocessor = ColumnTransformer([
        ("numeric", SimpleImputer(strategy="median", keep_empty_features=True), numeric),
        ("categorical", category_pipeline, categorical),
    ])
    feature_function = add_derived_features if engineered else identity_features
    return Pipeline([
        ("feature_engineering", FunctionTransformer(feature_function, validate=False)),
        ("preprocessor", preprocessor),
        ("regressor", RandomForestRegressor(
            random_state=42, n_jobs=1, **parameters
        )),
    ])


def build_estimator(numeric, categorical, engineered=False, log_target=False, parameters=None):
    pipeline = build_pipeline(numeric, categorical, engineered, parameters)
    if not log_target:
        return pipeline
    return TransformedTargetRegressor(
        regressor=pipeline,
        func=np.log1p,
        inverse_func=np.expm1,
        check_inverse=False,
    )


def scores(actual, predicted):
    return {
        "r2": float(r2_score(actual, predicted)),
        "mae": float(mean_absolute_error(actual, predicted)),
        "rmse": float(np.sqrt(mean_squared_error(actual, predicted))),
    }


def evaluate_folds(name, estimator, inputs, target, groups):
    rows = []
    splitter = GroupKFold(n_splits=3)
    for fold, (train_indices, validation_indices) in enumerate(
        splitter.split(inputs, target, groups=groups), start=1
    ):
        model = clone(estimator)
        model.fit(inputs.iloc[train_indices], target.iloc[train_indices])
        predicted = model.predict(inputs.iloc[validation_indices])
        metrics = scores(target.iloc[validation_indices], predicted)
        rows.append({
            "experiment": name,
            "fold": fold,
            "train_rows": len(train_indices),
            "validation_rows": len(validation_indices),
            "train_groups": groups.iloc[train_indices].nunique(),
            "validation_groups": groups.iloc[validation_indices].nunique(),
            **metrics,
        })
    return rows


def parameter_space(prefix):
    common = {
        f"{prefix}n_estimators": [100, 200, 400, 700],
        f"{prefix}max_depth": [None, 4, 6, 8, 10, 14],
        f"{prefix}min_samples_split": [2, 4, 8, 12, 20],
        f"{prefix}min_samples_leaf": [2, 3, 5, 8, 12, 16, 24],
        f"{prefix}max_features": [0.3, 0.4, 0.5, 0.7, 0.9, 1.0],
    }
    return [
        {
            **common,
            f"{prefix}bootstrap": [True],
            f"{prefix}max_samples": [0.5, 0.7, 0.85, 1.0],
        },
        {
            **common,
            f"{prefix}bootstrap": [False],
            f"{prefix}max_samples": [None],
        },
    ]


def search_model(name, estimator, prefix, inputs, target, groups, feature_count, n_iter, n_jobs):
    search = RandomizedSearchCV(
        estimator=estimator,
        param_distributions=parameter_space(prefix),
        n_iter=n_iter,
        scoring={
            "r2": "r2",
            "neg_mae": "neg_mean_absolute_error",
            "neg_rmse": "neg_root_mean_squared_error",
        },
        refit="r2",
        cv=GroupKFold(n_splits=3),
        n_jobs=n_jobs,
        random_state=42,
        error_score="raise",
        return_train_score=False,
    )
    start = perf_counter()
    search.fit(inputs, target, groups=groups)
    summary = {
        "experiment": name,
        "feature_count": feature_count,
        "best_cv_r2": float(search.best_score_),
        "best_cv_r2_std": float(search.cv_results_["std_test_r2"][search.best_index_]),
        "best_cv_mae": float(-search.cv_results_["mean_test_neg_mae"][search.best_index_]),
        "best_cv_rmse": float(-search.cv_results_["mean_test_neg_rmse"][search.best_index_]),
        "best_parameters": search.best_params_,
        "search_seconds": perf_counter() - start,
    }
    return search, summary


def feature_importance(estimator, numeric, categorical):
    pipeline = estimator.regressor if isinstance(estimator, TransformedTargetRegressor) else estimator
    preprocessor = pipeline.named_steps["preprocessor"]
    encoder = preprocessor.named_transformers_["categorical"].named_steps["encoder"]
    values = pipeline.named_steps["regressor"].feature_importances_
    by_feature = dict(zip(numeric, values[preprocessor.output_indices_["numeric"]]))
    offset = preprocessor.output_indices_["categorical"].start
    for column, categories in zip(categorical, encoder.categories_):
        end = offset + len(categories)
        by_feature[column] = values[offset:end].sum()
        offset = end
    return (
        pd.Series(by_feature, name="importance")
        .rename_axis("feature")
        .reset_index()
        .sort_values("importance", ascending=False)
    )


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--csv", type=Path, default=TRAINING_DIR / "annual_per_store_training.csv")
    parser.add_argument("--manifest", type=Path, default=TRAINING_DIR / "annual_training_manifest.json")
    parser.add_argument("--results-dir", type=Path, default=RESULTS_DIR)
    parser.add_argument("--n-iter", type=int, default=30)
    parser.add_argument("--n-jobs", type=int, default=2)
    args = parser.parse_args()
    if args.n_iter < 1 or args.n_jobs < 1:
        parser.error("--n-iter와 --n-jobs는 1 이상이어야 합니다.")

    data, inputs, target, numeric, categorical = load_data(args.csv, args.manifest, TARGET)
    groups = data.loc[inputs.index, "상권ID"].astype(str)
    splitter = GroupShuffleSplit(n_splits=1, test_size=0.2, random_state=42)
    train_indices, test_indices = next(splitter.split(inputs, target, groups=groups))
    x_train, x_test = inputs.iloc[train_indices], inputs.iloc[test_indices]
    y_train, y_test = target.iloc[train_indices], target.iloc[test_indices]
    g_train = groups.iloc[train_indices]
    train_500 = x_train["분석반경_m"].eq(500)
    test_500 = x_test["분석반경_m"].eq(500)
    x_train_500, y_train_500, g_train_500 = (
        x_train.loc[train_500], y_train.loc[train_500], g_train.loc[train_500]
    )
    x_test_500, y_test_500 = x_test.loc[test_500], y_test.loc[test_500]

    raw_numeric = list(numeric)
    engineered_numeric = [*numeric, *DERIVED_FEATURES]
    baseline = build_estimator(raw_numeric, categorical, parameters=BASELINE_PARAMETERS)
    log_baseline = build_estimator(raw_numeric, categorical, log_target=True,
                                   parameters=BASELINE_PARAMETERS)
    engineered_baseline = build_estimator(
        engineered_numeric, categorical, engineered=True, parameters=BASELINE_PARAMETERS
    )
    no_radius_numeric = [name for name in numeric if name != "분석반경_m"]
    no_radius = build_estimator(no_radius_numeric, categorical, parameters=BASELINE_PARAMETERS)

    fold_rows = []
    fold_rows.extend(evaluate_folds(
        "baseline_all_radii_original_target", baseline, x_train, y_train, g_train
    ))
    fold_rows.extend(evaluate_folds(
        "baseline_500m_original_target", baseline, x_train_500, y_train_500, g_train_500
    ))
    fold_rows.extend(evaluate_folds(
        "baseline_500m_log1p_target", log_baseline, x_train_500, y_train_500, g_train_500
    ))
    fold_rows.extend(evaluate_folds(
        "baseline_500m_engineered_features", engineered_baseline,
        x_train_500, y_train_500, g_train_500
    ))
    fold_rows.extend(evaluate_folds(
        "baseline_500m_without_fixed_radius_feature", no_radius,
        x_train_500, y_train_500, g_train_500
    ))

    raw_search, raw_summary = search_model(
        "search_500m_raw_features", build_estimator(raw_numeric, categorical),
        "regressor__", x_train_500, y_train_500, g_train_500,
        len(raw_numeric) + len(categorical), args.n_iter, args.n_jobs
    )
    derived_search, derived_summary = search_model(
        "search_500m_derived_features",
        build_estimator(engineered_numeric, categorical, engineered=True),
        "regressor__", x_train_500, y_train_500, g_train_500,
        len(engineered_numeric) + len(categorical), args.n_iter, args.n_jobs
    )
    no_radius_search, no_radius_summary = search_model(
        "search_500m_without_fixed_radius_feature",
        build_estimator(no_radius_numeric, categorical),
        "regressor__", x_train_500, y_train_500, g_train_500,
        len(no_radius_numeric) + len(categorical), args.n_iter, args.n_jobs
    )
    log_search, log_summary = search_model(
        "search_500m_log1p_target",
        build_estimator(raw_numeric, categorical, log_target=True),
        "regressor__regressor__", x_train_500, y_train_500, g_train_500,
        len(raw_numeric) + len(categorical), args.n_iter, args.n_jobs
    )
    searches = {
        raw_summary["experiment"]: raw_search,
        derived_summary["experiment"]: derived_search,
        no_radius_summary["experiment"]: no_radius_search,
        log_summary["experiment"]: log_search,
    }
    search_summaries = [raw_summary, derived_summary, no_radius_summary, log_summary]
    for summary in search_summaries:
        estimator = searches[summary["experiment"]].best_estimator_
        fold_rows.extend(evaluate_folds(
            summary["experiment"], estimator, x_train_500, y_train_500, g_train_500
        ))

    fold_frame = pd.DataFrame(fold_rows)
    cv_summary = (
        fold_frame.groupby("experiment")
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

    winner = max(search_summaries, key=lambda row: row["best_cv_r2"])
    chosen_search = searches[winner["experiment"]]
    candidate = chosen_search.best_estimator_
    candidate_predictions = candidate.predict(x_test_500)
    candidate_test = scores(y_test_500, candidate_predictions)

    with (ROOT / "results" / "randomforest_model.pkl").open("rb") as source:
        active_model = pickle.load(source)
    active_predictions = active_model.predict(x_test_500)
    active_test = scores(y_test_500, active_predictions)
    holdout = pd.DataFrame([
        {"model": "existing_all_radii_model_on_500m_holdout", **active_test},
        {"model": winner["experiment"], **candidate_test},
    ])
    baseline_cv = cv_summary.loc[
        cv_summary["experiment"].eq("baseline_500m_original_target")
    ].iloc[0]
    winner_cv = cv_summary.loc[
        cv_summary["experiment"].eq(winner["experiment"])
    ].iloc[0]
    cv_improved = (
        winner_cv["r2_mean"] > baseline_cv["r2_mean"]
        and winner_cv["mae_mean"] < baseline_cv["mae_mean"]
        and winner_cv["rmse_mean"] < baseline_cv["rmse_mean"]
    )
    holdout_improved = (
        candidate_test["r2"] > active_test["r2"]
        and candidate_test["mae"] < active_test["mae"]
        and candidate_test["rmse"] < active_test["rmse"]
    )
    summary = {
        "dataset_rows": len(data),
        "input_feature_count": len(inputs.columns),
        "market_groups": int(groups.nunique()),
        "group_split": {"train_rows": len(x_train), "test_rows": len(x_test),
                        "train_groups": int(g_train.nunique()),
                        "test_groups": int(groups.iloc[test_indices].nunique()),
                        "random_state": 42, "test_size": 0.2},
        "production_radius_m": 500,
        "train_500m_rows": len(x_train_500),
        "test_500m_rows": len(x_test_500),
        "searches": search_summaries,
        "selected_experiment": winner["experiment"],
        "selected_parameters": winner["best_parameters"],
        "selected_feature_count": winner["feature_count"],
        "selected_test_metrics_original_scale": candidate_test,
        "active_model_test_metrics_same_holdout": active_test,
        "cv_improved_all_three_metrics": bool(cv_improved),
        "holdout_improved_all_three_metrics": bool(holdout_improved),
        "eligible_for_service_replacement": bool(cv_improved and holdout_improved),
        "holdout_note": (
            "The historical grouped holdout was evaluated previously; this same fixed holdout "
            "is used only once here for final confirmation, not search or feature selection."
        ),
    }

    args.results_dir.mkdir(parents=True, exist_ok=True)
    fold_frame.to_csv(args.results_dir / "randomforest_cv_folds.csv", index=False,
                      encoding="utf-8-sig")
    cv_summary.to_csv(args.results_dir / "randomforest_cv_summary.csv", index=False,
                      encoding="utf-8-sig")
    holdout.to_csv(args.results_dir / "randomforest_holdout_metrics.csv", index=False,
                   encoding="utf-8-sig")
    pd.DataFrame(search_summaries).to_csv(
        args.results_dir / "randomforest_search_summary.csv", index=False,
        encoding="utf-8-sig"
    )
    pd.DataFrame({
        "기준연도": data.loc[x_test_500.index, "기준연도"].to_numpy(),
        "상권ID": data.loc[x_test_500.index, "상권ID"].to_numpy(),
        "산업분류코드": data.loc[x_test_500.index, "산업분류코드"].to_numpy(),
        "분석반경_m": 500,
        "y_true": y_test_500.to_numpy(),
        "y_pred_active": active_predictions,
        "y_pred_candidate": candidate_predictions,
        "absolute_error_active": np.abs(y_test_500.to_numpy() - active_predictions),
        "absolute_error_candidate": np.abs(y_test_500.to_numpy() - candidate_predictions),
    }).to_csv(args.results_dir / "randomforest_holdout_predictions.csv", index=False,
              encoding="utf-8-sig")

    if winner["experiment"] == derived_summary["experiment"]:
        winning_numeric = engineered_numeric
    elif winner["experiment"] == no_radius_summary["experiment"]:
        winning_numeric = no_radius_numeric
    else:
        winning_numeric = raw_numeric
    feature_importance(candidate, winning_numeric, categorical).to_csv(
        args.results_dir / "randomforest_candidate_feature_importance.csv",
        index=False, encoding="utf-8-sig"
    )
    with (args.results_dir / "randomforest_model_candidate.pkl").open("wb") as target_file:
        pickle.dump(candidate, target_file, protocol=pickle.HIGHEST_PROTOCOL)
    (args.results_dir / "randomforest_experiment_summary.json").write_text(
        json.dumps(summary, ensure_ascii=False, indent=2, default=str) + "\n",
        encoding="utf-8",
    )
    print(json.dumps(summary, ensure_ascii=False, indent=2, default=str))
    print(f"CV 요약: {args.results_dir / 'randomforest_cv_summary.csv'}")
    print(f"후보 모델 저장(서비스 모델 미교체): {args.results_dir / 'randomforest_model_candidate.pkl'}")


if __name__ == "__main__":
    main()
