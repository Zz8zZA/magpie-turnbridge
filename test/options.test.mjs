import assert from "node:assert/strict";
import test from "node:test";
import { DEFAULTS, normalizeOptions, providerMatches, originMatches } from "../src/options.mjs";

test("defaults include the relay provider and digest mode", () => {
  const opts = normalizeOptions({});
  assert.equal(opts.foldMode, "digest");
  assert.equal(opts.maxRuns, 85);
  assert.equal(opts.keepRecentRuns, 30);
  assert.deepEqual(opts.providers, ["example-relay"]);
  assert.deepEqual(DEFAULTS.origins, ["relay.example.com"]);
});

test("provider id matching is exact, not a substring", () => {
  const opts = normalizeOptions({ providers: ["example-key"], origins: [] });
  assert.equal(providerMatches({ id: "example-key", origin: "https://other.example" }, opts), true);
  assert.equal(providerMatches({ id: "my-example-key-test", origin: "https://other.example" }, opts), false);
});

test("origin matching accepts a bare host, a full origin and a wildcard", () => {
  assert.equal(originMatches("https://relay.example.com", ["relay.example.com"]), true);
  assert.equal(originMatches("https://relay.example.com", ["https://relay.example.com"]), true);
  assert.equal(originMatches("https://api.example.com", ["*.example.com"]), true);
  assert.equal(originMatches("https://example.com.evil.test", ["*.example.com"]), false);
  assert.equal(originMatches("https://relay.example.com.evil.test", ["relay.example.com"]), false);
  assert.equal(originMatches("https://relay.example.com.evil.test", ["https://relay.example.com"]), false);
});

test("a custom local provider id still matches by origin", () => {
  const opts = normalizeOptions({ providers: ["not-this"], origins: ["relay.example.com"] });
  assert.equal(providerMatches({ id: "renamed", origin: "https://relay.example.com" }, opts), true);
});

test("matchAll and the * provider switch every provider on", () => {
  assert.equal(providerMatches({ id: "anything", origin: "https://anything.example" },
    normalizeOptions({ matchAll: true })), true);
  assert.equal(providerMatches({ id: "anything", origin: "https://anything.example" },
    normalizeOptions({ providers: ["*"], origins: [] })), true);
});

test("options are clamped and invalid modes fall back to digest", () => {
  const opts = normalizeOptions({
    foldMode: "nope",
    maxRuns: 5,
    keepRecentRuns: 999,
    maxDigestChars: 1,
    maxTranscriptChars: 5,
  });
  assert.equal(opts.foldMode, "digest");
  assert.equal(opts.maxRuns, 12);
  assert.ok(opts.keepRecentRuns <= 7);
  assert.equal(opts.maxDigestChars, 2000);
  assert.equal(opts.maxTranscriptChars, 2000);
});

test("transcript caps, truncation mode and cache affinity are normalized", () => {
  const defaults = normalizeOptions({});
  assert.equal(defaults.maxTranscriptToolOutput, 0);
  assert.equal(defaults.maxTranscriptToolArgs, 0);
  assert.equal(defaults.transcriptTruncate, "headTail");
  assert.equal(defaults.cacheKeyAffinity, false);

  assert.equal(normalizeOptions({ transcriptTruncate: "nope" }).transcriptTruncate, "headTail");
  assert.equal(normalizeOptions({ transcriptTruncate: "head" }).transcriptTruncate, "head");
  assert.equal(normalizeOptions({ transcriptTruncate: "tail" }).transcriptTruncate, "tail");
  assert.equal(normalizeOptions({ maxTranscriptToolOutput: -5 }).maxTranscriptToolOutput, 0);
  assert.equal(normalizeOptions({ maxTranscriptToolArgs: 99999999 }).maxTranscriptToolArgs, 2000000);
  assert.equal(normalizeOptions({ cacheKeyAffinity: true }).cacheKeyAffinity, true);
});

test("record retention defaults to 30 days and allows turning automatic cleanup off", () => {
  assert.equal(normalizeOptions({}).recordRetentionDays, 30);
  assert.equal(normalizeOptions({ recordRetentionDays: 0 }).recordRetentionDays, 0);
  assert.equal(normalizeOptions({ recordRetentionDays: 7 }).recordRetentionDays, 7);
  assert.equal(normalizeOptions({ recordRetentionDays: 99999 }).recordRetentionDays, 3650);
  assert.equal(normalizeOptions({ recordRetentionDays: -3 }).recordRetentionDays, 0);
});