# Sunveil Interactive Kanban

A fast, self-hostable workspace that combines a **Kanban board**, a **per-card infinite Mindmap & Whiteboard**, **real-time collaboration**, and a built-in **MCP server** for AI assistants.

Zero external npm runtime dependencies. Runs on plain Node.js, Docker, or as a standalone Windows desktop app.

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

Choose the option that fits you best:

### Option 1: Docker (Recommended for Servers / Self-Hosting)
```bash
git clone https://github.com/HeyTaxx/Sunveil-Interactive-Kanban.git
cd Sunveil-Interactive-Kanban
docker compose up -d
```
Open `http://localhost:40293` in your browser. All boards, backups, and settings are persisted in `./data`.

### Option 2: Node.js (macOS, Linux, Windows)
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

### Option 3: Windows Desktop Launcher
Double-click `Sunveil.exe` (or `Start-Kanban.cmd`) to run Sunveil in a dedicated desktop window.
To point `Sunveil.exe` at a self-hosted server instead of local storage, create `data/remote_server.txt` containing your server URL (for example `http://YOUR-SERVER-IP:40293`).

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
