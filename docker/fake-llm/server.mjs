// Deterministic OpenAI-compatible chat endpoint for CI and offline demos.
// It answers POST /v1/chat/completions with a JSON summary built from the note text, so the
// end-to-end test exercises the real request/response path without a model or an API key.
import { createServer } from "node:http";

const port = Number(process.env.PORT ?? 8080);
const expectedKey = process.env.FAKE_LLM_API_KEY ?? "";

function summarize(text) {
  const note = text.split("<note>")[1]?.split("</note>")[0] ?? text;
  const lines = note
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
  const marker = /^(?:[-*]\s*)?(?:(?:todo|action)\b:?\s*)?/i;
  const isAction = (l) => /^([-*]|todo\b|action\b)/i.test(l);
  const actions = lines
    .filter(isAction)
    .map((l) => l.replace(marker, ""))
    .filter(Boolean)
    .slice(0, 8);
  const first = lines.find((l) => !isAction(l)) ?? lines[0] ?? "";
  return {
    summary: `Summary: ${first.slice(0, 160)}`,
    action_items: actions,
  };
}

const server = createServer((req, res) => {
  if (req.method === "GET" && req.url === "/health") {
    res.writeHead(200, { "content-type": "text/plain" }).end("ok\n");
    return;
  }
  if (req.method !== "POST" || req.url !== "/v1/chat/completions") {
    res.writeHead(404).end();
    return;
  }
  if (expectedKey && req.headers.authorization !== `Bearer ${expectedKey}`) {
    res.writeHead(401, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: { message: "invalid api key" } }));
    return;
  }
  let body = "";
  req.on("data", (chunk) => {
    body += chunk;
    if (body.length > 1_000_000) req.destroy();
  });
  req.on("end", () => {
    let parsed;
    try {
      parsed = JSON.parse(body);
    } catch {
      res.writeHead(400).end();
      return;
    }
    const user = [...(parsed.messages ?? [])].reverse().find((m) => m.role === "user");
    const content = JSON.stringify(summarize(String(user?.content ?? "")));
    res.writeHead(200, { "content-type": "application/json" });
    res.end(
      JSON.stringify({
        id: "chatcmpl-fake",
        object: "chat.completion",
        created: Math.floor(Date.now() / 1000),
        model: parsed.model ?? "fake",
        choices: [{ index: 0, message: { role: "assistant", content }, finish_reason: "stop" }],
        usage: { prompt_tokens: Math.ceil(body.length / 4), completion_tokens: Math.ceil(content.length / 4) },
      }),
    );
  });
});

server.listen(port, "0.0.0.0", () => {
  console.log(`fake LLM listening on :${port}`);
});
