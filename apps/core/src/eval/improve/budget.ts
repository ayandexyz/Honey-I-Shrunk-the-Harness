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

  /**
   * Why a stage of `trials` trials, projected at `estimateUsd`, cannot start;
   * null if it can. `pending` is spend already made but not yet charged (a
   * stage charges when it ends, and a confirmation runs inside one); an
   * unpriced `pending.usd` refuses under `--max-usd` like an unknown estimate.
   */
  refuse(trials: number, estimateUsd?: number, pending: { trials: number; usd?: number } = { trials: 0, usd: 0 }): string | null {
    const spentTrials = this.trials + pending.trials;
    if (this.maxTrials !== undefined && spentTrials + trials > this.maxTrials) {
      return `needs ${trials} trials, ${this.maxTrials - spentTrials} left`;
    }
    if (this.maxUsd !== undefined) {
      if (estimateUsd === undefined || pending.usd === undefined) return "cost unknown, and --max-usd needs a price";
      const spent = this.spentUsd + pending.usd;
      if (spent + estimateUsd > this.maxUsd) {
        return `needs ~${usd(estimateUsd)}, ${usd(this.maxUsd - spent)} left`;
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
