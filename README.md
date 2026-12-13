# Sunveil Interactive Kanban

[![Latest Release](https://img.shields.io/github/v/release/HeyTaxx/Sunveil-Interactive-Kanban?style=flat-square&color=5e6ad2)](https://github.com/HeyTaxx/Sunveil-Interactive-Kanban/releases)
[![Docker GHCR](https://img.shields.io/badge/Docker-GHCR-2496ED?style=flat-square&logo=docker&logoColor=white)](https://github.com/HeyTaxx/Sunveil-Interactive-Kanban/pkgs/container/sunveil-interactive-kanban)
[![Build Windows EXE](https://img.shields.io/github/actions/workflow/status/HeyTaxx/Sunveil-Interactive-Kanban/release.yml?style=flat-square&label=Windows%20Build)](https://github.com/HeyTaxx/Sunveil-Interactive-Kanban/actions/workflows/release.yml)
[![Zero Dependencies](https://img.shields.io/badge/npm%20dependencies-0-22c55e?style=flat-square)](https://github.com/HeyTaxx/Sunveil-Interactive-Kanban)
[![License: MIT](https://img.shields.io/badge/License-MIT-71717a?style=flat-square)](LICENSE)

A fast, self-hostable workspace that combines a **Kanban board**, a **per-card infinite Mindmap & Whiteboard**, **real-time collaboration**, and a built-in **MCP server** for AI assistants.

Zero external npm runtime dependencies. Runs via Docker (`linux/amd64` & `linux/arm64`), plain Node.js, or as a standalone Windows desktop app.

---

## Screenshots

### Kanban Board
*Drag-and-drop columns and cards, inline quick-add, swimlanes, List/Calendar/Analytics views, and multi-board workspaces.*
![Kanban Board](docs/screenshots/kanban-board.png)

### Visual Mindmap & Whiteboard Canvas
*Double-click any card to open its dedicated infinite canvas with thought bubbles, code blocks, tables, text-to-diagram generator, presentation mode, and sketch/clean drawing tools.*
![Mindmap Canvas](docs/screenshots/mindmap-view.png)

### Model Context Protocol (MCP) & AI Integration
*Connect Claude Desktop, Antigravity, or Cursor so AI assistants can read, create, and organize cards and mindmaps live.*
![MCP Integration](docs/screenshots/mcp-integration.png)

---

## What It Does

- **Kanban & Views:** Drag-and-drop columns and cards, inline quick-add, swimlanes (by priority or assignee), List view, Calendar view, and Sprint Analytics.
- **Rich Task Cards:** Markdown descriptions, checklists, tags, cover images, due dates, dependencies (`Blocked by`), recurring cards, templates, comments, focus timer, and `Shift + Click` bulk editing.
- **Per-Card Mindmap & Whiteboard:** Double-click any card to open its own infinite canvas with thought bubbles, code blocks, editable tables, text-to-diagram generator, presentation mode, Excalidraw-style sketch/clean drawing tools, smart guides, minimap, and PNG/SVG export.
- **Multi-Board & Real-Time Sync:** Switch between multiple boards, share via LAN or public URL with live cursors and Server-Sent Events (SSE), or generate read-only guest links.
- **Integrations & AI (MCP):** Native Model Context Protocol server (`mcp-server.js`) for Claude Desktop, Cursor, and Antigravity, plus GitHub Projects v2, Gitea issue import, and Discord webhooks.
- **Themes & Focus:** 4 board themes (Obsidian, Warm Charcoal, Midnight Slate, Paper Light), Light/Dark canvas toggle, and `F` Focus/Zen mode.

---

## Quick Start

### Option 1: Docker One-Liner (GitHub Packages / GHCR)
Runs on x86_64 servers and ARM64 (Raspberry Pi, Apple Silicon):
```bash
docker run -d \
  --name sunveil-kanban \
  -p 40293:40293 \
  -v sunveil-data:/app/data \
  --restart unless-stopped \
  ghcr.io/heytaxx/sunveil-interactive-kanban:latest
```
Open `http://localhost:40293` in your browser.

### Option 2: Docker Compose
```bash
git clone https://github.com/HeyTaxx/Sunveil-Interactive-Kanban.git
cd Sunveil-Interactive-Kanban
docker compose up -d
```

### Option 3: Windows Desktop App (`.exe`)
Download the latest `Sunveil-v*-win-x64.zip` from [GitHub Releases](https://github.com/HeyTaxx/Sunveil-Interactive-Kanban/releases), unzip it, and double-click `Sunveil.exe`.
To connect `Sunveil.exe` to a self-hosted server instead of local storage, create `data/remote_server.txt` containing your server URL (for example `http://YOUR-SERVER-IP:40293`). If the server is offline, `Sunveil.exe` automatically falls back to local mode.

### Option 4: Plain Node.js (macOS, Linux, Windows)
Requires Node.js 18+:
```bash
git clone https://github.com/HeyTaxx/Sunveil-Interactive-Kanban.git
cd Sunveil-Interactive-Kanban

# Desktop / Local mode
node server.js

# Or permanent 24/7 server mode
SUNVEIL_SERVER=true node server.js
```
On Linux/macOS you can also use `./server.sh start | status | logs | stop`.

---

## Configuration (Environment Variables)

| Variable | Default | Description |
| :--- | :--- | :--- |
| `PORT` | `40293` | HTTP server port. |
| `SUNVEIL_SERVER` | `false` | Set to `true` for 24/7 server mode (disables desktop auto-shutdown). |
| `SUNVEIL_PASSWORD` | *(none)* | Optional admin password. If omitted in server mode, you set it on first browser login. |
| `ALLOWED_HOSTS` | `*` | Comma-separated list of allowed `Host` headers, or `*`. |
| `NODE_ENV` | `development` | Set to `production` behind reverse proxies (Nginx, Caddy, Cloudflare). |

---

## AI Assistant Setup (MCP)

Sunveil ships with a standalone stdio MCP server (`mcp-server.js`) exposing 10 tools (`kanban_get_board`, `kanban_list_columns`, `kanban_list_cards`, `kanban_get_card`, `kanban_create_card`, `kanban_move_card`, `kanban_update_card`, `kanban_delete_card`, `kanban_add_mindmap_node`, `kanban_create_column`).

Add this to your Claude Desktop, Cursor, or Antigravity MCP config:

```json
{
  "mcpServers": {
    "sunveil-kanban": {
      "command": "node",
      "args": ["/path/to/Sunveil-Interactive-Kanban/mcp-server.js"],
      "env": {
        "SUNVEIL_SERVER_URL": "http://localhost:40293"
      }
    }
  }
}
```
> Omit `env` if you only use local disk storage. When `SUNVEIL_SERVER_URL` is set, MCP updates sync live to all connected browsers via SSE.

---

## Keyboard Shortcuts

| Shortcut | Action |
| :--- | :--- |
| `Ctrl + K` | Open Command Palette & cross-board search |
| `F` | Toggle Focus / Zen Mode |
| `Shift + Click` | Bulk-select Kanban cards |
| `C` or `Home` | Center Mindmap canvas on main card |
| `1`–`0` / `V`, `H`, `P`, `A`, `E`, `B`, `L` | Whiteboard & Mindmap tools (Select, Pan, Shapes, Pen, Arrow, Eraser, Bubble, Laser) |
| `Ctrl + Z` / `Ctrl + Y` | Undo / Redo on canvas |
| `Ctrl + V` | Paste screenshot or image onto canvas |
| `Esc` | Return to Kanban board / exit Zen or Presentation mode |

---

## Security & Architecture

- **Zero npm runtime dependencies** — pure Node.js standard library (`http`, `fs`, `crypto`, `zlib`).
- **Scrypt password hashing** with timing-safe comparisons and automatic brute-force rate limiting.
- **Room-isolated SSE** so multi-board real-time traffic stays scoped to each board.
- **Daily compressed backups** stored in `data/backups/` and built-in error logging in `data/sunveil-errors.log`.

---

## Project & License

Built by [BlueStyle](https://bluestyle.dev/).
Licensed under the **MIT License** — see [LICENSE](LICENSE).
