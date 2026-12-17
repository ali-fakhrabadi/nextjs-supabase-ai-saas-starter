export interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export interface ChatConfig {
  baseUrl: string;
  apiKey: string;
  model: string;
  timeoutMs: number;
  jsonMode: boolean;
  extraBody: Record<string, unknown>;
}

export interface ChatResult {
  content: string;
  promptTokens: number | null;
  completionTokens: number | null;
  latencyMs: number;
}

export class AiProviderError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
  }
}

/**
 * Calls an OpenAI-compatible /chat/completions endpoint (OpenAI, Ollama, vLLM, LiteLLM, ...).
 * The API key goes only in the Authorization header and is never logged or returned.
 */
export async function chatCompletion(
  config: ChatConfig,
  messages: ChatMessage[],
  options: { maxTokens: number; temperature: number },
  fetchImpl: typeof fetch = fetch,
): Promise<ChatResult> {
  const url = `${config.baseUrl.replace(/\/+$/, "")}/chat/completions`;
  const body: Record<string, unknown> = {
    ...config.extraBody,
    model: config.model,
    messages,
    max_tokens: options.maxTokens,
    temperature: options.temperature,
    stream: false,
  };
  if (config.jsonMode) body.response_format = { type: "json_object" };

  const headers: Record<string, string> = { "content-type": "application/json" };
  if (config.apiKey) headers.authorization = `Bearer ${config.apiKey}`;

  const started = performance.now();
  let response: Response;
  try {
    response = await fetchImpl(url, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(config.timeoutMs),
    });
  } catch (err) {
    const name = (err as Error).name;
    throw new AiProviderError(name === "TimeoutError" ? "AI provider timed out" : "AI provider unreachable");
  }
  if (!response.ok) {
    throw new AiProviderError(`AI provider returned HTTP ${response.status}`, response.status);
  }

  let payload: {
    choices?: { message?: { content?: string | null } }[];
    usage?: { prompt_tokens?: number; completion_tokens?: number };
  };
  try {
    payload = await response.json();
  } catch {
    throw new AiProviderError("AI provider returned invalid JSON");
  }
  const content = payload.choices?.[0]?.message?.content;
  if (typeof content !== "string" || !content.trim()) {
    throw new AiProviderError("AI provider returned an empty answer");
  }
  return {
    content,
    promptTokens: payload.usage?.prompt_tokens ?? null,
    completionTokens: payload.usage?.completion_tokens ?? null,
    latencyMs: Math.round(performance.now() - started),
  };
}
