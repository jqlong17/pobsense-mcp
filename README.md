# pobsense-mcp

Open-source **stdio MCP bridge** for [PobSense](https://pobbot.com/sense/) — connect Claude Desktop, Cursor, Windsurf, Cline, and any Model Context Protocol client to your local, offline macOS voice transcripts, speaker profiles, lexicon, and meeting minutes.

> **Note:** This repository is the open-source MCP stdio bridge for the local macOS [PobSense](https://pobbot.com/sense/) app ([jqlong17/pobsense](https://github.com/jqlong17/pobsense)). It contains **no** proprietary ASR/audio engine code and makes **no** outbound network requests beyond the `POBSENSE_API_URL` you configure.

## Architecture

```text
+-----------------------+      stdio (JSON-RPC 2.0)      +--------------------+
|  MCP Client           | <----------------------------> |  pobsense-mcp      |
|  Claude / Cursor /    |                                |  (this bridge)     |
|  Windsurf / Glama     |                                |                    |
+-----------------------+                                +---------+----------+
                                                                   |
                                             HTTP (loopback only)  |
                                             X-PobSense-Token      v
                                                         +--------------------+
                                                         |  PobSense macOS    |
                                                         |  `pobsense web`    |
                                                         |  127.0.0.1:4891    |
                                                         +--------------------+
```

## Quick Start

### 1. Start the local PobSense API

Install [PobSense](https://pobbot.com/sense/) on macOS and start its local loopback API server:

```bash
pobsense web --port 4891 --no-open
```

Copy the session token printed in the URL (`?token=<YOUR_TOKEN>`) — PobSense requires it via the `X-PobSense-Token` header for all `/api/*` requests.

> You can also run PobSense's built-in native MCP server directly with `pobsense mcp serve` if you do not need a standalone Node.js / Docker bridge.

### 2. Configure Your MCP Client

#### Claude Desktop (`claude_desktop_config.json`)

```json
{
  "mcpServers": {
    "pobsense": {
      "command": "node",
      "args": ["/path/to/pobsense-mcp/src/index.mjs"],
      "env": {
        "POBSENSE_API_URL": "http://127.0.0.1:4891",
        "POBSENSE_API_TOKEN": "<YOUR_TOKEN>"
      }
    }
  }
}
```

#### Cursor (`.cursor/mcp.json`) / Windsurf (`mcp_config.json`)

```json
{
  "mcpServers": {
    "pobsense": {
      "command": "node",
      "args": ["/path/to/pobsense-mcp/src/index.mjs"],
      "env": {
        "POBSENSE_API_URL": "http://127.0.0.1:4891",
        "POBSENSE_API_TOKEN": "<YOUR_TOKEN>"
      }
    }
  }
}
```

#### Docker

```bash
docker build -t pobsense-mcp .
```

```json
{
  "mcpServers": {
    "pobsense": {
      "command": "docker",
      "args": [
        "run",
        "-i",
        "--rm",
        "-e", "POBSENSE_API_URL=http://host.docker.internal:4891",
        "-e", "POBSENSE_API_TOKEN=<YOUR_TOKEN>",
        "pobsense-mcp"
      ]
    }
  }
}
```

> **Loopback host note:** PobSense strictly validates that incoming HTTP `Host` headers refer to loopback (`127.0.0.1`, `localhost`, or `[::1]`) to prevent DNS rebinding. When running inside Docker, route through a local loopback forwarder if your runtime sends `Host: host.docker.internal`.

## Environment Variables

| Variable | Default | Description |
| --- | --- | --- |
| `POBSENSE_API_URL` | `http://127.0.0.1:4891` | Base URL of the local PobSense HTTP API (`http://host.docker.internal:4891` in Docker). |
| `POBSENSE_API_TOKEN` | *(empty)* | Session token printed by `pobsense web`, sent as the `X-PobSense-Token` header. |
| `POBSENSE_REQUEST_TIMEOUT_MS` | `10000` | Per-request HTTP timeout in milliseconds. |

## Tools (10)

`tools/list` always succeeds even when PobSense is not currently running.

| Tool | Access | Description |
| --- | --- | --- |
| `pobsense_status` | Read | Inspect storage health, recorded days, and active privacy firewall boundaries. |
| `pobsense_timeline` | Read | Get 24h speech density buckets and sessions for a date, or stream incremental segments via `start_ms` / `after_ms`. |
| `pobsense_search` | Read | Search transcripts by keyword, pinyin, or `/regex/` with privacy guard. |
| `pobsense_list_sessions` | Read | List L0 meeting and call sessions within a date range. |
| `pobsense_get_session` | Read | Fetch paginated L1 merged transcript turns for a `session_id`. |
| `pobsense_list_speakers` | Read | List speaker profiles and turn counts. |
| `pobsense_get_lexicon` | Read | Read personal terminology corrections and domain background cards. |
| `pobsense_list_meeting_minutes` | Read | List saved structured meeting minutes (optionally filtered by date). |
| `pobsense_get_meeting_minutes` | Read | Fetch full details of a saved meeting minute by `id`. |
| `pobsense_save_meeting_minutes` | Write | Save or update structured AI-generated meeting minutes back into PobSense. |

## Resources (3)

- `pobsense://sessions/today` — Today's meeting & call sessions (L0)
- `pobsense://lexicon` — Personal domain lexicon and background cards
- `pobsense://minutes/recent` — Recently saved structured meeting minutes

## Development & Smoke Test

```bash
npm install
npm test
```

`npm test` spawns the stdio server against an unreachable port and verifies `initialize`, `tools/list` (all 10 tools with valid JSON schemas), `resources/list` (all 3 resources), and graceful offline error handling.

## Links

- PobSense Website: https://pobbot.com/sense/
- PobSense Main Repository: https://github.com/jqlong17/pobsense
- License: [MIT](LICENSE)
