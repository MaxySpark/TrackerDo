/**
 * Local Mock MCP HTTP JSON-RPC 2.0 Server for TrackerDo E2E testing.
 * Responds to `tools/call` on POST /mcp with deterministic engineering tasks.
 */
import http from "node:http";

const PORT = Number(process.argv[2] ?? "8790");

const MOCK_TASKS = [
  {
    externalId: "MCP-401",
    title: "Implement Cloudflare Workflows durable task sync pipeline",
    status: "In Progress",
    url: "https://trackerdo.example/tasks/MCP-401",
  },
  {
    externalId: "ENG-104",
    title: "Fix OAuth callback redirect and Better Auth KV session TTL",
    status: "In Review",
    url: "https://trackerdo.example/tasks/ENG-104",
  },
  {
    externalId: "MCP-402",
    title: "Add CSV and Excel streaming export cached on R2",
    status: "Todo",
    url: "https://trackerdo.example/tasks/MCP-402",
  },
];

const server = http.createServer((req, res) => {
  if (req.method === "GET" && req.url === "/health") {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ ok: true, server: "mock-mcp-server" }));
    return;
  }

  if (req.method === "POST" && req.url === "/mcp") {
    let raw = "";
    req.on("data", (chunk) => {
      raw += chunk;
    });
    req.on("end", () => {
      let parsed = {};
      try {
        parsed = JSON.parse(raw || "{}");
      } catch {
        res.writeHead(400, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            jsonrpc: "2.0",
            id: null,
            error: { code: -32700, message: "Invalid JSON" },
          }),
        );
        return;
      }

      if (parsed.method === "tools/call") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            jsonrpc: "2.0",
            id: parsed.id ?? 1,
            result: {
              content: [
                {
                  type: "text",
                  text: JSON.stringify({ tasks: MOCK_TASKS }),
                },
              ],
            },
          }),
        );
        return;
      }

      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          jsonrpc: "2.0",
          id: parsed.id ?? 1,
          result: {
            protocolVersion: "2025-03-26",
            serverInfo: { name: "mock-mcp", version: "1.0.0" },
          },
        }),
      );
    });
    return;
  }

  res.writeHead(404);
  res.end("Not found");
});

server.listen(PORT, "127.0.0.1", () => {
  console.log(`Mock MCP server listening at http://127.0.0.1:${PORT}/mcp`);
});
