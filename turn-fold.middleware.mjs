// Magpie gateway middleware. Runs inside the gateway on moejs: no Node/Bun
// imports, no network requests, no disk writes. It folds a request's older
// model turns before they reach a provider's per-conversation turn limit.
//
// Supported in v0.1: OpenAI Responses, OpenAI Chat Completions, Anthropic
// Messages. Gemini requests pass through unchanged.

import { isObject, hash32 } from "./src/shared.mjs";
import { normalizeOptions, providerMatches } from "./src/options.mjs";
import { detectProtocol, supportsFold } from "./src/detect.mjs";
import { isCompactionRequest } from "./src/compaction.mjs";
import { segmentTurns, countRuns } from "./src/count.mjs";
import { computeCut } from "./src/cut.mjs";
import { rebuildResponses } from "./src/rebuild/responses.mjs";
import { rebuildChat } from "./src/rebuild/chat.mjs";
import { rebuildAnthropic } from "./src/rebuild/anthropic.mjs";

function historyOf(protocol, body) {
  if (protocol === "responses") return body.input;
  return body.messages;
}

// "warn" mode: instead of folding, refuse a request that has reached the run
// threshold so the agent/user compacts the context themselves. Refusal only
// works from onRequest (before routing), and there is no provider yet, so we
// scope by the model id's provider prefix ("<provider>/<model>").
function providerIdOfModel(model) {
  const text = typeof model === "string" ? model.trim().toLowerCase() : "";
  const slash = text.indexOf("/");
  return slash > 0 ? text.slice(0, slash) : "";
}

function warnInScope(body, ctx, options) {
  if (options.matchAll || options.providers.some((entry) => entry === "*")) return true;
  const id = providerIdOfModel((body && body.model) || (ctx && ctx.model));
  if (!id) return false;
  return options.providers.some((entry) => entry.toLowerCase() === id);
}

function warnMessage(runs, maxRuns) {
  return "上下文已达 " + runs + " 个模型轮次，超过插件阈值 " + maxRuns +
    "。请先压缩上下文（例如执行 /compact，或新建会话）后再继续；压缩请求本身会被放行，不会拦截。";
}

function fold(body, ctx, options, protocol, out) {
  if (protocol === "responses") return rebuildResponses(body, options, out);
  if (protocol === "chat") return rebuildChat(body, options, out);
  if (protocol === "anthropic") return rebuildAnthropic(body, options, out);
  return undefined;
}

// runsHint lets callers reuse the run count the rebuild already computed, so a
// non-foldable request does not need another full segmentTurns scan.
function logSkippedFold(body, ctx, options, protocol, reason, runsHint) {
  if (!options.logCompactions) return;
  try {
    const before = typeof runsHint === "number" ? runsHint
      : segmentTurns(protocol, historyOf(protocol, body)).runs;
    if (before < options.maxRuns) return;
    console.log("[magpie-turn-fold] " + JSON.stringify({
      event: "skipped",
      protocol,
      provider: isObject(ctx.provider) && typeof ctx.provider.id === "string" ? ctx.provider.id : "upstream",
      model: typeof ctx.model === "string" ? ctx.model : undefined,
      mode: options.foldMode,
      before,
      reason,
    }));
  } catch { /* diagnostics must never block the request */ }
}

// "warn" mode never folds: it refuses at the threshold from onRequest below, so
// onProvider must leave the body untouched (in-scope or not).
export function onRequest(body, ctx) {
  try {
    if (!isObject(body) || !isObject(ctx)) return undefined;
    const options = normalizeOptions(ctx.options);
    if (!options.enabled) return undefined;
    if (options.foldMode !== "warn") return undefined;
    const protocol = detectProtocol(body, ctx);
    if (!supportsFold(protocol)) return undefined;
    if (isCompactionRequest(protocol, body, ctx, options)) return undefined;
    const history = historyOf(protocol, body);
    if (!Array.isArray(history)) return undefined;
    const runs = countRuns(protocol, history);
    if (runs < options.maxRuns) return undefined;
    if (!warnInScope(body, ctx, options)) return undefined;
    logSkippedFold(body, ctx, options, protocol, "warn-need-compaction");
    if (typeof ctx.reject === "function") ctx.reject(409, warnMessage(runs, options.maxRuns));
    return undefined;
  } catch {
    return undefined;
  }
}

export function onProvider(body, ctx) {
  let options;
  try {
    if (!isObject(body) || !isObject(ctx)) return undefined;
    options = normalizeOptions(ctx.options);
    if (!options.enabled) return undefined;
    if (options.foldMode === "warn") return undefined;
    if (!providerMatches(ctx.provider, options)) return undefined;

    const protocol = detectProtocol(body, ctx);
    if (!supportsFold(protocol)) return undefined;
    if (isCompactionRequest(protocol, body, ctx, options)) {
      logSkippedFold(body, ctx, options, protocol, "compaction-request");
      return undefined;
    }

    const metrics = {};
    const next = fold(body, ctx, options, protocol, metrics);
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
        const providerId = isObject(ctx.provider) && typeof ctx.provider.id === "string"
          ? ctx.provider.id : "upstream";
        const cut = typeof metrics.epoch === "number"
          ? { epoch: metrics.epoch, cutTurns: metrics.cutTurns }
          : computeCut(before, options);
        // foldHash/foldChars let you tell a plugin-side text change from an
        // upstream cache miss: within one epoch the hash must stay constant.
        console.log("[magpie-turn-fold] " + JSON.stringify({
          event: "fold",
          protocol,
          provider: providerId,
          model: typeof ctx.model === "string" ? ctx.model : undefined,
          mode: options.foldMode,
          before,
          after,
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
        const providerId = isObject(ctx.provider) && typeof ctx.provider.id === "string"
          ? ctx.provider.id : "upstream";
        console.log("[magpie-turn-fold] " + JSON.stringify({
          event: "skipped",
          provider: providerId,
          reason: error && error.message ? error.message : String(error),
        }));
      } catch { /* ignore */ }
    }
    return undefined;
  }
}