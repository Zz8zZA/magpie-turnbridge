import { clampInt, isObject } from "./shared.mjs";

// Keep in sync with package.json magpie.options.
export const DEFAULTS = {
  enabled: true,
  foldMode: "digest",
  rules: null,
  maxRuns: 85,
  keepRecentRuns: 30,
  handoffKeepRuns: 12,
  matchAll: false,
  providers: ["example-relay"],
  origins: ["relay.example.com"],
  skipCompactionRequests: true,
  compactionPromptPrefixes: [
    "You are performing a CONTEXT CHECKPOINT COMPACTION.",
    "You are doing a CONTEXT CHECKPOINT COMPACTION.",
    "Your task is to create a detailed summary of the conversation so far",
    "Please provide a detailed summary of the conversation",
  ],
  rotateCacheKeyOnHandoff: true,
  maxDigestChars: 18000,
  maxTranscriptChars: 0,
  maxTranscriptToolOutput: 0,
  maxTranscriptToolArgs: 0,
  transcriptTruncate: "headTail",
  cacheKeyAffinity: false,
  logCompactions: true,
  recordRetentionDays: 30,
};

const FOLD_MODES = new Set(["digest", "transcript", "handoff", "warn"]);
const TRANSCRIPT_TRUNCATE = new Set(["head", "tail", "headTail"]);

function stringList(value, fallback) {
  if (!Array.isArray(value)) return fallback.slice();
  const list = [];
  const seen = new Set();
  for (const entry of value) {
    if (typeof entry !== "string") continue;
    const trimmed = entry.trim();
    if (!trimmed || seen.has(trimmed.toLowerCase())) continue;
    seen.add(trimmed.toLowerCase());
    list.push(trimmed);
  }
  return list;
}

function modelList(value) {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.filter((v) => typeof v === "string").map((v) => v.trim()).filter(Boolean))];
}

function normalizeRules(value) {
  if (value == null) return null;
  // A malformed explicit rules value must not reactivate the legacy scope.
  if (!Array.isArray(value)) return [];
  return value.filter(isObject).map((rule) => ({
    name: typeof rule.name === "string" ? rule.name.trim() : "",
    enabled: rule.enabled !== false && FOLD_MODES.has(rule.foldMode)
      && (rule.models === undefined || Array.isArray(rule.models)),
    foldMode: FOLD_MODES.has(rule.foldMode) ? rule.foldMode : DEFAULTS.foldMode,
    matchAll: rule.matchAll === true,
    providers: stringList(rule.providers, []),
    origins: stringList(rule.origins, []),
    models: modelList(rule.models),
  }));
}

export function normalizeOptions(raw) {
  const src = isObject(raw) ? raw : {};
  const foldMode = FOLD_MODES.has(src.foldMode) ? src.foldMode : DEFAULTS.foldMode;
  const maxRuns = clampInt(src.maxRuns, DEFAULTS.maxRuns, 12, 999);
  const keepRecentRuns = clampInt(src.keepRecentRuns, DEFAULTS.keepRecentRuns, 4, Math.max(4, maxRuns - 5));
  const handoffKeepRuns = clampInt(src.handoffKeepRuns, DEFAULTS.handoffKeepRuns, 4, Math.max(4, maxRuns - 5));
  const transcriptTruncate = TRANSCRIPT_TRUNCATE.has(src.transcriptTruncate)
    ? src.transcriptTruncate : DEFAULTS.transcriptTruncate;

  return {
    enabled: src.enabled !== false,
    foldMode,
    rules: normalizeRules(src.rules),
    maxRuns,
    keepRecentRuns,
    handoffKeepRuns,
    matchAll: src.matchAll === true,
    providers: stringList(src.providers, DEFAULTS.providers),
    origins: stringList(src.origins, DEFAULTS.origins),
    skipCompactionRequests: src.skipCompactionRequests !== false,
    compactionPromptPrefixes: stringList(src.compactionPromptPrefixes, DEFAULTS.compactionPromptPrefixes),
    rotateCacheKeyOnHandoff: src.rotateCacheKeyOnHandoff !== false,
    maxDigestChars: clampInt(src.maxDigestChars, DEFAULTS.maxDigestChars, 2000, 60000),
    maxTranscriptChars: src.maxTranscriptChars === 0 ? 0
      : clampInt(src.maxTranscriptChars, DEFAULTS.maxTranscriptChars, 2000, 2000000),
    // Per-item caps for transcript mode. 0 = keep the item verbatim.
    maxTranscriptToolOutput: clampInt(src.maxTranscriptToolOutput, 0, 0, 2000000),
    maxTranscriptToolArgs: clampInt(src.maxTranscriptToolArgs, 0, 0, 2000000),
    transcriptTruncate,
    cacheKeyAffinity: src.cacheKeyAffinity === true,
    logCompactions: src.logCompactions !== false,
    // 0 = keep records forever. The local service removes older marked log
    // lines on start/hourly and on demand from the records page.
    recordRetentionDays: clampInt(src.recordRetentionDays, DEFAULTS.recordRetentionDays, 0, 3650),
  };
}

export function strideOf(options) {
  return Math.max(5, options.maxRuns - options.keepRecentRuns);
}

function parseOrigin(value) {
  let text = String(value || "").trim().toLowerCase();
  if (!text) return null;
  let scheme = "";
  const schemeMatch = text.match(/^([a-z][a-z0-9+.-]*):\/\//);
  if (schemeMatch) {
    scheme = schemeMatch[1];
    text = text.slice(schemeMatch[0].length);
  }
  const at = text.indexOf("@");
  if (at >= 0) text = text.slice(at + 1);
  const cut = text.search(/[/?#]/);
  if (cut >= 0) text = text.slice(0, cut);

  let host = text;
  let port = "";
  if (text.startsWith("[")) {
    const end = text.indexOf("]");
    if (end > 0) {
      host = text.slice(0, end + 1);
      if (text[end + 1] === ":") port = text.slice(end + 2);
    }
  } else {
    const first = text.indexOf(":");
    const last = text.lastIndexOf(":");
    if (first > 0 && first === last) {
      host = text.slice(0, first);
      port = text.slice(first + 1);
    }
  }
  host = host.replace(/\.+$/, "");
  if (!host) return null;
  return { scheme, host, port, origin: (scheme ? scheme + "://" : "") + host + (port ? ":" + port : "") };
}

function wildcardHostMatches(host, pattern) {
  const suffix = pattern.slice(1); // ".example.com"
  if (!suffix.startsWith(".")) return false;
  return host.length > suffix.length && host.endsWith(suffix);
}

export function originMatches(providerOrigin, entries) {
  const provider = parseOrigin(providerOrigin);
  if (!provider || !Array.isArray(entries)) return false;
  for (const raw of entries) {
    if (typeof raw !== "string") continue;
    const entry = raw.trim().toLowerCase().replace(/\/+$/, "");
    if (!entry) continue;

    if (entry.startsWith("*.")) {
      if (wildcardHostMatches(provider.host, entry)) return true;
      continue;
    }

    const parsed = parseOrigin(entry);
    if (!parsed) continue;
    if (parsed.host !== provider.host) continue;
    if (parsed.port && parsed.port !== provider.port) continue;
    if (parsed.scheme && parsed.scheme !== provider.scheme) continue;
    return true;
  }
  return false;
}

export function providerMatches(provider, options) {
  if (!options.enabled) return false;
  if (options.matchAll || options.providers.some((entry) => entry === "*")) return true;
  if (!isObject(provider)) return false;
  const id = String(provider.id || "").toLowerCase();
  if (id) {
    for (const entry of options.providers) {
      if (entry.toLowerCase() === id) return true;
    }
  }
  if (typeof provider.origin === "string" && provider.origin) {
    return originMatches(provider.origin, options.origins);
  }
  return false;
}

export { parseOrigin };