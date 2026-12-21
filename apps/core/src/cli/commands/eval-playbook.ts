import type { CommandModule } from "yargs";

// `freecode eval playbook list | apply <experiment-id>` — the learned-rules
// playbook and keeping a survivor in it, exactly as it was scored.
// Spec: docs/specs/2026-12-22-prompt-playbook.md §5

interface EvalPlaybookArgs {
  action: "list" | "apply";
  experiment?: string;
  dryRun: boolean;
}

const dim = "\x1b[2m";
const red = "\x1b[31m";
const green = "\x1b[32m";
const reset = "\x1b[0m";

export const evalPlaybookCommand: CommandModule<object, EvalPlaybookArgs> = {
  command: "playbook <action> [experiment]",
  describe: "List the learned-rules playbook, or keep an eval improve survivor in it",
  builder: (yargs) =>
    yargs
      .positional("action", { choices: ["list", "apply"] as const, demandOption: true })
      .positional("experiment", { type: "string", describe: "apply: the ledger entry id (experiments.jsonl)" })
      .option("dryRun", { type: "boolean", default: false, describe: "apply: say what would change, write nothing" }),
  handler: async (argv) => {
    const fs = await import("fs");
    const path = await import("path");
    const { loadExperiments } = await import("../../eval/experiments.js");
    const { evalRoot } = await import("../../eval/dataset.js");
    const { playbookMdPath } = await import("../../eval/improve/deps.js");
    const { renderHistory, ruleHistory } = await import("../../eval/improve/history.js");
    const { applyRecord, idsUsedBefore, variantPathOf } = await import("../../eval/improve/playbook-apply.js");

    const file = playbookMdPath();
    const current = fs.readFileSync(file, "utf-8");
    const ledger = loadExperiments();

    if (argv.action === "list") {
      console.log(renderHistory(ruleHistory(ledger, current)).join("\n"));
      return;
    }

    const record = ledger.find((r) => r.id === argv.experiment);
    if (!argv.experiment || !record) {
      console.error(`${red}no ledger entry ${argv.experiment ?? "(none given)"}; see \`freecode eval experiments\`${reset}`);
      process.exit(1);
    }
    const variantPath = variantPathOf(record);
    const variant = variantPath && fs.existsSync(path.resolve(evalRoot(), variantPath))
      ? fs.readFileSync(path.resolve(evalRoot(), variantPath), "utf-8")
      : undefined;
    const result = applyRecord({ record, current, variant, everUsed: idsUsedBefore(ledger, record) });
    if (!result.ok) {
      console.error(`${red}${result.reason}${reset}`);
      process.exit(1);
    }
    const what = `${result.op} ${result.id}`;
    if (argv.dryRun) {
      console.log(`${dim}would ${what} in ${path.relative(evalRoot(), file)} (nothing written)${reset}`);
      return;
    }
    fs.writeFileSync(file, result.md, "utf-8");
    console.log(`${green}${what}${reset} written to ${path.relative(evalRoot(), file)}, exactly as ${record.id} scored it.`);
    console.log(`${dim}Mark its ledger entries "kept" and commit the playbook.${reset}`);
  },
};
