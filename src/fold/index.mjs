import { buildEvents } from "../events.mjs";
import { buildDigest, DIGEST_PROFILE, HANDOFF_PROFILE } from "./digest.mjs";
import { buildTranscript } from "./transcript.mjs";

export function buildFoldedText(protocol, items, meta, options) {
  const events = buildEvents(protocol, items);
  if (options.foldMode === "handoff") {
    return buildDigest(events, meta, options, HANDOFF_PROFILE);
  }
  if (options.foldMode === "transcript") {
    return buildTranscript(events, meta, options);
  }
  return buildDigest(events, meta, options, DIGEST_PROFILE);
}