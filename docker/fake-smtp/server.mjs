// Mailbox for CI and offline demos: accepts every message over SMTP, delivers nothing, and lists
// the messages over HTTP (GET /messages?to=<address>), so tests can open the links in them.
import { createServer as createHttpServer } from "node:http";
import { createServer as createTcpServer } from "node:net";

const smtpPort = Number(process.env.SMTP_PORT ?? 2525);
const httpPort = Number(process.env.HTTP_PORT ?? 8025);
const MAX_MESSAGES = 200;
const MAX_BYTES = 1_000_000;
const messages = [];

const address = (line) => (/<([^>]*)>/.exec(line)?.[1] ?? "").toLowerCase();

createTcpServer((socket) => {
  let buffer = "";
  let to = [];
  let inData = false;
  const reply = (line) => socket.write(`${line}\r\n`);

  const command = (line) => {
    const verb = line.slice(0, 4).toUpperCase();
    if (verb === "EHLO" || verb === "HELO") reply("250 fake-smtp");
    else if (verb === "MAIL") {
      to = [];
      reply("250 ok");
    } else if (verb === "RCPT") {
      to.push(address(line));
      reply("250 ok");
    } else if (verb === "DATA") {
      inData = true;
      reply("354 end with <CRLF>.<CRLF>");
    } else if (verb === "RSET" || verb === "NOOP") reply("250 ok");
    else if (verb === "QUIT") {
      reply("221 bye");
      socket.end();
    } else reply("502 not implemented");
  };

  socket.setEncoding("utf8");
  socket.on("error", () => socket.destroy());
  socket.on("data", (chunk) => {
    buffer += chunk;
    if (buffer.length > MAX_BYTES) return socket.destroy();
    for (;;) {
      const terminator = inData ? "\r\n.\r\n" : "\r\n";
      const end = buffer.indexOf(terminator);
      if (end < 0) return;
      const part = buffer.slice(0, end);
      buffer = buffer.slice(end + terminator.length);
      if (!inData) {
        command(part);
        continue;
      }
      inData = false;
      messages.push({ to, received_at: new Date().toISOString(), source: part });
      if (messages.length > MAX_MESSAGES) messages.shift();
      reply("250 queued");
    }
  });
  reply("220 fake-smtp");
}).listen(smtpPort, "0.0.0.0", () => console.log(`fake SMTP listening on :${smtpPort}`));

createHttpServer((req, res) => {
  const url = new URL(req.url ?? "/", "http://fake-smtp");
  if (req.method !== "GET" || url.pathname !== "/messages") {
    res.writeHead(404).end();
    return;
  }
  const to = url.searchParams.get("to")?.toLowerCase();
  res.writeHead(200, { "content-type": "application/json" });
  res.end(JSON.stringify(to ? messages.filter((m) => m.to.includes(to)) : messages));
}).listen(httpPort, "0.0.0.0", () => console.log(`mailbox API listening on :${httpPort}`));
