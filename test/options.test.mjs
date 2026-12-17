import assert from "node:assert/strict";
import test from "node:test";
import { DEFAULTS, normalizeOptions, providerMatches, originMatches } from "../src/options.mjs";

test("defaults configure four mode panels with digest enabled", () => {
  const opts = normalizeOptions({});
  assert.deepEqual(Object.keys(opts.modeConfigs), ["digest", "transcript", "handoff", "warn"]);
  assert.equal(opts.modeConfigs.digest.enabled, true);
  assert.equal(opts.modeConfigs.digest.maxRuns, 85);
  assert.equal(opts.modeConfigs.digest.keepRecentRuns, 30);
  assert.deepEqual(opts.modeConfigs.digest.providers, ["example-relay"]);
  assert.deepEqual(DEFAULTS.modeConfigs.digest.origins, ["relay.example.com"]);
  assert.equal(opts.modeConfigs.transcript.enabled, false);
});

test("new package defaults do not override saved legacy settings during migration", () => {
  const migrated = normalizeOptions({ ...DEFAULTS, foldMode: "handoff", maxRuns: 77,
    handoffKeepRuns: 9, providers: ["saved-provider"], origins: [] });
  assert.equal(migrated.modeConfigs.digest.enabled, false);
  assert.equal(migrated.modeConfigs.handoff.enabled, true);
  assert.equal(migrated.modeConfigs.handoff.maxRuns, 77);
  assert.equal(migrated.modeConfigs.handoff.handoffKeepRuns, 9);
  assert.deepEqual(migrated.modeConfigs.handoff.providers, ["saved-provider"]);
});

test("provider id matching is exact, not a substring", () => {
  const opts = normalizeOptions({ modeConfigs: { digest: { enabled: true, providers: ["example-key"], origins: [], models: [] } } }).modeConfigs.digest;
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
  const opts = normalizeOptions({ modeConfigs: { digest: { enabled: true, providers: ["not-this"], origins: ["relay.example.com"] } } }).modeConfigs.digest;
  assert.equal(providerMatches({ id: "renamed", origin: "https://relay.example.com" }, opts), true);
});

test("matchAll and the * provider switch every provider on", () => {
  const provider = { id: "anything", origin: "https://anything.example" };
  assert.equal(providerMatches(provider,
    normalizeOptions({ modeConfigs: { digest: { enabled: true, matchAll: true } } }).modeConfigs.digest), true);
  assert.equal(providerMatches(provider,
    normalizeOptions({ modeConfigs: { digest: { enabled: true, providers: ["*"], origins: [] } } }).modeConfigs.digest), true);
});

test("mode-specific thresholds are clamped independently", () => {
  const opts = normalizeOptions({ modeConfigs: {
    digest: { enabled: true, maxRuns: 5, keepRecentRuns: 999 },
    transcript: { enabled: true, maxRuns: 200, keepRecentRuns: 20 },
    handoff: { enabled: true, maxRuns: 80, handoffKeepRuns: 999 },
    warn: { enabled: true, maxRuns: 50 },
  }, maxDigestChars: 1, maxTranscriptChars: 5 });
  assert.equal(opts.modeConfigs.digest.maxRuns, 12);
  assert.ok(opts.modeConfigs.digest.keepRecentRuns <= 7);
  assert.equal(normalizeOptions({ modeConfigs: { digest: { maxRuns: 12 } } }).modeConfigs.digest.keepRecentRuns, 7);
  assert.equal(opts.modeConfigs.transcript.maxRuns, 200);
  assert.equal(opts.modeConfigs.transcript.keepRecentRuns, 20);
  assert.ok(opts.modeConfigs.handoff.handoffKeepRuns <= 75);
  assert.equal(opts.modeConfigs.warn.maxRuns, 50);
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