import type { GeminiFunctionCallResponse } from "./gemini";

export const DEFAULT_TUTOR_MODEL = "gpt-6.2-sol";

interface TutorRequest {
  system?: string;
  contents: Array<{ role: string; parts: Array<{ text: string }> }>;
  tools?: Array<{ functionDeclarations: Array<Record<string, unknown>> }>;
  requireTool?: boolean;
  json?: boolean;
  maxTokens?: number;
}

function schemaForOpenAI(schema: unknown): unknown {
  if (Array.isArray(schema)) return schema.map(schemaForOpenAI);
  if (!schema || typeof schema !== "object") return schema;
  return Object.fromEntries(Object.entries(schema).map(([key, value]) => [
    key, key === "type" && typeof value === "string" ? value.toLowerCase() : schemaForOpenAI(value),
  ]));
}

export async function requestTutor(apiKey: string, model: string, request: TutorRequest): Promise<GeminiFunctionCallResponse> {
  const tools = request.tools?.flatMap(group => group.functionDeclarations.map(declaration => ({
    type: "function",
    ...declaration, strict: false, parameters: schemaForOpenAI(declaration.parameters),
  })));
  const messages = request.contents.map(turn => ({
    role: turn.role === "model" ? "assistant" : "user",
    content: turn.parts.map(part => part.text).join("\n"),
  }));
  if (request.system) messages.unshift({ role: "developer", content: request.system });
  const response = await fetch("https://api.openai.com/v1/responses", {
    method: "POST",
    headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      model, input: messages, store: false, tools,
      tool_choice: request.requireTool ? "required" : undefined,
      text: request.json ? { format: { type: "json_object" } } : undefined,
      max_output_tokens: request.maxTokens,
    }),
  });
  if (!response.ok) throw new Error(`OpenAI returned HTTP ${response.status}`);
  const data = await response.json() as { output?: Array<{
    type: string; name?: string; arguments?: string;
    content?: Array<{ type: string; text?: string }>;
  }> };
  const parts = [];
  for (const item of data.output ?? []) {
    if (item.type === "function_call" && item.name && item.arguments) {
      parts.push({ functionCall: { name: item.name, args: JSON.parse(item.arguments) } });
    }
    if (item.type === "message") {
      for (const chunk of item.content ?? []) {
        if (chunk.type === "output_text" && chunk.text) parts.push({ text: chunk.text });
      }
    }
  }
  if (!parts.length) throw new Error("OpenAI returned no tutor output");
  return { candidates: [{ content: { parts } }] };
}
