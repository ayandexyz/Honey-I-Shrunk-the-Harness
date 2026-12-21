// =============================================================================
// `freecode usage [provider..] [--json] [--force]` — each signed-in
// subscription's live limits (the 5-hour and weekly windows). `--json` is
// jcode's `usage --json`, which the desktop's footer meters parse.
// Spec: docs/specs/2026-12-22-provider-usage-limits.md §3.3
// =============================================================================

import type { CommandModule } from "yargs";

interface UsageArgs {
  providers?: string[];
  json: boolean;
  force: boolean;
}

export const usageCommand: CommandModule<object, UsageArgs> = {
  command: "usage [providers..]",
  describe: "Show subscription limits (Claude, MiniMax, ChatGPT)",
  builder: (y) =>
    y
      .positional("providers", { type: "string", array: true, describe: "claude, minimax, codex (default: all)" })
      .option("json", { type: "boolean", default: false, describe: "jcode's usage --json shape (the desktop reads this)" })
      .option("force", { type: "boolean", default: false, describe: "check now instead of reusing a check under 5 minutes old" }) as never,
  handler: async (args) => {
    const { collectUsage, renderUsage, toJcodeJson } = await import("../../usage-limits/index.js");
    const usage = await collectUsage({ providers: args.providers, force: args.force });
    console.log(args.json ? toJcodeJson(usage) : renderUsage(usage));
  },
};
