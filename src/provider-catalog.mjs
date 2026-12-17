// Only locally configured model IDs are exposed, never credentials or model
// metadata. This is a suggestion list, not a network model discovery request.
export function configuredModels(provider) {
  const raw = provider && provider.models;
  const entries = Array.isArray(raw) ? raw : [];
  return [...new Set(entries.map((entry) => typeof entry === "string" ? entry
    : entry && typeof entry.id === "string" ? entry.id : "")
    .map((id) => id.trim()).filter(Boolean))].sort();
}
