import { providerMatches } from "./options.mjs";

export const MODE_ORDER = ["digest", "transcript", "handoff", "warn"];

function modelMatches(model, config) {
  return !config.models.length || config.models.includes("*") || config.models.includes(model);
}

function effective(options, mode, config) {
  return {
    ...options,
    ...config,
    foldMode: mode,
    modeConfigs: options.modeConfigs,
  };
}

export function upstreamModel(body, ctx) {
  const model = typeof body.model === "string" && body.model ? body.model : ctx.model;
  return typeof model === "string" ? model : "";
}

function modelForProvider(model, providerId) {
  return providerId && model.toLowerCase().startsWith(providerId.toLowerCase() + "/")
    ? model.slice(providerId.length + 1) : model;
}

export function optionsForProvider(body, ctx, options, runs = Number.POSITIVE_INFINITY) {
  if (!options.enabled) return null;
  const model = upstreamModel(body, ctx);
  const providerId = ctx.provider && typeof ctx.provider.id === "string" ? ctx.provider.id : "";
  const modelId = modelForProvider(model, providerId);
  for (const mode of MODE_ORDER) {
    const config = options.modeConfigs[mode];
    if (config.enabled && runs >= config.maxRuns && modelMatches(modelId, config)
      && providerMatches(ctx.provider, { ...config, enabled: true })) {
      return effective(options, mode, config);
    }
  }
  return null;
}

// At onRequest, Magpie has not selected the provider. Definite provider/model
// matches can be decided from the requested provider/model prefix. If an
// earlier section may match by origin or unknown alias, fail open rather than
// letting a later warn section jump its position in MODE_ORDER.
export function optionsForRequest(body, ctx, options, runs = Number.POSITIVE_INFINITY) {
  if (!options.enabled) return null;
  const requested = upstreamModel(body, ctx).trim();
  const slash = requested.indexOf("/");
  let id = slash > 0 ? requested.slice(0, slash).toLowerCase() : "";
  let model = id ? requested.slice(slash + 1) : requested;
  if (!id && typeof ctx.model === "string") {
    const contextSlash = ctx.model.indexOf("/");
    if (contextSlash > 0) id = ctx.model.slice(0, contextSlash).toLowerCase();
  }
  for (const mode of MODE_ORDER) {
    const config = options.modeConfigs[mode];
    if (!config.enabled || runs < config.maxRuns || !modelMatches(model, config)) continue;
    if (config.matchAll || config.providers.includes("*")) return effective(options, mode, config);
    if (id && config.providers.some((p) => p.toLowerCase() === id)) return effective(options, mode, config);
    if (config.origins.length || (!id && config.providers.length)) return null;
  }
  return null;
}
