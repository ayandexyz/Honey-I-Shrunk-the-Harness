import type { CommandModule } from "yargs";

// `freecode eval improve <suite..>` — propose system-prompt changes from where
// the agent failed, and score each with `eval ab` on cases the proposer never
// saw. Nothing ships: survivors wait in the ledger for a person.
// Spec: docs/specs/2026-12-06-self-improving-harness.md

interface EvalImproveArgs {
  suites: string[];
  model: string;
  proposer?: string;
  proposerMode: "digest" | "agent";
  candidates: number;
  maxUsd?: number;
  maxTrials?: number;
  trials: number;
  retryInfra: number;
  inhibit: boolean;
  since: number;
}

const dim = "\x1b[2m";
const red = "\x1b[31m";
const reset = "\x1b[0m";

export const evalImproveCommand: CommandModule<object, EvalImproveArgs> = {
  command: "improve <suites..>",
  describe: "Propose and score system-prompt changes (paid; read EVAL.md)",
  builder: (yargs) =>
    yargs
      .positional("suites", { type: "string", array: true, demandOption: true })
      .option("model", {
        type: "string",
        demandOption: true,
        describe: "provider/model the candidates are scored on",
      })
      .option("proposer", {
        type: "string",
        describe: "provider/model that writes the candidates (default: current.provider/model in config)",
      })
      .option("proposerMode", {
        choices: ["digest", "agent"] as const,
        default: "digest" as const,
        describe: "digest: one call over a summary; agent: a read-only agent over full transcripts",
      })
      .option("candidates", { type: "number", default: 4 })
      // One of the two is required, as `freecode night` requires a limit: an
      // unbounded optimisation run must be a choice someone typed. Dollars
      // need prices; a subscription login has none, so it is bounded by trials.
      .option("maxUsd", { type: "number", describe: "spend limit in USD (needs priced models)" })
      .option("maxTrials", { type: "number", describe: "limit on agent trials, for subscription logins" })
      .option("trials", { type: "number", default: 3 })
      .option("retryInfra", {
        type: "number",
        default: 1,
        describe: "re-runs of a trial lost to infrastructure (each counts against the budget)",
      })
      // A run takes hours; a suspended laptop froze run 1 for 12 of them.
      .option("inhibit", { type: "boolean", default: true, describe: "keep the machine awake (--no-inhibit)" })
      .option("since", { type: "number", default: 90, describe: "days of real sessions to read" }),
  handler: async (argv) => {
    const { runImprove } = await import("../../eval/improve/run.js");
    const { defaultDeps, runDirFor } = await import("../../eval/improve/deps.js");
    const { renderReport } = await import("../../eval/improve/report.js");
    const { evalsDir } = await import("../../eval/dataset.js");
    const { readConfig } = await import("../../providers/config.js");
    const { inhibitSleep } = await import("../../autonomous/inhibit.js");
    const path = await import("path");

    const inhibitor = inhibitSleep(argv.inhibit, "eval improve");
    try {
      const current = readConfig().current;
      const proposer =
        argv.proposer ?? (current?.provider && current.model ? `${current.provider}/${current.model}` : undefined);
      if (!proposer) throw new Error("no proposer: pass --proposer provider/model");
      if (argv.maxUsd === undefined && argv.maxTrials === undefined) {
        throw new Error("set a limit: --max-usd (priced models) or --max-trials (subscription logins)");
      }
      if (argv.maxUsd !== undefined && !(argv.maxUsd > 0)) throw new Error("--max-usd must be positive");
      if (argv.maxTrials !== undefined && !(argv.maxTrials > 0)) throw new Error("--max-trials must be positive");
      if (argv.trials < 2) throw new Error("--trials below 2 makes every delta inconclusive");
      if (!(argv.retryInfra >= 0)) throw new Error("--retry-infra must be 0 or more");

      const stamp = new Date().toISOString().slice(0, 16).replace(":", "");
      const runId = `${stamp}-${Math.random().toString(16).slice(2, 6)}`;
      const runDir = runDirFor(runId);
      const deps = defaultDeps(proposer);
      const result = await runImprove(
        {
          suites: argv.suites,
          model: argv.model,
          candidates: argv.candidates,
          maxUsd: argv.maxUsd,
          maxTrials: argv.maxTrials,
          trials: argv.trials,
          retryInfra: argv.retryInfra,
          sinceDays: argv.since,
          runId,
          variantDir: path.join(evalsDir(), "prompt-variants", "auto"),
          runDir,
          proposerMode: argv.proposerMode,
        },
        deps,
      );
      const report = renderReport(result);
      deps.writeFile(path.join(runDir, "report.md"), report);
      console.log(report);
      console.log(`${dim}report: ${path.join(runDir, "report.md")}${reset}`);
    } catch (err) {
      console.error(`${red}${(err as Error).message}${reset}`);
      inhibitor.release();
      process.exit(1);
    }
    inhibitor.release();
  },
};
