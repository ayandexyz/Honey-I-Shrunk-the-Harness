#!/usr/bin/env bash
# Refresh vendor/omarchy-agents from an omarchy checkout (vendor/README.md).
# Copies the agents panel's usage collectors byte for byte, records the
# checkout's commit, and lists what moved since the last pin: the upstream
# files that changed, and the TypeScript ports in core that now trail them.
# Spec: docs/specs/2026-12-22-provider-usage-limits.md §4
#
#   bash scripts/vendor-omarchy-agents.sh /path/to/omarchy
#
# A checkout only needs these paths (a sparse clone is enough):
#   git clone --filter=blob:none --sparse --branch quattro https://github.com/omacom/omarchy.git
#   git sparse-checkout set --no-cone /LICENSE /shell/plugins/agents/collectors.py \
#     /shell/plugins/agents/README.md '/bin/omarchy-agent-usage-*'
set -euo pipefail
cd "$(dirname "$0")/.."

src="${1:?usage: vendor-omarchy-agents.sh /path/to/omarchy-checkout}"
src="$(cd "$src" && pwd -P)"
rev="$(git -C "$src" rev-parse HEAD)"
[ -z "$(git -C "$src" status --porcelain)" ] || { echo "$src has local changes" >&2; exit 1; }
[ -f "$src/shell/plugins/agents/collectors.py" ] || { echo "$src has no shell/plugins/agents/collectors.py" >&2; exit 1; }

dst=vendor/omarchy-agents
old="$(cat "$dst/REV" 2>/dev/null || true)"

rm -rf "$dst/bin" "$dst/shell"
mkdir -p "$dst/bin" "$dst/shell/plugins/agents"
cp "$src"/bin/omarchy-agent-usage-* "$dst/bin/"
cp "$src/shell/plugins/agents/collectors.py" "$src/shell/plugins/agents/README.md" "$dst/shell/plugins/agents/"
cp "$src/LICENSE" "$dst/LICENSE"
echo "$rev" > "$dst/REV"
echo "vendor/omarchy-agents now at ${rev:0:12} ($(ls "$dst/bin" | wc -l) collectors)."

if [ -n "$old" ] && [ "$old" != "$rev" ]; then
  echo
  echo "Upstream changes since ${old:0:12}:"
  git -C "$src" diff --stat "$old" "$rev" -- shell/plugins/agents/collectors.py 'bin/omarchy-agent-usage-*' \
    || echo "  (${old:0:12} is not in this checkout; fetch more history to see the diff)"
fi

# Every port names the upstream file and commit it matches on one line:
#   // Ported from omacom/omarchy@<rev>: bin/omarchy-agent-usage-minimax
behind="$(grep -rHo "Ported from omacom/omarchy@[0-9a-f]*: [^ ]*" apps/core/src/usage-limits 2>/dev/null \
  | grep -v "omarchy@$rev:" || true)"
if [ -n "$behind" ]; then
  echo
  echo "Ports that trail the new pin (re-port what changed, then bump their header):"
  echo "$behind" | sed 's/^/  /'
fi
