import type { AdapterConfigFieldsProps } from "../types";
import {
  Field,
  DraftInput,
  DraftTextarea,
} from "../../components/agent-config-primitives";

/**
 * Hardcoded adapter-config form for `artific_responses`.
 *
 * We bypass the generic SchemaConfigFields fetch of /api/adapters/.../config-schema
 * because that endpoint requires assertBoardOrgAccess and 403s for some sessions
 * (e.g., freshly bootstrapped CEO accounts) — see paperclip server/src/routes/authz.ts.
 * Keeping the fields inline here is also faster since no extra round-trip is needed.
 */

const inputClass =
  "w-full rounded-md border border-border px-2.5 py-1.5 bg-transparent outline-none text-sm font-mono placeholder:text-muted-foreground/40";

const MODELS: Array<{ value: string; label: string }> = [
  { value: "anthropic:claude-opus-4.7", label: "Claude Opus 4.7" },
  { value: "anthropic:claude-opus-4.6", label: "Claude Opus 4.6" },
  { value: "anthropic:claude-sonnet-4.6", label: "Claude Sonnet 4.6" },
  { value: "anthropic:claude-haiku-4.5", label: "Claude Haiku 4.5" },
  { value: "openai:gpt-5.4", label: "GPT-5.4" },
  { value: "openai:gpt-5.4-mini", label: "GPT-5.4 mini" },
  { value: "openai:gpt-5.4-nano", label: "GPT-5.4 nano" },
  { value: "google:gemini-3.1-pro", label: "Gemini 3.1 Pro" },
  { value: "google:gemini-3-flash", label: "Gemini 3 Flash" },
  { value: "google:gemini-3.1-flash-lite", label: "Gemini 3.1 Flash Lite" },
  { value: "test:echo", label: "Test echo (no provider call)" },
];

const REASONING_EFFORTS = ["none", "low", "medium", "high", "xhigh"] as const;
const DEFAULT_BASE_URL = "https://platform.dev.artific.nl/api/v1";
const DEFAULT_MODEL = "anthropic:claude-sonnet-4.6";

export function ArtificResponsesConfigFields({
  isCreate,
  values,
  set,
  config,
  eff,
  mark,
}: AdapterConfigFieldsProps) {
  function read(key: string, fallback = ""): string {
    if (isCreate) {
      const v = values?.adapterSchemaValues?.[key];
      return typeof v === "string" ? v : fallback;
    }
    const stored = config[key];
    return eff("adapterConfig", key, (stored as string) ?? fallback);
  }

  function write(key: string, value: string): void {
    if (isCreate) {
      set?.({
        adapterSchemaValues: {
          ...(values?.adapterSchemaValues ?? {}),
          [key]: value,
        },
      });
    } else {
      mark("adapterConfig", key, value);
    }
  }

  return (
    <>
      <Field
        label="Artific base URL"
        hint="Artific API base (no trailing slash). Override for local artific-agentic dev."
      >
        <DraftInput
          value={read("baseUrl", DEFAULT_BASE_URL)}
          onCommit={(v) => write("baseUrl", v)}
          immediate
          className={inputClass}
          placeholder={DEFAULT_BASE_URL}
        />
      </Field>

      <Field
        label="Org API key"
        hint="Artific org API key (starts with art_). Issue one via POST /api/v1/admin/orgs/{id}/api_keys/."
      >
        <DraftInput
          value={read("orgApiKey")}
          onCommit={(v) => write("orgApiKey", v.trim())}
          immediate
          className={inputClass}
          placeholder="art_dev_…"
          autoComplete="off"
          spellCheck={false}
        />
      </Field>

      <Field
        label="Model"
        hint="Artific model id (provider:model-name). The org must have provider secrets configured."
      >
        <select
          value={read("model", DEFAULT_MODEL)}
          onChange={(e) => write("model", e.target.value)}
          className={inputClass}
        >
          {MODELS.map((m) => (
            <option key={m.value} value={m.value}>
              {m.label}
            </option>
          ))}
        </select>
      </Field>

      <Field
        label="Agent instructions"
        hint="Optional system prompt sent as 'instructions' on every Responses request."
      >
        <DraftTextarea
          value={read("instructions")}
          onCommit={(v) => write("instructions", v)}
          immediate
          minRows={3}
          placeholder="e.g. You are a researcher. Produce concise, factual bullet points."
        />
      </Field>

      <Field label="Temperature" hint="Optional. Provider-dependent.">
        <DraftInput
          type="number"
          value={read("temperature")}
          onCommit={(v) => write("temperature", v)}
          immediate
          className={inputClass}
          placeholder="0.7"
          step="0.1"
        />
      </Field>

      <Field
        label="Reasoning effort"
        hint="Mapped to provider reasoning config when supported."
      >
        <select
          value={read("reasoningEffort", "medium")}
          onChange={(e) => write("reasoningEffort", e.target.value)}
          className={inputClass}
        >
          {REASONING_EFFORTS.map((opt) => (
            <option key={opt} value={opt}>
              {opt}
            </option>
          ))}
        </select>
      </Field>
    </>
  );
}
