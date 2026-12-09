import { isObject } from "../shared.mjs";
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

function removeOrphanOutputs(folded, tail) {
  const foldedCalls = new Set();
  for (const item of folded) {
    if (isCallItem(item) && callIdOf(item)) foldedCalls.add(callIdOf(item));
  }
  if (foldedCalls.size === 0) return tail;
  const kept = [];
  for (const item of tail) {
    if (isOutputItem(item) && foldedCalls.has(callIdOf(item))) {
      folded.push(item);
      continue;
    }
    kept.push(item);
  }
  return kept;
}

export function rebuildResponses(body, options) {
  const history = body.input;
  if (!Array.isArray(history) || history.length === 0) return undefined;

  const { turns, firstModelIdx, runs } = segmentTurns("responses", history);
  if (firstModelIdx < 0 || runs < options.maxRuns) return undefined;

  const cut = computeCut(runs, options);
  if (!cut) return undefined;
  const cutTurns = Math.min(cut.cutTurns, runs - 1);
  const rawCutIdx = turns[cutTurns - 1].afterToolsEnd + 1;
  if (!(rawCutIdx > firstModelIdx && rawCutIdx < history.length)) return undefined;

  const prefix = history.slice(0, firstModelIdx);
  const folded = history.slice(firstModelIdx, rawCutIdx);
  const tail = removeOrphanOutputs(folded, history.slice(rawCutIdx));

  const preserved = [];
  const foldedForText = [];
  for (const item of folded) {
    if (isSystemOrDeveloper(item)) preserved.push(item);
    else foldedForText.push(item);
  }

  const meta = { mode: options.foldMode, epoch: cut.epoch, cutTurns, runs };
  const text = buildFoldedText("responses", foldedForText, meta, options);
  if (!text) return undefined;

  const foldedItem = {
    type: "message",
    role: "user",
    content: [{ type: "input_text", text }],
  };
  const nextInput = prefix.concat([foldedItem], preserved, tail);
  const after = segmentTurns("responses", nextInput).runs;

  if (after <= 0 || after >= runs || after > options.maxRuns) return undefined;
  if (!validateResponses(nextInput)) return undefined;

  const nextBody = Object.assign({}, body, { input: nextInput });
  if (options.foldMode === "handoff" && options.rotateCacheKeyOnHandoff &&
    typeof nextBody.prompt_cache_key === "string" && nextBody.prompt_cache_key) {
    nextBody.prompt_cache_key = nextBody.prompt_cache_key + "-tf" + cut.epoch;
  }
  return nextBody;
}