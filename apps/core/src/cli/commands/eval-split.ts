import type { CommandModule } from "yargs";

// `freecode eval split <suite..>` — show which cases `eval improve` may show
// its proposer (search) and which it scores blind (held-out).
// Spec: docs/specs/2026-12-06-self-improving-harness.md §5

interface EvalSplitArgs {
  suites: string[];
  json: boolean;
}

const dim = "\x1b[2m";
const red = "\x1b[31m";
const reset = "\x1b[0m";

export const evalSplitCommand: CommandModule<object, EvalSplitArgs> = {
  command: "split <suites..>",
  describe: "Show the search / held-out split `eval improve` uses",
  builder: (yargs) =>
    yargs
      .positional("suites", { type: "string", array: true, demandOption: true })
      .option("json", { type: "boolean", default: false }),
  handler: async (argv) => {
    const { loadSuite } = await import("../../eval/dataset.js");
    const { loadQuarantine } = await import("../../eval/quarantine.js");
    const { splitSuite, SPLIT_SALT } = await import("../../eval/improve/split.js");

    try {
      const quarantine = loadQuarantine();
      const splits = argv.suites.map((suite) =>
        splitSuite(suite, loadSuite(suite).map((c) => c.id), quarantine),
      );
      if (argv.json) {
        console.log(JSON.stringify({ salt: SPLIT_SALT, splits }, null, 2));
        return;
      }
      for (const s of splits) {
        console.log(
          `${s.suite}: ${s.search.length} search · ${s.heldOut.length} held-out` +
            (s.quarantined.length ? ` · ${s.quarantined.length} quarantined` : ""),
        );
        console.log(`  ${dim}held-out:${reset} ${s.heldOut.join(", ") || "(none)"}`);
        if (s.quarantined.length) {
          console.log(`  ${dim}quarantined:${reset} ${s.quarantined.join(", ")}`);
        }
      }
      console.log(`${dim}salt ${SPLIT_SALT}${reset}`);
    } catch (err) {
      console.error(`${red}${(err as Error).message}${reset}`);
      process.exit(1);
    }
  },
};
