import assert from "node:assert/strict";
import test from "node:test";
import { normalizeOptions } from "../src/options.mjs";
import { optionsForProvider, optionsForRequest } from "../src/rules.mjs";
import { configuredModels } from "../src/provider-catalog.mjs";
import { onProvider, onRequest } from "../turn-fold.middleware.mjs";
import { context, responsesHistory, chatHistory, anthropicHistory } from "./helpers.mjs";

const rule = (foldMode, extra = {}) => ({ foldMode, providers: ["example-relay"], models: ["Model"], ...extra });
const ctx = { provider: { id: "example-relay", origin: "https://relay.example.com" }, model: "logical-alias" };
const select = (rules, model = "Model", extra = {}) => optionsForProvider({ model }, { ...ctx, ...extra }, normalizeOptions({ rules }));

test("rules distinguish legacy null, explicit empty and malformed configurations", () => {
  assert.equal(normalizeOptions({}).rules, null);
  assert.equal(normalizeOptions({ rules: null }).rules, null);
  assert.deepEqual(normalizeOptions({ rules: [] }).rules, []);
  assert.deepEqual(normalizeOptions({ rules: {} }).rules, []);
  assert.equal(select([]), null);
  assert.equal(select([rule("invalid")]), null);
  assert.equal(select([rule("digest", { models: "Model" })]), null);
  assert.deepEqual(normalizeOptions({ rules: [rule("digest", { models: [" Model ", "Model", "model"] })] }).rules[0].models, ["Model", "model"]);
});

test("first enabled rule matches channel AND exact case-sensitive upstream model", () => {
  const rules = [rule("warn", { enabled: false }), rule("transcript"), rule("digest")];
  const found = select(rules);
  assert.equal(found.foldMode, "transcript");
  assert.equal(found.matchedRule, 2);
  assert.equal(select(rules, "model"), null);
  assert.equal(select(rules, "Model", { provider: { id: "other" } }), null);
  assert.equal(select([rule("digest", { models: [] })], "anything").foldMode, "digest");
  assert.equal(select([rule("digest", { models: ["*"] })], "anything").foldMode, "digest");
  assert.equal(select([rule("digest", { models: ["org/model"] })], "org/model").foldMode, "digest");
});

test("origin scopes and wildcard channels use actual provider metadata", () => {
  assert.equal(select([rule("handoff", { providers: [], origins: ["*.example.com"] })]).foldMode, "handoff");
  assert.equal(select([rule("digest", { providers: ["*"] })], "Model", { provider: null }).foldMode, "digest");
  assert.equal(select([rule("digest", { matchAll: true })], "Model", { provider: null }).foldMode, "digest");
  const opts = normalizeOptions({ rules: [rule("transcript")], maxRuns: 40, keepRecentRuns: 10 });
  const found = optionsForProvider({}, { ...ctx, model: "example-relay/Model" }, opts);
  assert.equal(found.foldMode, "transcript");
  assert.equal(found.maxRuns, 40);
  assert.equal(found.keepRecentRuns, 10);
  assert.equal(optionsForProvider({ model: "other" }, ctx, opts), null);
  assert.equal(optionsForProvider({ model: "example-relay/Model" }, ctx, opts).foldMode, "transcript",
    "strip a known selected-provider prefix without stripping organization/model IDs");
});

test("request stage respects first-match precedence and fails open for unknown origins", () => {
  const request = (rules, model = "example-relay/Model") => optionsForRequest({ model }, {}, normalizeOptions({ rules }));
  assert.equal(request([rule("transcript"), rule("warn")]).foldMode, "transcript");
  assert.equal(request([rule("warn")]).foldMode, "warn");
  assert.equal(request([rule("digest", { providers: [], origins: ["unknown.test"] }), rule("warn")]), null);
  assert.equal(request([rule("digest", { providers: ["other"] }), rule("warn")]).foldMode, "warn");
  assert.equal(request([rule("digest"), rule("warn", { matchAll: true })], "Model"), null);
  assert.equal(request([rule("warn", { matchAll: true })], "Model").foldMode, "warn");
  assert.equal(request([rule("warn")], "routing-group/Model"), null);
});

test("each automatic mode works per model in all supported protocols", () => {
  for (const [protocol, historyKey, history] of [
    ["responses", "input", responsesHistory], ["chat", "messages", chatHistory], ["anthropic", "messages", anthropicHistory],
  ]) {
    for (const foldMode of ["digest", "transcript", "handoff"]) {
      const body = { model: "Model", [historyKey]: history(85) };
      const original = structuredClone(body);
      const options = { rules: [rule(foldMode)], logCompactions: false };
      assert.ok(onProvider(body, context(protocol, { options })), protocol + ": " + foldMode);
      assert.deepEqual(body, original);
      assert.equal(onProvider({ ...body, model: "unmatched" }, context(protocol, { options })), undefined);
      assert.equal(onProvider(body, context(protocol, { options: { ...options, enabled: false } })), undefined);
      assert.equal(onProvider(body, context(protocol, { options, kind: "compact" })), undefined);
    }
  }
});

test("warn rejects only its matching model and does not fold or override earlier auto rules", () => {
  const rejected = [];
  const options = { rules: [rule("warn"), rule("transcript", { models: [] })], logCompactions: false };
  const body = { model: "example-relay/Model", input: responsesHistory(85) };
  const requestCtx = context("responses", { options, reject: (...args) => rejected.push(args) });
  onRequest(body, requestCtx);
  assert.equal(rejected.length, 1);
  assert.equal(rejected[0][0], 409);
  onRequest({ ...body, model: "example-relay/Other" }, requestCtx);
  onRequest(body, { ...requestCtx, kind: "compact" });
  onRequest(body, { ...requestCtx, options: { ...options, rules: [rule("digest"), rule("warn")] } });
  assert.equal(rejected.length, 1);
  assert.equal(onProvider({ ...body, model: "Model" }, requestCtx), undefined);
  assert.ok(onProvider({ ...body, model: "Other" }, requestCtx));
});

test("configured model suggestions expose IDs only and tolerate missing metadata", () => {
  assert.deepEqual(configuredModels({ models: ["gpt-a", { id: "gpt-b", key: "secret" }, "gpt-a", null, { name: "display" }] }), ["gpt-a", "gpt-b"]);
  assert.deepEqual(configuredModels({ key: "secret", models: null }), []);
  assert.deepEqual(configuredModels({ models: { secret: "value" } }), []);
});
