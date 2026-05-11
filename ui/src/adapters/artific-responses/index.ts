import type { TranscriptEntry } from "@paperclipai/adapter-utils";
import type { UIAdapterModule } from "../types";
import { ArtificResponsesConfigFields } from "./config-fields";

/**
 * The artific_responses adapter streams text deltas to stdout via onLog().
 * We surface each chunk as a delta-flagged assistant transcript entry so the
 * paperclip UI shows the streaming response live.
 */
function parseArtificResponsesStdoutLine(line: string, ts: string): TranscriptEntry[] {
  if (!line) return [];
  return [{ kind: "assistant", ts, text: line, delta: true }];
}

export const artificResponsesUIAdapter: UIAdapterModule = {
  type: "artific_responses",
  label: "Artific (Responses API)",
  parseStdoutLine: parseArtificResponsesStdoutLine,
  ConfigFields: ArtificResponsesConfigFields,
  buildAdapterConfig: (values) => ({ ...(values.adapterSchemaValues ?? {}) }),
};
