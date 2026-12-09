import assert from "node:assert/strict";
import test from "node:test";
import { onRequest, onProvider } from "../turn-fold.middleware.mjs";
import { context, options, responsesHistory, anthropicHistory } from "./helpers.mjs";

function recorder(overrides) {
  const rejected = [];
  const ctx = context("responses", Object.assign({
    model: "example-relay/gpt-5",
    options: options({ foldMode: "warn", maxRuns: 85, logCompactions: false }),
    reject: (status, message) => rejected.push([status, message]),
  }, overrides || {}));
  return { ctx, rejected };
}

test("warn mode rejects at the run threshold with a compaction message", () => {
  const { ctx, rejected } = recorder();
  const out = onRequest({ input: responsesHistory(100) }, ctx);
  assert.equal(out, undefined);
  assert.equal(rejected.length, 1);
  assert.equal(rejected[0][0], 409);
  assert.match(rejected[0][1], /压缩/);
});

test("warn mode never folds the body in onProvider", () => {
  const { ctx } = recorder();
  const body = { input: responsesHistory(100) };
  const snapshot = JSON.stringify(body);
  assert.equal(onProvider(body, ctx), undefined);
  assert.equal(JSON.stringify(body), snapshot);
});

test("warn mode is quiet below the threshold", () => {
  const { ctx, rejected } = recorder();
  assert.equal(onRequest({ input: responsesHistory(50) }, ctx), undefined);
  assert.equal(rejected.length, 0);
});

test("warn mode ignores providers outside the configured scope", () => {
  const { ctx, rejected } = recorder({ model: "other-vendor/model" });
  assert.equal(onRequest({ input: responsesHistory(100) }, ctx), undefined);
  assert.equal(rejected.length, 0);
});

test("warn mode with matchAll rejects any provider", () => {
  const { ctx, rejected } = recorder({
    model: "other-vendor/model",
    options: options({ foldMode: "warn", maxRuns: 85, matchAll: true, logCompactions: false }),
  });
  onRequest({ input: responsesHistory(100) }, ctx);
  assert.equal(rejected.length, 1);
});

test("onRequest is a no-op in the folding modes", () => {
  const { ctx, rejected } = recorder({ options: options({ foldMode: "digest" }) });
  assert.equal(onRequest({ input: responsesHistory(100) }, ctx), undefined);
  assert.equal(rejected.length, 0);
});

test("warn mode does not reject compaction requests", () => {
  const { ctx, rejected } = recorder();
  const body = { input: responsesHistory(100), metadata: { request_kind: "compaction" } };
  assert.equal(onRequest(body, ctx), undefined);
  assert.equal(rejected.length, 0);
});

test("warn mode stays quiet when disabled", () => {
  const { ctx, rejected } = recorder({
    options: options({ foldMode: "warn", maxRuns: 85, enabled: false, logCompactions: false }),
  });
  assert.equal(onRequest({ input: responsesHistory(100) }, ctx), undefined);
  assert.equal(rejected.length, 0);
});

test("warn mode does not reject a host-marked compaction (ctx.kind)", () => {
  const { ctx, rejected } = recorder({ kind: "compact" });
  assert.equal(onRequest({ input: responsesHistory(100) }, ctx), undefined);
  assert.equal(rejected.length, 0);
});

test("warn mode lets a compaction whose instruction sits in the system prompt through", () => {
  const rejected = [];
  const ctx = context("anthropic", {
    model: "example-relay/gpt-5",
    options: options({ foldMode: "warn", maxRuns: 85, logCompactions: false }),
    reject: (status, message) => rejected.push([status, message]),
  });
  const body = {
    system: "You must produce a detailed summary of the conversation so far before the task can continue.",
    messages: anthropicHistory(100),
  };
  assert.equal(onRequest(body, ctx), undefined);
  assert.equal(rejected.length, 0, "compaction must not be blocked at the threshold");
});

test("warn mode still rejects ordinary continuation at the same threshold", () => {
  const rejected = [];
  const ctx = context("anthropic", {
    model: "example-relay/gpt-5",
    options: options({ foldMode: "warn", maxRuns: 85, logCompactions: false }),
    reject: (status, message) => rejected.push([status, message]),
  });
  const body = { system: "You are a coding assistant.", messages: anthropicHistory(100) };
  onRequest(body, ctx);
  assert.equal(rejected.length, 1);
});
