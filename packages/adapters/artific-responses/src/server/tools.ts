import { zodToJsonSchema } from "zod-to-json-schema";
import { PaperclipApiClient } from "@paperclipai/mcp-server/client";
import { createToolDefinitions } from "@paperclipai/mcp-server/tools";
import type { PaperclipMcpConfig } from "@paperclipai/mcp-server/config";

export interface ResponsesTool {
  type: "function";
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export type ToolHandler = (args: Record<string, unknown>) => Promise<string>;

export interface ToolCatalog {
  tools: ResponsesTool[];
  handlers: Map<string, ToolHandler>;
}

interface BuildInput {
  apiKey: string;
  apiUrl: string;
  companyId: string;
  agentId: string;
  runId: string;
}

/**
 * Build the Responses-API tool array + handler map from paperclip's MCP tool
 * registry. Each MCP tool wraps a paperclip REST endpoint; we expose them as
 * function-tools that the LLM can invoke through the Responses API. Tool
 * outputs are extracted from the MCP `{content: [{type:"text",text}]}` envelope
 * back to a plain string for `function_call_output.output`.
 */
export function buildToolCatalog(input: BuildInput): ToolCatalog {
  const mcpConfig: PaperclipMcpConfig = {
    apiUrl: input.apiUrl,
    apiKey: input.apiKey,
    companyId: input.companyId,
    agentId: input.agentId,
    runId: input.runId,
  };

  const client = new PaperclipApiClient(mcpConfig);
  const mcpTools = createToolDefinitions(client);

  const tools: ResponsesTool[] = [];
  const handlers = new Map<string, ToolHandler>();

  for (const tool of mcpTools) {
    // Anthropic (via Artific) requires JSON Schema draft 2020-12 for tool
    // input schemas. zod-to-json-schema's `openApi3` target produces OpenAPI
    // 3.0 dialect (with constructs like `nullable: true`) which Anthropic
    // rejects with `tools.N.custom.input_schema: JSON schema is invalid`.
    // `jsonSchema7` is the closest target shipped by zod-to-json-schema and
    // is accepted by Anthropic in practice.
    const jsonSchema = zodToJsonSchema(tool.schema, {
      target: "jsonSchema7",
      $refStrategy: "none",
    }) as Record<string, unknown>;

    // The Responses API expects pure JSON Schema in `parameters`. Strip the
    // top-level `$schema` field that zod-to-json-schema adds — Artific
    // forwards it to providers which may reject the unknown key.
    delete jsonSchema.$schema;

    tools.push({
      type: "function",
      name: tool.name,
      description: tool.description,
      parameters: jsonSchema,
    });

    handlers.set(tool.name, async (args) => {
      const wrapped = await tool.execute(args);
      const first = wrapped.content[0];
      return typeof first?.text === "string" ? first.text : JSON.stringify(wrapped);
    });
  }

  return { tools, handlers };
}
