#!/usr/bin/env node
/**
 * Sunveil Kanban - Full Model Context Protocol (MCP) Server
 *
 * Provides a complete MCP stdio interface (20 tools) for AI assistants
 * (Claude Desktop, Antigravity, Cursor, etc.) to manage multiple boards,
 * columns, cards (including full text/metadata/checklists), and mindmap nodes
 * (create, edit text, move x/y, connect, delete).
 *
 * Automatically forwards calls to a remote Sunveil server when
 * SUNVEIL_SERVER_URL or data/remote_server.txt is configured.
 */

const fs = require('fs');
const path = require('path');
const http = require('http');
const https = require('https');
const readline = require('readline');

const BASE_DIR = __dirname;
const DATA_DIR = path.join(BASE_DIR, 'data');
const DATA_FILE = path.join(DATA_DIR, 'kanban_data.json');
const BOARDS_DIR = path.join(DATA_DIR, 'boards');
const BOARDS_INDEX_FILE = path.join(DATA_DIR, 'boards_index.json');
const REMOTE_CFG_FILE = path.join(DATA_DIR, 'remote_server.txt');
const MCP_TOKEN_FILE = path.join(DATA_DIR, 'mcp_token.json');

let cachedBearerToken = '';

function detectMcpToken() {
  if (process.env.SUNVEIL_MCP_TOKEN && process.env.SUNVEIL_MCP_TOKEN.trim()) {
    return process.env.SUNVEIL_MCP_TOKEN.trim();
  }
  try {
    if (fs.existsSync(MCP_TOKEN_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(MCP_TOKEN_FILE, 'utf8'));
      if (parsed && typeof parsed.token === 'string' && parsed.token.trim()) {
        return parsed.token.trim();
      }
    }
  } catch (e) {}
  return '';
}

function sanitizeBoardId(boardId) {
  if (boardId && typeof boardId === 'string') {
    const safe = boardId.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 50);
    if (safe) return safe;
  }
  return 'main';
}

function resolveBoardFile(boardId) {
  const safe = sanitizeBoardId(boardId);
  if (safe !== 'main') return path.join(BOARDS_DIR, `${safe}.json`);
  const mainBoard = path.join(BOARDS_DIR, 'main.json');
  return fs.existsSync(mainBoard) ? mainBoard : DATA_FILE;
}

function getBoardsIndex() {
  try {
    if (fs.existsSync(BOARDS_INDEX_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(BOARDS_INDEX_FILE, 'utf8'));
      if (Array.isArray(parsed)) return parsed;
    }
  } catch (e) {}
  return [{ id: 'main', title: 'Project Workspace', color: '#5e6ad2', createdAt: Date.now() }];
}

function saveBoardsIndex(list) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const tmp = BOARDS_INDEX_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(list, null, 2), 'utf8');
  fs.renameSync(tmp, BOARDS_INDEX_FILE);
}

function getBoardData(boardId = 'main') {
  const targetFile = resolveBoardFile(boardId);
  try {
    if (!fs.existsSync(targetFile)) {
      const defaultData = {
        title: 'Project Workspace',
        columns: [
          { id: 'col-1', title: 'Ideas & Concepts', color: '#5e6ad2', updatedAt: Date.now() },
          { id: 'col-2', title: 'In Progress', color: '#38bdf8', updatedAt: Date.now() },
          { id: 'col-3', title: 'Review & Testing', color: '#eab308', updatedAt: Date.now() },
          { id: 'col-4', title: 'Done', color: '#22c55e', updatedAt: Date.now() }
        ],
        cards: []
      };
      fs.mkdirSync(path.dirname(targetFile), { recursive: true });
      fs.writeFileSync(targetFile, JSON.stringify(defaultData, null, 2), 'utf8');
      return defaultData;
    }
    return JSON.parse(fs.readFileSync(targetFile, 'utf8'));
  } catch (err) {
    return { title: 'Project Workspace', columns: [], cards: [], error: err.message };
  }
}

function saveBoardData(data, boardId = 'main') {
  const targetFile = resolveBoardFile(boardId);
  try {
    data.updatedAt = Date.now();
    fs.mkdirSync(path.dirname(targetFile), { recursive: true });
    const tempFile = targetFile + '.tmp';
    fs.writeFileSync(tempFile, JSON.stringify(data, null, 2), 'utf8');
    fs.renameSync(tempFile, targetFile);
    return true;
  } catch (err) {
    console.error('Error saving board data:', err);
    return false;
  }
}

function detectRemoteServerUrl() {
  if (process.env.SUNVEIL_SERVER_URL) {
    return process.env.SUNVEIL_SERVER_URL.trim().replace(/\/+$/, '');
  }
  try {
    if (fs.existsSync(REMOTE_CFG_FILE)) {
      const raw = fs.readFileSync(REMOTE_CFG_FILE, 'utf8').trim().replace(/\/+$/, '');
      if (/^https?:\/\//i.test(raw)) return raw;
    }
  } catch (e) {}
  return '';
}

function remoteHttpRequest(baseUrl, method, urlPath, bodyObj = null, timeoutMs = 15000, extraHeaders = {}) {
  return new Promise((resolve, reject) => {
    try {
      const fullUrl = new URL(urlPath, baseUrl.endsWith('/') ? baseUrl : baseUrl + '/');
      const isHttps = fullUrl.protocol === 'https:';
      const payload = bodyObj ? JSON.stringify(bodyObj) : null;
      const headers = { 'Accept': 'application/json', ...extraHeaders };
      if (payload) {
        headers['Content-Type'] = 'application/json';
        headers['Content-Length'] = Buffer.byteLength(payload);
      }
      const mcpToken = detectMcpToken();
      if (mcpToken) {
        headers['X-MCP-Token'] = mcpToken;
        if (!headers['Authorization']) {
          headers['Authorization'] = `Bearer ${mcpToken}`;
        }
      } else if (cachedBearerToken && !headers['Authorization']) {
        headers['Authorization'] = `Bearer ${cachedBearerToken}`;
      }
      const req = (isHttps ? https : http).request({
        hostname: fullUrl.hostname,
        port: fullUrl.port || (isHttps ? 443 : 80),
        path: fullUrl.pathname + fullUrl.search,
        method,
        headers,
        timeout: timeoutMs
      }, (res) => {
        const chunks = [];
        res.on('data', d => { chunks.push(d); });
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          if (res.statusCode >= 200 && res.statusCode < 300) {
            try { resolve(JSON.parse(text)); } catch (e) { resolve({ ok: true }); }
          } else {
            const err = new Error(`HTTP ${res.statusCode}: ${text.slice(0, 200)}`);
            err.statusCode = res.statusCode;
            reject(err);
          }
        });
      });
      req.on('timeout', () => { req.destroy(); reject(new Error('Remote MCP timeout')); });
      req.on('error', reject);
      if (payload) req.write(payload);
      req.end();
    } catch (err) {
      reject(err);
    }
  });
}

async function ensureRemoteAuth(remoteUrl) {
  if (cachedBearerToken || detectMcpToken()) return;
  if (!process.env.SUNVEIL_PASSWORD) return;
  try {
    const loginRes = await remoteHttpRequest(remoteUrl, 'POST', '/api/auth/login', {
      password: process.env.SUNVEIL_PASSWORD
    });
    if (loginRes && loginRes.token) cachedBearerToken = loginRes.token;
  } catch (e) {}
}

// --------------------------------------------------------------------------
// MCP Tools Definition (20 Full-Control Tools)
// --------------------------------------------------------------------------
const BOARD_ID_PROP = { type: 'string', description: "Optional board ID (default: 'main'). Use kanban_list_boards to see available boards." };

const TOOLS = [
  {
    name: 'kanban_list_boards',
    description: 'List all available Kanban boards with their IDs, titles, and colors.',
    inputSchema: { type: 'object', properties: {}, required: [] }
  },
  {
    name: 'kanban_create_board',
    description: 'Create a new Kanban board workspace.',
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'Board title' },
        color: { type: 'string', description: 'Optional hex accent color' },
        template: { type: 'string', enum: ['standard', 'scrum', 'simple'], description: 'Optional column preset' }
      },
      required: ['title']
    }
  },
  {
    name: 'kanban_update_board',
    description: 'Update a board title, accent color, or theme (obsidian, charcoal, slate, light).',
    inputSchema: {
      type: 'object',
      properties: {
        boardId: BOARD_ID_PROP,
        title: { type: 'string', description: 'New board title' },
        color: { type: 'string', description: 'New accent color' },
        theme: { type: 'string', enum: ['obsidian', 'charcoal', 'slate', 'light'] }
      },
      required: []
    }
  },
  {
    name: 'kanban_delete_board',
    description: "Delete a Kanban board by ID (cannot delete 'main').",
    inputSchema: {
      type: 'object',
      properties: { boardId: { type: 'string', description: 'Board ID to delete' } },
      required: ['boardId']
    }
  },
  {
    name: 'kanban_get_board',
    description: 'Get the full Kanban board state, including title, all columns, cards, tags, and summary stats.',
    inputSchema: { type: 'object', properties: { boardId: BOARD_ID_PROP }, required: [] }
  },
  {
    name: 'kanban_list_columns',
    description: 'List all columns on a Kanban board with IDs, titles, colors, and card counts.',
    inputSchema: { type: 'object', properties: { boardId: BOARD_ID_PROP }, required: [] }
  },
  {
    name: 'kanban_create_column',
    description: 'Create a new column on a Kanban board.',
    inputSchema: {
      type: 'object',
      properties: {
        boardId: BOARD_ID_PROP,
        title: { type: 'string', description: 'Column title' },
        color: { type: 'string', description: 'Optional hex color' }
      },
      required: ['title']
    }
  },
  {
    name: 'kanban_update_column',
    description: 'Rename a column, change its color, set WIP limit, or collapse/expand it.',
    inputSchema: {
      type: 'object',
      properties: {
        boardId: BOARD_ID_PROP,
        columnId: { type: 'string', description: 'Column ID or current title' },
        title: { type: 'string', description: 'New column title' },
        color: { type: 'string', description: 'New hex color' },
        wipLimit: { type: 'number', description: 'WIP limit (0 for unlimited)' },
        collapsed: { type: 'boolean', description: 'Collapse state' }
      },
      required: ['columnId']
    }
  },
  {
    name: 'kanban_move_column',
    description: 'Move/reorder a column to a new 0-based position index on the board.',
    inputSchema: {
      type: 'object',
      properties: {
        boardId: BOARD_ID_PROP,
        columnId: { type: 'string', description: 'Column ID or title' },
        targetIndex: { type: 'number', description: 'Target 0-based column index' }
      },
      required: ['columnId', 'targetIndex']
    }
  },
  {
    name: 'kanban_delete_column',
    description: 'Delete a column. Optionally pass moveCardsToColumnId to move its cards instead of deleting them.',
    inputSchema: {
      type: 'object',
      properties: {
        boardId: BOARD_ID_PROP,
        columnId: { type: 'string', description: 'Column ID or title' },
        moveCardsToColumnId: { type: 'string', description: 'Optional destination column ID for existing cards' }
      },
      required: ['columnId']
    }
  },
  {
    name: 'kanban_list_cards',
    description: 'List cards on a board, optionally filtered by column or search query.',
    inputSchema: {
      type: 'object',
      properties: {
        boardId: BOARD_ID_PROP,
        columnId: { type: 'string', description: 'Optional column ID or title' },
        query: { type: 'string', description: 'Optional search substring' }
      },
      required: []
    }
  },
  {
    name: 'kanban_get_card',
    description: 'Get full details of a card, including description, checklist, tags, and all mindmap nodes/connections (embedded base64 image payloads are replaced with lightweight metadata so responses stay fast and well below the 16MB MCP frame limit).',
    inputSchema: {
      type: 'object',
      properties: {
        boardId: BOARD_ID_PROP,
        cardId: { type: 'string', description: 'Card ID (or exact card title)' },
        includeDrawings: { type: 'boolean', description: 'Include raw whiteboard drawing coordinates (defaults to false; text labels on shapes are always included)' },
        includeHtml: { type: 'boolean', description: 'Include raw sanitized rich HTML in mindmap nodes (defaults to false; verbatim plain text content is always included)' }
      },
      required: ['cardId']
    }
  },
  {
    name: 'kanban_create_card',
    description: 'Create a new card in any column with optional description, priority, dueDate, assignee, tags, and checklist.',
    inputSchema: {
      type: 'object',
      properties: {
        boardId: BOARD_ID_PROP,
        columnId: { type: 'string', description: 'Target column ID or title' },
        title: { type: 'string', description: 'Card title' },
        description: { type: 'string', description: 'Markdown description (also added to mindmap)' },
        priority: { type: 'string', enum: ['none', 'low', 'medium', 'high', 'urgent'] },
        dueDate: { type: 'string', description: 'YYYY-MM-DD due date' },
        assignee: { type: 'string', description: 'Assignee name' },
        tags: { type: 'array', items: { type: 'string' }, description: 'Tag names' },
        checklist: { type: 'array', items: { type: 'string' }, description: 'Initial checklist item texts' }
      },
      required: ['columnId', 'title']
    }
  },
  {
    name: 'kanban_update_card',
    description: 'Update any card text or property: title, description, priority, dueDate, assignee, tags, checklist, coverImage, blockedBy, recurrence, archived.',
    inputSchema: {
      type: 'object',
      properties: {
        boardId: BOARD_ID_PROP,
        cardId: { type: 'string', description: 'Card ID' },
        title: { type: 'string' },
        description: { type: 'string' },
        priority: { type: 'string', enum: ['none', 'low', 'medium', 'high', 'urgent'] },
        dueDate: { type: 'string' },
        assignee: { type: 'string' },
        tags: { type: 'array', items: { type: 'string' } },
        checklist: { type: 'array', items: { type: 'object' } },
        coverImage: { type: 'string' },
        blockedBy: { type: 'string' },
        recurrence: { type: 'string', enum: ['none', 'daily', 'weekly', 'monthly'] },
        archived: { type: 'boolean' }
      },
      required: ['cardId']
    }
  },
  {
    name: 'kanban_move_card',
    description: 'Move a card to another column and/or reorder its position index cleanly.',
    inputSchema: {
      type: 'object',
      properties: {
        boardId: BOARD_ID_PROP,
        cardId: { type: 'string', description: 'Card ID' },
        targetColumnId: { type: 'string', description: 'Destination column ID or title' },
        order: { type: 'number', description: 'Optional 0-based position index inside the target column' }
      },
      required: ['cardId', 'targetColumnId']
    }
  },
  {
    name: 'kanban_delete_card',
    description: 'Permanently delete a card by ID.',
    inputSchema: {
      type: 'object',
      properties: {
        boardId: BOARD_ID_PROP,
        cardId: { type: 'string', description: 'Card ID' }
      },
      required: ['cardId']
    }
  },
  {
    name: 'kanban_add_mindmap_node',
    description: 'Add a mindmap node (bubble, link, code, or table) to a card with optional position (x, y) and parentId connection.',
    inputSchema: {
      type: 'object',
      properties: {
        boardId: BOARD_ID_PROP,
        cardId: { type: 'string', description: 'Card ID' },
        title: { type: 'string', description: 'Node title' },
        content: { type: 'string', description: 'Node text or code content' },
        type: { type: 'string', enum: ['bubble', 'link', 'code', 'table'] },
        url: { type: 'string', description: 'URL if type is link' },
        rows: { type: 'array', description: '2D array of cell strings if type is table' },
        color: { type: 'string', description: 'Hex color' },
        x: { type: 'number', description: 'Optional world X coordinate (center is 4800)' },
        y: { type: 'number', description: 'Optional world Y coordinate (center is 4800)' },
        parentId: { type: 'string', description: "Optional node ID to connect from (defaults to 'center-root')" }
      },
      required: ['cardId', 'title']
    }
  },
  {
    name: 'kanban_update_mindmap_node',
    description: 'Edit a mindmap node text (title, content, url, rows), color, or move its position (x, y) on the canvas.',
    inputSchema: {
      type: 'object',
      properties: {
        boardId: BOARD_ID_PROP,
        cardId: { type: 'string', description: 'Card ID' },
        nodeId: { type: 'string', description: 'Mindmap node ID (e.g. center-root or node-...)' },
        title: { type: 'string' },
        content: { type: 'string' },
        url: { type: 'string' },
        color: { type: 'string' },
        x: { type: 'number', description: 'New world X coordinate' },
        y: { type: 'number', description: 'New world Y coordinate' },
        rows: { type: 'array', description: 'Updated 2D table rows if table node' }
      },
      required: ['cardId', 'nodeId']
    }
  },
  {
    name: 'kanban_delete_mindmap_node',
    description: 'Delete a mindmap node and its connections from a card (cannot delete center-root).',
    inputSchema: {
      type: 'object',
      properties: {
        boardId: BOARD_ID_PROP,
        cardId: { type: 'string', description: 'Card ID' },
        nodeId: { type: 'string', description: 'Node ID to delete' }
      },
      required: ['cardId', 'nodeId']
    }
  },
  {
    name: 'kanban_connect_mindmap_nodes',
    description: 'Create a curved connection line between two mindmap nodes in a card.',
    inputSchema: {
      type: 'object',
      properties: {
        boardId: BOARD_ID_PROP,
        cardId: { type: 'string', description: 'Card ID' },
        fromId: { type: 'string', description: 'Source node ID' },
        toId: { type: 'string', description: 'Target node ID' },
        color: { type: 'string', description: 'Optional hex color' }
      },
      required: ['cardId', 'fromId', 'toId']
    }
  }
];

const PROMPTS = [
  {
    name: 'summarize_board',
    description: 'Summarizes the current state of the Kanban board, highlighting active tasks, bottlenecks, and completed items.',
    arguments: []
  },
  {
    name: 'plan_card',
    description: 'Analyzes a Kanban card and proposes a step-by-step breakdown as mindmap nodes.',
    arguments: [{ name: 'cardId', description: 'The ID of the card to plan', required: true }]
  }
];

const RESOURCES = [
  {
    uri: 'kanban://board',
    name: 'Sunveil Kanban Board State',
    description: 'Full JSON state of the Sunveil Kanban board and all mindmaps',
    mimeType: 'application/json'
  }
];

function findColumn(columns, idOrTitle) {
  if (!idOrTitle) return null;
  const q = String(idOrTitle).toLowerCase();
  return (columns || []).find(c => c.id === idOrTitle || (c.title || '').toLowerCase() === q);
}

function findCard(cards, idOrTitle) {
  if (!idOrTitle) return null;
  const list = Array.isArray(cards) ? cards : [];
  const exactId = list.find(c => c.id === idOrTitle);
  if (exactId) return exactId;
  const q = String(idOrTitle).trim().toLowerCase();
  return list.find(c => (c.title || '').trim().toLowerCase() === q) || null;
}

// --------------------------------------------------------------------------
// MCP Payload Sanitization (prevents >16MB JSON-RPC frame-limit drops)
// --------------------------------------------------------------------------
const MCP_SAFE_TEXT_LIMIT = 4 * 1024 * 1024; // Hard 4MB cap (well under 16MB JSON-RPC frame limit)

function formatByteSize(bytes) {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${bytes} B`;
}

function describeInlineDataUri(val) {
  if (typeof val !== 'string' || !val.startsWith('data:')) return null;
  const commaIdx = val.indexOf(',');
  if (commaIdx === -1) return null;
  const header = val.slice(5, commaIdx);
  const mime = (header.split(';')[0] || 'application/octet-stream').toLowerCase();
  const rawPayload = val.slice(commaIdx + 1);
  const approxBytes = header.includes(';base64')
    ? Math.floor((rawPayload.length * 3) / 4)
    : Buffer.byteLength(rawPayload, 'utf8');
  return {
    mime,
    approxBytes,
    placeholder: `[embedded ${mime} omitted: ${formatByteSize(approxBytes)} — stored in card; use /api/assets or Sunveil UI to view image]`
  };
}

function stripHtmlTagsToText(html) {
  if (typeof html !== 'string' || !html) return '';
  return html
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|h[1-6]|blockquote|pre)>/gi, '\n')
    .replace(/<li[^>]*>/gi, '• ')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function sanitizeCardForMcp(card, opts = {}) {
  if (!card || typeof card !== 'object') return card;
  const includeDrawings = Boolean(opts.includeDrawings);
  const includeHtml = Boolean(opts.includeHtml);
  const out = { ...card };

  if (typeof out.coverImage === 'string' && out.coverImage.startsWith('data:')) {
    const info = describeInlineDataUri(out.coverImage);
    if (info) {
      out.coverImage = info.placeholder;
      out.coverImageMeta = { mime: info.mime, approxBytes: info.approxBytes, omitted: true };
    }
  }

  if (out.mindmap && typeof out.mindmap === 'object') {
    const mm = { ...out.mindmap };
    if (Array.isArray(mm.nodes)) {
      mm.nodes = mm.nodes.map(n => {
        if (!n || typeof n !== 'object') return n;
        const cleanNode = { ...n };
        if ((!cleanNode.content || !String(cleanNode.content).trim()) && typeof cleanNode.contentHtml === 'string' && cleanNode.contentHtml.trim()) {
          cleanNode.content = stripHtmlTagsToText(cleanNode.contentHtml);
        }
        if (!includeHtml && 'contentHtml' in cleanNode) {
          delete cleanNode.contentHtml;
        }
        if (typeof cleanNode.imgSrc === 'string' && cleanNode.imgSrc.startsWith('data:')) {
          const info = describeInlineDataUri(cleanNode.imgSrc);
          if (info) {
            cleanNode.imgSrc = info.placeholder;
            cleanNode.imageMeta = { mime: info.mime, approxBytes: info.approxBytes, omitted: true };
          }
        }
        return cleanNode;
      });
    }

    if (Array.isArray(mm.drawings)) {
      const drawingTextElements = mm.drawings
        .filter(d => d && typeof d.text === 'string' && d.text.trim())
        .map(d => ({
          id: d.id,
          tool: d.tool || d.type || 'shape',
          text: d.text,
          x: d.x,
          y: d.y
        }));

      if (includeDrawings) {
        const rawDrawingsStr = JSON.stringify(mm.drawings);
        if (rawDrawingsStr.length > 512 * 1024) {
          mm.drawingsCount = mm.drawings.length;
          mm.drawingTextElements = drawingTextElements;
          mm.drawings = [];
          mm.drawingsOmitted = true;
          mm.drawingsOmittedReason = `Raw drawing stroke array (${formatByteSize(rawDrawingsStr.length)}) omitted to stay under MCP frame limits`;
        }
      } else {
        mm.drawingsCount = mm.drawings.length;
        if (drawingTextElements.length > 0) {
          mm.drawingTextElements = drawingTextElements;
        }
        delete mm.drawings;
      }
    }
    out.mindmap = mm;
  }

  return out;
}

function sanitizeBoardForMcp(boardData, opts = {}) {
  if (!boardData || typeof boardData !== 'object') return boardData;
  return {
    ...boardData,
    cards: Array.isArray(boardData.cards)
      ? boardData.cards.map(c => sanitizeCardForMcp(c, opts))
      : []
  };
}

function stripInlineDataUrisFromString(str) {
  if (typeof str !== 'string' || !str.includes('data:image/')) return str;
  // Linear indexOf scan avoids V8 regex stack overflow on multi-megabyte base64 strings
  const parts = [];
  let cursor = 0;
  const len = str.length;

  while (cursor < len) {
    const idx = str.indexOf('data:image/', cursor);
    if (idx === -1) {
      parts.push(str.slice(cursor));
      break;
    }
    const markerIdx = str.indexOf(';base64,', idx);
    if (markerIdx === -1 || markerIdx - idx > 64) {
      parts.push(str.slice(cursor, idx + 11));
      cursor = idx + 11;
      continue;
    }
    const mime = str.slice(idx + 5, markerIdx).toLowerCase();
    const b64Start = markerIdx + 8;
    // Scan until quote, whitespace, or non-base64 terminator
    let b64End = b64Start;
    while (b64End < len) {
      const ch = str.charCodeAt(b64End);
      const isB64 = (ch >= 65 && ch <= 90) || (ch >= 97 && ch <= 122) || (ch >= 48 && ch <= 57) || ch === 43 || ch === 47 || ch === 61;
      if (!isB64) break;
      b64End++;
    }
    const b64Len = b64End - b64Start;
    if (b64Len >= 256) {
      parts.push(str.slice(cursor, idx));
      const approxBytes = Math.floor((b64Len * 3) / 4);
      parts.push(`[embedded ${mime} omitted: ${formatByteSize(approxBytes)}]`);
      cursor = b64End;
    } else {
      parts.push(str.slice(cursor, b64End));
      cursor = b64End;
    }
  }
  return parts.join('');
}

function guardMcpResultForFrameLimit(result) {
  if (!result || typeof result !== 'object') return result;
  if (Array.isArray(result.content)) {
    result.content = result.content.map(item => {
      if (!item || item.type !== 'text' || typeof item.text !== 'string') return item;
      let text = stripInlineDataUrisFromString(item.text);
      if (Buffer.byteLength(text, 'utf8') > MCP_SAFE_TEXT_LIMIT) {
        text = text.slice(0, MCP_SAFE_TEXT_LIMIT - 256) + '\n\n... [Truncated to stay safely under the 16 MB MCP JSON-RPC frame limit]';
      }
      return { ...item, text };
    });
  }
  return result;
}

// --------------------------------------------------------------------------
// Tool Execution
// --------------------------------------------------------------------------
function callTool(name, args = {}) {
  const boardId = sanitizeBoardId(args.boardId);
  const colors = ['#5e6ad2', '#38bdf8', '#22c55e', '#f59e0b', '#ec4899', '#8b5cf6'];

  // Board-level tools
  if (name === 'kanban_list_boards') {
    const idx = getBoardsIndex().map(b => {
      const bd = getBoardData(b.id);
      return {
        id: b.id,
        title: bd.title || b.title,
        color: b.color || '#5e6ad2',
        columnsCount: (bd.columns || []).length,
        cardsCount: (bd.cards || []).filter(c => !c.archived).length
      };
    });
    return { content: [{ type: 'text', text: JSON.stringify(idx, null, 2) }] };
  }

  if (name === 'kanban_create_board') {
    const newId = 'board-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 6);
    const presets = {
      scrum: [
        { id: 'col-backlog', title: 'Backlog', color: '#71717a' },
        { id: 'col-sprint', title: 'Sprint', color: '#5e6ad2' },
        { id: 'col-review', title: 'Review', color: '#eab308' },
        { id: 'col-done', title: 'Done', color: '#22c55e' }
      ],
      simple: [
        { id: 'col-todo', title: 'To Do', color: '#5e6ad2' },
        { id: 'col-doing', title: 'Doing', color: '#38bdf8' },
        { id: 'col-done', title: 'Done', color: '#22c55e' }
      ],
      standard: [
        { id: 'col-1', title: 'Ideas & Concepts', color: '#5e6ad2' },
        { id: 'col-2', title: 'In Progress', color: '#38bdf8' },
        { id: 'col-3', title: 'Review & Testing', color: '#eab308' },
        { id: 'col-4', title: 'Done', color: '#22c55e' }
      ]
    };
    const cols = (presets[args.template] || presets.standard).map(c => ({ ...c, updatedAt: Date.now() }));
    const boardData = { title: args.title, columns: cols, cards: [], updatedAt: Date.now() };
    saveBoardData(boardData, newId);
    const list = getBoardsIndex();
    list.push({ id: newId, title: args.title, color: args.color || '#5e6ad2', createdAt: Date.now() });
    saveBoardsIndex(list);
    return { content: [{ type: 'text', text: `Created board '${args.title}' (ID: ${newId}).` }] };
  }

  if (name === 'kanban_update_board') {
    const data = getBoardData(boardId);
    if (args.title) data.title = args.title;
    if (args.theme) data.theme = args.theme;
    saveBoardData(data, boardId);
    const list = getBoardsIndex();
    const entry = list.find(b => b.id === boardId);
    if (entry) {
      if (args.title) entry.title = args.title;
      if (args.color) entry.color = args.color;
      saveBoardsIndex(list);
    }
    return { content: [{ type: 'text', text: `Updated board '${boardId}' (${data.title}).` }] };
  }

  if (name === 'kanban_delete_board') {
    if (boardId === 'main') {
      return { isError: true, content: [{ type: 'text', text: "Cannot delete the 'main' board." }] };
    }
    const list = getBoardsIndex().filter(b => b.id !== boardId);
    saveBoardsIndex(list);
    const fp = resolveBoardFile(boardId);
    try { if (fs.existsSync(fp)) fs.unlinkSync(fp); } catch (e) {}
    return { content: [{ type: 'text', text: `Deleted board '${boardId}'.` }] };
  }

  const data = getBoardData(boardId);
  if (!Array.isArray(data.columns)) data.columns = [];
  if (!Array.isArray(data.cards)) data.cards = [];

  switch (name) {
    case 'kanban_get_board': {
      const summary = {
        boardId,
        title: data.title || 'Sunveil Board',
        theme: data.theme || 'obsidian',
        columnsCount: data.columns.length,
        totalCards: data.cards.filter(c => !c.archived).length,
        columns: data.columns.map(col => {
          const cardsInCol = data.cards
            .filter(c => c.columnId === col.id && !c.archived)
            .sort((a, b) => (a.order || 0) - (b.order || 0));
          return {
            id: col.id,
            title: col.title,
            color: col.color,
            wipLimit: col.wipLimit || 0,
            cardCount: cardsInCol.length,
            cards: cardsInCol.map(c => ({
              id: c.id,
              title: c.title,
              priority: c.priority || 'none',
              dueDate: c.dueDate || '',
              assignee: c.assignee || '',
              tags: (c.tags || []).map(t => typeof t === 'string' ? t : t.name),
              mindmapNodesCount: (c.mindmap && c.mindmap.nodes) ? c.mindmap.nodes.length : 0
            }))
          };
        })
      };
      return guardMcpResultForFrameLimit({ content: [{ type: 'text', text: JSON.stringify(summary, null, 2) }] });
    }

    case 'kanban_list_columns': {
      const cols = data.columns.map((c, idx) => ({
        index: idx,
        id: c.id,
        title: c.title,
        color: c.color,
        wipLimit: c.wipLimit || 0,
        cardCount: data.cards.filter(card => card.columnId === c.id && !card.archived).length
      }));
      return { content: [{ type: 'text', text: JSON.stringify(cols, null, 2) }] };
    }

    case 'kanban_create_column': {
      const newCol = {
        id: 'col-' + Date.now(),
        title: args.title,
        color: args.color || colors[data.columns.length % colors.length],
        updatedAt: Date.now()
      };
      data.columns.push(newCol);
      saveBoardData(data, boardId);
      return { content: [{ type: 'text', text: `Created column '${newCol.title}' (ID: ${newCol.id}).` }] };
    }

    case 'kanban_update_column': {
      const col = findColumn(data.columns, args.columnId);
      if (!col) return { isError: true, content: [{ type: 'text', text: `Column '${args.columnId}' not found.` }] };
      if (args.title !== undefined) col.title = args.title;
      if (args.color !== undefined) col.color = args.color;
      if (typeof args.wipLimit === 'number') col.wipLimit = args.wipLimit;
      if (typeof args.collapsed === 'boolean') col.collapsed = args.collapsed;
      col.updatedAt = Date.now();
      saveBoardData(data, boardId);
      return { content: [{ type: 'text', text: `Updated column '${col.title}' (ID: ${col.id}).` }] };
    }

    case 'kanban_move_column': {
      const col = findColumn(data.columns, args.columnId);
      if (!col) return { isError: true, content: [{ type: 'text', text: `Column '${args.columnId}' not found.` }] };
      const fromIdx = data.columns.findIndex(c => c.id === col.id);
      const [moved] = data.columns.splice(fromIdx, 1);
      const toIdx = Math.max(0, Math.min(data.columns.length, Number(args.targetIndex) || 0));
      data.columns.splice(toIdx, 0, moved);
      saveBoardData(data, boardId);
      return { content: [{ type: 'text', text: `Moved column '${moved.title}' to index ${toIdx}.` }] };
    }

    case 'kanban_delete_column': {
      const col = findColumn(data.columns, args.columnId);
      if (!col) return { isError: true, content: [{ type: 'text', text: `Column '${args.columnId}' not found.` }] };
      if (args.moveCardsToColumnId) {
        const dest = findColumn(data.columns, args.moveCardsToColumnId);
        if (dest && dest.id !== col.id) {
          data.cards.forEach(c => { if (c.columnId === col.id) c.columnId = dest.id; });
        }
      } else {
        data.cards = data.cards.filter(c => c.columnId !== col.id);
      }
      data.columns = data.columns.filter(c => c.id !== col.id);
      saveBoardData(data, boardId);
      return { content: [{ type: 'text', text: `Deleted column '${col.title}'.` }] };
    }

    case 'kanban_list_cards': {
      let filtered = data.cards.filter(c => !c.archived);
      if (args.columnId) {
        const colMatch = findColumn(data.columns, args.columnId);
        const matchId = colMatch ? colMatch.id : args.columnId;
        filtered = filtered.filter(c => c.columnId === matchId);
      }
      if (args.query) {
        const q = args.query.toLowerCase();
        filtered = filtered.filter(c => {
          const matchTitle = (c.title || '').toLowerCase().includes(q);
          const matchDesc = (c.description || '').toLowerCase().includes(q);
          const matchTags = (c.tags || []).some(t => ((typeof t === 'string' ? t : t.name) || '').toLowerCase().includes(q));
          return matchTitle || matchDesc || matchTags;
        });
      }
      const list = filtered.map(c => {
        const col = data.columns.find(col => col.id === c.columnId);
        return {
          id: c.id,
          title: c.title,
          column: col ? col.title : c.columnId,
          columnId: c.columnId,
          order: c.order || 0,
          priority: c.priority || 'none',
          dueDate: c.dueDate || '',
          assignee: c.assignee || '',
          tags: (c.tags || []).map(t => typeof t === 'string' ? t : t.name),
          mindmapNodes: (c.mindmap && c.mindmap.nodes) ? c.mindmap.nodes.length : 0
        };
      });
      return { content: [{ type: 'text', text: JSON.stringify(list, null, 2) }] };
    }

    case 'kanban_get_card': {
      const card = findCard(data.cards, args.cardId);
      if (!card) return { isError: true, content: [{ type: 'text', text: `Card '${args.cardId}' not found.` }] };
      const col = data.columns.find(col => col.id === card.columnId);
      const cleanCard = sanitizeCardForMcp(card, {
        includeDrawings: Boolean(args.includeDrawings),
        includeHtml: Boolean(args.includeHtml)
      });
      return guardMcpResultForFrameLimit({
        content: [{
          type: 'text',
          text: JSON.stringify({ ...cleanCard, columnName: col ? col.title : card.columnId }, null, 2)
        }]
      });
    }

    case 'kanban_create_card': {
      let targetCol = findColumn(data.columns, args.columnId) || data.columns[0];
      if (!targetCol) return { isError: true, content: [{ type: 'text', text: 'No columns exist on this board.' }] };

      const cardId = 'card-' + Date.now();
      const tagsArray = (args.tags || []).map(t =>
        typeof t === 'string' ? { name: t, color: colors[Math.floor(Math.random() * colors.length)] } : t
      );
      const checklist = Array.isArray(args.checklist)
        ? args.checklist.map((item, i) => typeof item === 'string'
            ? { id: `chk-${Date.now()}-${i}`, text: item, done: false }
            : item)
        : [];
      const mindmapNodes = [{
        id: 'center-root',
        isCenter: true,
        type: 'bubble',
        title: args.title,
        content: args.description || 'Central mindmap for this card.',
        x: 4800,
        y: 4800,
        color: targetCol.color || '#5e6ad2'
      }];

      const newCard = {
        id: cardId,
        columnId: targetCol.id,
        title: args.title,
        description: args.description || '',
        priority: args.priority || 'none',
        dueDate: args.dueDate || '',
        assignee: args.assignee || '',
        order: data.cards.filter(c => c.columnId === targetCol.id && !c.archived).length,
        tags: tagsArray,
        checklist,
        createdAt: Date.now(),
        updatedAt: Date.now(),
        mindmap: { nodes: mindmapNodes, connections: [], drawings: [] }
      };

      data.cards.push(newCard);
      saveBoardData(data, boardId);
      return { content: [{ type: 'text', text: `Created card '${args.title}' in '${targetCol.title}' (ID: ${cardId}).` }] };
    }

    case 'kanban_update_card': {
      const card = data.cards.find(c => c.id === args.cardId);
      if (!card) return { isError: true, content: [{ type: 'text', text: `Card '${args.cardId}' not found.` }] };

      if (args.title !== undefined) {
        card.title = args.title;
        if (card.mindmap && Array.isArray(card.mindmap.nodes)) {
          const root = card.mindmap.nodes.find(n => n.id === 'center-root' || n.isCenter);
          if (root) root.title = args.title;
        }
      }
      if (args.description !== undefined) card.description = args.description;
      if (args.priority !== undefined) card.priority = args.priority;
      if (args.dueDate !== undefined) card.dueDate = args.dueDate;
      if (args.assignee !== undefined) card.assignee = args.assignee;
      if (args.coverImage !== undefined) card.coverImage = args.coverImage;
      if (args.blockedBy !== undefined) card.blockedBy = args.blockedBy;
      if (args.recurrence !== undefined) card.recurrence = args.recurrence;
      if (typeof args.archived === 'boolean') card.archived = args.archived;
      if (Array.isArray(args.checklist)) card.checklist = args.checklist;
      if (Array.isArray(args.tags)) {
        card.tags = args.tags.map(t =>
          typeof t === 'string' ? { name: t, color: colors[Math.floor(Math.random() * colors.length)] } : t
        );
      }
      card.updatedAt = Date.now();
      saveBoardData(data, boardId);
      return { content: [{ type: 'text', text: `Updated card '${card.title}' (ID: ${card.id}).` }] };
    }

    case 'kanban_move_card': {
      const card = data.cards.find(c => c.id === args.cardId);
      if (!card) return { isError: true, content: [{ type: 'text', text: `Card '${args.cardId}' not found.` }] };
      const targetCol = findColumn(data.columns, args.targetColumnId);
      if (!targetCol) return { isError: true, content: [{ type: 'text', text: `Target column '${args.targetColumnId}' not found.` }] };

      const oldColId = card.columnId;
      card.columnId = targetCol.id;
      card.updatedAt = Date.now();

      const destCards = data.cards
        .filter(c => c.columnId === targetCol.id && c.id !== card.id && !c.archived)
        .sort((a, b) => (a.order || 0) - (b.order || 0));
      const insertAt = typeof args.order === 'number'
        ? Math.max(0, Math.min(destCards.length, args.order))
        : destCards.length;
      destCards.splice(insertAt, 0, card);
      destCards.forEach((c, idx) => { c.order = idx; });

      if (oldColId !== targetCol.id) {
        data.cards
          .filter(c => c.columnId === oldColId && !c.archived)
          .sort((a, b) => (a.order || 0) - (b.order || 0))
          .forEach((c, idx) => { c.order = idx; });
      }

      saveBoardData(data, boardId);
      return { content: [{ type: 'text', text: `Moved '${card.title}' to '${targetCol.title}' (position ${insertAt}).` }] };
    }

    case 'kanban_delete_card': {
      const idx = data.cards.findIndex(c => c.id === args.cardId);
      if (idx === -1) return { isError: true, content: [{ type: 'text', text: `Card '${args.cardId}' not found.` }] };
      const title = data.cards[idx].title;
      data.cards.splice(idx, 1);
      saveBoardData(data, boardId);
      return { content: [{ type: 'text', text: `Deleted card '${title}' (ID: ${args.cardId}).` }] };
    }

    case 'kanban_add_mindmap_node': {
      const card = data.cards.find(c => c.id === args.cardId);
      if (!card) return { isError: true, content: [{ type: 'text', text: `Card '${args.cardId}' not found.` }] };
      if (!card.mindmap) card.mindmap = { nodes: [], connections: [], drawings: [] };
      if (!Array.isArray(card.mindmap.nodes)) card.mindmap.nodes = [];
      if (!Array.isArray(card.mindmap.connections)) card.mindmap.connections = [];

      const count = card.mindmap.nodes.length;
      const angle = (count * 60) * (Math.PI / 180);
      const radius = 320 + (Math.floor(count / 6) * 120);
      const x = typeof args.x === 'number' ? args.x : Math.round(4800 + Math.cos(angle) * radius);
      const y = typeof args.y === 'number' ? args.y : Math.round(4800 + Math.sin(angle) * radius);

      const nodeId = 'node-' + Date.now() + '-' + Math.floor(Math.random() * 1000);
      const nodeColor = args.color || colors[count % colors.length];
      const newNode = {
        id: nodeId,
        type: args.type || 'bubble',
        title: args.title,
        content: args.content || '',
        url: args.url || '',
        x,
        y,
        color: nodeColor,
        updatedAt: Date.now()
      };
      if (Array.isArray(args.rows)) newNode.rows = args.rows;
      card.mindmap.nodes.push(newNode);

      const parentId = args.parentId || 'center-root';
      if (card.mindmap.nodes.some(n => n.id === parentId)) {
        card.mindmap.connections.push({
          id: 'conn-' + Date.now() + '-' + Math.floor(Math.random() * 1000),
          fromId: parentId,
          toId: nodeId,
          color: nodeColor
        });
      }
      card.updatedAt = Date.now();
      saveBoardData(data, boardId);
      return { content: [{ type: 'text', text: `Added mindmap node '${args.title}' (ID: ${nodeId}) at (${x}, ${y}).` }] };
    }

    case 'kanban_update_mindmap_node': {
      const card = data.cards.find(c => c.id === args.cardId);
      if (!card || !card.mindmap || !Array.isArray(card.mindmap.nodes)) {
        return { isError: true, content: [{ type: 'text', text: `Card '${args.cardId}' or its mindmap not found.` }] };
      }
      const node = card.mindmap.nodes.find(n => n.id === args.nodeId);
      if (!node) return { isError: true, content: [{ type: 'text', text: `Node '${args.nodeId}' not found.` }] };

      if (args.title !== undefined) node.title = args.title;
      if (args.content !== undefined) {
        node.content = args.content;
        delete node.contentHtml;
      }
      if (args.url !== undefined) node.url = args.url;
      if (args.color !== undefined) node.color = args.color;
      if (typeof args.x === 'number') node.x = args.x;
      if (typeof args.y === 'number') node.y = args.y;
      if (Array.isArray(args.rows)) node.rows = args.rows;
      node.updatedAt = Date.now();
      if (node.isCenter && args.title !== undefined) card.title = args.title;
      card.updatedAt = Date.now();
      saveBoardData(data, boardId);
      return { content: [{ type: 'text', text: `Updated mindmap node '${node.title}' (ID: ${node.id}).` }] };
    }

    case 'kanban_delete_mindmap_node': {
      const card = data.cards.find(c => c.id === args.cardId);
      if (!card || !card.mindmap || !Array.isArray(card.mindmap.nodes)) {
        return { isError: true, content: [{ type: 'text', text: `Card '${args.cardId}' not found.` }] };
      }
      const target = card.mindmap.nodes.find(n => n.id === args.nodeId);
      if (!target) return { isError: true, content: [{ type: 'text', text: `Node '${args.nodeId}' not found.` }] };
      if (target.isCenter || target.id === 'center-root') {
        return { isError: true, content: [{ type: 'text', text: 'Cannot delete the center-root node.' }] };
      }
      card.mindmap.nodes = card.mindmap.nodes.filter(n => n.id !== args.nodeId);
      card.mindmap.connections = (card.mindmap.connections || []).filter(c => c.fromId !== args.nodeId && c.toId !== args.nodeId);
      card.updatedAt = Date.now();
      saveBoardData(data, boardId);
      return { content: [{ type: 'text', text: `Deleted mindmap node '${target.title}'.` }] };
    }

    case 'kanban_connect_mindmap_nodes': {
      const card = data.cards.find(c => c.id === args.cardId);
      if (!card || !card.mindmap || !Array.isArray(card.mindmap.nodes)) {
        return { isError: true, content: [{ type: 'text', text: `Card '${args.cardId}' not found.` }] };
      }
      if (!Array.isArray(card.mindmap.connections)) card.mindmap.connections = [];
      const connId = 'conn-' + Date.now() + '-' + Math.floor(Math.random() * 1000);
      card.mindmap.connections.push({
        id: connId,
        fromId: args.fromId,
        toId: args.toId,
        color: args.color || '#5e6ad2'
      });
      card.updatedAt = Date.now();
      saveBoardData(data, boardId);
      return { content: [{ type: 'text', text: `Connected '${args.fromId}' -> '${args.toId}' (ID: ${connId}).` }] };
    }

    default:
      return { isError: true, content: [{ type: 'text', text: `Unknown tool: '${name}'` }] };
  }
}

// --------------------------------------------------------------------------
// JSON-RPC Handler
// --------------------------------------------------------------------------
function handleMessage(message) {
  const { id, method, params } = message || {};

  switch (method) {
    case 'initialize': {
      const supportedVersions = ['2025-06-18', '2025-03-26', '2024-11-05'];
      const clientVersion = params && typeof params.protocolVersion === 'string' ? params.protocolVersion : '';
      const protocolVersion = supportedVersions.includes(clientVersion) ? clientVersion : '2025-03-26';
      return {
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion,
          capabilities: { tools: { listChanged: false }, resources: {}, prompts: {} },
          serverInfo: { name: 'sunveil-kanban', version: '2.0.0' }
        }
      };
    }

    case 'notifications/initialized':
    case 'notifications/cancelled':
      return null;

    case 'ping':
      return { jsonrpc: '2.0', id, result: {} };

    case 'tools/list':
      return { jsonrpc: '2.0', id, result: { tools: TOOLS } };

    case 'tools/call': {
      const { name, arguments: args } = params || {};
      return { jsonrpc: '2.0', id, result: callTool(name, args || {}) };
    }

    case 'resources/list':
      return { jsonrpc: '2.0', id, result: { resources: RESOURCES } };

    case 'resources/read': {
      const uri = params ? params.uri : '';
      if (uri === 'kanban://board') {
        const safeBoard = sanitizeBoardForMcp(getBoardData());
        return {
          jsonrpc: '2.0',
          id,
          result: {
            contents: [{
              uri: 'kanban://board',
              mimeType: 'application/json',
              text: stripInlineDataUrisFromString(JSON.stringify(safeBoard, null, 2))
            }]
          }
        };
      }
      return { jsonrpc: '2.0', id, error: { code: -32602, message: `Resource not found: ${uri}` } };
    }

    case 'prompts/list':
      return { jsonrpc: '2.0', id, result: { prompts: PROMPTS } };

    case 'prompts/get': {
      const pName = params ? params.name : '';
      const data = sanitizeBoardForMcp(getBoardData());
      if (pName === 'summarize_board') {
        return {
          jsonrpc: '2.0',
          id,
          result: {
            description: 'Analyze the Sunveil Kanban Board',
            messages: [{
              role: 'user',
              content: {
                type: 'text',
                text: `Analyze the current state of "${data.title}":\n${stripInlineDataUrisFromString(JSON.stringify(data, null, 2))}`
              }
            }]
          }
        };
      }
      if (pName === 'plan_card') {
        const cardId = params && params.arguments ? params.arguments.cardId : '';
        const card = findCard(data.cards, cardId);
        return {
          jsonrpc: '2.0',
          id,
          result: {
            description: 'Plan mindmap structure for a card',
            messages: [{
              role: 'user',
              content: {
                type: 'text',
                text: `Break down this Kanban card into 4-6 clear mindmap nodes:\n${card ? stripInlineDataUrisFromString(JSON.stringify(card, null, 2)) : 'Card not found'}`
              }
            }]
          }
        };
      }
      return { jsonrpc: '2.0', id, error: { code: -32601, message: `Prompt '${pName}' not found.` } };
    }

    default:
      if (id !== undefined) {
        return { jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${method}` } };
      }
      return null;
  }
}

async function handleMessageAsync(message) {
  const { id, method, params } = message || {};
  const remoteUrl = detectRemoteServerUrl();

  if (remoteUrl && method === 'tools/call') {
    const { name, arguments: args } = params || {};
    try {
      await ensureRemoteAuth(remoteUrl);
      const remoteRes = await remoteHttpRequest(remoteUrl, 'POST', '/api/mcp', {
        tool: name,
        arguments: args || {}
      });
      return { jsonrpc: '2.0', id, result: guardMcpResultForFrameLimit(remoteRes) };
    } catch (err) {
      // If 401 and we have password, refresh token once
      if (err.statusCode === 401 && process.env.SUNVEIL_PASSWORD) {
        cachedBearerToken = '';
        await ensureRemoteAuth(remoteUrl);
        try {
          const retryRes = await remoteHttpRequest(remoteUrl, 'POST', '/api/mcp', {
            tool: name,
            arguments: args || {}
          });
          return { jsonrpc: '2.0', id, result: guardMcpResultForFrameLimit(retryRes) };
        } catch (retryErr) {
          err = retryErr;
        }
      }
      // Do NOT silently fall back to local disk on auth failure — tell the client clearly
      if (err.statusCode === 401 || err.statusCode === 403) {
        return {
          jsonrpc: '2.0',
          id,
          result: {
            isError: true,
            content: [{
              type: 'text',
              text: `Authentication failed (HTTP ${err.statusCode}) connecting to remote Sunveil server (${remoteUrl}). Set SUNVEIL_MCP_TOKEN (copy it from Sunveil UI -> MCP / AI) or SUNVEIL_PASSWORD in your MCP server env config.`
            }]
          }
        };
      }
      // Fallback to local disk only if remote server is unreachable
    }
  }

  if (remoteUrl && method === 'resources/read' && params && params.uri === 'kanban://board') {
    try {
      await ensureRemoteAuth(remoteUrl);
      const remoteBoard = await remoteHttpRequest(remoteUrl, 'GET', '/api/data');
      const safeBoard = sanitizeBoardForMcp(remoteBoard);
      return {
        jsonrpc: '2.0',
        id,
        result: {
          contents: [{
            uri: 'kanban://board',
            mimeType: 'application/json',
            text: stripInlineDataUrisFromString(JSON.stringify(safeBoard, null, 2))
          }]
        }
      };
    } catch (err) {
      if (err.statusCode === 401 || err.statusCode === 403) {
        return {
          jsonrpc: '2.0',
          id,
          error: {
            code: -32001,
            message: `Authentication failed (HTTP ${err.statusCode}) reading from remote Sunveil server (${remoteUrl}). Set SUNVEIL_MCP_TOKEN or SUNVEIL_PASSWORD.`
          }
        };
      }
    }
  }

  return handleMessage(message);
}

if (require.main === module) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: false });
  rl.on('line', async (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    try {
      const msg = JSON.parse(trimmed);
      const resp = await handleMessageAsync(msg);
      if (resp) process.stdout.write(JSON.stringify(resp) + '\n');
    } catch (err) {
      process.stdout.write(JSON.stringify({
        jsonrpc: '2.0',
        id: null,
        error: { code: -32700, message: 'Parse error: ' + err.message }
      }) + '\n');
    }
  });
}

module.exports = {
  callTool,
  handleMessage,
  handleMessageAsync,
  sanitizeCardForMcp,
  sanitizeBoardForMcp,
  guardMcpResultForFrameLimit,
  getBoardData,
  saveBoardData,
  TOOLS,
  PROMPTS
};
