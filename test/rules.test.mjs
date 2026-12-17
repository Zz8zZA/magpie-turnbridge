import assert from "node:assert/strict";
import test from "node:test";
import { normalizeOptions } from "../src/options.mjs";
import { optionsForProvider, optionsForRequest } from "../src/rules.mjs";
import { configuredModels } from "../src/provider-catalog.mjs";
import { onProvider, onRequest } from "../turn-fold.middleware.mjs";
import { context, responsesHistory, chatHistory, anthropicHistory } from "./helpers.mjs";

const panel = (overrides = {}) => ({ enabled: true, providers: ["example-relay"], models: ["Model"], ...overrides });
const ctx = { provider: { id: "example-relay", origin: "https://relay.example.com" }, model: "logical-alias" };
const config = (key, value, extra = {}) => normalizeOptions({ modeConfigs: { [key]: panel(value) }, ...extra });

test("legacy single-mode and v0.1.21 rules migrate into fixed mode configs", () => {
  const legacy = normalizeOptions({ foldMode: "transcript", enabled: true, maxRuns: 72, keepRecentRuns: 20,
    providers: ["legacy-provider"], origins: [], matchAll: false });
  assert.equal(legacy.modeConfigs.transcript.enabled, true);
  assert.equal(legacy.modeConfigs.transcript.maxRuns, 72);
  assert.equal(legacy.modeConfigs.transcript.keepRecentRuns, 20);
  assert.deepEqual(legacy.modeConfigs.transcript.providers, ["legacy-provider"]);
  assert.equal(legacy.modeConfigs.digest.enabled, false);
  const previous = normalizeOptions({ maxRuns: 80, keepRecentRuns: 18, handoffKeepRuns: 10, rules: [
    { foldMode: "digest", enabled: true, providers: ["a"], models: ["A"] },
    { foldMode: "digest", enabled: true, providers: ["b"], models: ["B"] },
    { foldMode: "handoff", enabled: true, matchAll: true, models: [] },
  ] });
  assert.deepEqual(previous.modeConfigs.digest.providers, ["a", "b"]);
  assert.deepEqual(previous.modeConfigs.digest.models, ["A", "B"]);
  assert.equal(previous.modeConfigs.digest.enabled, false, "flat modeConfigs cannot safely preserve separate provider/model bindings");
  assert.equal(previous.modeConfigs.digest.maxRuns, 80);
  assert.equal(previous.modeConfigs.handoff.enabled, true);
  assert.equal(previous.modeConfigs.handoff.matchAll, true);
  assert.equal(previous.modeConfigs.handoff.handoffKeepRuns, 10);
  assert.equal(previous.modeConfigs.transcript.enabled, false);
});

test("mode panels match selected channel AND exact case-sensitive model", () => {
  const opts = normalizeOptions({ modeConfigs: {
    digest: panel({ enabled: false }),
    transcript: panel({ providers: ["example-relay"], models: ["Model"] }),
    handoff: panel({ providers: ["example-relay"], models: ["Model"] }),
  } });
  const found = optionsForProvider({ model: "Model" }, ctx, opts);
  assert.equal(found.foldMode, "transcript", "fixed panel order prevents double transforms");
  assert.equal(found.maxRuns, 85);
  assert.equal(optionsForProvider({ model: "model" }, ctx, opts), null);
  assert.equal(optionsForProvider({ model: "Model" }, { ...ctx, provider: { id: "other" } }, opts), null);
  assert.equal(optionsForProvider({ model: "org/Model" }, ctx,
    config("digest", { models: ["org/Model"] } )).foldMode, "digest");
  assert.equal(optionsForProvider({ model: "example-relay/Model" }, ctx,
    config("digest", { models: ["Model"] })).foldMode, "digest");
});

test("overlapping modes use the first eligible threshold, not a not-yet-triggered panel", () => {
  const options = normalizeOptions({ modeConfigs: {
    digest: panel({ maxRuns: 85 }),
    transcript: panel({ maxRuns: 50 }),
    handoff: panel({ enabled: false }),
    warn: panel({ maxRuns: 40 }),
  } });
  assert.equal(optionsForProvider({ model: "Model" }, ctx, options, 60).foldMode, "transcript");
  assert.equal(optionsForProvider({ model: "Model" }, ctx, options, 90).foldMode, "digest");
  const request = { model: "example-relay/Model" };
  assert.equal(optionsForRequest(request, {}, options, 60).foldMode, "transcript");
  assert.equal(optionsForRequest(request, {}, options, 45).foldMode, "warn");
});

test("model selection can use all models, wildcard channels and origin scopes", () => {
  assert.equal(optionsForProvider({ model: "anything" }, { provider: { id: "p" } },
    config("digest", { matchAll: true, models: [] })).foldMode, "digest");
  assert.equal(optionsForProvider({ model: "anything" }, { provider: { id: "p" } },
    config("digest", { providers: ["*"], models: ["*"] })).foldMode, "digest");
  assert.equal(optionsForProvider({ model: "Model" }, { provider: { id: "renamed", origin: "https://api.example.com" } },
    config("digest", { providers: [], origins: ["*.example.com"] })).foldMode, "digest");
});

test("warn routing stage respects fixed mode order and fails open when scope is unknown", () => {
  const warn = panel({ maxRuns: 70 });
  const body = { model: "example-relay/Model" };
  const options = normalizeOptions({ modeConfigs: {
    digest: panel({ enabled: false }),
    transcript: panel({ enabled: false }),
    handoff: panel({ enabled: false }),
    warn,
  } });
  assert.equal(optionsForRequest(body, {}, options).foldMode, "warn");
  assert.equal(optionsForRequest({ model: "Model" }, { model: "example-relay/Model" }, options).foldMode, "warn");
  assert.equal(optionsForRequest({ model: "other/Model" }, {}, options), null);
  assert.equal(optionsForRequest({ model: "Model" }, {}, options), null);
  const overlap = normalizeOptions({ modeConfigs: {
    digest: panel({ origins: ["relay.example.com"], providers: [] }), warn,
  } });
  assert.equal(optionsForRequest(body, {}, overlap), null, "unknown earlier channel could take precedence");
  const directOverlap = normalizeOptions({ modeConfigs: {
    digest: panel(), warn,
  } });
  assert.equal(optionsForRequest(body, {}, directOverlap).foldMode, "digest");
});

test("each mode has its own threshold and supports every relevant protocol", () => {
  for (const [protocol, historyKey, history] of [
    ["responses", "input", responsesHistory], ["chat", "messages", chatHistory], ["anthropic", "messages", anthropicHistory],
  ]) {
    for (const mode of ["digest", "transcript", "handoff"]) {
      const modeConfig = panel({ maxRuns: 40, keepRecentRuns: 15, handoffKeepRuns: 8 });
      const body = { model: "Model", [historyKey]: history(40) };
      const original = structuredClone(body);
      const modeConfigs = { digest: panel({ enabled: false }), transcript: panel({ enabled: false }),
        handoff: panel({ enabled: false }), warn: panel({ enabled: false }), [mode]: modeConfig };
      const options = normalizeOptions({ modeConfigs, logCompactions: false });
      assert.ok(onProvider(body, context(protocol, { options })), protocol + ": " + mode);
      assert.deepEqual(body, original);
      assert.equal(onProvider({ ...body, model: "unmatched" }, context(protocol, { options })), undefined);
      assert.equal(onProvider(body, context(protocol, { options: { ...options, enabled: false } })), undefined);
      assert.equal(onProvider(body, context(protocol, { options, kind: "compact" })), undefined);
    }
  }
});

test("warn uses its independent trigger and auto modes take precedence", () => {
  const rejected = [];
  const warn = panel({ maxRuns: 40 });
  const options = normalizeOptions({ modeConfigs: {
    digest: panel({ enabled: false }), transcript: panel({ enabled: false }), handoff: panel({ enabled: false }), warn,
  }, logCompactions: false });
  const body = { model: "example-relay/Model", input: responsesHistory(40) };
  const requestCtx = context("responses", { options, reject: (...args) => rejected.push(args) });
  onRequest(body, requestCtx);
  assert.equal(rejected.length, 1);
  assert.equal(rejected[0][0], 409);
  onRequest(body, { ...requestCtx, kind: "compact" });
  assert.equal(rejected.length, 1);
  const auto = normalizeOptions({ modeConfigs: { digest: panel({ maxRuns: 50 }), warn } });
  assert.equal(optionsForRequest(body, {}, auto).foldMode, "digest");
  assert.equal(onProvider({ ...body, model: "Model" }, requestCtx), undefined);
});

test("configured model suggestions expose IDs only and tolerate missing metadata", () => {
  assert.deepEqual(configuredModels({ models: ["gpt-a", { id: "gpt-b", key: "secret" }, "gpt-a", null, { name: "display" }] }), ["gpt-a", "gpt-b"]);
  assert.deepEqual(configuredModels({ key: "secret", models: null }), []);
  assert.deepEqual(configuredModels({ models: { secret: "value" } }), []);
});
