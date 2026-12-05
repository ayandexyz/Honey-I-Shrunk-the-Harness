import type { CommandModule } from "yargs";

// `freecode eval improve <suite..>` — propose system-prompt changes from where
// the agent failed, and score each with `eval ab` on cases the proposer never
// saw. Nothing ships: survivors wait in the ledger for a person.
// Spec: docs/specs/2026-12-06-self-improving-harness.md

interface EvalImproveArgs {
  suites: string[];
  model: string;
  proposer?: string;
  candidates: number;
  maxUsd: number;
  trials: number;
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
      .option("candidates", { type: "number", default: 4 })
      // Required, as `freecode night` requires a limit: an unbounded
      // optimisation run must be a choice someone typed.
      .option("maxUsd", { type: "number", demandOption: true, describe: "spend limit in USD" })
      .option("trials", { type: "number", default: 3 })
      .option("since", { type: "number", default: 90, describe: "days of real sessions to read" }),
  handler: async (argv) => {
    const { runImprove } = await import("../../eval/improve/run.js");
    const { defaultDeps, runDirFor } = await import("../../eval/improve/deps.js");
    const { renderReport } = await import("../../eval/improve/report.js");
    const { evalsDir } = await import("../../eval/dataset.js");
    const { readConfig } = await import("../../providers/config.js");
    const path = await import("path");

    try {
      const current = readConfig().current;
      const proposer =
        argv.proposer ?? (current?.provider && current.model ? `${current.provider}/${current.model}` : undefined);
      if (!proposer) throw new Error("no proposer: pass --proposer provider/model");
      if (!(argv.maxUsd > 0)) throw new Error("--max-usd must be positive");
      if (argv.trials < 2) throw new Error("--trials below 2 makes every delta inconclusive");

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
          trials: argv.trials,
          sinceDays: argv.since,
          runId,
          variantDir: path.join(evalsDir(), "prompt-variants", "auto"),
          runDir,
        },
        deps,
      );
      const report = renderReport(result);
      deps.writeFile(path.join(runDir, "report.md"), report);
      console.log(report);
      console.log(`${dim}report: ${path.join(runDir, "report.md")}${reset}`);
    } catch (err) {
      console.error(`${red}${(err as Error).message}${reset}`);
      process.exit(1);
    }
  },
};
