export const type = "artific_responses";
export const label = "Artific (Responses API)";

export const models: { id: string; label: string }[] = [
  { id: "anthropic:claude-opus-4.6", label: "Claude Opus 4.6 (via Artific)" },
  { id: "anthropic:claude-sonnet-4.6", label: "Claude Sonnet 4.6 (via Artific)" },
  { id: "anthropic:claude-haiku-4.5", label: "Claude Haiku 4.5 (via Artific)" },
  { id: "openai:gpt-5.4", label: "GPT-5.4 (via Artific)" },
  { id: "openai:gpt-5.4-mini", label: "GPT-5.4 mini (via Artific)" },
  { id: "openai:gpt-5.4-nano", label: "GPT-5.4 nano (via Artific)" },
  { id: "google:gemini-3.1-pro", label: "Gemini 3.1 Pro (via Artific)" },
  { id: "google:gemini-3-flash", label: "Gemini 3 Flash (via Artific)" },
  { id: "google:gemini-3.1-flash-lite", label: "Gemini 3.1 Flash Lite (via Artific)" },
  { id: "test:echo", label: "Test echo (Artific dev only)" },
];

export const agentConfigurationDoc = `# artific_responses agent configuration

Adapter: artific_responses

Use when:
- You want Paperclip to route an agent's LLM inference through the Artific control plane (platform.dev.artific.nl) using the OpenAI Responses API.

Don't use when:
- You need streaming Chat Completions (Artific does not expose /chat/completions).
- The agent must spawn a local CLI like 'claude' or 'codex'. Use claude-local / codex-local instead.

Core fields:
- baseUrl (string, optional): Artific API base URL. Defaults to https://platform.dev.artific.nl/api/v1.
- orgApiKey (string, required, secret): Artific org API key (art_dev_... or art_prod_...).
- model (string, required): Artific model id, e.g. anthropic:claude-sonnet-4.6.
- instructions (string, optional): Agent persona/system prompt sent as 'instructions' on each Responses request.
- temperature (number, optional)
- reasoningEffort (string, optional): one of none, low, medium, high, xhigh.
`;
