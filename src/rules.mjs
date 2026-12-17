import { providerMatches } from "./options.mjs";

function modelMatches(model, rule) {
  return !rule.models.length || rule.models.includes("*") || rule.models.includes(model);
}

function effective(options, rule, index) {
  return { ...options, foldMode: rule.foldMode, matchedRule: index + 1, matchedRuleName: rule.name };
}

export function upstreamModel(body, ctx) {
  const model = typeof body.model === "string" && body.model ? body.model : ctx.model;
  return typeof model === "string" ? model : "";
}

// The onProvider body already contains the upstream model, which may itself
// contain slashes (e.g. organization/model). Never split that model blindly.
export function optionsForProvider(body, ctx, options) {
  if (!options.enabled) return null;
  if (options.rules === null) return providerMatches(ctx.provider, options) ? options : null;
  const model = upstreamModel(body, ctx);
  const providerId = ctx.provider && typeof ctx.provider.id === "string" ? ctx.provider.id : "";
  const modelId = providerId && model.toLowerCase().startsWith(providerId.toLowerCase() + "/")
    ? model.slice(providerId.length + 1) : model;
  for (let i = 0; i < options.rules.length; i++) {
    const rule = options.rules[i];
    if (rule.enabled && modelMatches(modelId, rule) && providerMatches(ctx.provider, rule)) {
      return effective(options, rule, i);
    }
  }
  return null;
}

// onRequest cannot see the final provider/origin or upstream model rewrites.
// Stop at the first possible match: an origin-only/unknown-provider rule must
// not be leapfrogged by a later warn rule. Unknown scope is fail-open.
export function optionsForRequest(body, ctx, options) {
  if (!options.enabled) return null;
  const requested = upstreamModel(body, ctx).trim();
  const slash = requested.indexOf("/");
  const id = slash > 0 ? requested.slice(0, slash).toLowerCase() : "";
  const model = id ? requested.slice(slash + 1) : requested;
  if (options.rules === null) {
    if (options.foldMode !== "warn") return null;
    return options.matchAll || options.providers.includes("*")
      || (id && options.providers.some((p) => p.toLowerCase() === id)) ? options : null;
  }
  for (let i = 0; i < options.rules.length; i++) {
    const rule = options.rules[i];
    if (!rule.enabled || !modelMatches(model, rule)) continue;
    const all = rule.matchAll || rule.providers.includes("*");
    const direct = id && rule.providers.some((p) => p.toLowerCase() === id);
    if (all || direct) return effective(options, rule, i);
    if (rule.origins.length || (!id && rule.providers.length)) return null;
  }
  return null;
}
