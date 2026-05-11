export type ResponsesStreamEvent = {
  type: string;
  [key: string]: unknown;
};

/**
 * Convert a fetch Response body (SSE) into an async iterator of parsed events.
 * The Responses API uses standard `event: ...` + `data: <json>` blocks separated
 * by blank lines and terminates with `data: [DONE]`.
 */
export async function* iterResponsesSse(
  body: ReadableStream<Uint8Array>,
): AsyncGenerator<ResponsesStreamEvent> {
  const decoder = new TextDecoder("utf-8");
  const reader = body.getReader();
  let buffer = "";

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      // SSE block boundary: blank line.
      let idx: number;
      while ((idx = buffer.indexOf("\n\n")) !== -1) {
        const rawBlock = buffer.slice(0, idx);
        buffer = buffer.slice(idx + 2);
        const event = parseBlock(rawBlock);
        if (event) yield event;
      }
    }
    // Flush any trailing block (rare; servers usually send the final \n\n).
    const tail = buffer.trim();
    if (tail) {
      const event = parseBlock(tail);
      if (event) yield event;
    }
  } finally {
    reader.releaseLock();
  }
}

function parseBlock(block: string): ResponsesStreamEvent | null {
  const dataLines: string[] = [];
  for (const rawLine of block.split(/\r?\n/)) {
    const line = rawLine.trimEnd();
    if (!line || line.startsWith(":")) continue;
    if (line.startsWith("data:")) {
      dataLines.push(line.slice(5).trimStart());
    }
    // We ignore `event:` / `id:` / `retry:` — the JSON payload carries `type`.
  }
  if (dataLines.length === 0) return null;
  const data = dataLines.join("\n");
  if (data === "[DONE]") return { type: "stream.done" };
  try {
    const parsed = JSON.parse(data) as ResponsesStreamEvent;
    if (parsed && typeof parsed === "object" && typeof parsed.type === "string") {
      return parsed;
    }
    return null;
  } catch {
    return null;
  }
}
