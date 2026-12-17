// Synchronous Magpie gateway hooks: no Node imports, disk or network access.
import { isObject, hash32 } from "./src/shared.mjs";
import { normalizeOptions } from "./src/options.mjs";
import { optionsForProvider, optionsForRequest } from "./src/rules.mjs";
import { detectProtocol, supportsFold } from "./src/detect.mjs";
import { isCompactionRequest } from "./src/compaction.mjs";
import { segmentTurns, countRuns } from "./src/count.mjs";
import { computeCut } from "./src/cut.mjs";
import { rebuildResponses } from "./src/rebuild/responses.mjs";
import { rebuildChat } from "./src/rebuild/chat.mjs";
import { rebuildAnthropic } from "./src/rebuild/anthropic.mjs";

function historyOf(protocol, body) {
  return protocol === "responses" ? body.input : body.messages;
}

function ruleLog(options) {
  return { modeSection: options.foldMode };
}

function warnMessage(runs, maxRuns) {
  return "上下文已达 " + runs + " 个模型轮次，超过插件阈值 " + maxRuns +
    "。请先压缩上下文（例如执行 /compact，或新建会话）后再继续；压缩请求本身会被放行，不会拦截。";
}

function fold(body, options, protocol, out) {
  if (protocol === "responses") return rebuildResponses(body, options, out);
  if (protocol === "chat") return rebuildChat(body, options, out);
  if (protocol === "anthropic") return rebuildAnthropic(body, options, out);
  return undefined;
}

function logSkippedFold(body, ctx, options, protocol, reason, runsHint) {
  if (!options.logCompactions) return;
  try {
    const before = typeof runsHint === "number" ? runsHint
      : segmentTurns(protocol, historyOf(protocol, body)).runs;
    if (before < options.maxRuns) return;
    console.log("[magpie-turn-fold] " + JSON.stringify({
      event: "skipped", protocol,
      provider: isObject(ctx.provider) && typeof ctx.provider.id === "string" ? ctx.provider.id : "upstream",
      model: typeof ctx.model === "string" ? ctx.model : undefined,
      mode: options.foldMode, ...ruleLog(options), before, reason,
    }));
  } catch { /* diagnostics must never block the request */ }
}

// Rejection is only available before routing. Rules here use the requested
// provider/model; ambiguous origin rules fail open rather than guessing.
export function onRequest(body, ctx) {
  try {
    if (!isObject(body) || !isObject(ctx)) return undefined;
    const base = normalizeOptions(ctx.options);
    if (!base.enabled) return undefined;
    const protocol = detectProtocol(body, ctx);
    if (!supportsFold(protocol)) return undefined;
    if (isCompactionRequest(protocol, body, ctx, base)) return undefined;
    const history = historyOf(protocol, body);
    if (!Array.isArray(history)) return undefined;
    const runs = countRuns(protocol, history);
    const options = optionsForRequest(body, ctx, base, runs);
    if (!options || options.foldMode !== "warn") return undefined;
    logSkippedFold(body, ctx, options, protocol, "warn-need-compaction", runs);
    if (typeof ctx.reject === "function") ctx.reject(409, warnMessage(runs, options.maxRuns));
  } catch { /* fail open */ }
  return undefined;
}

export function onProvider(body, ctx) {
  let options;
  try {
    if (!isObject(body) || !isObject(ctx)) return undefined;
    const base = normalizeOptions(ctx.options);
    if (!base.enabled) return undefined;
    const protocol = detectProtocol(body, ctx);
    if (!supportsFold(protocol)) return undefined;
    const history = historyOf(protocol, body);
    const runs = Array.isArray(history) ? countRuns(protocol, history) : Number.POSITIVE_INFINITY;
    options = optionsForProvider(body, ctx, base, runs);
    if (!options || options.foldMode === "warn") return undefined;
    if (isCompactionRequest(protocol, body, ctx, options)) {
      logSkippedFold(body, ctx, options, protocol, "compaction-request");
      return undefined;
    }
    const metrics = {};
    const next = fold(body, options, protocol, metrics);
    if (!next) {
      logSkippedFold(body, ctx, options, protocol, "history-not-foldable", metrics.runs);
      return undefined;
    }
    if (options.logCompactions) {
      try {
        const before = typeof metrics.runs === "number" ? metrics.runs
          : segmentTurns(protocol, historyOf(protocol, body)).runs;
        const after = typeof metrics.after === "number" ? metrics.after
          : segmentTurns(protocol, historyOf(protocol, next)).runs;
        const cut = typeof metrics.epoch === "number"
          ? { epoch: metrics.epoch, cutTurns: metrics.cutTurns } : computeCut(before, options);
        console.log("[magpie-turn-fold] " + JSON.stringify({
          event: "fold", protocol,
          provider: isObject(ctx.provider) && typeof ctx.provider.id === "string" ? ctx.provider.id : "upstream",
          model: typeof ctx.model === "string" ? ctx.model : undefined,
          mode: options.foldMode, ...ruleLog(options), before, after,
          epoch: cut ? cut.epoch : undefined,
          cut: cut ? Math.min(cut.cutTurns, before - 1) : undefined,
          foldChars: typeof metrics.text === "string" ? metrics.text.length : undefined,
          foldHash: typeof metrics.text === "string" ? hash32(metrics.text) : undefined,
        }));
      } catch { /* logging must never block the request */ }
    }
    return next;
  } catch (error) {
    if (options && options.logCompactions) {
      try {
        console.log("[magpie-turn-fold] " + JSON.stringify({
          event: "skipped",
          provider: isObject(ctx.provider) && typeof ctx.provider.id === "string" ? ctx.provider.id : "upstream",
          ...ruleLog(options),
          reason: error && error.message ? error.message : String(error),
        }));
      } catch { /* ignore */ }
    }
    return undefined;
  }
}
