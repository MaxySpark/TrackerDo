/**
 * Real Local Terminal E2E for AI Brain History, Synthesis Step-Budget Guard & Quick Search:
 * Tests against a running local `apps/api` Cloudflare Worker (default http://127.0.0.1:8787):
 *   TC-30-01: Multi-step tool exhaustion triggers final tool-free synthesis turn (never empty extractive fallback)
 *   TC-30-02: POST /api/v1/search/ask persists thread & GET /api/v1/search/history returns it
 *   TC-30-03: Follow-up ask with threadId appends Turn 2 and injects prior conversation context
 *   TC-30-04: Board-scoped history filtering (?projectId=...) isolates threads by project board
 *   TC-30-05: Instant Quick Search GET /api/v1/search/?q=... returns worklog FTS5 hits
 *   TC-30-06: DELETE /api/v1/search/history/:threadId and DELETE /api/v1/search/history clean up threads
 */
import http from "node:http";

const API_URL = process.argv[2] ?? "http://127.0.0.1:8787";
const LLM_PORT = Number(process.argv[3] ?? "8795");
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

function startMockOpenAiServer(port) {
  let callCount = 0;
  let sawForcedSynthesis = false;
  let sawFollowUpContext = false;

  const server = http.createServer((reqObj, res) => {
    if (reqObj.method !== "POST" || !reqObj.url?.includes("/chat/completions")) {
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
      callCount += 1;
      const messages = Array.isArray(body.messages) ? body.messages : [];
      const joined = messages
        .map((m) => (typeof m.content === "string" ? m.content : JSON.stringify(m.content ?? "")))
        .join("\n");

      if (joined.includes("Previous conversation in this thread")) {
        sawFollowUpContext = true;
      }

      const toolChoice = body.tool_choice;
      const hasTools = Array.isArray(body.tools) && body.tools.length > 0;

      // For TC-30-01 ("What blockers did I hit?"), keep emitting tool calls until prepareStep forces toolChoice:"none"
      const isBlockerQuestion =
        joined.includes("What blockers did I hit?") &&
        !joined.includes("Previous conversation in this thread");

      if (isBlockerQuestion && hasTools && toolChoice !== "none") {
        const toolResultsCount = messages.filter((m) => m.role === "tool").length;
        const toolNames = [
          "getRecentWorklogs",
          "searchWorklogs",
          "getPersonalTaskComments",
          "searchSyncedTasks",
          "getRecentWorklogs",
          "searchWorklogs",
        ];
        const nextTool = toolNames[Math.min(toolResultsCount, toolNames.length - 1)];
        const args =
          nextTool === "searchWorklogs"
            ? { query: "blocker" }
            : nextTool === "searchSyncedTasks"
              ? { query: "deployment" }
              : { limit: 5 };

        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            id: `chatcmpl-${callCount}`,
            object: "chat.completion",
            created: Math.floor(Date.now() / 1000),
            model: body.model ?? "mock-model",
            choices: [
              {
                index: 0,
                message: {
                  role: "assistant",
                  content: null,
                  tool_calls: [
                    {
                      id: `call_${callCount}`,
                      type: "function",
                      function: {
                        name: nextTool,
                        arguments: JSON.stringify(args),
                      },
                    },
                  ],
                },
                finish_reason: "tool_calls",
              },
            ],
            usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 },
          }),
        );
        return;
      }

      if (isBlockerQuestion && (!hasTools || toolChoice === "none")) {
        sawForcedSynthesis = true;
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            id: `chatcmpl-${callCount}`,
            object: "chat.completion",
            created: Math.floor(Date.now() / 1000),
            model: body.model ?? "mock-model",
            choices: [
              {
                index: 0,
                message: {
                  role: "assistant",
                  content:
                    "**Key blockers identified:**\n- **Deployment notification pagination** ([2026-12-22]): Load-more issue and login page refresh bug.\n- **Pipeline test access** ([2026-12-21]): Blocked on bot credentials for deploy pipeline.",
                },
                finish_reason: "stop",
              },
            ],
            usage: { prompt_tokens: 120, completion_tokens: 45, total_tokens: 165 },
          }),
        );
        return;
      }

      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          id: `chatcmpl-${callCount}`,
          object: "chat.completion",
          created: Math.floor(Date.now() / 1000),
          model: body.model ?? "mock-model",
          choices: [
            {
              index: 0,
              message: {
                role: "assistant",
                content: sawFollowUpContext
                  ? "**Follow-up escalation draft:** Hi Kushal, following up on the deployment notification pagination blocker from [2026-12-22]."
                  : "Summary of your recent work from [2026-12-22].",
              },
              finish_reason: "stop",
            },
          ],
          usage: { prompt_tokens: 80, completion_tokens: 25, total_tokens: 105 },
        }),
      );
    });
  });

  return new Promise((resolve) => {
    server.listen(port, "127.0.0.1", () =>
      resolve({
        server,
        getStats: () => ({ callCount, sawForcedSynthesis, sawFollowUpContext }),
      }),
    );
  });
}

async function main() {
  const mockLlm = await startMockOpenAiServer(LLM_PORT);
  const jar = new CookieJar();
  const email = `e2e-brain-${Date.now()}@trackerdo.test`;
  const password = "TestPassword123!";

  try {
    // Sign up a fresh isolated user
    const signup = await req("/api/auth/sign-up/email", {
      method: "POST",
      body: { name: "Brain E2E User", email, password },
      jar,
    });
    assert(signup.status === 200, `Signup failed: ${signup.status} ${signup.text}`);

    // Seed 2 worklogs
    const wl1Text =
      "Hit a blocker on deployment notification load-more pagination and login page refresh bug. Discussed with Kushal.";
    const wl1 = await req("/api/v1/worklogs/2026-12-22", {
      method: "PUT",
      jar,
      body: {
        contentJson: JSON.stringify({ type: "doc", content: [] }),
        contentMarkdown: wl1Text,
        contentText: wl1Text,
        hoursLogged: 8,
        mood: "energized",
      },
    });
    assert(wl1.status === 200, `Worklog 1 save failed: ${wl1.status} ${wl1.text}`);

    const wl2Text =
      "Blocked on deploy pipeline bot access credentials during staging verification.";
    const wl2 = await req("/api/v1/worklogs/2026-12-21", {
      method: "PUT",
      jar,
      body: {
        contentJson: JSON.stringify({ type: "doc", content: [] }),
        contentMarkdown: wl2Text,
        contentText: wl2Text,
        hoursLogged: 6,
        mood: "energized",
      },
    });
    assert(wl2.status === 200, `Worklog 2 save failed: ${wl2.status} ${wl2.text}`);

    // Configure user AI provider to point at our local mock OpenAI-compatible server
    const cfgRes = await req("/api/v1/search/ai-config", {
      method: "PUT",
      jar,
      body: {
        provider: "openai-compat",
        model: "mock-synthesizer",
        baseUrl: LLM_BASE_URL,
      },
    });
    assert(cfgRes.status === 200, `AI config update failed: ${cfgRes.status} ${cfgRes.text}`);

    // Create a second project board for isolation check
    const projRes = await req("/api/v1/projects", {
      method: "POST",
      jar,
      body: {
        name: "Client Alpha",
        kind: "freelance",
        color: "#10b981",
        communicationProfile: "client_update",
        aiBrief: "Client deliverables only.",
      },
    });
    assert(projRes.status === 200, `Project create failed: ${projRes.status} ${projRes.text}`);
    const projectId = projRes.json.project.id;

    // TC-30-01 & TC-30-02: Ask blockers question that exhausts tool calls -> guaranteed final synthesis + history persisted
    const ask1 = await req("/api/v1/search/ask", {
      method: "POST",
      jar,
      body: { question: "What blockers did I hit?", projectId },
    });
    assert(ask1.status === 200, `Ask 1 failed: ${ask1.status} ${ask1.text}`);
    assert(ask1.json.mode === "agentic", `Expected agentic mode, got ${ask1.json.mode}`);
    assert(
      ask1.json.answer.includes("Key blockers identified"),
      `Expected synthesized markdown answer, got: ${ask1.json.answer}`,
    );
    assert(
      !ask1.json.answer.startsWith("Found "),
      `Should NOT fall back to extractive template: ${ask1.json.answer}`,
    );
    assert(
      mockLlm.getStats().sawForcedSynthesis,
      "Expected prepareStep toolChoice:none final synthesis guard to fire",
    );
    assert(Boolean(ask1.json.threadId), "Expected threadId on BrainAnswer");
    const threadId = ask1.json.threadId;
    console.log("PASS TC-30-01: Multi-step tool exhaustion synthesized clean Markdown answer");

    const hist1 = await req(`/api/v1/search/history?projectId=${encodeURIComponent(projectId)}`, {
      jar,
    });
    assert(hist1.status === 200, `History list failed: ${hist1.status}`);
    assert(
      hist1.json.length === 1,
      `Expected 1 thread in project history, got ${hist1.json.length}`,
    );
    assert(hist1.json[0].id === threadId, "Expected threadId match in history");
    console.log("PASS TC-30-02: Thread persisted and returned by GET /api/v1/search/history");

    // TC-30-03: Follow-up turn in same thread injects prior conversation context
    const ask2 = await req("/api/v1/search/ask", {
      method: "POST",
      jar,
      body: {
        question: "Draft a short message to Kushal about the first blocker",
        projectId,
        threadId,
      },
    });
    assert(ask2.status === 200, `Follow-up ask failed: ${ask2.status} ${ask2.text}`);
    assert(ask2.json.threadId === threadId, "Follow-up should remain in same threadId");
    assert(
      mockLlm.getStats().sawFollowUpContext,
      "Expected prior conversation turns to be injected into follow-up prompt",
    );
    const hist2 = await req(`/api/v1/search/history?projectId=${encodeURIComponent(projectId)}`, {
      jar,
    });
    assert(
      hist2.json[0].turns.length === 2,
      `Expected 2 turns in thread, got ${hist2.json[0].turns.length}`,
    );
    console.log("PASS TC-30-03: Follow-up appended Turn 2 with prior conversation context");

    // TC-30-04: Board-scoped history isolation
    const askOther = await req("/api/v1/search/ask", {
      method: "POST",
      jar,
      body: { question: "Summarize all boards" },
    });
    assert(askOther.status === 200, `All-boards ask failed: ${askOther.status}`);
    const histScoped = await req(
      `/api/v1/search/history?projectId=${encodeURIComponent(projectId)}`,
      { jar },
    );
    const histAll = await req("/api/v1/search/history", { jar });
    assert(
      histScoped.json.length === 1,
      `Expected 1 thread scoped to project, got ${histScoped.json.length}`,
    );
    assert(histAll.json.length === 2, `Expected 2 total threads, got ${histAll.json.length}`);
    console.log("PASS TC-30-04: History strictly isolated by projectId when scoped");

    // TC-30-05: Instant Quick Search FTS5 endpoint
    const quick = await req("/api/v1/search/?q=Kushal&limit=5", { jar });
    assert(quick.status === 200, `Quick search failed: ${quick.status} ${quick.text}`);
    assert(
      quick.json.some((h) => h.date === "2026-12-22"),
      `Expected 2026-12-22 in quick search results: ${JSON.stringify(quick.json)}`,
    );
    console.log("PASS TC-30-05: Quick Search FTS5 returned matching worklog immediately");

    // TC-30-06: Delete single thread + Clear remaining history
    const delOne = await req(`/api/v1/search/history/${encodeURIComponent(threadId)}`, {
      method: "DELETE",
      jar,
    });
    assert(delOne.status === 200 && delOne.json.deleted === true, "Expected single thread delete");
    const histAfterDel = await req("/api/v1/search/history", { jar });
    assert(histAfterDel.json.length === 1, "Expected 1 thread remaining after delete");

    const cleared = await req("/api/v1/search/history", { method: "DELETE", jar });
    assert(cleared.status === 200 && cleared.json.cleared === 1, "Expected clear count of 1");
    const histEmpty = await req("/api/v1/search/history", { jar });
    assert(histEmpty.json.length === 0, "Expected 0 threads after clear");
    console.log("PASS TC-30-06: Delete thread & clear history succeeded");

    console.log("\nALL 6 E2E CHECKS PASSED (TC-30-01..TC-30-06)");
  } finally {
    mockLlm.server.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
