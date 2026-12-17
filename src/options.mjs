import { clampInt, isObject } from "./shared.mjs";

const MODES = ["digest", "transcript", "handoff", "warn"];
const FOLD_MODES = new Set(MODES);
const TRANSCRIPT_TRUNCATE = new Set(["head", "tail", "headTail"]);

function modeDefault(mode) {
  return {
    enabled: mode === "digest",
    matchAll: false,
    providers: mode === "digest" ? ["example-relay"] : [],
    origins: mode === "digest" ? ["relay.example.com"] : [],
    models: [],
    maxRuns: 85,
    ...(mode === "digest" || mode === "transcript" ? { keepRecentRuns: 30 } : {}),
    ...(mode === "handoff" ? { handoffKeepRuns: 12 } : {}),
  };
}

// Keep in sync with package.json magpie.options.
export const DEFAULTS = {
  enabled: true,
  modeConfigs: Object.fromEntries(MODES.map((mode) => [mode, modeDefault(mode)])),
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

function legacyModelSelector(value) {
  if (value === undefined) return "*";
  const models = modelList(value);
  if (!models.length || models.includes("*")) return "*";
  return models.slice().sort().join("\u0000");
}

function legacyRuleSelector(rule) {
  const providers = stringList(rule.providers, []).map((value) => value.toLowerCase()).sort().join("\u0000");
  const origins = stringList(rule.origins, []).map((value) => value.toLowerCase()).sort().join("\u0000");
  return [rule.matchAll === true ? "all" : "scoped", providers, origins, legacyModelSelector(rule.models)].join("\u0001");
}

function normalizedMode(mode, raw, fallback) {
  const src = isObject(raw) ? raw : {};
  const maxRuns = clampInt(src.maxRuns, fallback.maxRuns, 12, 999);
  const keepMax = Math.max(4, maxRuns - 5);
  const result = {
    enabled: (src.enabled === undefined ? fallback.enabled : src.enabled === true)
      && (src.models === undefined || Array.isArray(src.models)),
    matchAll: src.matchAll === true,
    providers: stringList(src.providers, fallback.providers),
    origins: stringList(src.origins, fallback.origins),
    models: modelList(src.models === undefined ? fallback.models : src.models),
    maxRuns,
  };
  if (mode === "digest" || mode === "transcript") {
    result.keepRecentRuns = clampInt(src.keepRecentRuns, Math.min(fallback.keepRecentRuns, keepMax), 4, keepMax);
  }
  if (mode === "handoff") {
    result.handoffKeepRuns = clampInt(src.handoffKeepRuns, Math.min(fallback.handoffKeepRuns, keepMax), 4, keepMax);
  }
  return result;
}

function legacyModeConfigs(src) {
  const configs = Object.fromEntries(MODES.map((mode) => [mode, modeDefault(mode)]));
  if (src.rules !== undefined && src.rules !== null && !Array.isArray(src.rules)) {
    for (const mode of MODES) configs[mode].enabled = false;
    return configs;
  }
  if (Array.isArray(src.rules)) {
    for (const mode of MODES) {
      configs[mode].enabled = false;
      configs[mode].matchAll = false;
      configs[mode].providers = [];
      configs[mode].origins = [];
      configs[mode].models = [];
    }
    const seen = new Set();
    const selectors = new Map();
    for (const rule of src.rules) {
      if (!isObject(rule) || !FOLD_MODES.has(rule.foldMode) || rule.enabled === false
        || (rule.models !== undefined && !Array.isArray(rule.models))) continue;
      const config = configs[rule.foldMode];
      const first = !seen.has(rule.foldMode);
      seen.add(rule.foldMode);
      if (first) {
        config.providers = [];
        config.origins = [];
        config.models = null;
      }
      config.enabled = true;
      config.matchAll ||= rule.matchAll === true;
      config.providers = [...new Set(config.providers.concat(stringList(rule.providers, [])))];
      config.origins = [...new Set(config.origins.concat(stringList(rule.origins, [])))];
      const selector = legacyRuleSelector(rule);
      if (!selectors.has(rule.foldMode)) selectors.set(rule.foldMode, new Set());
      selectors.get(rule.foldMode).add(selector);
      const models = modelList(rule.models);
      // Any old rule meaning “all models” means this mode remains all-model.
      if (!models.length || models.includes("*")) config.models = [];
      else if (config.models !== null && config.models.length) config.models = [...new Set(config.models.concat(models))];
      else if (config.models === null) config.models = models;
      if (Number.isFinite(Number(src.maxRuns))) config.maxRuns = Number(src.maxRuns);
      if (rule.foldMode === "handoff" && Number.isFinite(Number(src.handoffKeepRuns))) config.handoffKeepRuns = Number(src.handoffKeepRuns);
      if ((rule.foldMode === "digest" || rule.foldMode === "transcript") && Number.isFinite(Number(src.keepRecentRuns))) config.keepRecentRuns = Number(src.keepRecentRuns);
    }
    // modeConfigs is intentionally flat: it cannot preserve provider/model
    // bindings from multiple old rules. Disable an ambiguous mode rather than
    // silently turning those bindings into a Cartesian product.
    for (const mode of MODES) {
      if ((selectors.get(mode)?.size || 0) > 1) configs[mode].enabled = false;
    }
    return configs;
  }
  const mode = FOLD_MODES.has(src.foldMode) ? src.foldMode : "digest";
  for (const name of MODES) {
    configs[name].enabled = name === mode;
    if (name !== mode) {
      configs[name].matchAll = false;
      configs[name].providers = [];
      configs[name].origins = [];
      configs[name].models = [];
    }
  }
  const config = configs[mode];
  config.enabled = src.enabled !== false;
  config.matchAll = src.matchAll === true;
  config.providers = stringList(src.providers, DEFAULTS.modeConfigs.digest.providers);
  config.origins = stringList(src.origins, DEFAULTS.modeConfigs.digest.origins);
  config.maxRuns = src.maxRuns;
  if (mode === "digest" || mode === "transcript") config.keepRecentRuns = src.keepRecentRuns;
  if (mode === "handoff") config.handoffKeepRuns = src.handoffKeepRuns;
  return configs;
}

export function normalizeOptions(raw) {
  const src = isObject(raw) ? raw : {};
  const hasLegacyConfig = ["foldMode", "rules", "maxRuns", "keepRecentRuns", "handoffKeepRuns", "matchAll", "providers", "origins"]
    .some((key) => Object.prototype.hasOwnProperty.call(src, key));
  const modeSource = !hasLegacyConfig && isObject(src.modeConfigs) ? src.modeConfigs : legacyModeConfigs(src);
  const modeConfigs = Object.fromEntries(MODES.map((mode) => [
    mode, normalizedMode(mode, modeSource[mode], modeDefault(mode)),
  ]));
  const transcriptTruncate = TRANSCRIPT_TRUNCATE.has(src.transcriptTruncate)
    ? src.transcriptTruncate : DEFAULTS.transcriptTruncate;

  return {
    enabled: src.enabled !== false,
    modeConfigs,
    skipCompactionRequests: src.skipCompactionRequests !== false,
    compactionPromptPrefixes: stringList(src.compactionPromptPrefixes, DEFAULTS.compactionPromptPrefixes),
    rotateCacheKeyOnHandoff: src.rotateCacheKeyOnHandoff !== false,
    maxDigestChars: clampInt(src.maxDigestChars, DEFAULTS.maxDigestChars, 2000, 60000),
    maxTranscriptChars: src.maxTranscriptChars === 0 ? 0
      : clampInt(src.maxTranscriptChars, DEFAULTS.maxTranscriptChars, 2000, 2000000),
    maxTranscriptToolOutput: clampInt(src.maxTranscriptToolOutput, 0, 0, 2000000),
    maxTranscriptToolArgs: clampInt(src.maxTranscriptToolArgs, 0, 0, 2000000),
    transcriptTruncate,
    cacheKeyAffinity: src.cacheKeyAffinity === true,
    logCompactions: src.logCompactions !== false,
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