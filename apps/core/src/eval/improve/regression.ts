// =============================================================================
// Regression set for `eval improve` — roadmap M2 (auto-harness's
// must-not-regress list).
//
// A case a kept change newly fixed is listed in `evals/regression.txt` as
// `suite/id  # reason`. Stage 1 then refuses a candidate that loses any pass
// on it, not only a majority flip: the win that put it there must survive the
// next change. Only search-split cases count (`splitSuite`).
// =============================================================================

import * as path from "path";
import { evalsDir } from "../dataset.js";
import { readIdList } from "../quarantine.js";

export function loadRegressionSet(): Set<string> {
  return readIdList(path.join(evalsDir(), "regression.txt"));
}
