"""Plot the grouped Random Forest experiments and final holdout comparison."""

from pathlib import Path
import sys

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "src"))

import matplotlib

matplotlib.use("Agg")
from matplotlib import pyplot as plt
from matplotlib.patches import Patch
import pandas as pd

from train_single_model import korean_font


RESULTS = ROOT / "results" / "model_improvement_2026-12-02"
CV_SUMMARY = RESULTS / "randomforest_cv_summary.csv"
HOLDOUT_METRICS = RESULTS / "randomforest_holdout_metrics.csv"

CV_EXPERIMENTS = [
    ("baseline_500m_original_target", "기본 16개"),
    ("baseline_500m_log1p_target", "기본 + log1p"),
    ("baseline_500m_engineered_features", "기본 + 파생변수"),
    ("baseline_500m_without_fixed_radius_feature", "기본 - 반경"),
    ("search_500m_raw_features", "튜닝 16개"),
    ("search_500m_log1p_target", "튜닝 + log1p"),
    ("search_500m_derived_features", "튜닝 + 파생변수"),
    ("search_500m_without_fixed_radius_feature", "튜닝 - 반경"),
]


def load_results():
    cv = pd.read_csv(CV_SUMMARY, encoding="utf-8-sig").set_index("experiment")
    holdout = pd.read_csv(HOLDOUT_METRICS, encoding="utf-8-sig").set_index("model")
    missing = [name for name, _ in CV_EXPERIMENTS if name not in cv.index]
    required_holdout = {
        "existing_all_radii_model_on_500m_holdout",
        "search_500m_raw_features",
    }
    if missing or not required_holdout.issubset(holdout.index):
        raise ValueError(
            f"실험 요약에 필요한 항목이 없습니다. CV={missing}, "
            f"홀드아웃={sorted(required_holdout - set(holdout.index))}"
        )
    return cv, holdout


def plot_cv(cv, font):
    labels = [label for _, label in CV_EXPERIMENTS]
    rows = [cv.loc[name] for name, _ in CV_EXPERIMENTS]
    positions = list(range(len(labels)))[::-1]
    colors = [
        "#b5c5d5" if name.startswith("baseline_") else "#6f8eab"
        for name, _ in CV_EXPERIMENTS
    ]
    colors[4] = "#d97706"
    panels = [
        ("r2_mean", "r2_std", "R² (평균 ± 표준편차)", 0, -0.35, 0.12),
        ("mae_mean", "mae_std", "MAE (백만원)", 1_000_000, 0, 300),
        ("rmse_mean", "rmse_std", "RMSE (백만원)", 1_000_000, 0, 500),
    ]
    figure, axes = plt.subplots(1, 3, figsize=(18, 7.5), sharey=True)
    for axis, (mean_key, std_key, title, scale, low, high) in zip(axes, panels):
        values = [float(row[mean_key]) / (scale or 1) for row in rows]
        deviations = [float(row[std_key]) / (scale or 1) for row in rows]
        for value, position, deviation, color in zip(
            values, positions, deviations, colors
        ):
            axis.errorbar(
                value,
                position,
                xerr=deviation,
                fmt="o",
                capsize=3,
                markersize=7,
                color=color,
                ecolor=color,
                elinewidth=2,
            )
        if mean_key == "r2_mean":
            axis.axvline(0, color="#555555", linestyle="--", linewidth=1)
        axis.set_xlim(low, high)
        axis.set_title(title, fontproperties=font)
        axis.grid(axis="x", alpha=0.25)
        axis.set_xlabel("높을수록 좋음" if mean_key == "r2_mean" else "낮을수록 좋음",
                        fontproperties=font)
        axis.tick_params(axis="x", labelsize=9)
    axes[0].set_yticks(positions, labels, fontproperties=font)
    axes[0].set_ylabel("랜덤 포레스트 실험", fontproperties=font)
    figure.suptitle(
        "500m 상권 그룹 교차검증 결과 (3-Fold GroupKFold)",
        fontproperties=font,
        fontsize=15,
    )
    figure.legend(
        handles=[
            Patch(facecolor="#b5c5d5", label="기존 파라미터"),
            Patch(facecolor="#6f8eab", label="RandomizedSearchCV 후보"),
            Patch(facecolor="#d97706", label="선택된 CV 후보"),
        ],
        loc="upper center",
        bbox_to_anchor=(0.5, 0.93),
        ncol=3,
        frameon=False,
        prop=font,
    )
    figure.text(
        0.5,
        0.015,
        "점은 fold 평균, 오차 막대는 fold 간 표준편차입니다. 후보는 CV 결과로 선택되어 CV 점수에 선택 편향이 있을 수 있습니다.",
        ha="center",
        fontproperties=font,
        fontsize=9,
    )
    figure.tight_layout(rect=(0, 0.06, 1, 0.89))
    output = RESULTS / "randomforest_experiment_comparison.png"
    figure.savefig(output, dpi=180, bbox_inches="tight")
    plt.close(figure)
    return output


def plot_holdout(holdout, font):
    model_names = [
        "existing_all_radii_model_on_500m_holdout",
        "search_500m_raw_features",
    ]
    labels = ["활성 서비스 모델", "튜닝 후보"]
    colors = ["#4c78a8", "#f28e2b"]
    rows = [holdout.loc[name] for name in model_names]
    panels = [
        ("r2", "R²", 1, 0, 0.15),
        ("mae", "MAE (백만원)", 1_000_000, 0, 280),
        ("rmse", "RMSE (백만원)", 1_000_000, 0, 450),
    ]
    figure, axes = plt.subplots(1, 3, figsize=(13, 5))
    for axis, (metric, title, scale, low, high) in zip(axes, panels):
        values = [float(row[metric]) / scale for row in rows]
        bars = axis.bar(labels, values, color=colors, width=0.62)
        axis.set_ylim(low, high)
        axis.set_title(title, fontproperties=font)
        axis.grid(axis="y", alpha=0.25)
        axis.set_axisbelow(True)
        axis.tick_params(axis="x", labelrotation=12)
        for tick in axis.get_xticklabels():
            tick.set_fontproperties(font)
        for bar, value in zip(bars, values):
            axis.annotate(
                f"{value:.3f}" if metric == "r2" else f"{value:.1f}",
                (bar.get_x() + bar.get_width() / 2, bar.get_height()),
                xytext=(0, 4),
                textcoords="offset points",
                ha="center",
                fontsize=9,
            )
    figure.suptitle(
        "고정 500m 홀드아웃 최종 확인 (123행)",
        fontproperties=font,
        fontsize=14,
    )
    figure.text(
        0.5,
        0.015,
        "R²는 높을수록, MAE·RMSE는 낮을수록 좋습니다. 이 홀드아웃은 기존 평가에 사용된 이력이 있습니다.",
        ha="center",
        fontproperties=font,
        fontsize=9,
    )
    figure.tight_layout(rect=(0, 0.07, 1, 0.9))
    output = RESULTS / "randomforest_holdout_comparison.png"
    figure.savefig(output, dpi=180, bbox_inches="tight")
    plt.close(figure)
    return output


def main():
    if not CV_SUMMARY.is_file() or not HOLDOUT_METRICS.is_file():
        raise FileNotFoundError(
            "먼저 optimize_randomforest.py를 실행해 CV와 홀드아웃 요약 파일을 만드세요."
        )
    font = korean_font(None)
    plt.rcParams["font.family"] = font.get_name()
    plt.rcParams["axes.unicode_minus"] = False
    cv, holdout = load_results()
    for output in (plot_cv(cv, font), plot_holdout(holdout, font)):
        print(output)


if __name__ == "__main__":
    main()
