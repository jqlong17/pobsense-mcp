import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import readline from "node:readline";

const EXPECTED_TOOLS = [
  "pobsense_list_sessions",
  "pobsense_search",
  "pobsense_get_session",
  "pobsense_timeline",
  "pobsense_list_speakers",
  "pobsense_get_lexicon",
  "pobsense_status",
  "pobsense_save_meeting_minutes",
  "pobsense_list_meeting_minutes",
  "pobsense_get_meeting_minutes",
];

// Spawn against an unreachable loopback port so we verify tools/list works offline
// and tool calls return a helpful error message.
const child = spawn(process.execPath, ["src/index.mjs"], {
  env: {
    ...process.env,
    POBSENSE_API_URL: "http://127.0.0.1:59999",
    POBSENSE_REQUEST_TIMEOUT_MS: "2000",
  },
  stdio: ["pipe", "pipe", "pipe"],
});

let stderr = "";
child.stderr.on("data", (chunk) => {
  stderr += chunk.toString();
});

const rl = readline.createInterface({ input: child.stdout });
const pending = new Map();

rl.on("line", (line) => {
  const msg = JSON.parse(line);
  if (msg.id !== undefined && pending.has(msg.id)) {
    const resolve = pending.get(msg.id);
    pending.delete(msg.id);
    resolve(msg);
  }
});

function send(method, params, id) {
  return new Promise((resolve) => {
    pending.set(id, resolve);
    child.stdin.write(
      JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n",
    );
  });
}

try {
  const initResp = await send(
    "initialize",
    {
      protocolVersion: "2024-11-05",
      capabilities: {},
      clientInfo: { name: "smoke-test", version: "1.0.0" },
    },
    1,
  );
  assert.equal(initResp.result?.serverInfo?.name, "pobsense-mcp");
  assert.equal(initResp.result?.protocolVersion, "2024-11-05");

  child.stdin.write(
    JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) +
      "\n",
  );

  const listResp = await send("tools/list", {}, 2);
  const tools = listResp.result?.tools || [];
  assert.equal(tools.length, 10, `expected 10 tools, got ${tools.length}`);
  const names = tools.map((t) => t.name);
  for (const expected of EXPECTED_TOOLS) {
    assert.ok(names.includes(expected), `missing tool: ${expected}`);
  }
  for (const tool of tools) {
    assert.equal(tool.inputSchema?.type, "object", `invalid schema for ${tool.name}`);
  }

  const resResp = await send("resources/list", {}, 3);
  assert.equal((resResp.result?.resources || []).length, 3);

  const callResp = await send(
    "tools/call",
    { name: "pobsense_status", arguments: {} },
    4,
  );
  assert.equal(callResp.result?.isError, true);
  const errText = callResp.result?.content?.[0]?.text || "";
  assert.ok(
    errText.includes("https://pobbot.com/sense/"),
    "error message should link to https://pobbot.com/sense/",
  );
  assert.ok(
    errText.includes("POBSENSE_API_URL"),
    "error message should mention POBSENSE_API_URL",
  );

  console.log("SMOKE TEST PASSED");
  console.log(`- initialize: OK (${initResp.result.serverInfo.name} v${initResp.result.serverInfo.version})`);
  console.log(`- tools/list: OK (${tools.length} tools verified)`);
  console.log(`- resources/list: OK (${resResp.result.resources.length} resources verified)`);
  console.log("- offline tools/call graceful error: OK");
} finally {
  child.kill("SIGTERM");
  if (stderr.trim()) {
    console.error("stderr:", stderr.trim());
  }
}
