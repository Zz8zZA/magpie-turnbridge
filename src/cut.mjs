import { strideOf } from "./options.mjs";

// A fixed anchor: the cut is the same for every request in an epoch, which
// keeps the folded prefix byte-stable for the upstream prefix cache.
export function computeCut(runs, options) {
  if (runs < options.maxRuns) return null;

  if (options.foldMode === "handoff") {
    const keep = Math.max(1, Math.min(options.handoffKeepRuns, runs - 1));
    return {
      cutTurns: Math.max(1, runs - keep),
      epoch: Math.max(1, Math.ceil(runs / Math.max(1, options.handoffKeepRuns))),
      stride: 0,
    };
  }

  const stride = strideOf(options);
  const epoch = Math.max(1, Math.ceil((runs - options.maxRuns + 1) / stride));
  const cutTurns = Math.max(1, Math.min(runs - 1, epoch * stride));
  return { cutTurns, epoch, stride };
}