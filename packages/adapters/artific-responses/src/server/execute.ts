import type {
  AdapterExecutionContext,
  AdapterExecutionResult,
} from "@paperclipai/adapter-utils";
import { renderPaperclipWakePrompt } from "@paperclipai/adapter-utils/server-utils";
import { getAccessToken } from "./auth.js";
import { iterResponsesSse } from "./stream.js";
import { buildToolCatalog, type ResponsesTool, type ToolHandler } from "./tools.js";

const DEFAULT_BASE_URL = "https://platform.dev.artific.nl/api/v1";
const DEFAULT_MODEL = "anthropic:claude-sonnet-4.6";
const DEFAULT_PAPERCLIP_API_URL = "http://localhost:3100/api";
const MAX_TURNS = 20;

function nonEmptyString(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

// Artific occasionally serialises call_id / item.id as a number (e.g. `call_id: 1`).
// Treat any non-empty primitive as a valid identifier and stringify it.
function normalizeId(value: unknown): string | null {
  if (typeof value === "string" && value.trim().length > 0) return value.trim();
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return null;
}

function nonEmptyNumber(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim().length > 0) {
    const parsed = Number.parseFloat(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

function buildInput(ctx: AdapterExecutionContext): string {
  const wake = renderPaperclipWakePrompt(ctx.context.paperclipWake);
  if (wake.trim().length > 0) return wake;
  return JSON.stringify(ctx.context ?? {}, null, 2);
}

function buildPreviousResponseId(ctx: AdapterExecutionContext): string | null {
  const params = ctx.runtime.sessionParams;
  if (!params) return null;
  return nonEmptyString(params.lastResponseId);
}

function buildConversationId(ctx: AdapterExecutionContext): string | null {
  const params = ctx.runtime.sessionParams;
  if (!params) return null;
  return nonEmptyString(params.conversationId);
}

type FunctionCallOutput = {
  type: "function_call_output";
  call_id: string;
  output: string;
};

type PendingFunctionCall = {
  callId: string;
  name: string | null;
  argsBuffer: string;
  // True if we've seen either a non-empty `item.arguments` on output_item.added
  // or a `function_call_arguments.done` event. Once complete, ignore stray
  // delta events for the same call.
  hasCompleteArgs: boolean;
};

type ToolChoice =
  | "auto"
  | "none"
  | { type: "auto"; disable_parallel_tool_use?: boolean }
  | { type: "function"; function: { name: string } };

type ResponsesRequest = {
  model: string;
  input: string | FunctionCallOutput[];
  instructions?: string;
  temperature?: number;
  reasoning?: { effort: string };
  previous_response_id?: string;
  conversation_id?: string;
  tools: ResponsesTool[];
  tool_choice: ToolChoice;
  stream: true;
  store: true;
  metadata?: Record<string, string>;
};

// Anthropic-via-Artific cannot resume multiple LangGraph interrupts in a single
// /responses call (Artific routes parallel tool_uses through LangGraph as
// separate interrupts, and the resume Command uses `call_id` as the dict key
// while LangGraph expects interrupt IDs). To sidestep, we disable parallel
// tool use at the provider level AND tell the model so in the system prompt.
const NO_PARALLEL_INSTRUCTION =
  "IMPORTANT — TOOL USAGE: Call tools ONE AT A TIME. Wait for each tool's result before calling the next. Do not emit multiple tool calls in a single response. This is a hard constraint of the runtime.";

export async function execute(ctx: AdapterExecutionContext): Promise<AdapterExecutionResult> {
  const config = ctx.config ?? {};
  // baseUrl + orgApiKey fall back to container env vars so the paperclip
  // onboarding wizard (which doesn't render adapter-specific fields) can hire
  // an artific_responses agent without manual UI input.
  const baseUrl = (
    nonEmptyString(config.baseUrl) ??
    nonEmptyString(process.env.ARTIFIC_BASE_URL) ??
    DEFAULT_BASE_URL
  ).replace(/\/+$/, "");
  const orgApiKey =
    nonEmptyString(config.orgApiKey) ?? nonEmptyString(process.env.ARTIFIC_ORG_API_KEY);
  const model = nonEmptyString(config.model) ?? DEFAULT_MODEL;
  const instructions = nonEmptyString(config.instructions);
  const temperature = nonEmptyNumber(config.temperature);
  const reasoningEffort = nonEmptyString(config.reasoningEffort);

  if (!orgApiKey) {
    return {
      exitCode: 1,
      signal: null,
      timedOut: false,
      errorMessage: "artific_responses: missing orgApiKey in adapter config",
      errorCode: "config_missing_org_api_key",
    };
  }
  if (!ctx.authToken) {
    return {
      exitCode: 1,
      signal: null,
      timedOut: false,
      errorMessage:
        "artific_responses: missing ctx.authToken — adapter must run with supportsLocalAgentJwt=true so tool calls can authenticate against paperclip's API",
      errorCode: "missing_agent_jwt",
    };
  }

  const userId = `paperclip-${ctx.agent.id}`.slice(0, 64);

  let accessToken: string;
  try {
    accessToken = await getAccessToken({ baseUrl, orgApiKey, userId });
  } catch (err) {
    return {
      exitCode: 1,
      signal: null,
      timedOut: false,
      errorMessage: err instanceof Error ? err.message : String(err),
      errorCode: "auth_failed",
      errorFamily: "transient_upstream",
    };
  }
  await ctx.onLog(
    "stderr",
    `[artific] auth ok (artific-jwt=${accessToken.length}chars, paperclip-authToken=${ctx.authToken ? ctx.authToken.length + "chars/" + ctx.authToken.slice(0, 16) + "…" : "<missing>"}) base=${baseUrl}\n`,
  );

  // Paperclip exposes `PAPERCLIP_API_URL` as the server root (e.g.
  // "http://localhost:3100"), not the /api root. The paperclip MCP client we
  // hand to the model calls paths like "/agents/me" against `apiUrl`, so we
  // MUST ensure the URL ends with "/api" — otherwise every MCP request hits
  // the SPA catch-all and returns the index.html shell instead of JSON.
  const rawApiUrl = nonEmptyString(process.env.PAPERCLIP_API_URL) ?? DEFAULT_PAPERCLIP_API_URL;
  const trimmed = rawApiUrl.replace(/\/+$/, "");
  const paperclipApiUrl = trimmed.endsWith("/api") ? trimmed : `${trimmed}/api`;
  await ctx.onLog(
    "stderr",
    `[artific] paperclipApiUrl=${paperclipApiUrl} (env=${process.env.PAPERCLIP_API_URL ?? "<unset>"})\n`,
  );
  const { tools, handlers } = buildToolCatalog({
    apiKey: ctx.authToken,
    apiUrl: paperclipApiUrl,
    companyId: ctx.agent.companyId,
    agentId: ctx.agent.id,
    runId: ctx.runId,
  });
  await ctx.onLog(
    "stderr",
    `[artific] built ${tools.length} tool(s): ${tools
      .map((t) => t.name)
      .slice(0, 16)
      .join(", ")}${tools.length > 16 ? ", …" : ""}\n`,
  );

  let currentInput: string | FunctionCallOutput[] = buildInput(ctx);
  let prevResponseId: string | null = buildPreviousResponseId(ctx);
  const initialConversationId = prevResponseId ? null : buildConversationId(ctx);

  let inputTokens = 0;
  let outputTokens = 0;
  let cachedInputTokens: number | undefined;
  let responseId: string | null = null;
  let returnedConversationId: string | null = null;
  let finalText = "";

  await ctx.onMeta?.({
    adapterType: "artific_responses",
    command: `POST ${baseUrl}/responses`,
    promptMetrics: { inputChars: typeof currentInput === "string" ? currentInput.length : 0 },
    context: { model, hasInstructions: Boolean(instructions), toolCount: tools.length },
  });

  for (let turn = 0; turn < MAX_TURNS; turn++) {
    const request: ResponsesRequest = {
      model,
      input: currentInput,
      stream: true,
      store: true,
      tools,
      tool_choice: { type: "auto", disable_parallel_tool_use: true },
      metadata: {
        paperclip_run_id: ctx.runId,
        paperclip_agent_id: ctx.agent.id,
        paperclip_company_id: ctx.agent.companyId,
        turn: String(turn),
      },
    };
    if (turn === 0) {
      // Always prepend the no-parallel directive; concatenate any user-provided
      // instructions so we don't drop adapter-level configuration.
      request.instructions = instructions
        ? `${NO_PARALLEL_INSTRUCTION}\n\n${instructions}`
        : NO_PARALLEL_INSTRUCTION;
    }
    if (turn === 0 && temperature !== null) request.temperature = temperature;
    if (turn === 0 && reasoningEffort) request.reasoning = { effort: reasoningEffort };
    if (prevResponseId) {
      request.previous_response_id = prevResponseId;
    } else if (turn === 0 && initialConversationId) {
      request.conversation_id = initialConversationId;
    }

    const bodyText = JSON.stringify(request);
    await ctx.onLog(
      "stderr",
      `[artific] turn ${turn} POST ${baseUrl}/responses (body=${bodyText.length}B, input=${
        typeof currentInput === "string"
          ? currentInput.length + " chars"
          : currentInput.length + " tool_outputs"
      }, prev=${prevResponseId ?? "null"})\n`,
    );

    const res = await fetch(`${baseUrl}/responses`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${accessToken}`,
        "content-type": "application/json",
        accept: "text/event-stream",
      },
      body: bodyText,
    });

    await ctx.onLog("stderr", `[artific] turn ${turn} status=${res.status} ${res.statusText}\n`);

    if (!res.ok || !res.body) {
      const text = await res.text().catch(() => "");
      await ctx.onLog("stderr", `[artific] turn ${turn} body=${text.slice(0, 500)}\n`);
      return {
        exitCode: 1,
        signal: null,
        timedOut: false,
        errorMessage: `Artific /responses failed: ${res.status} ${res.statusText} ${text.slice(0, 500)}`,
        errorCode: res.status === 401 ? "auth_failed" : "http_error",
        errorFamily: res.status >= 500 ? "transient_upstream" : null,
      };
    }

    // Artific emits three `output_item.added` events per logical function_call:
    //   1. `in_progress`  — real string `call_id` (e.g. "toolu_X"), name set, args=""
    //   2. `completed`    — same real `call_id`, name set, args=""
    //   3. `completed`    — `call_id` is an INTEGER ordinal (1-based into the
    //      list of real calls so far in this response), `name: null`, and the
    //      FULL arguments string is finally present
    // The `function_call_arguments.delta` events use a third, orphan item_id
    // that never appears in output_item.added — their content is duplicated
    // by the eventual ordinal entry's `arguments`, so we can safely ignore
    // them when the ordinal entry arrives.
    //
    // We track each logical call by its real string call_id, and rely on
    // `realCallIdOrder` to map the integer ordinal back to the right entry.
    const pendingByRealCallId = new Map<string, PendingFunctionCall>();
    const realCallIdOrder: string[] = [];
    const itemIdToRealCallId = new Map<string, string>();
    const eventCounts = new Map<string, number>();

    const attachArgsByOrdinal = (ordinal1Based: number, args: string): boolean => {
      const idx = ordinal1Based - 1;
      if (idx < 0 || idx >= realCallIdOrder.length) return false;
      const realCallId = realCallIdOrder[idx];
      const entry = pendingByRealCallId.get(realCallId);
      if (!entry) return false;
      if (args && !entry.hasCompleteArgs) {
        entry.argsBuffer = args;
        entry.hasCompleteArgs = true;
      }
      return true;
    };

    try {
      for await (const event of iterResponsesSse(res.body)) {
        eventCounts.set(event.type, (eventCounts.get(event.type) ?? 0) + 1);
        if (
          event.type === "response.output_item.added" ||
          event.type === "response.function_call_arguments.delta" ||
          event.type === "response.function_call_arguments.done" ||
          event.type === "response.output_item.done"
        ) {
          // Debug: dump every function-call-related event with all its keys so
          // we can see Artific's actual wire shape in the heartbeat-run ndjson.
          await ctx.onLog("stderr", `[artific] raw ${event.type}: ${JSON.stringify(event).slice(0, 400)}\n`);
        }
        switch (event.type) {
          case "response.output_item.added": {
            const item = (event as { item?: Record<string, unknown> }).item ?? {};
            if (item.type !== "function_call") break;
            const itemId = normalizeId(item.id);
            const rawCallId = item.call_id;
            const name = nonEmptyString(item.name);
            const inlineArgs = typeof item.arguments === "string" ? item.arguments : "";

            // Variant A: numeric call_id + name=null → "ordinal supplement"
            // for an earlier-registered real call.
            if (typeof rawCallId === "number" && !name) {
              attachArgsByOrdinal(rawCallId, inlineArgs);
              if (itemId) {
                const realCallId = realCallIdOrder[rawCallId - 1];
                if (realCallId) itemIdToRealCallId.set(itemId, realCallId);
              }
              break;
            }

            // Variant B: string call_id with name → real function_call header.
            const realCallId =
              typeof rawCallId === "string" && rawCallId.trim().length > 0
                ? rawCallId.trim()
                : null;
            if (!realCallId || !name) break;

            if (itemId) itemIdToRealCallId.set(itemId, realCallId);
            const existing = pendingByRealCallId.get(realCallId);
            if (existing) {
              if (!existing.name && name) existing.name = name;
              if (inlineArgs && !existing.hasCompleteArgs) {
                existing.argsBuffer = inlineArgs;
                existing.hasCompleteArgs = true;
              }
            } else {
              pendingByRealCallId.set(realCallId, {
                callId: realCallId,
                name,
                argsBuffer: inlineArgs,
                hasCompleteArgs: inlineArgs.length > 0,
              });
              realCallIdOrder.push(realCallId);
            }
            break;
          }
          case "response.function_call_arguments.delta": {
            // Artific routes argument deltas to a separate orphan item_id that
            // is never declared in any output_item.added — so most of the time
            // these can be dropped because the full args arrive via the
            // ordinal-supplement entry below. We still attempt to attach when
            // the item_id happens to map to a real call (covers the well-formed
            // single-call case).
            const itemId = normalizeId(event.item_id);
            const rawDelta = event.delta;
            const delta = typeof rawDelta === "string" ? rawDelta : "";
            if (!itemId || !delta) break;
            const realCallId = itemIdToRealCallId.get(itemId);
            if (!realCallId) break;
            const entry = pendingByRealCallId.get(realCallId);
            if (entry && !entry.hasCompleteArgs) entry.argsBuffer += delta;
            break;
          }
          case "response.function_call_arguments.done": {
            const itemId = normalizeId(event.item_id);
            const args = typeof event.arguments === "string" ? event.arguments : "";
            if (!itemId || !args) break;
            const realCallId = itemIdToRealCallId.get(itemId);
            if (!realCallId) break;
            const entry = pendingByRealCallId.get(realCallId);
            if (entry && !entry.hasCompleteArgs) {
              entry.argsBuffer = args;
              entry.hasCompleteArgs = true;
            }
            break;
          }
          case "response.output_text.delta": {
            const rawDelta = event.delta;
            const delta = typeof rawDelta === "string" ? rawDelta : "";
            if (delta) {
              finalText += delta;
              await ctx.onLog("stdout", delta);
            }
            break;
          }
          case "response.completed": {
            const response = (event as { response?: Record<string, unknown> }).response ?? {};
            responseId = nonEmptyString(response.id) ?? responseId;
            returnedConversationId =
              nonEmptyString(response.conversation_id) ?? returnedConversationId;
            const outputText = nonEmptyString((response as { output_text?: unknown }).output_text);
            if (outputText && !finalText) finalText = outputText;
            const usage = (response as { usage?: Record<string, unknown> }).usage;
            if (usage) {
              inputTokens += Number(usage.input_tokens) || 0;
              outputTokens += Number(usage.output_tokens) || 0;
              const cached = Number(
                (usage as { cached_input_tokens?: unknown }).cached_input_tokens ?? NaN,
              );
              if (Number.isFinite(cached)) cachedInputTokens = (cachedInputTokens ?? 0) + cached;
            }
            break;
          }
          case "error":
          case "response.failed":
          case "response.error": {
            // Artific emits a bare `{"type":"error", ...}` event (no `response.` prefix)
            // when the request was accepted but the underlying provider call failed
            // mid-stream. The payload can carry either `error.message`, `message`, or
            // `error.code`; capture the full event for diagnostics.
            const evt = event as {
              error?: { message?: unknown; code?: unknown };
              message?: unknown;
              code?: unknown;
            };
            const errMsg =
              nonEmptyString(evt.error?.message) ??
              nonEmptyString(evt.message) ??
              nonEmptyString(evt.error?.code) ??
              nonEmptyString(evt.code) ??
              "Artific responses error";
            await ctx.onLog(
              "stderr",
              `[artific] turn ${turn} error event: ${errMsg} | payload=${JSON.stringify(event).slice(0, 800)}\n`,
            );
            return {
              exitCode: 1,
              signal: null,
              timedOut: false,
              errorMessage: errMsg,
              errorCode: "responses_error",
            };
          }
          default:
            break;
        }
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      await ctx.onLog("stderr", `[artific] turn ${turn} SSE iter threw: ${msg}\n`);
      return {
        exitCode: 1,
        signal: null,
        timedOut: false,
        errorMessage: `Artific SSE iteration failed: ${msg}`,
        errorCode: "sse_iter_failed",
      };
    }

    const eventSummary = Array.from(eventCounts.entries())
      .map(([t, c]) => `${t}=${c}`)
      .join(" ");
    await ctx.onLog(
      "stderr",
      `[artific] turn ${turn} done — {${eventSummary}} pendingCalls=${pendingByRealCallId.size} textLen=${finalText.length} responseId=${responseId ?? "null"} in=${inputTokens} out=${outputTokens}\n`,
    );

    const executable = Array.from(pendingByRealCallId.values()).filter((entry) => entry.name);
    if (executable.length === 0) {
      // No actionable tool calls — model produced final text or stopped on its own.
      break;
    }

    // Execute pending tool calls and build the resume input.
    const outputs: FunctionCallOutput[] = [];
    for (const entry of executable) {
      const name = entry.name as string;
      const handler: ToolHandler | undefined = handlers.get(name);
      let outputText: string;
      try {
        if (!handler) throw new Error(`unknown tool ${name}`);
        const args = entry.argsBuffer
          ? (JSON.parse(entry.argsBuffer) as Record<string, unknown>)
          : {};
        await ctx.onLog(
          "stderr",
          `[artific] tool ${name} call_id=${entry.callId} args=${entry.argsBuffer.slice(0, 200)}\n`,
        );
        outputText = await handler(args);
        await ctx.onLog(
          "stderr",
          `[artific] tool ${name} returned ${outputText.length}B: ${outputText.slice(0, 200).replace(/\n/g, "\\n")}\n`,
        );
        await ctx.onLog("stdout", `\n[tool ${name}] ok\n`);
      } catch (err) {
        outputText = JSON.stringify({
          error: err instanceof Error ? err.message : String(err),
        });
        await ctx.onLog(
          "stderr",
          `[artific] tool ${name} threw: ${err instanceof Error ? err.message : String(err)}\n`,
        );
        await ctx.onLog("stdout", `\n[tool ${name}] error: ${outputText}\n`);
      }
      outputs.push({ type: "function_call_output", call_id: entry.callId, output: outputText });
    }

    currentInput = outputs;
    prevResponseId = responseId;

    if (turn === MAX_TURNS - 1) {
      return {
        exitCode: 1,
        signal: null,
        timedOut: false,
        errorMessage: `artific_responses: tool loop exceeded ${MAX_TURNS} turns without completion`,
        errorCode: "tool_loop_exhausted",
      };
    }
  }

  const sessionParams: Record<string, unknown> = {};
  if (returnedConversationId) sessionParams.conversationId = returnedConversationId;
  if (responseId) sessionParams.lastResponseId = responseId;

  const [provider] = model.split(":");

  return {
    exitCode: 0,
    signal: null,
    timedOut: false,
    usage: {
      inputTokens,
      outputTokens,
      ...(cachedInputTokens !== undefined ? { cachedInputTokens } : {}),
    },
    sessionId: returnedConversationId ?? responseId ?? null,
    sessionParams: Object.keys(sessionParams).length > 0 ? sessionParams : null,
    sessionDisplayId: responseId,
    provider: provider ?? null,
    biller: "artific",
    model,
    billingType: "metered_api",
    summary: finalText.length > 0 ? finalText.slice(0, 280) : null,
    resultJson: { response_id: responseId, conversation_id: returnedConversationId },
  };
}
