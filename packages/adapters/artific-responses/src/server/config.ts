import type { AdapterConfigSchema } from "@paperclipai/adapter-utils";
import { models } from "../index.js";

export function getConfigSchema(): AdapterConfigSchema {
  return {
    fields: [
      {
        key: "baseUrl",
        label: "Artific base URL",
        type: "text",
        default: "https://platform.dev.artific.nl/api/v1",
        required: true,
        hint: "Artific API base (no trailing slash). Override for local artific-agentic dev.",
      },
      {
        key: "orgApiKey",
        label: "Org API key",
        type: "text",
        required: true,
        hint: "Artific org API key (starts with art_). Issue one via /api/v1/admin/orgs/{id}/api_keys/.",
      },
      {
        key: "model",
        label: "Model",
        type: "select",
        required: true,
        default: "anthropic:claude-sonnet-4.6",
        options: models.map((m) => ({ value: m.id, label: m.label })),
        hint: "Artific model id (provider:model-name). The org must have provider secrets configured.",
      },
      {
        key: "instructions",
        label: "Agent instructions",
        type: "textarea",
        hint: "Optional system prompt sent as 'instructions' on every Responses request.",
      },
      {
        key: "temperature",
        label: "Temperature",
        type: "number",
        hint: "Optional. Provider-dependent.",
      },
      {
        key: "reasoningEffort",
        label: "Reasoning effort",
        type: "select",
        default: "medium",
        options: [
          { value: "none", label: "None" },
          { value: "low", label: "Low" },
          { value: "medium", label: "Medium" },
          { value: "high", label: "High" },
          { value: "xhigh", label: "Extra high" },
        ],
        hint: "Mapped to provider reasoning config when supported.",
      },
    ],
  };
}
