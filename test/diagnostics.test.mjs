import assert from "node:assert/strict";
import test from "node:test";
import { onProvider } from "../turn-fold.middleware.mjs";
import { context, options, responsesHistory } from "./helpers.mjs";

function captureLogs(run) {
  const logs = [];
  const original = console.log;
  console.log = (line) => logs.push(line);
  try { run(); } finally { console.log = original; }
  return logs;
}

test("a threshold compaction skip explains why without logging content", () => {
  const body = { input: responsesHistory(100), metadata: { request_kind: "compaction" } };
  const logs = captureLogs(() => {
    assert.equal(onProvider(body, context("responses", { options: options({}) })), undefined);
  });
  assert.equal(logs.length, 1);
  const record = JSON.parse(logs[0].slice("[magpie-turn-fold] ".length));
  assert.equal(record.event, "skipped");
  assert.equal(record.before, 100);
  assert.equal(record.reason, "compaction-request");
  assert.equal(record.input, undefined);
});

test("an unpaired tool output reports an unfoldable history and fails open", () => {
  const body = { input: responsesHistory(100) };
  body.input.push({ type: "function_call_output", call_id: "missing-call", output: "PRIVATE_TEST_BODY" });
  const snapshot = JSON.stringify(body);
  const logs = captureLogs(() => {
    assert.equal(onProvider(body, context("responses", { options: options({}) })), undefined);
  });
  assert.equal(JSON.stringify(body), snapshot);
  assert.equal(logs.length, 1);
  assert.match(logs[0], /history-not-foldable/);
  assert.doesNotMatch(logs[0], /PRIVATE_TEST_BODY|missing-call/);
});

test("fold logs carry a fingerprint that is stable within an epoch", () => {
  const read = (runs) => {
    const logs = captureLogs(() => {
      assert.ok(onProvider({ input: responsesHistory(runs) }, context("responses", {
        options: options({ foldMode: "transcript" }),
      })));
    });
    assert.equal(logs.length, 1);
    return JSON.parse(logs[0].slice("[magpie-turn-fold] ".length));
  };
  const first = read(85);
  const sameEpoch = read(86);
  const nextEpoch = read(140);
  assert.equal(typeof first.foldHash, "string");
  assert.ok(first.foldChars > 0);
  assert.equal(first.foldHash, sameEpoch.foldHash);
  assert.notEqual(first.foldHash, nextEpoch.foldHash);
});

test("skip diagnostics honor logCompactions and remain quiet below threshold", () => {
  const logs = captureLogs(() => {
    onProvider({ input: responsesHistory(100), metadata: { request_kind: "compaction" } },
      context("responses", { options: options({ logCompactions: false }) }));
    onProvider({ input: responsesHistory(84) }, context("responses", { options: options({}) }));
  });
  assert.deepEqual(logs, []);
});
