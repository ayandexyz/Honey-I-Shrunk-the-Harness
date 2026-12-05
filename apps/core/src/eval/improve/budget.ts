// =============================================================================
// What an `eval improve` run may still spend: dollars, trials, or both.
// Spec: docs/specs/2026-12-06-self-improving-harness.md §3
//
// Dollars need prices, and a subscription login has none — so a run on one
// is bounded by trials instead, which are exact to count before a stage
// starts (sides × cases × trials). At least one limit is required.
// =============================================================================

const usd = (n: number) => `$${n.toFixed(2)}`;

export class Budget {
  spentUsd = 0;
  trials = 0;
  /** Some spend had no price; `spentUsd` is then a lower bound. */
  unpriced = false;

  constructor(
    readonly maxUsd?: number,
    readonly maxTrials?: number,
  ) {
    if (maxUsd === undefined && maxTrials === undefined) throw new Error("a budget needs --max-usd or --max-trials");
  }

  /** Why a stage of `trials` trials, projected at `estimateUsd`, cannot start; null if it can. */
  refuse(trials: number, estimateUsd?: number): string | null {
    if (this.maxTrials !== undefined && this.trials + trials > this.maxTrials) {
      return `needs ${trials} trials, ${this.maxTrials - this.trials} left`;
    }
    if (this.maxUsd !== undefined) {
      if (estimateUsd === undefined) return "cost unknown, and --max-usd needs a price";
      if (this.spentUsd + estimateUsd > this.maxUsd) {
        return `needs ~${usd(estimateUsd)}, ${usd(this.maxUsd - this.spentUsd)} left`;
      }
    }
    return null;
  }

  /** Unpriced spend is charged at the estimate, so a dollar budget never reads low. */
  charge(trials: number, costUsd: number | undefined, estimateUsd?: number): void {
    this.trials += trials;
    if (costUsd !== undefined) {
      this.spentUsd += costUsd;
      return;
    }
    this.unpriced = true;
    if (estimateUsd !== undefined) this.spentUsd += estimateUsd;
  }
}
