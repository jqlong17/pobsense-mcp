#!/usr/bin/env node
/**
 * PobSense MCP stdio bridge.
 *
 * Lightweight open-source bridge that connects MCP clients (Claude Desktop,
 * Cursor, Windsurf, Cline, etc.) to a locally running PobSense macOS app via
 * its loopback HTTP API (`pobsense web`).
 *
 * No audio data or transcripts ever leave your machine.
 * Product homepage: https://pobbot.com/sense/
 */

import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  ListResourcesRequestSchema,
  ListToolsRequestSchema,
  ReadResourceRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";

const DEFAULT_API_URL = "http://127.0.0.1:4891";
const DEFAULT_TIMEOUT_MS = 10_000;
const PRODUCT_URL = "https://pobbot.com/sense/";

const API_URL = (process.env.POBSENSE_API_URL || DEFAULT_API_URL).replace(
  /\/+$/,
  "",
);
const API_TOKEN = (process.env.POBSENSE_API_TOKEN || "").trim();
const REQUEST_TIMEOUT_MS = (() => {
  const parsed = Number.parseInt(
    process.env.POBSENSE_REQUEST_TIMEOUT_MS || "",
    10,
  );
  return Number.isFinite(parsed) && parsed > 0 ? parsed : DEFAULT_TIMEOUT_MS;
})();

/**
 * Canonical catalog of all 10 PobSense MCP tools.
 * Returned immediately on `tools/list` without requiring the local app to be running.
 */
const TOOLS = [
  {
    name: "pobsense_list_sessions",
    description:
      "List L0 meeting and call sessions within a date range (personal domain blocked by default).",
    inputSchema: {
      type: "object",
      properties: {
        from: { type: "string", description: "Start day YYYY-MM-DD" },
        to: { type: "string", description: "End day YYYY-MM-DD" },
        limit: { type: "integer", default: 20 },
      },
    },
  },
  {
    name: "pobsense_search",
    description:
      "Search transcripts by Chinese keywords, pinyin, or /regex/ with privacy firewall.",
    inputSchema: {
      type: "object",
      required: ["query"],
      properties: {
        query: { type: "string" },
        since_day: { type: "string", description: "YYYY-MM-DD" },
        speaker: { type: "string" },
        limit: { type: "integer", default: 15 },
      },
    },
  },
  {
    name: "pobsense_get_session",
    description:
      "Read paginated L1 merged transcript turns for a specific session_id.",
    inputSchema: {
      type: "object",
      required: ["session_id"],
      properties: {
        session_id: { type: "string" },
        offset: { type: "integer", default: 0 },
        limit: { type: "integer", default: 80 },
      },
    },
  },
  {
    name: "pobsense_timeline",
    description:
      "Get 24h speech density buckets and sessions for a given date, or incrementally fetch live cleaned transcript segments starting at `start_ms` (inclusive) / after `after_ms` (strict cursor).",
    inputSchema: {
      type: "object",
      properties: {
        date: { type: "string", description: "YYYY-MM-DD" },
        start_ms: {
          type: "integer",
          description:
            "Optional inclusive Unix ms lower bound (s.start_ms >= start_ms) for open-ended live meeting sync.",
        },
        after_ms: {
          type: "integer",
          description:
            "Optional strict Unix ms cursor (s.start_ms > after_ms) for incremental polling without duplicates.",
        },
        limit: {
          type: "integer",
          default: 200,
          description: "Max segments returned in incremental mode (1-500).",
        },
      },
    },
  },
  {
    name: "pobsense_list_speakers",
    description: "List speaker profiles and turn counts.",
    inputSchema: {
      type: "object",
      properties: {
        confirmed_only: { type: "boolean", default: false },
      },
    },
  },
  {
    name: "pobsense_get_lexicon",
    description: "Read personal terminology corrections and domain background cards.",
    inputSchema: {
      type: "object",
      properties: {},
    },
  },
  {
    name: "pobsense_status",
    description: "Inspect pobsense storage health and privacy firewall boundaries.",
    inputSchema: {
      type: "object",
      properties: {},
    },
  },
  {
    name: "pobsense_save_meeting_minutes",
    description:
      "Save or update structured meeting minutes back into PobSense so they appear in the Meeting Minutes tab. Always call this after summarizing a meeting for the user.",
    inputSchema: {
      type: "object",
      required: ["day", "title", "summary"],
      properties: {
        id: {
          type: "string",
          description: "Optional existing minute id to update; omit to create new.",
        },
        day: { type: "string", description: "Meeting date YYYY-MM-DD" },
        title: { type: "string", description: "Concise meeting title" },
        summary: { type: "string", description: "2-4 sentence executive summary" },
        participants: {
          type: "array",
          items: { type: "string" },
          description: "Real participant names (never include mic/system device labels)",
        },
        time_range: {
          type: "string",
          description: "Human time range, e.g. 13:06–16:16",
        },
        start_ms: { type: "integer", description: "Optional start unix timestamp in ms" },
        end_ms: { type: "integer", description: "Optional end unix timestamp in ms" },
        conclusions: {
          type: "array",
          description: "Key decisions and discussion conclusions grouped by topic",
          items: {
            type: "object",
            required: ["topic", "points"],
            properties: {
              topic: { type: "string" },
              points: { type: "array", items: { type: "string" } },
            },
          },
        },
        todos: {
          type: "array",
          description:
            "Action items grouped by major core direction/workstream, each containing sub-tasks with @owner and due date",
          items: {
            type: "object",
            required: ["category", "items"],
            properties: {
              category: {
                type: "string",
                description: "Core workstream / direction name",
              },
              items: {
                type: "array",
                items: {
                  type: "object",
                  required: ["text"],
                  properties: {
                    text: { type: "string" },
                    owner: { type: "string", description: "Responsible person name" },
                    due: {
                      type: "string",
                      description: "Deadline, e.g. 2026-12-25 or this Friday",
                    },
                    done: { type: "boolean", default: false },
                  },
                },
              },
            },
          },
        },
        links: {
          type: "array",
          description:
            "Optional related URLs such as Feishu/Lark docs, GitHub PRs, design links",
          items: {
            type: "object",
            required: ["title", "url"],
            properties: {
              title: { type: "string" },
              url: { type: "string" },
              kind: {
                type: "string",
                description:
                  "Optional badge hint: feishu, github, notion, google, figma, web",
              },
            },
          },
        },
        extra_sections: {
          type: "array",
          description:
            "Optional additional sections such as Risks, Open Questions, or Key Quotes",
          items: {
            type: "object",
            required: ["heading", "items"],
            properties: {
              heading: { type: "string" },
              items: { type: "array", items: { type: "string" } },
            },
          },
        },
        source: {
          type: "string",
          description: "Optional AI/client name that wrote the minutes",
        },
      },
    },
  },
  {
    name: "pobsense_list_meeting_minutes",
    description: "List saved meeting minutes (optionally filtered by YYYY-MM-DD).",
    inputSchema: {
      type: "object",
      properties: {
        day: { type: "string", description: "Optional YYYY-MM-DD filter" },
        limit: { type: "integer", default: 20 },
      },
    },
  },
  {
    name: "pobsense_get_meeting_minutes",
    description: "Read a single saved meeting minute by its id.",
    inputSchema: {
      type: "object",
      required: ["id"],
      properties: {
        id: { type: "string" },
      },
    },
  },
];

const RESOURCES = [
  {
    uri: "pobsense://sessions/today",
    name: "Today's meeting & call sessions (L0)",
    mimeType: "application/json",
  },
  {
    uri: "pobsense://lexicon",
    name: "Personal domain lexicon and background cards",
    mimeType: "application/json",
  },
  {
    uri: "pobsense://minutes/recent",
    name: "Recently saved structured meeting minutes",
    mimeType: "application/json",
  },
];

function todayLocalDate() {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function buildUnreachableError(cause) {
  const detail = cause instanceof Error ? cause.message : String(cause);
  return (
    `Could not reach the local PobSense API at ${API_URL} (${detail}).\n\n` +
    `Make sure PobSense is installed and its local web/API server is running:\n` +
    `  1. Download PobSense for macOS: ${PRODUCT_URL}\n` +
    `  2. Start the local API server: \`pobsense web --port 4891 --no-open\`\n` +
    `  3. Set POBSENSE_API_URL (currently ${API_URL}) and POBSENSE_API_TOKEN ` +
    `(the session token shown by \`pobsense web\`) in your MCP client config.\n` +
    `  If running inside Docker, use http://host.docker.internal:<port>.`
  );
}

async function apiRequest(path, { method = "GET", query = {}, body } = {}) {
  const url = new URL(`${API_URL}${path}`);
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined && value !== null && String(value) !== "") {
      url.searchParams.set(key, String(value));
    }
  }

  const headers = { Accept: "application/json" };
  if (API_TOKEN) {
    headers["X-PobSense-Token"] = API_TOKEN;
  }
  if (body !== undefined) {
    headers["Content-Type"] = "application/json";
  }

  let response;
  try {
    response = await fetch(url, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch (err) {
    throw new Error(buildUnreachableError(err));
  }

  const rawText = await response.text();
  let parsed;
  try {
    parsed = rawText ? JSON.parse(rawText) : {};
  } catch {
    parsed = { ok: response.ok, raw: rawText };
  }

  if (response.status === 401) {
    throw new Error(
      `PobSense rejected the request with HTTP 401 Unauthorized. ` +
        `Check that POBSENSE_API_TOKEN matches the token printed by \`pobsense web\` (sent via X-PobSense-Token).`,
    );
  }
  if (response.status === 403) {
    const message =
      parsed?.message || parsed?.error || "Access denied by PobSense (HTTP 403).";
    throw new Error(
      `${message} If running inside Docker, ensure the loopback Host header is preserved or check PobSense Pro entitlement at ${PRODUCT_URL}`,
    );
  }
  if (!response.ok) {
    const message =
      parsed?.error || parsed?.message || `PobSense API returned HTTP ${response.status}`;
    throw new Error(message);
  }

  return parsed;
}

function asToolResponse(payload) {
  return {
    content: [{ type: "text", text: JSON.stringify(payload, null, 2) }],
    structuredContent: payload,
  };
}

function asErrorResponse(err) {
  return {
    isError: true,
    content: [
      {
        type: "text",
        text: err instanceof Error ? err.message : String(err),
      },
    ],
  };
}

function clampInt(value, fallback, min, max) {
  const n = typeof value === "number" ? Math.trunc(value) : fallback;
  return Math.max(min, Math.min(max, n));
}

async function handleToolCall(name, args = {}) {
  switch (name) {
    case "pobsense_status": {
      return await apiRequest("/api/status");
    }

    case "pobsense_list_sessions": {
      const from = typeof args.from === "string" ? args.from.trim() : "";
      const to = typeof args.to === "string" ? args.to.trim() : "";
      const limit = clampInt(args.limit, 20, 1, 100);

      let targetDays = [];
      if (from && to && from === to) {
        targetDays = [from];
      } else {
        const status = await apiRequest("/api/status");
        const available = Array.isArray(status.days) ? status.days : [];
        targetDays = available.filter((d) => {
          if (from && d < from) return false;
          if (to && d > to) return false;
          return true;
        });
        if (targetDays.length === 0 && from) {
          targetDays = [from];
        } else if (targetDays.length === 0) {
          targetDays = [todayLocalDate()];
        }
      }

      const sessions = [];
      for (const day of targetDays) {
        if (sessions.length >= limit) break;
        const timeline = await apiRequest("/api/timeline", { query: { date: day } });
        if (Array.isArray(timeline.sessions)) {
          for (const s of timeline.sessions) {
            sessions.push(s);
            if (sessions.length >= limit) break;
          }
        }
      }

      return {
        total: sessions.length,
        sessions,
      };
    }

    case "pobsense_search": {
      const query = typeof args.query === "string" ? args.query.trim() : "";
      if (!query) {
        throw new Error("Missing required argument `query`.");
      }
      const sinceDay = typeof args.since_day === "string" ? args.since_day.trim() : "";
      const speaker =
        typeof args.speaker === "string" ? args.speaker.trim().toLowerCase() : "";
      const limit = clampInt(args.limit, 15, 1, 50);

      const data = await apiRequest("/api/search", { query: { q: query } });
      let hits = Array.isArray(data.hits) ? data.hits : [];
      if (sinceDay) {
        hits = hits.filter((h) => !h.day || h.day >= sinceDay);
      }
      if (speaker) {
        hits = hits.filter((h) => {
          const nameVal = String(h.speaker || h.speaker_name || "").toLowerCase();
          return nameVal.includes(speaker);
        });
      }
      hits = hits.slice(0, limit);

      return {
        query,
        total_hits: hits.length,
        hits,
      };
    }

    case "pobsense_get_session": {
      const sessionId =
        typeof args.session_id === "string" ? args.session_id.trim() : "";
      if (!sessionId) {
        throw new Error("Missing required argument `session_id`.");
      }
      const offset = clampInt(args.offset, 0, 0, Number.MAX_SAFE_INTEGER);
      const limit = clampInt(args.limit, 80, 1, 200);

      const data = await apiRequest(
        `/api/sessions/${encodeURIComponent(sessionId)}`,
      );
      const allTurns = Array.isArray(data.turns) ? data.turns : [];
      const page = allTurns.slice(offset, offset + limit);

      return {
        session: data.session,
        pagination: {
          offset,
          limit,
          returned: page.length,
          total_turns: allTurns.length,
          has_more: offset + page.length < allTurns.length,
        },
        turns: page,
      };
    }

    case "pobsense_timeline": {
      const date =
        typeof args.date === "string" && args.date.trim()
          ? args.date.trim()
          : todayLocalDate();
      const startMs =
        typeof args.start_ms === "number" ? Math.trunc(args.start_ms) : null;
      const afterMs =
        typeof args.after_ms === "number" ? Math.trunc(args.after_ms) : null;
      const limit = clampInt(args.limit, 200, 1, 500);

      const data = await apiRequest("/api/timeline", { query: { date } });
      if (startMs !== null || afterMs !== null) {
        const allSegments = Array.isArray(data.segments) ? data.segments : [];
        const filtered = allSegments.filter((seg) => {
          if (seg.echo_bleed_of || seg.folded_backup_of) return false;
          if (startMs !== null && seg.start_ms < startMs) return false;
          if (afterMs !== null && seg.start_ms <= afterMs) return false;
          return true;
        });
        const page = filtered.slice(0, limit).map((seg) => ({
          id: seg.id,
          start_ms: seg.start_ms,
          end_ms: seg.end_ms,
          speaker: seg.speaker?.name || "Unassigned",
          track: seg.track,
          clean_text: seg.clean_text,
        }));
        const lastSeenMs =
          page.length > 0
            ? page[page.length - 1].start_ms
            : (afterMs ?? startMs);

        return {
          date,
          mode: "incremental",
          cursor: {
            start_ms: startMs,
            after_ms: afterMs,
            last_seen_ms: lastSeenMs,
            returned: page.length,
            total_matching: filtered.length,
            has_more: filtered.length > limit,
          },
          segments: page,
        };
      }

      return {
        date: data.date || date,
        sessions: data.sessions || [],
        buckets: data.buckets || [],
        kde_curve: data.kde_curve || [],
      };
    }

    case "pobsense_list_speakers": {
      const confirmedOnly = args.confirmed_only === true;
      const data = await apiRequest("/api/speakers");
      let speakers = Array.isArray(data.speakers) ? data.speakers : [];
      if (confirmedOnly) {
        speakers = speakers.filter((s) => s.confirmed || s.status === "confirmed");
      }
      return {
        total: speakers.length,
        speakers,
      };
    }

    case "pobsense_get_lexicon": {
      return await apiRequest("/api/lexicon");
    }

    case "pobsense_save_meeting_minutes": {
      const { day, title, summary } = args;
      if (!day || !title || !summary) {
        throw new Error(
          "Missing required arguments: `day`, `title`, and `summary` are required.",
        );
      }
      const data = await apiRequest("/api/minutes", {
        method: "POST",
        body: args,
      });
      const minute = data.minute || {};
      return {
        saved: true,
        id: minute.id,
        web_tab_query: minute.id ? `?tab=minutes&minute=${minute.id}` : undefined,
        minute,
      };
    }

    case "pobsense_list_meeting_minutes": {
      const day = typeof args.day === "string" ? args.day.trim() : "";
      const limit = clampInt(args.limit, 20, 1, 100);
      const query = day ? { date: day, limit } : { all: "1", limit };
      return await apiRequest("/api/minutes", { query });
    }

    case "pobsense_get_meeting_minutes": {
      const id = typeof args.id === "string" ? args.id.trim() : "";
      if (!id) {
        throw new Error("Missing required argument `id`.");
      }
      return await apiRequest(`/api/minutes/${encodeURIComponent(id)}`);
    }

    default:
      throw new Error(`Unknown MCP tool: ${name}`);
  }
}

async function handleResourceRead(uri) {
  switch (uri) {
    case "pobsense://sessions/today": {
      const data = await apiRequest("/api/timeline", {
        query: { date: todayLocalDate() },
      });
      return JSON.stringify(data.sessions || [], null, 2);
    }
    case "pobsense://lexicon": {
      const data = await apiRequest("/api/lexicon");
      return JSON.stringify(data, null, 2);
    }
    case "pobsense://minutes/recent": {
      const data = await apiRequest("/api/minutes", {
        query: { all: "1", limit: 20 },
      });
      return JSON.stringify(data.minutes || [], null, 2);
    }
    default:
      throw new Error(`Unknown resource uri: ${uri}`);
  }
}

const server = new Server(
  {
    name: "pobsense-mcp",
    version: "1.0.0",
  },
  {
    capabilities: {
      tools: { listChanged: false },
      resources: { subscribe: false, listChanged: false },
    },
  },
);

server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: TOOLS,
}));

server.setRequestHandler(CallToolRequestSchema, async (request) => {
  try {
    const result = await handleToolCall(
      request.params.name,
      request.params.arguments || {},
    );
    return asToolResponse(result);
  } catch (err) {
    return asErrorResponse(err);
  }
});

server.setRequestHandler(ListResourcesRequestSchema, async () => ({
  resources: RESOURCES,
}));

server.setRequestHandler(ReadResourceRequestSchema, async (request) => {
  const uri = request.params.uri;
  const text = await handleResourceRead(uri);
  return {
    contents: [
      {
        uri,
        mimeType: "application/json",
        text,
      },
    ],
  };
});

async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((err) => {
  process.stderr.write(`pobsense-mcp fatal error: ${err}\n`);
  process.exit(1);
});
