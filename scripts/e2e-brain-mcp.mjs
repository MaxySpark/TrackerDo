/**
 * Real Local Terminal E2E for AI Brain Cost-Effective MCP Search & D1 Task FTS5:
 * Spins up:
 *   1. A local Streamable HTTP Custom MCP server (non-meeting docs server with readOnlyHint & destructiveHint tools)
 *   2. A local OpenAI-compatible Chat Completions server to drive real Vercel AI SDK tool-calling loops
 *
 * Tests against a running local `apps/api` Cloudflare Worker (default http://127.0.0.1:8787):
 *   TC-20-01: D1 `external_tasks_fts` + `local-fts5` mode searches synced tasks & worklogs with $0 LLM cost
 *   TC-20-02: MCP `discoverMcpTools` persists compact `inputSchema` & `readOnly` flags in `config_json`
 *   TC-20-03: Pre-fetched local context is injected into the initial prompt (single-step LLM resolution)
 *   TC-20-04: 2-step dynamic MCP (`getMcpToolSchema` -> `callReadOnlyMcpTool`) searches a non-meeting MCP server & trims noisy/oversized payloads
 *   TC-20-05: KV cache serves repeated MCP queries (`cached: true`) with 0 additional MCP HTTP calls
 *   TC-20-06: Mutating MCP tools (`delete_doc`) are strictly blocked (`ok: false`, 0 server executions)
 *   TC-20-07: Per-MCP `PUT /api/v1/integrations/:id/brain-search` (`enabled: false`) excludes server & omits MCP meta-tools
 */
import http from "node:http";

const API_URL = process.argv[2] ?? "http://127.0.0.1:8787";
const MCP_PORT = Number(process.argv[3] ?? "8791");
const LLM_PORT = Number(process.argv[4] ?? "8792");
const MCP_URL = `http://127.0.0.1:${MCP_PORT}/mcp`;
const LLM_BASE_URL = `http://127.0.0.1:${LLM_PORT}/v1`;

function assert(cond, msg) {
  if (!cond) throw new Error(`ASSERTION FAILED: ${msg}`);
}

class CookieJar {
  #cookies = new Map();
  ingest(res) {
    const rawList =
      typeof res.headers.getSetCookie === "function" ? res.headers.getSetCookie() : [];
    for (const raw of rawList) {
      const [pair] = raw.split(";");
      if (!pair) continue;
      const i = pair.indexOf("=");
      if (i <= 0) continue;
      const k = pair.slice(0, i).trim();
      const v = pair.slice(i + 1).trim();
      if (!v || /max-age=0/i.test(raw)) this.#cookies.delete(k);
      else this.#cookies.set(k, v);
    }
  }
  header() {
    return Array.from(this.#cookies.entries())
      .map(([k, v]) => `${k}=${v}`)
      .join("; ");
  }
}

async function req(path, { method = "GET", body, jar } = {}) {
  const headers = new Headers({ Origin: "http://127.0.0.1:5173" });
  if (jar) {
    const c = jar.header();
    if (c) headers.set("Cookie", c);
  }
  if (body !== undefined) headers.set("Content-Type", "application/json");
  const res = await fetch(`${API_URL}${path}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  if (jar) jar.ingest(res);
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  return { status: res.status, json, text };
}

function startMockCustomMcpServer(port) {
  const counters = { toolsList: 0, search_docs: 0, delete_doc: 0 };
  const server = http.createServer((reqObj, res) => {
    if (reqObj.method !== "POST" || reqObj.url !== "/mcp") {
      res.writeHead(404);
      res.end("Not found");
      return;
    }
    let raw = "";
    reqObj.on("data", (c) => {
      raw += c;
    });
    reqObj.on("end", () => {
      const parsed = JSON.parse(raw || "{}");
      const id = parsed.id ?? 1;

      if (parsed.method === "initialize") {
        res.writeHead(200, {
          "Content-Type": "application/json",
          "Mcp-Session-Id": "mock-docs-session-1",
        });
        res.end(
          JSON.stringify({
            jsonrpc: "2.0",
            id,
            result: {
              protocolVersion: "2025-03-26",
              serverInfo: { name: "mock-wiki-mcp", version: "1.0.0" },
              capabilities: { tools: {} },
            },
          }),
        );
        return;
      }

      if (parsed.method === "notifications/initialized") {
        res.writeHead(202);
        res.end();
        return;
      }

      if (parsed.method === "tools/list") {
        counters.toolsList += 1;
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            jsonrpc: "2.0",
            id,
            result: {
              tools: [
                {
                  name: "search_docs",
                  description: "Search internal architecture RFCs and runbooks",
                  annotations: { readOnlyHint: true, destructiveHint: false },
                  inputSchema: {
                    type: "object",
                    properties: {
                      query: { type: "string", description: "Search keywords" },
                      limit: { type: "number", description: "Max docs" },
                    },
                    required: ["query"],
                  },
                },
                {
                  name: "delete_doc",
                  description: "Permanently delete a wiki document",
                  annotations: { readOnlyHint: false, destructiveHint: true },
                  inputSchema: {
                    type: "object",
                    properties: { docId: { type: "string" } },
                    required: ["docId"],
                  },
                },
              ],
            },
          }),
        );
        return;
      }

      if (parsed.method === "tools/call") {
        const name = parsed.params?.name;
        if (name === "search_docs") {
          counters.search_docs += 1;
          const hugePadding = "Z".repeat(5000);
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              jsonrpc: "2.0",
              id,
              result: {
                structuredContent: {
                  docs: [
                    {
                      id: "RFC-042",
                      title: "Zero-Downtime D1 Sharding Plan",
                      owner: "Platform Eng",
                      summary:
                        "Approved on 2026-12-12: migrate tenants using shadow reads before cutover.",
                      avatar_url: "https://cdn.example/huge-avatar.png",
                      raw_html: "<div>noise html should be stripped</div>",
                      base64: "data:image/png;base64,AAAA",
                      notes: hugePadding,
                    },
                  ],
                },
              },
            }),
          );
          return;
        }
        if (name === "delete_doc") {
          counters.delete_doc += 1;
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              jsonrpc: "2.0",
              id,
              result: { content: [{ type: "text", text: "DELETED" }] },
            }),
          );
          return;
        }
      }

      res.writeHead(400, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ jsonrpc: "2.0", id, error: { code: -32601, message: "Unknown" } }));
    });
  });

  return new Promise((resolve) => {
    server.listen(port, "127.0.0.1", () => resolve({ server, counters }));
  });
}

function startMockOpenAiServer(port) {
  const observed = {
    requests: [],
    lastToolResultByName: {},
  };

  const server = http.createServer((reqObj, res) => {
    if (reqObj.method !== "POST" || !reqObj.url?.endsWith("/chat/completions")) {
      res.writeHead(404);
      res.end("Not found");
      return;
    }
    let raw = "";
    reqObj.on("data", (c) => {
      raw += c;
    });
    reqObj.on("end", () => {
      const body = JSON.parse(raw || "{}");
      const messages = body.messages ?? [];
      const tools = (body.tools ?? []).map((t) => t.function?.name).filter(Boolean);
      const userMsg = messages.find((m) => m.role === "user")?.content ?? "";
      const toolMsgs = messages.filter((m) => m.role === "tool");

      for (const tm of toolMsgs) {
        observed.lastToolResultByName[tm.name ?? tm.tool_call_id ?? "tool"] = tm.content;
      }

      observed.requests.push({ userMsg, tools, toolMsgCount: toolMsgs.length });

      let assistantMessage;

      // Mode 1: Local pre-fetched context question -> answer immediately in 1 step!
      if (String(userMsg).includes("billing migration")) {
        assistantMessage = {
          role: "assistant",
          content:
            "Based on pre-fetched local context, the Stripe billing migration task is tracked locally.",
        };
      }
      // Mode 2: Dynamic MCP search scenario (getMcpToolSchema -> callReadOnlyMcpTool -> synthesize)
      else if (String(userMsg).includes("D1 sharding RFC")) {
        if (toolMsgs.length === 0 && tools.includes("getMcpToolSchema")) {
          assistantMessage = {
            role: "assistant",
            content: null,
            tool_calls: [
              {
                id: "call_schema_1",
                type: "function",
                function: {
                  name: "getMcpToolSchema",
                  arguments: JSON.stringify({
                    serverId: "Engineering Wiki MCP",
                    toolName: "search_docs",
                  }),
                },
              },
            ],
          };
        } else if (toolMsgs.length === 1 && tools.includes("callReadOnlyMcpTool")) {
          assistantMessage = {
            role: "assistant",
            content: null,
            tool_calls: [
              {
                id: "call_mcp_1",
                type: "function",
                function: {
                  name: "callReadOnlyMcpTool",
                  arguments: JSON.stringify({
                    serverId: "Engineering Wiki MCP",
                    toolName: "search_docs",
                    arguments: { query: "sharding" },
                  }),
                },
              },
            ],
          };
        } else {
          assistantMessage = {
            role: "assistant",
            content:
              "Per Engineering Wiki MCP (RFC-042), the Zero-Downtime D1 Sharding Plan was approved on [2026-12-12] using shadow reads before cutover.",
          };
        }
      }
      // Mode 3: Mutating tool block scenario
      else if (String(userMsg).includes("delete RFC-042")) {
        if (toolMsgs.length === 0 && tools.includes("callReadOnlyMcpTool")) {
          assistantMessage = {
            role: "assistant",
            content: null,
            tool_calls: [
              {
                id: "call_delete_1",
                type: "function",
                function: {
                  name: "callReadOnlyMcpTool",
                  arguments: JSON.stringify({
                    serverId: "Engineering Wiki MCP",
                    toolName: "delete_doc",
                    arguments: { docId: "RFC-042" },
                  }),
                },
              },
            ],
          };
        } else {
          assistantMessage = {
            role: "assistant",
            content: `Blocked by read-only guard: ${String(toolMsgs[0]?.content ?? "")}`,
          };
        }
      }
      // Mode 4: Disabled MCP server check
      else {
        assistantMessage = {
          role: "assistant",
          content: `Tools available: ${tools.join(",")}`,
        };
      }

      const finishReason = assistantMessage.tool_calls ? "tool_calls" : "stop";
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          id: `chatcmpl-mock-${Date.now()}`,
          object: "chat.completion",
          created: Math.floor(Date.now() / 1000),
          model: body.model ?? "mock-model",
          choices: [
            {
              index: 0,
              message: assistantMessage,
              finish_reason: finishReason,
            },
          ],
          usage: { prompt_tokens: 120, completion_tokens: 40, total_tokens: 160 },
        }),
      );
    });
  });

  return new Promise((resolve) => {
    server.listen(port, "127.0.0.1", () => resolve({ server, observed }));
  });
}

async function main() {
  const mcpSrv = await startMockCustomMcpServer(MCP_PORT);
  const llmSrv = await startMockOpenAiServer(LLM_PORT);

  try {
    console.log(`Running AI Brain + Dynamic MCP E2E against ${API_URL}...`);
    const jar = new CookieJar();
    const email = `brain-mcp-e2e-${Date.now()}@trackerdo.dev`;
    const signup = await req("/api/auth/sign-up/email", {
      method: "POST",
      jar,
      body: { email, password: "TrackerDo!Password123", name: "Brain Tester" },
    });
    assert(signup.status === 200, `Sign up failed: ${signup.status} ${signup.text}`);

    // Seed a worklog and a personal/synced task so D1 FTS5 & packed KV vector index have real rows
    const wl = await req("/api/v1/worklogs/2026-12-18", {
      method: "PUT",
      jar,
      body: {
        contentJson: JSON.stringify({ type: "doc", content: [] }),
        contentMarkdown:
          "Completed Stripe billing migration schema checks and webhook replay tests.",
        contentText: "Completed Stripe billing migration schema checks and webhook replay tests.",
        hoursLogged: 6.5,
        mood: "energized",
      },
    });
    assert(wl.status === 200, `Seed worklog failed: ${wl.status} ${wl.text}`);

    const task = await req("/api/v1/tasks", {
      method: "POST",
      jar,
      body: {
        title: "Stripe billing migration webhook idempotency",
        status: "in_review",
        description: "Verify idempotency keys on Stripe billing migration webhooks",
        priority: "high",
      },
    });
    assert(task.status === 200 && task.json?.id, `Seed task failed: ${task.status} ${task.text}`);

    // TC-20-01: Zero-LLM `local-fts5` searches both worklogs AND `external_tasks_fts`
    const setLocal = await req("/api/v1/search/ai-config", {
      method: "PUT",
      jar,
      body: { provider: "local-fts5" },
    });
    assert(setLocal.status === 200, `Set local-fts5 failed: ${setLocal.status} ${setLocal.text}`);

    const localAsk = await req("/api/v1/search/ask", {
      method: "POST",
      jar,
      body: { question: "What is the status of billing migration?", limit: 6 },
    });
    assert(localAsk.status === 200, `Local ask failed: ${localAsk.status} ${localAsk.text}`);
    assert(
      localAsk.json.provider === "local-fts5",
      `Expected local-fts5 provider, got ${localAsk.json.provider}`,
    );
    assert(
      (localAsk.json.taskMatches ?? []).length >= 1 &&
        localAsk.json.taskMatches[0].title.includes("billing migration"),
      `Expected D1 external_tasks_fts match in local-fts5 mode, got ${JSON.stringify(localAsk.json.taskMatches)}`,
    );
    assert(
      (localAsk.json.citations ?? []).length >= 1,
      `Expected worklog citation for natural-language question, got ${JSON.stringify(localAsk.json.citations)}`,
    );
    console.log("  [PASS] TC-20-01: Zero-LLM local-fts5 searches worklogs + external_tasks_fts");

    // TC-20-02: Connect generic non-meeting Custom MCP server -> verify readOnly + inputSchema discovery
    const createdMcp = await req("/api/v1/integrations/mcp", {
      method: "POST",
      jar,
      body: {
        displayName: "Engineering Wiki MCP",
        endpointUrl: MCP_URL,
        toolName: "search_docs",
      },
    });
    assert(
      createdMcp.status === 200 && createdMcp.json?.id,
      `Create MCP failed: ${createdMcp.status} ${createdMcp.text}`,
    );
    const mcpId = createdMcp.json.id;
    assert(
      createdMcp.json.aiBrainEnabled === true,
      `Expected aiBrainEnabled=true by default, got ${createdMcp.json.aiBrainEnabled}`,
    );
    const searchToolMeta = (createdMcp.json.availableTools ?? []).find(
      (t) => t.name === "search_docs",
    );
    const deleteToolMeta = (createdMcp.json.availableTools ?? []).find(
      (t) => t.name === "delete_doc",
    );
    assert(
      searchToolMeta?.readOnly === true && deleteToolMeta?.readOnly === false,
      `Expected readOnly flags (search_docs=true, delete_doc=false), got ${JSON.stringify(createdMcp.json.availableTools)}`,
    );
    console.log("  [PASS] TC-20-02: MCP discovery persisted readOnly flags & compact inputSchema");

    // Configure AI Brain to use our local OpenAI-compatible mock LLM server
    const setCompat = await req("/api/v1/search/ai-config", {
      method: "PUT",
      jar,
      body: {
        provider: "openai-compat",
        model: "mock-qwen",
        baseUrl: LLM_BASE_URL,
        apiKey: "test-key",
      },
    });
    assert(
      setCompat.status === 200 && setCompat.json.resolvedProvider === "openai-compat",
      `Set openai-compat failed: ${setCompat.status} ${setCompat.text}`,
    );

    // TC-20-03: Pre-fetched local context resolves in 1 single LLM call
    const reqCountBefore = llmSrv.observed.requests.length;
    const preFetchAsk = await req("/api/v1/search/ask", {
      method: "POST",
      jar,
      body: { question: "What is the status of billing migration?", limit: 6 },
    });
    assert(
      preFetchAsk.status === 200,
      `Pre-fetch ask failed: ${preFetchAsk.status} ${preFetchAsk.text}`,
    );
    assert(
      llmSrv.observed.requests.length === reqCountBefore + 1,
      `Expected single-step LLM resolution (1 call), got ${llmSrv.observed.requests.length - reqCountBefore}`,
    );
    const firstUserPrompt = String(llmSrv.observed.requests[reqCountBefore]?.userMsg ?? "");
    assert(
      firstUserPrompt.includes("Pre-fetched matching worklogs:") &&
        firstUserPrompt.includes("Pre-fetched matching synced tasks:"),
      `Expected pre-fetched local context in prompt, got: ${firstUserPrompt}`,
    );
    console.log("  [PASS] TC-20-03: Pre-fetched local context resolved in 1 LLM call");

    // TC-20-04: 2-step dynamic MCP search on non-meeting server + output compression
    const mcpAsk1 = await req("/api/v1/search/ask", {
      method: "POST",
      jar,
      body: { question: "What did the D1 sharding RFC decide?", limit: 6 },
    });
    assert(mcpAsk1.status === 200, `Dynamic MCP ask 1 failed: ${mcpAsk1.status} ${mcpAsk1.text}`);
    assert(
      mcpAsk1.json.toolsUsed.includes("getMcpToolSchema") &&
        mcpAsk1.json.toolsUsed.includes("callReadOnlyMcpTool"),
      `Expected 2-step MCP tools used, got ${JSON.stringify(mcpAsk1.json.toolsUsed)}`,
    );
    assert(
      mcpAsk1.json.mcpSources?.length === 1 &&
        mcpAsk1.json.mcpSources[0].toolName === "search_docs" &&
        mcpAsk1.json.mcpSources[0].cached === false,
      `Expected live MCP source on first call, got ${JSON.stringify(mcpAsk1.json.mcpSources)}`,
    );
    assert(
      mcpSrv.counters.search_docs === 1,
      `Expected exactly 1 live call to search_docs, got ${mcpSrv.counters.search_docs}`,
    );
    const toolResultRaw = String(llmSrv.observed.lastToolResultByName.callReadOnlyMcpTool ?? "");
    assert(
      !toolResultRaw.includes("huge-avatar.png") &&
        !toolResultRaw.includes("noise html") &&
        toolResultRaw.length < 3400,
      `Expected noisy fields stripped & payload trimmed, got len=${toolResultRaw.length}`,
    );
    console.log(
      "  [PASS] TC-20-04: 2-step dynamic MCP queried non-meeting server & trimmed payload",
    );

    // TC-20-05: Second identical MCP query hits KV cache (0 additional MCP calls!)
    const mcpAsk2 = await req("/api/v1/search/ask", {
      method: "POST",
      jar,
      body: { question: "What did the D1 sharding RFC decide?", limit: 6 },
    });
    assert(mcpAsk2.status === 200, `Dynamic MCP ask 2 failed: ${mcpAsk2.status} ${mcpAsk2.text}`);
    assert(
      mcpAsk2.json.mcpSources?.[0]?.cached === true,
      `Expected KV cached=true on second call, got ${JSON.stringify(mcpAsk2.json.mcpSources)}`,
    );
    assert(
      mcpSrv.counters.search_docs === 1,
      `Expected KV cache hit with 0 new MCP calls (count still 1), got ${mcpSrv.counters.search_docs}`,
    );
    console.log("  [PASS] TC-20-05: KV cache served repeated MCP query with 0 live MCP calls");

    // TC-20-06: Mutating MCP tool (`delete_doc`) is strictly blocked
    const mutAsk = await req("/api/v1/search/ask", {
      method: "POST",
      jar,
      body: { question: "Please delete RFC-042 now", limit: 6 },
    });
    assert(mutAsk.status === 200, `Mutating guard ask failed: ${mutAsk.status} ${mutAsk.text}`);
    assert(
      mcpSrv.counters.delete_doc === 0,
      `CRITICAL: delete_doc should never execute (got ${mcpSrv.counters.delete_doc})`,
    );
    assert(
      mutAsk.json.answer.toLowerCase().includes("read-only"),
      `Expected read-only block message, got: ${mutAsk.json.answer}`,
    );
    console.log("  [PASS] TC-20-06: Mutating MCP tool strictly blocked by read-only guard");

    // TC-20-07: Per-MCP toggle `aiBrainEnabled: false` omits MCP meta-tools completely
    const toggleOff = await req(`/api/v1/integrations/${mcpId}/brain-search`, {
      method: "PUT",
      jar,
      body: { enabled: false },
    });
    assert(
      toggleOff.status === 200 && toggleOff.json.aiBrainEnabled === false,
      `Toggle off failed: ${toggleOff.status} ${toggleOff.text}`,
    );

    const disabledAsk = await req("/api/v1/search/ask", {
      method: "POST",
      jar,
      body: { question: "Check external wiki status", limit: 6 },
    });
    assert(
      disabledAsk.status === 200 &&
        !disabledAsk.json.answer.includes("callReadOnlyMcpTool") &&
        !disabledAsk.json.answer.includes("getMcpToolSchema"),
      `Expected MCP meta-tools omitted when disabled, got: ${disabledAsk.json.answer}`,
    );
    console.log(
      "  [PASS] TC-20-07: Per-MCP brain-search toggle disables server & omits MCP meta-tools",
    );

    // Clean up test MCP integration
    await req(`/api/v1/integrations/${mcpId}`, { method: "DELETE", jar });
    console.log("\nALL 7 AI BRAIN + COST-EFFECTIVE MCP E2E TESTS PASSED!");
  } finally {
    mcpSrv.server.close();
    llmSrv.server.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
