import { isObject, cacheAffinityKey } from "../shared.mjs";
import { segmentTurns } from "../count.mjs";
import { computeCut } from "../cut.mjs";
import { buildFoldedText } from "../fold/index.mjs";
import { validateResponses } from "../validate.mjs";

function isSystemOrDeveloper(item) {
  return isObject(item) && (item.role === "system" || item.role === "developer");
}

function callIdOf(item) {
  return isObject(item) && typeof item.call_id === "string" ? item.call_id : "";
}

function isCallItem(item) {
  return isObject(item) && typeof item.type === "string" && item.type.endsWith("_call");
}

function isOutputItem(item) {
  return isObject(item) && typeof item.type === "string" && item.type.endsWith("_output");
}

// A tool output can appear after the cut while its call sits inside the folded
// span (interleaved/parallel calls). Simply appending it to the end of `folded`
// would move it a little further on every epoch and break the transcript's
// append-only order. Put it directly after its call instead: stable across
// epochs, and the transcript keeps the call/result pair together.
function rehomeOrphanOutputs(folded, tail) {
  const callIndex = new Map();
  for (let i = 0; i < folded.length; i++) {
    const item = folded[i];
    if (isCallItem(item) && callIdOf(item) && !callIndex.has(callIdOf(item))) {
      callIndex.set(callIdOf(item), i);
    }
  }
  if (callIndex.size === 0) return tail;

  const kept = [];
  const inserts = new Map();
  for (const item of tail) {
    if (isOutputItem(item) && callIndex.has(callIdOf(item))) {
      const at = callIndex.get(callIdOf(item));
      if (!inserts.has(at)) inserts.set(at, []);
      inserts.get(at).push(item);
      continue;
    }
    kept.push(item);
  }
  if (inserts.size === 0) return kept;

  for (const at of [...inserts.keys()].sort((a, b) => b - a)) {
    folded.splice(at + 1, 0, ...inserts.get(at));
  }
  return kept;
}

export function rebuildResponses(body, options, out) {
  const history = body.input;
  if (!Array.isArray(history) || history.length === 0) return undefined;

  const { turns, firstModelIdx, runs } = segmentTurns("responses", history);
  if (out) { out.protocol = "responses"; out.mode = options.foldMode; out.runs = runs; }
  if (firstModelIdx < 0 || runs < options.maxRuns) return undefined;

  const cut = computeCut(runs, options);
  if (!cut) return undefined;
  const cutTurns = Math.min(cut.cutTurns, runs - 1);
  if (out) { out.epoch = cut.epoch; out.cutTurns = cutTurns; }
  const rawCutIdx = turns[cutTurns - 1].afterToolsEnd + 1;
  if (!(rawCutIdx > firstModelIdx && rawCutIdx < history.length)) return undefined;

  const prefix = history.slice(0, firstModelIdx);
  const folded = history.slice(firstModelIdx, rawCutIdx);
  const tail = rehomeOrphanOutputs(folded, history.slice(rawCutIdx));

  const preserved = [];
  const foldedForText = [];
  for (const item of folded) {
    if (isSystemOrDeveloper(item)) preserved.push(item);
    else foldedForText.push(item);
  }

  const meta = { mode: options.foldMode, epoch: cut.epoch, cutTurns, runs };
  const text = buildFoldedText("responses", foldedForText, meta, options);
  if (!text) return undefined;
  if (out) out.text = text;

  const foldedItem = {
    type: "message",
    role: "user",
    content: [{ type: "input_text", text }],
  };
  const nextInput = prefix.concat([foldedItem], preserved, tail);
  const after = segmentTurns("responses", nextInput).runs;
  if (out) out.after = after;

  if (after <= 0 || after >= runs || after > options.maxRuns) return undefined;
  if (!validateResponses(nextInput)) return undefined;

  const nextBody = Object.assign({}, body, { input: nextInput });
  const hasKey = typeof nextBody.prompt_cache_key === "string" && nextBody.prompt_cache_key.length > 0;
  if (options.foldMode === "handoff" && options.rotateCacheKeyOnHandoff && hasKey) {
    nextBody.prompt_cache_key = nextBody.prompt_cache_key + "-tf" + cut.epoch;
  } else if (options.cacheKeyAffinity && options.foldMode !== "handoff" && !hasKey) {
    // Stable per-conversation key; only a routing hint for providers that
    // support prompt_cache_key, and never overwrites a client-supplied one.
    nextBody.prompt_cache_key = cacheAffinityKey(body, prefix);
  }
  return nextBody;
}