import assert from "node:assert/strict";
import test from "node:test";
import { onProvider } from "../turn-fold.middleware.mjs";
import { responsesHistory, context, options } from "./helpers.mjs";

function fold(runs, overrides, bodyExtra) {
  const body = Object.assign({
    model: "m",
    input: responsesHistory(runs),
    store: false,
    stream: false,
  }, bodyExtra || {});
  return onProvider(body, context("responses", { options: options(overrides || {}) }));
}

function foldedText(runs, mode, overrides) {
  const out = fold(runs, Object.assign({ foldMode: mode || "digest" }, overrides || {}));
  assert.ok(out, "expected a fold for " + runs + " runs");
  return out.input[1].content[0].text;
}

test("digest and transcript are byte-stable within one epoch", () => {
  for (const mode of ["digest", "transcript"]) {
    assert.equal(foldedText(85, mode), foldedText(86, mode), mode + " should be stable in epoch 1");
    assert.equal(foldedText(139, mode), foldedText(139, mode));
  }
});

test("digest rewrites at the next epoch", () => {
  assert.notEqual(foldedText(139, "digest"), foldedText(140, "digest"));
});

test("transcript is append-only and has no closing tag", () => {
  const first = foldedText(139, "transcript");
  const second = foldedText(140, "transcript");
  assert.ok(second.startsWith(first), "the next transcript should extend the previous text");
  assert.ok(!first.includes("</conversation-transcript>"));
});

test("handoff rotates the cache key and keeps a small tail", () => {
  const out = fold(100, { foldMode: "handoff", handoffKeepRuns: 12 }, { prompt_cache_key: "k" });
  assert.ok(out);
  assert.match(out.prompt_cache_key, /^k-tf\d+$/);
});

test("cacheKeyAffinity only fills an absent key, and the key is epoch-stable", () => {
  assert.equal(fold(100, {}).prompt_cache_key, undefined);

  const first = fold(85, { cacheKeyAffinity: true });
  const second = fold(140, { cacheKeyAffinity: true });
  assert.match(first.prompt_cache_key, /^tf-[0-9a-f]{8}$/);
  assert.equal(first.prompt_cache_key, second.prompt_cache_key);

  const kept = fold(100, { cacheKeyAffinity: true }, { prompt_cache_key: "client-key" });
  assert.equal(kept.prompt_cache_key, "client-key");

  // handoff keeps its existing rotate-only behaviour.
  assert.equal(fold(100, { foldMode: "handoff", cacheKeyAffinity: true }).prompt_cache_key, undefined);
});

test("transcript caps long tool outputs and arguments", () => {
  const input = responsesHistory(85);
  input[2].arguments = JSON.stringify({ cmd: "A".repeat(8000) });
  input[3].output = "B".repeat(8000);
  const out = onProvider({ model: "m", input }, context("responses", {
    options: options({
      foldMode: "transcript",
      maxTranscriptToolOutput: 200,
      maxTranscriptToolArgs: 200,
    }),
  }));
  assert.ok(out);
  const lines = out.input[1].content[0].text.split("\n");
  const callLine = lines.find((line) => line.startsWith("[Tool call name=exec_command id=call_0]"));
  const resultLine = lines.find((line) => line.startsWith("[Tool result id=call_0]"));
  assert.ok(callLine && callLine.length < 400, "the tool-call line should be capped");
  assert.ok(resultLine && resultLine.length < 400, "the tool-result line should be capped");
  assert.match(callLine, /\[略\]/);
  assert.match(resultLine, /\[略\]/);
});

test("maxTranscriptChars keeps the newest folded turns by default", () => {
  const text = foldedText(100, "transcript", { maxTranscriptChars: 2000 });
  assert.match(text, /earlier transcript omitted/);
  assert.ok(text.startsWith("<conversation-transcript>"), "keeps the opening marker");
  assert.ok(text.includes("[Assistant] step 0"), "keeps the earliest folded lines in the head");
  assert.ok(text.includes("ok 54"), "keeps the newest folded turn");
});

test("transcriptTruncate=head reproduces the old head-only behaviour", () => {
  const text = foldedText(100, "transcript", { maxTranscriptChars: 2000, transcriptTruncate: "head" });
  assert.ok(!text.includes("earlier transcript omitted"));
  assert.ok(text.includes("[Assistant] step 0"));
  assert.ok(!text.includes("ok 54"));
});

test("transcriptTruncate=tail keeps only the newest lines", () => {
  const text = foldedText(100, "transcript", { maxTranscriptChars: 2000, transcriptTruncate: "tail" });
  assert.match(text, /earlier transcript omitted/);
  assert.ok(!text.includes("[Assistant] step 0"));
  assert.ok(text.includes("ok 54"));
});
