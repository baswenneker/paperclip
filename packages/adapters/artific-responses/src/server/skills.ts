import type { AdapterSkillContext, AdapterSkillSnapshot } from "@paperclipai/adapter-utils";
import { readPaperclipSkillSyncPreference } from "@paperclipai/adapter-utils/server-utils";

function buildSnapshot(config: Record<string, unknown>): AdapterSkillSnapshot {
  const { desiredSkills } = readPaperclipSkillSyncPreference(config);
  return {
    adapterType: "artific_responses",
    supported: true,
    mode: "ephemeral",
    desiredSkills,
    entries: [],
    warnings: [],
  };
}

export async function listArtificSkills(ctx: AdapterSkillContext): Promise<AdapterSkillSnapshot> {
  return buildSnapshot(ctx.config);
}

export async function syncArtificSkills(
  ctx: AdapterSkillContext,
  _desiredSkills: string[],
): Promise<AdapterSkillSnapshot> {
  return buildSnapshot(ctx.config);
}
