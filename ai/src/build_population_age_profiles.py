"""Build compact age-group foot-traffic profiles for report generation."""
import json
from pathlib import Path

import pandas as pd

from prepare_model_data import AGE_POPULATION_FEATURES, MONTH, DONG, aggregate_population

ROOT = Path(__file__).resolve().parents[2]
TRAINING = ROOT / "ai/data/processed/training"
SOURCE = ROOT / "AI_project/data/processed/안양시_유동인구_2023_2025.csv"
OUTPUT = TRAINING / "population_age_profiles.csv"


def main():
    manifest = json.loads((TRAINING / "annual_training_manifest.json").read_text(encoding="utf-8-sig"))
    months = set(manifest["population_months"])
    population = aggregate_population(SOURCE, months)
    columns = [MONTH, DONG, "ADMI_NM", *AGE_POPULATION_FEATURES.values()]
    profiles = population[columns].sort_values([MONTH, DONG])
    profiles.to_csv(OUTPUT, index=False, encoding="utf-8-sig")
    print(f"Saved {len(profiles)} age profiles to {OUTPUT}")


if __name__ == "__main__":
    main()
