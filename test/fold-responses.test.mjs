import assert from "node:assert/strict";
import test from "node:test";
import { onProvider } from "../turn-fold.middleware.mjs";
import { countRuns, segmentTurns } from "../src/count.mjs";
import { validateResponses } from "../src/validate.mjs";
import { responsesHistory, context, options } from "./helpers.mjs";

function body(input, extra) {
  return Object.assign({
    model: "gpt-6.1-sol",
    input,
    store: false,
    stream: false,
    max_output_tokens: 64,
  }, extra || {});
}

test("folds a 100-run Responses conversation and keeps a valid recent tail", () => {
  const input = responsesHistory(100);
  const original = body(input);
  const out = onProvider(original, context("responses", { options: options({}) }));

  assert.ok(out, "expected a folded body");
  assert.equal(original.input.length, input.length, "original body must not be mutated");
  assert.ok(out.input.length < input.length);
  assert.ok(Array.isArray(out.input));
  assert.ok(countRuns("responses", out.input) < 100);
  assert.ok(countRuns("responses", out.input) <= 85);

  const folded = out.input[1];
  assert.equal(folded.type, "message");
  assert.equal(folded.role, "user");
  assert.match(folded.content[0].text, /^<magpie-turn-fold /);
  assert.equal(out.input[out.input.length - 1].content[0].text, "Continue the task");
  assert.equal(validateResponses(out.input), true);
  assert.equal(out.store, false);
  assert.equal(out.model, "gpt-6.1-sol");
});

test("does not fold below the threshold, folds at the threshold", () => {
  const below = responsesHistory(84);
  assert.equal(onProvider(body(below), context("responses", { options: options({}) })), undefined);

  const at = responsesHistory(85);
  const out = onProvider(body(at), context("responses", { options: options({}) }));
  assert.ok(out);
  assert.ok(countRuns("responses", out.input) <= 85);
});

test("recovers a session that is already past 100 runs", () => {
  const input = responsesHistory(105);
  const out = onProvider(body(input), context("responses", { options: options({}) }));
  assert.ok(out);
  assert.ok(countRuns("responses", out.input) < 105);
  assert.equal(validateResponses(out.input), true);
});

test("digest keeps user instructions, plans, changed files and commands", () => {
  const input = responsesHistory(100);
  input.splice(1, 0, {
    role: "user",
    content: [{ type: "input_text", text: "Always keep src/auth.js safe and run the tests" }],
  });
  input[4] = {
    type: "function_call",
    name: "update_plan",
    arguments: JSON.stringify({
      plan: [
        { step: "Inspect src/auth.js", status: "completed" },
        { step: "Add the missing check", status: "in_progress" },
      ],
    }),
    call_id: "plan_1",
  };
  input[7] = {
    type: "function_call",
    name: "apply_patch",
    arguments: "*** Begin Patch\n*** Update File: src/session.js\n*** End Patch",
    call_id: "patch_1",
  };

  const out = onProvider(body(input), context("responses", { options: options({}) }));
  assert.ok(out);
  const folded = out.input.find((item) => item.type === "message" && item.role === "user" && /^<magpie-turn-fold /.test(item.content[0].text));
  assert.ok(folded);
  const text = folded.content[0].text;
  const keptInstruction = out.input.some((item) => item.role === "user" &&
    JSON.stringify(item).includes("Always keep src/auth.js safe"));
  assert.equal(keptInstruction, true, "a user instruction before the first model must stay in the prefix");
  assert.match(text, /Add the missing check/);
  assert.match(text, /src\/session\.js/);
  assert.match(text, /exec_command/);
  assert.match(text, /ok 56/);
});

test("system and developer items are preserved as native items", () => {
  const input = responsesHistory(100);
  // Put the developer item inside the folded range, after the first turn.
  input.splice(5, 0, {
    role: "developer",
    content: [{ type: "input_text", text: "DEVELOPER RULE: never delete migrations" }],
  });
  const out = onProvider(body(input), context("responses", { options: options({}) }));
  assert.ok(out);
  const devIndex = out.input.findIndex((item) => item.role === "developer" &&
    Array.isArray(item.content) &&
    item.content.some((part) => part.text && part.text.includes("DEVELOPER RULE")));
  assert.ok(devIndex > 1, "developer item should be kept as a native item after the folded message");
  assert.equal(out.input[1].role, "user");
});

test("transcript mode keeps the original text and has no volatile epoch", () => {
  const input = responsesHistory(100);
  const out = onProvider(body(input), context("responses", {
    options: options({ foldMode: "transcript" }),
  }));
  assert.ok(out);
  const text = out.input[1].content[0].text;
  assert.match(text, /<conversation-transcript>/);
  assert.match(text, /step 0/);
  assert.match(text, /echo 0/);
  assert.match(text, /ok 0/);
  assert.doesNotMatch(text, /epoch=/);
  assert.doesNotMatch(text, /magpie-turn-fold/);
});

test("handoff mode keeps only the recent turns and rotates the cache key", () => {
  const input = responsesHistory(100);
  const out = onProvider(body(input, { prompt_cache_key: "cache-key" }), context("responses", {
    options: options({ foldMode: "handoff", handoffKeepRuns: 12 }),
  }));
  assert.ok(out);
  assert.ok(countRuns("responses", out.input) <= 12);
  assert.match(out.prompt_cache_key, /^cache-key-tf\d+$/);
});

test("compaction requests, non-target providers and string input pass through", () => {
  const compaction = body(responsesHistory(100), { metadata: { request_kind: "compaction" } });
  assert.equal(onProvider(compaction, context("responses", { options: options({}) })), undefined);

  const unrelated = context("responses", {
    options: options({ providers: ["target-only"], origins: [] }),
    provider: { id: "other", origin: "https://other.example" },
  });
  assert.equal(onProvider(body(responsesHistory(100)), unrelated), undefined);

  assert.equal(onProvider({ input: "a single string" }, context("responses", { options: options({}) })), undefined);
});

test("the trigger threshold is configurable", () => {
  const input = responsesHistory(99);
  assert.equal(onProvider(body(input), context("responses", { options: options({ maxRuns: 100 }) })), undefined);
  const out = onProvider(body(input), context("responses", { options: options({ maxRuns: 99 }) }));
  assert.ok(out);
  assert.ok(segmentTurns("responses", out.input).runs <= 99);
});