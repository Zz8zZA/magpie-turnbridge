import { isObject, isPlainUserContent, textFromContent, cacheAffinityKey } from "../shared.mjs";
import { segmentTurns } from "../count.mjs";
import { computeCut } from "../cut.mjs";
import { buildFoldedText } from "../fold/index.mjs";
import { validateChat } from "../validate.mjs";

function isSystemOrDeveloper(item) {
  return isObject(item) && (item.role === "system" || item.role === "developer");
}

// Same idea as the Responses rebuild: rehome a late tool/function message right
// after the assistant message that issued the call, instead of appending it to
// the end of the folded span (which would shift its position every epoch).
function rehomeOrphanToolMessages(folded, tail) {
  const idIndex = new Map();
  const nameIndex = new Map();
  for (let i = 0; i < folded.length; i++) {
    const item = folded[i];
    if (!isObject(item) || item.role !== "assistant") continue;
    if (Array.isArray(item.tool_calls)) {
      for (const call of item.tool_calls) {
        if (isObject(call) && typeof call.id === "string" && call.id && !idIndex.has(call.id)) {
          idIndex.set(call.id, i);
        }
      }
    }
    if (isObject(item.function_call) && typeof item.function_call.name === "string" &&
      !nameIndex.has(item.function_call.name)) {
      nameIndex.set(item.function_call.name, i);
    }
  }
  if (idIndex.size === 0 && nameIndex.size === 0) return tail;

  const kept = [];
  const inserts = new Map();
  const add = (at, item) => {
    if (!inserts.has(at)) inserts.set(at, []);
    inserts.get(at).push(item);
  };
  for (const item of tail) {
    if (isObject(item) && item.role === "tool" &&
      typeof item.tool_call_id === "string" && idIndex.has(item.tool_call_id)) {
      add(idIndex.get(item.tool_call_id), item);
      continue;
    }
    if (isObject(item) && item.role === "function" &&
      typeof item.name === "string" && nameIndex.has(item.name)) {
      add(nameIndex.get(item.name), item);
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

function mergeConsecutiveUsers(messages, foldIndex) {
  const merged = [];
  for (let i = 0; i < messages.length; i++) {
    const message = messages[i];
    const previous = merged.length > 0 ? merged[merged.length - 1] : null;
    // Never merge the initial prefix into the folded message: that would change
    // the bytes before the first model item and throw away its cache prefix.
    if (i > foldIndex && previous && previous.role === "user" && isObject(message) &&
      message.role === "user" && isPlainUserContent(previous.content) &&
      isPlainUserContent(message.content)) {
      const left = typeof previous.content === "string" ? previous.content : textFromContent(previous.content, 0);
      const right = typeof message.content === "string" ? message.content : textFromContent(message.content, 0);
      merged[merged.length - 1] = Object.assign({}, previous, { content: left + "\n\n" + right });
      continue;
    }
    merged.push(message);
  }
  return merged;
}

export function rebuildChat(body, options, out) {
  const history = body.messages;
  if (!Array.isArray(history) || history.length === 0) return undefined;

  const { turns, firstModelIdx, runs } = segmentTurns("chat", history);
  if (out) { out.protocol = "chat"; out.mode = options.foldMode; out.runs = runs; }
  if (firstModelIdx < 0 || runs < options.maxRuns) return undefined;

  const cut = computeCut(runs, options);
  if (!cut) return undefined;
  const cutTurns = Math.min(cut.cutTurns, runs - 1);
  if (out) { out.epoch = cut.epoch; out.cutTurns = cutTurns; }
  const rawCutIdx = turns[cutTurns - 1].afterToolsEnd + 1;
  if (!(rawCutIdx > firstModelIdx && rawCutIdx < history.length)) return undefined;

  const prefix = history.slice(0, firstModelIdx);
  const folded = history.slice(firstModelIdx, rawCutIdx);
  const tail = rehomeOrphanToolMessages(folded, history.slice(rawCutIdx));

  const preserved = [];
  const foldedForText = [];
  for (const item of folded) {
    if (isSystemOrDeveloper(item)) preserved.push(item);
    else foldedForText.push(item);
  }

  const meta = { mode: options.foldMode, epoch: cut.epoch, cutTurns, runs };
  const text = buildFoldedText("chat", foldedForText, meta, options);
  if (!text) return undefined;
  if (out) out.text = text;

  const foldedMessage = { role: "user", content: text };
  const foldIndex = prefix.length + preserved.length;
  const nextMessages = mergeConsecutiveUsers(
    prefix.concat(preserved, [foldedMessage], tail), foldIndex
  );
  const after = segmentTurns("chat", nextMessages).runs;
  if (out) out.after = after;

  if (after <= 0 || after >= runs || after > options.maxRuns) return undefined;
  if (!validateChat(nextMessages)) return undefined;

  const nextBody = Object.assign({}, body, { messages: nextMessages });
  const hasKey = typeof nextBody.prompt_cache_key === "string" && nextBody.prompt_cache_key.length > 0;
  if (options.foldMode === "handoff" && options.rotateCacheKeyOnHandoff && hasKey) {
    nextBody.prompt_cache_key = nextBody.prompt_cache_key + "-tf" + cut.epoch;
  } else if (options.cacheKeyAffinity && options.foldMode !== "handoff" && !hasKey) {
    nextBody.prompt_cache_key = cacheAffinityKey(body, prefix);
  }
  return nextBody;
}