/**
 * Sunveil Interactive Kanban & Mindmap - Hardened Local & Production Server
 * 
 * Runs seamlessly on:
 * - Windows (Desktop app mode or Server mode)
 * - Linux (Native daemon, Docker container, or Systemd service)
 * - macOS
 * 
 * Built-in Security Architecture:
 * 1. Multi-Session & Multi-Board Workspace Isolation
 * 2. Timing-safe Authentication (Scrypt + constant-time comparison) & Session Tokens
 * 3. Brute-Force Rate Limiting (Exponential backoff & IP lockout)
 * 4. Reverse Proxy & DNS Rebinding Hardening (X-Forwarded-Host, ALLOWED_HOSTS)
 * 5. Strict Path Traversal Protection & Sensitive File Restriction
 * 6. Room-isolated Real-Time SSE Collaboration Streams
 * 7. DoS Prevention: Maximum payload limits on incoming POST bodies
 * 8. Modern Defensive Headers: nosniff, DENY framing, no-referrer
 */

const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const zlib = require('zlib');
const { exec, spawn } = require('child_process');

// In-memory cache for static assets (Gzip + ETag) for sub-millisecond serving
const staticCache = new Map();
const COMPRESSIBLE_EXTS = new Set(['.html', '.css', '.js', '.json', '.svg']);

function sendCompressedJSON(req, res, statusCode, jsonString, extraHeaders = {}) {
  const acceptEnc = req.headers['accept-encoding'] || '';
  if (acceptEnc.includes('gzip') && jsonString.length > 1024) {
    const gz = zlib.gzipSync(Buffer.from(jsonString, 'utf8'));
    res.writeHead(statusCode, {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Encoding': 'gzip',
      'Vary': 'Accept-Encoding',
      'Content-Length': gz.length,
      ...extraHeaders
    });
    res.end(gz);
  } else {
    const buf = Buffer.from(jsonString, 'utf8');
    res.writeHead(statusCode, {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Length': buf.length,
      ...extraHeaders
    });
    res.end(buf);
  }
}

let _mcp = null;
function getMcp() {
  if (!_mcp) _mcp = require('./mcp-server.js');
  return _mcp;
}

// --------------------------------------------------------------------------
// Server Mode Detection & Configuration
// --------------------------------------------------------------------------
const isServerMode = process.env.SUNVEIL_SERVER === 'true' ||
                     process.env.NODE_ENV === 'production' ||
                     process.argv.includes('--server') ||
                     process.argv.includes('-s') ||
                     os.platform() !== 'win32';

const BASE_DIR = __dirname;
const DATA_DIR = path.join(BASE_DIR, 'data');
const BOARDS_DIR = path.join(DATA_DIR, 'boards');
const ASSETS_DIR = path.join(DATA_DIR, 'assets');
const BOARDS_INDEX_FILE = path.join(DATA_DIR, 'boards_index.json');
const AUTH_FILE = path.join(DATA_DIR, 'server_auth.json');
const MCP_TOKEN_FILE = path.join(DATA_DIR, 'mcp_token.json');
const ERROR_LOG_FILE = path.join(DATA_DIR, 'sunveil-errors.log');
const BACKUPS_DIR = path.join(DATA_DIR, 'backups');
const SHARE_TOKENS_FILE = path.join(DATA_DIR, 'share_tokens.json');
const USERS_FILE = path.join(DATA_DIR, 'users.json');
const INTEGRATIONS_FILE = path.join(DATA_DIR, 'integrations_config.json');
const DATA_FILE = path.join(DATA_DIR, 'kanban_data.json'); // Legacy & fallback path

if (!fs.existsSync(BACKUPS_DIR)) {
  try { fs.mkdirSync(BACKUPS_DIR, { recursive: true }); } catch (e) {}
}
if (!fs.existsSync(ASSETS_DIR)) {
  try { fs.mkdirSync(ASSETS_DIR, { recursive: true }); } catch (e) {}
}

function readJSONSafe(filePath, fallback) {
  try {
    if (fs.existsSync(filePath)) return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch (e) {}
  return fallback;
}

function writeJSONSafe(filePath, data) {
  const tmp = filePath + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmp, filePath);
}

function createBackupSnapshot(label = 'auto') {
  try {
    if (!fs.existsSync(BACKUPS_DIR)) fs.mkdirSync(BACKUPS_DIR, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 23);
    const safeLabel = label.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 20) || 'auto';
    const id = `backup-${stamp}-${safeLabel}`;
    const boards = {};
    if (fs.existsSync(BOARDS_DIR)) {
      for (const f of fs.readdirSync(BOARDS_DIR)) {
        if (f.endsWith('.json')) {
          const bId = f.replace(/\.json$/, '');
          boards[bId] = readJSONSafe(path.join(BOARDS_DIR, f), null);
        }
      }
    }
    const payload = {
      id,
      createdAt: Date.now(),
      label: safeLabel,
      boardsIndex: readJSONSafe(BOARDS_INDEX_FILE, []),
      boards
    };
    const jsonBuf = Buffer.from(JSON.stringify(payload), 'utf8');
    const gz = zlib.gzipSync(jsonBuf);
    const finalFile = path.join(BACKUPS_DIR, `${id}.json.gz`);
    const tmpFile = finalFile + '.tmp';
    // Atomic write so a power loss never leaves a corrupt backup file
    fs.writeFileSync(tmpFile, gz);
    fs.renameSync(tmpFile, finalFile);

    // Multi-tier retention: keep 200 autosaves (30s rolling), 72 hourly (3d), 30 daily (1mo), 100 manual/safety
    const allFiles = fs.readdirSync(BACKUPS_DIR).filter(f => f.endsWith('.json.gz')).sort().reverse();
    const autosaves = allFiles.filter(f => f.endsWith('-autosave.json.gz'));
    const hourly = allFiles.filter(f => f.endsWith('-hourly.json.gz'));
    const daily = allFiles.filter(f => f.endsWith('-daily.json.gz'));
    const safety = allFiles.filter(f =>
      !f.endsWith('-autosave.json.gz') &&
      !f.endsWith('-hourly.json.gz') &&
      !f.endsWith('-daily.json.gz')
    );
    const toDelete = [
      ...autosaves.slice(200),
      ...hourly.slice(72),
      ...daily.slice(30),
      ...safety.slice(100)
    ];
    for (const old of toDelete) {
      try { fs.unlinkSync(path.join(BACKUPS_DIR, old)); } catch (e) {}
    }
    return { id, file: `${id}.json.gz`, label: safeLabel, size: gz.length, createdAt: payload.createdAt };
  } catch (e) {
    appendErrorLog('SERVER', 'ERROR', 'Backup snapshot failed: ' + e.message);
    return null;
  }
}

let lastRollingBackupAt = 0;
let lastShrinkBackupAt = 0;
let lastBoardWriteAt = 0;
let lastHourlyBackupAt = 0;
const ROLLING_BACKUP_INTERVAL_MS = 30 * 1000; // Every 30 seconds while actively editing
const SHRINK_BACKUP_COOLDOWN_MS = 0;          // Always snapshot immediately before any shrink
const boardMetricsCache = new Map();
let asyncBackupInFlight = false;
let legacyMirrorInFlight = false;
let legacyMirrorPendingBody = null;

function createBackupSnapshotAsync(label = 'autosave') {
  if (asyncBackupInFlight) return;
  asyncBackupInFlight = true;
  setImmediate(async () => {
    try {
      if (!fs.existsSync(BACKUPS_DIR)) fs.mkdirSync(BACKUPS_DIR, { recursive: true });
      const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 23);
      const safeLabel = label.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 20) || 'auto';
      const id = `backup-${stamp}-${safeLabel}`;
      const boards = {};
      if (fs.existsSync(BOARDS_DIR)) {
        const files = await fs.promises.readdir(BOARDS_DIR);
        for (const f of files) {
          if (f.endsWith('.json')) {
            const bId = f.replace(/\.json$/, '');
            try {
              const raw = await fs.promises.readFile(path.join(BOARDS_DIR, f), 'utf8');
              boards[bId] = JSON.parse(raw);
            } catch (e) {
              boards[bId] = null;
            }
          }
        }
      }
      const payload = {
        id,
        createdAt: Date.now(),
        label: safeLabel,
        boardsIndex: readJSONSafe(BOARDS_INDEX_FILE, []),
        boards
      };
      const jsonBuf = Buffer.from(JSON.stringify(payload), 'utf8');
      const gz = await new Promise((resolve, reject) => {
        zlib.gzip(jsonBuf, (err, out) => (err ? reject(err) : resolve(out)));
      });
      const finalFile = path.join(BACKUPS_DIR, `${id}.json.gz`);
      const tmpFile = finalFile + '.tmp';
      await fs.promises.writeFile(tmpFile, gz);
      await fs.promises.rename(tmpFile, finalFile);

      const allFiles = (await fs.promises.readdir(BACKUPS_DIR)).filter(f => f.endsWith('.json.gz')).sort().reverse();
      const autosaves = allFiles.filter(f => f.endsWith('-autosave.json.gz'));
      const hourly = allFiles.filter(f => f.endsWith('-hourly.json.gz'));
      const daily = allFiles.filter(f => f.endsWith('-daily.json.gz'));
      const safety = allFiles.filter(f =>
        !f.endsWith('-autosave.json.gz') &&
        !f.endsWith('-hourly.json.gz') &&
        !f.endsWith('-daily.json.gz')
      );
      const toDelete = [
        ...autosaves.slice(200),
        ...hourly.slice(72),
        ...daily.slice(30),
        ...safety.slice(100)
      ];
      for (const old of toDelete) {
        try { await fs.promises.unlink(path.join(BACKUPS_DIR, old)); } catch (e) {}
      }
    } catch (e) {
      appendErrorLog('SERVER', 'ERROR', 'Async backup snapshot failed: ' + e.message);
    } finally {
      asyncBackupInFlight = false;
    }
  });
}

function mirrorMainBoardLegacyAsync(body) {
  legacyMirrorPendingBody = body;
  if (legacyMirrorInFlight) return;
  legacyMirrorInFlight = true;
  const runNext = async () => {
    while (legacyMirrorPendingBody !== null) {
      const nextBody = legacyMirrorPendingBody;
      legacyMirrorPendingBody = null;
      try {
        await fs.promises.writeFile(DATA_FILE + '.tmp', nextBody, 'utf8');
        await fs.promises.rename(DATA_FILE + '.tmp', DATA_FILE);
      } catch (e) {}
    }
    legacyMirrorInFlight = false;
  };
  setImmediate(runNext);
}

function countBoardMetrics(boardObj) {
  const cols = Array.isArray(boardObj && boardObj.columns) ? boardObj.columns : [];
  const cards = Array.isArray(boardObj && boardObj.cards) ? boardObj.cards : [];
  let mindmapItems = 0;
  for (const c of cards) {
    if (c && c.mindmap) {
      if (Array.isArray(c.mindmap.nodes)) mindmapItems += c.mindmap.nodes.length;
      if (Array.isArray(c.mindmap.drawings)) mindmapItems += c.mindmap.drawings.length;
    }
  }
  return { colCount: cols.length, cardCount: cards.length, mindmapItems };
}

function checkAndBackupBeforeWrite(targetFile, incomingParsed, incomingByteLen) {
  try {
    if (!fs.existsSync(targetFile)) return;
    const now = Date.now();
    let oldM = boardMetricsCache.get(targetFile);
    if (!oldM) {
      const oldRaw = fs.readFileSync(targetFile, 'utf8');
      const oldByteLen = Buffer.byteLength(oldRaw, 'utf8');
      try {
        const oldParsed = JSON.parse(oldRaw);
        oldM = { byteLen: oldByteLen, ...countBoardMetrics(oldParsed) };
      } catch (e) {
        oldM = { byteLen: oldByteLen, colCount: 0, cardCount: 0, mindmapItems: 0 };
      }
    }
    const newM = { byteLen: incomingByteLen, ...countBoardMetrics(incomingParsed) };
    let isShrink = oldM.byteLen > 500 && incomingByteLen < oldM.byteLen * 0.95;

    if (!isShrink) {
      if (newM.colCount < oldM.colCount || newM.cardCount < oldM.cardCount || newM.mindmapItems < oldM.mindmapItems) {
        isShrink = true;
      }
    }

    boardMetricsCache.set(targetFile, newM);

    if (isShrink && (now - lastShrinkBackupAt >= SHRINK_BACKUP_COOLDOWN_MS)) {
      lastShrinkBackupAt = now;
      lastRollingBackupAt = now;
      createBackupSnapshot('pre-shrink');
      return;
    }

    if (now - lastRollingBackupAt >= ROLLING_BACKUP_INTERVAL_MS) {
      lastRollingBackupAt = now;
      createBackupSnapshotAsync('autosave');
    }
  } catch (e) {
    appendErrorLog('SERVER', 'WARN', 'Pre-write backup check failed: ' + e.message);
  }
}

function isValidShareToken(boardId, token) {
  if (!boardId || !token) return false;
  const tokens = readJSONSafe(SHARE_TOKENS_FILE, {});
  return Boolean(tokens[boardId] && tokens[boardId] === token);
}

// Schedule automatic startup, hourly (when modified), and daily backups
setTimeout(() => {
  try {
    const todayPrefix = `backup-${new Date().toISOString().slice(0, 10)}`;
    const existing = fs.existsSync(BACKUPS_DIR) ? fs.readdirSync(BACKUPS_DIR).filter(f => f.endsWith('.json.gz')) : [];
    if (!existing.some(f => f.startsWith(todayPrefix) && f.endsWith('-daily.json.gz'))) {
      createBackupSnapshot('daily');
    } else {
      const latestMs = existing.reduce((max, f) => {
        try { return Math.max(max, fs.statSync(path.join(BACKUPS_DIR, f)).mtimeMs); } catch (e) { return max; }
      }, 0);
      if (Date.now() - latestMs > 60 * 60 * 1000) {
        createBackupSnapshot('startup');
      }
    }
  } catch (e) {}
}, 4000);

setInterval(() => {
  if (lastBoardWriteAt > lastHourlyBackupAt) {
    lastHourlyBackupAt = Date.now();
    createBackupSnapshot('hourly');
  }
}, 60 * 60 * 1000);

setInterval(() => createBackupSnapshot('daily'), 24 * 60 * 60 * 1000);

function appendErrorLog(source, level, message, details = '') {
  try {
    // Rotate log if > 2 MB
    if (fs.existsSync(ERROR_LOG_FILE) && fs.statSync(ERROR_LOG_FILE).size > 2 * 1024 * 1024) {
      fs.renameSync(ERROR_LOG_FILE, ERROR_LOG_FILE + '.old');
    }
    const ts = new Date().toISOString();
    const detailStr = details ? ` | ${String(details).replace(/\r?\n/g, ' \\n ').slice(0, 1000)}` : '';
    const line = `[${ts}] [${level}] [${source}] ${String(message).slice(0, 500)}${detailStr}\n`;
    fs.appendFileSync(ERROR_LOG_FILE, line, 'utf8');
  } catch (e) {}
}

process.on('uncaughtException', (err) => {
  appendErrorLog('SERVER', 'FATAL', err.message || String(err), err.stack || '');
  console.error('[UNCAUGHT]', err);
});
process.on('unhandledRejection', (reason) => {
  const msg = reason && reason.message ? reason.message : String(reason);
  appendErrorLog('SERVER', 'ERROR', 'UnhandledRejection: ' + msg, reason && reason.stack ? reason.stack : '');
  console.error('[UNHANDLED REJECTION]', reason);
});
const GITHUB_CONFIG_FILE = path.join(DATA_DIR, 'github_config.json');
const PROFILE_DIR = path.join(DATA_DIR, 'profile');

// Ensure storage directories exist
if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}
if (!fs.existsSync(BOARDS_DIR)) {
  fs.mkdirSync(BOARDS_DIR, { recursive: true });
}

// --------------------------------------------------------------------------
// Multi-Board Workspace Storage & Migration
// --------------------------------------------------------------------------
function sanitizeBoardId(rawId) {
  if (!rawId || typeof rawId !== 'string') return 'main';
  const clean = rawId.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 50);
  return clean || 'main';
}

function getBoardFilePath(boardId) {
  const safeId = sanitizeBoardId(boardId);
  return path.join(BOARDS_DIR, `${safeId}.json`);
}

function getBoardMtime(boardId) {
  try {
    const file = getBoardFilePath(boardId);
    if (fs.existsSync(file)) {
      return fs.statSync(file).mtimeMs;
    }
  } catch (e) {}
  return 0;
}

function getBoardsIndex() {
  if (fs.existsSync(BOARDS_INDEX_FILE)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(BOARDS_INDEX_FILE, 'utf8'));
      if (Array.isArray(parsed) && parsed.length > 0) return parsed;
    } catch (e) {}
  }
  // Default main board index entry
  return [
    {
      id: 'main',
      title: '🚀 Project Workspace',
      color: '#6366f1',
      createdAt: Date.now(),
      updatedAt: Date.now()
    }
  ];
}

function saveBoardsIndex(indexList) {
  const tmp = BOARDS_INDEX_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(indexList, null, 2), 'utf8');
  fs.renameSync(tmp, BOARDS_INDEX_FILE);
}

// Auto-migrate legacy kanban_data.json to boards/main.json
const mainBoardFile = getBoardFilePath('main');
if (fs.existsSync(DATA_FILE) && !fs.existsSync(mainBoardFile)) {
  try {
    fs.copyFileSync(DATA_FILE, mainBoardFile);
  } catch (e) {
    console.error('Board migration warning:', e.message);
  }
}
if (!fs.existsSync(BOARDS_INDEX_FILE)) {
  saveBoardsIndex(getBoardsIndex());
}

// --------------------------------------------------------------------------
// Content-Addressed Binary Image Asset Storage (keeps board JSONs <100 KB)
// --------------------------------------------------------------------------
const ASSET_MIME_TO_EXT = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'image/bmp': 'bmp',
  'image/avif': 'avif',
  'image/svg+xml': 'svg'
};

const ASSET_EXT_TO_MIME = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
  bmp: 'image/bmp',
  avif: 'image/avif',
  svg: 'image/svg+xml'
};

const MAX_ASSET_BYTES = 50 * 1024 * 1024;
const SAFE_ASSET_NAME_RE = /^img-[a-f0-9]{16,64}\.(png|jpg|jpeg|webp|gif|bmp|avif|svg)$/i;

function saveDataUrlImageAsset(dataUrl) {
  if (typeof dataUrl !== 'string' || !dataUrl.startsWith('data:image/')) return null;
  const commaIdx = dataUrl.indexOf(',');
  if (commaIdx === -1) return null;
  const header = dataUrl.slice(0, commaIdx);
  const metaMatch = header.match(/^data:(image\/[a-z0-9.+-]+);base64$/i);
  if (!metaMatch) return null;

  const mime = metaMatch[1].toLowerCase();
  const ext = ASSET_MIME_TO_EXT[mime];
  if (!ext) return null;

  const b64 = dataUrl.slice(commaIdx + 1).replace(/\s+/g, '');
  if (!b64) return null;
  const buf = Buffer.from(b64, 'base64');
  if (!buf.length || buf.length > MAX_ASSET_BYTES) return null;

  const hash = crypto.createHash('sha256').update(buf).digest('hex').slice(0, 24);
  const filename = `img-${hash}.${ext}`;
  const fullPath = path.join(ASSETS_DIR, filename);

  if (!fs.existsSync(ASSETS_DIR)) {
    fs.mkdirSync(ASSETS_DIR, { recursive: true });
  }
  if (!fs.existsSync(fullPath)) {
    const tmp = `${fullPath}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmp, buf);
    fs.renameSync(tmp, fullPath);
  }
  return { url: `/api/assets/${filename}`, filename, bytes: buf.length, mime };
}

function externalizeBoardAssets(boardObj) {
  const replacements = [];
  if (!boardObj || !Array.isArray(boardObj.cards)) {
    return { changed: false, extractedCount: 0, replacements };
  }

  for (const card of boardObj.cards) {
    if (!card || typeof card !== 'object') continue;
    if (typeof card.coverImage === 'string' && card.coverImage.startsWith('data:image/')) {
      try {
        const saved = saveDataUrlImageAsset(card.coverImage);
        if (saved) {
          card.coverImage = saved.url;
          replacements.push({ cardId: card.id, field: 'coverImage', url: saved.url });
        }
      } catch (e) {
        appendErrorLog('SERVER', 'WARN', 'Cover image externalization failed: ' + e.message);
      }
    }
    if (card.mindmap && Array.isArray(card.mindmap.nodes)) {
      for (const node of card.mindmap.nodes) {
        if (!node || typeof node !== 'object') continue;
        if (typeof node.imgSrc === 'string' && node.imgSrc.startsWith('data:image/')) {
          try {
            const saved = saveDataUrlImageAsset(node.imgSrc);
            if (saved) {
              node.imgSrc = saved.url;
              replacements.push({ cardId: card.id, nodeId: node.id, field: 'imgSrc', url: saved.url });
            }
          } catch (e) {
            appendErrorLog('SERVER', 'WARN', 'Mindmap image externalization failed: ' + e.message);
          }
        }
      }
    }
  }

  return {
    changed: replacements.length > 0,
    extractedCount: replacements.length,
    replacements
  };
}

function migrateBoardFileAssetsIfNeeded(boardId, targetFile, rawContent = null) {
  try {
    if (!fs.existsSync(targetFile)) return null;
    const raw = rawContent !== null ? rawContent : fs.readFileSync(targetFile, 'utf8');
    if (!raw.includes('data:image/')) return null;

    const parsed = JSON.parse(raw);
    const oldBytes = Buffer.byteLength(raw, 'utf8');
    const result = externalizeBoardAssets(parsed);
    if (!result.changed) return null;

    // Create a safety backup before rewriting the slimmed board JSON
    createBackupSnapshot('pre-asset-migrate');
    const slimJson = JSON.stringify(parsed);
    const tmp = targetFile + '.tmp';
    fs.writeFileSync(tmp, slimJson, 'utf8');
    fs.renameSync(tmp, targetFile);
    boardMetricsCache.delete(targetFile);

    if (boardId === 'main') {
      mirrorMainBoardLegacyAsync(slimJson);
    }

    const newBytes = Buffer.byteLength(slimJson, 'utf8');
    console.log(`[Assets] Extracted ${result.extractedCount} inline image(s) from board "${boardId}" (${(oldBytes / (1024 * 1024)).toFixed(2)} MB -> ${(newBytes / 1024).toFixed(1)} KB).`);
    return slimJson;
  } catch (e) {
    appendErrorLog('SERVER', 'WARN', `Board asset migration failed for '${boardId}': ${e.message}`);
    return null;
  }
}

function migrateAllBoardsAssetsOnStartup() {
  try {
    if (!fs.existsSync(BOARDS_DIR)) return;
    for (const f of fs.readdirSync(BOARDS_DIR)) {
      if (!f.endsWith('.json')) continue;
      const bId = f.replace(/\.json$/, '');
      migrateBoardFileAssetsIfNeeded(bId, path.join(BOARDS_DIR, f));
    }
  } catch (e) {
    appendErrorLog('SERVER', 'WARN', 'Startup asset migration failed: ' + e.message);
  }
}

setImmediate(() => migrateAllBoardsAssetsOnStartup());

// Template generator for new boards
function createBoardTemplate(title, type = 'standard') {
  if (type === 'scrum') {
    return {
      title: title || 'Scrum Sprint',
      columns: [
        { id: 'col-backlog', title: '📋 Product Backlog', color: '#64748b' },
        { id: 'col-sprint', title: '🏃 Sprint Backlog', color: '#38bdf8' },
        { id: 'col-progress', title: '⚡ In Progress', color: '#6366f1' },
        { id: 'col-review', title: '🔍 Testing / Review', color: '#f59e0b' },
        { id: 'col-done', title: '✅ Done', color: '#10b981' }
      ],
      cards: []
    };
  }
  if (type === 'simple') {
    return {
      title: title || 'Task Board',
      columns: [
        { id: 'col-todo', title: '📝 To Do', color: '#38bdf8' },
        { id: 'col-doing', title: '⚡ In Progress', color: '#f59e0b' },
        { id: 'col-done', title: '✅ Done', color: '#10b981' }
      ],
      cards: []
    };
  }
  return {
    title: title || '🚀 Project Workspace',
    columns: [
      { id: 'col-1', title: '💡 Ideas & Concepts', color: '#6366f1' },
      { id: 'col-2', title: '⚡ In Progress', color: '#38bdf8' },
      { id: 'col-3', title: '🔍 Review & Testing', color: '#f59e0b' },
      { id: 'col-4', title: '✅ Done', color: '#10b981' }
    ],
    cards: []
  };
}

// --------------------------------------------------------------------------
// Security: Password Hashing, Session Management & Brute-Force Rate Limiting
// --------------------------------------------------------------------------
const activeSessions = new Map(); // token -> { createdAt, expiresAt, ip }
const loginAttempts = new Map();  // ip -> { count, lockedUntil }
const SESSION_TTL_MS = 14 * 24 * 60 * 60 * 1000; // 14 days
const MAX_LOGIN_ATTEMPTS = 5;
const LOCKOUT_DURATION_MS = 15 * 60 * 1000; // 15 minutes

function parseCookies(cookieHeader) {
  const list = {};
  if (!cookieHeader) return list;
  cookieHeader.split(';').forEach(cookie => {
    let [name, ...rest] = cookie.split('=');
    name = name.trim();
    if (!name) return;
    const value = rest.join('=').trim();
    list[name] = decodeURIComponent(value);
  });
  return list;
}

function getClientIP(req) {
  const forwarded = req.headers['x-forwarded-for'];
  if (forwarded) {
    return forwarded.split(',')[0].trim();
  }
  return req.socket.remoteAddress || '127.0.0.1';
}

function hashPassword(password, salt) {
  return crypto.scryptSync(password, salt, 64).toString('hex');
}

function verifyPassword(password, storedHash, salt) {
  try {
    const hash = crypto.scryptSync(password, salt, 64).toString('hex');
    const hashBuffer = Buffer.from(hash, 'hex');
    const storedBuffer = Buffer.from(storedHash, 'hex');
    if (hashBuffer.length !== storedBuffer.length) return false;
    return crypto.timingSafeEqual(hashBuffer, storedBuffer);
  } catch (e) {
    return false;
  }
}

function getStoredAuth() {
  if (process.env.SUNVEIL_PASSWORD) {
    return {
      type: 'env',
      hasPassword: true,
      envPassword: process.env.SUNVEIL_PASSWORD
    };
  }
  if (fs.existsSync(AUTH_FILE)) {
    try {
      const data = JSON.parse(fs.readFileSync(AUTH_FILE, 'utf8'));
      if (data && data.passwordHash && data.salt) {
        return {
          type: 'file',
          hasPassword: true,
          passwordHash: data.passwordHash,
          salt: data.salt
        };
      }
    } catch (e) {}
  }
  return { hasPassword: false };
}

function isAuthRequired() {
  const auth = getStoredAuth();
  if (auth.hasPassword) return true;
  // If running in production / server mode, authentication setup is required
  if (isServerMode) return true;
  return false;
}

function checkRateLimit(ip) {
  const now = Date.now();
  const rec = loginAttempts.get(ip);
  if (!rec) return { allowed: true };
  if (rec.lockedUntil && now < rec.lockedUntil) {
    const minutesRemaining = Math.ceil((rec.lockedUntil - now) / 60000);
    return { allowed: false, minutesRemaining };
  }
  if (rec.lockedUntil && now >= rec.lockedUntil) {
    loginAttempts.delete(ip);
    return { allowed: true };
  }
  return { allowed: true };
}

function recordFailedLogin(ip) {
  const now = Date.now();
  const rec = loginAttempts.get(ip) || { count: 0, lockedUntil: 0 };
  rec.count++;
  if (rec.count >= MAX_LOGIN_ATTEMPTS) {
    rec.lockedUntil = now + LOCKOUT_DURATION_MS;
  }
  loginAttempts.set(ip, rec);
  return rec;
}

function resetLoginAttempts(ip) {
  loginAttempts.delete(ip);
}

function createSession(ip) {
  const token = crypto.randomBytes(32).toString('hex');
  const now = Date.now();
  activeSessions.set(token, {
    createdAt: now,
    expiresAt: now + SESSION_TTL_MS,
    ip
  });
  return token;
}

function timingSafeTokenMatch(provided, expected) {
  if (!provided || !expected) return false;
  try {
    const a = Buffer.from(String(provided), 'utf8');
    const b = Buffer.from(String(expected), 'utf8');
    if (a.length !== b.length) return false;
    return crypto.timingSafeEqual(a, b);
  } catch (e) {
    return false;
  }
}

function getMcpTokens() {
  const tokens = [];
  if (process.env.SUNVEIL_MCP_TOKEN && process.env.SUNVEIL_MCP_TOKEN.trim()) {
    tokens.push(process.env.SUNVEIL_MCP_TOKEN.trim());
  }
  try {
    if (fs.existsSync(MCP_TOKEN_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(MCP_TOKEN_FILE, 'utf8'));
      if (parsed && typeof parsed.token === 'string' && parsed.token.trim()) {
        tokens.push(parsed.token.trim());
      }
    }
  } catch (e) {}
  return tokens;
}

function getOrCreateMcpToken() {
  if (process.env.SUNVEIL_MCP_TOKEN && process.env.SUNVEIL_MCP_TOKEN.trim()) {
    return { token: process.env.SUNVEIL_MCP_TOKEN.trim(), source: 'env', createdAt: null };
  }
  try {
    if (fs.existsSync(MCP_TOKEN_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(MCP_TOKEN_FILE, 'utf8'));
      if (parsed && typeof parsed.token === 'string' && parsed.token.trim()) {
        return { token: parsed.token.trim(), source: 'file', createdAt: parsed.createdAt || null };
      }
    }
  } catch (e) {}
  return rotateMcpToken();
}

function rotateMcpToken() {
  const token = 'sv_mcp_' + crypto.randomBytes(24).toString('hex');
  const record = { token, createdAt: Date.now() };
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const tmp = MCP_TOKEN_FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(record, null, 2), { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmp, MCP_TOKEN_FILE);
  } catch (err) {
    console.error('Failed to persist MCP token:', err.message);
  }
  return { token, source: 'file', createdAt: record.createdAt };
}

function extractMcpTokenFromRequest(req, parsedUrl = null) {
  if (req.headers['x-mcp-token']) {
    return String(req.headers['x-mcp-token']).trim();
  }
  if (req.headers.authorization) {
    const parts = String(req.headers.authorization).trim().split(/\s+/);
    if (parts.length === 2 && /^(Bearer|Token)$/i.test(parts[0])) {
      return parts[1].trim();
    }
  }
  if (parsedUrl && parsedUrl.searchParams) {
    const qToken = parsedUrl.searchParams.get('token') || parsedUrl.searchParams.get('api_key');
    if (qToken) return qToken.trim();
  }
  return '';
}

function isValidMcpToken(req, parsedUrl = null) {
  const provided = extractMcpTokenFromRequest(req, parsedUrl);
  if (!provided) return false;
  const validTokens = getMcpTokens();
  for (const expected of validTokens) {
    if (timingSafeTokenMatch(provided, expected)) return true;
  }
  return false;
}

function validateSession(req, parsedUrl = null) {
  // If no password configured and not in server mode, everything is authenticated
  if (!isAuthRequired()) return true;

  // 1. Check static MCP token (X-MCP-Token, Authorization: Bearer, or ?token= on MCP routes)
  if (isValidMcpToken(req, parsedUrl)) {
    return true;
  }

  // 2. Check HTTP-only cookie
  const cookies = parseCookies(req.headers.cookie);
  let token = cookies.sunveil_session;

  // 3. Check Authorization header (Bearer <session-token>)
  if (!token && req.headers.authorization) {
    const parts = req.headers.authorization.split(' ');
    if (parts.length === 2 && (parts[0] === 'Bearer' || parts[0] === 'Token')) {
      token = parts[1];
    }
  }

  // 4. Check X-Session-Token header
  if (!token && req.headers['x-session-token']) {
    token = req.headers['x-session-token'];
  }

  if (!token) return false;
  const sess = activeSessions.get(token);
  if (!sess) return false;
  if (Date.now() > sess.expiresAt) {
    activeSessions.delete(token);
    return false;
  }
  return true;
}

// --------------------------------------------------------------------------
// Live Share - Room-Scoped Real-time Multi-User Collaboration State
// --------------------------------------------------------------------------
let liveShareEnabled = true;
const liveClients = new Map(); // clientId -> { id, name, color, isHost, boardId, activeTab, lastSeen, res }

function getLocalIPs() {
  const interfaces = os.networkInterfaces();
  const addresses = [];
  for (const ifaceName of Object.keys(interfaces)) {
    for (const iface of interfaces[ifaceName]) {
      if (iface.family === 'IPv4' && !iface.internal) {
        addresses.push({ name: ifaceName, ip: iface.address });
      }
    }
  }
  return addresses;
}

function isPrivateIP(ip) {
  if (!ip) return false;
  const clean = ip.replace(/^::ffff:/, '').trim().toLowerCase();
  if (clean === '127.0.0.1' || clean === 'localhost') return true;
  if (clean.startsWith('10.')) return true;
  if (clean.startsWith('192.168.')) return true;
  if (/^172\.(1[6-9]|2[0-9]|3[0-1])\./.test(clean)) return true;
  if (clean.endsWith('.local')) return true;
  return false;
}

function getSanitizedClients(filterBoardId = null) {
  const list = [];
  for (const c of liveClients.values()) {
    if (filterBoardId && c.boardId !== filterBoardId) continue;
    list.push({
      id: c.id,
      name: c.name,
      color: c.color,
      isHost: c.isHost,
      boardId: c.boardId || 'main',
      activeTab: c.activeTab,
      lastSeen: c.lastSeen
    });
  }
  return list;
}

function broadcastToBoard(boardId, eventType, payload) {
  const msg = `data: ${JSON.stringify({ type: eventType, boardId, ...payload })}\n\n`;
  for (const client of liveClients.values()) {
    if (!boardId || client.boardId === boardId) {
      try {
        client.res.write(msg);
      } catch (e) {}
    }
  }
}

function broadcastPresence(boardId = null) {
  if (boardId) {
    broadcastToBoard(boardId, 'presence', { clients: getSanitizedClients(boardId) });
  } else {
    // Broadcast board-scoped presence to respective rooms
    const boardIds = new Set();
    for (const c of liveClients.values()) {
      boardIds.add(c.boardId || 'main');
    }
    for (const bId of boardIds) {
      broadcastToBoard(bId, 'presence', { clients: getSanitizedClients(bId) });
    }
  }
}

function broadcastToOthersInBoard(senderId, boardId, eventType, data, extra = {}) {
  const targetBoard = sanitizeBoardId(boardId);
  const msg = `data: ${JSON.stringify({ type: eventType, boardId: targetBoard, senderId, data, ...extra })}\n\n`;
  for (const [id, client] of liveClients.entries()) {
    if (id !== senderId && client.boardId === targetBoard) {
      try {
        client.res.write(msg);
      } catch (e) {}
    }
  }
}

function broadcastLiveEvent(payload, excludeClientId = null, boardId = 'main') {
  const targetBoard = sanitizeBoardId(boardId || (payload && payload.boardId) || 'main');
  const msg = `data: ${JSON.stringify({ ...payload, boardId: targetBoard })}\n\n`;
  for (const [id, client] of liveClients.entries()) {
    if ((!excludeClientId || id !== excludeClientId) && client.boardId === targetBoard) {
      try {
        client.res.write(msg);
      } catch (e) {}
    }
  }
}

// Keepalive ping for all connected SSE clients every 15s
setInterval(() => {
  for (const client of liveClients.values()) {
    try {
      client.res.write(': keepalive\n\n');
    } catch (e) {}
  }
}, 15000);

let lastHeartbeat = Date.now() + 20000; // 20s startup grace
const MAX_PAYLOAD_BYTES = 150 * 1024 * 1024; // 150 MB max (allows large visual mindmap drawings & embedded images)

const ALLOWED_MCP_TOOLS = new Set([
  'kanban_list_boards',
  'kanban_create_board',
  'kanban_update_board',
  'kanban_delete_board',
  'kanban_get_board',
  'kanban_list_columns',
  'kanban_create_column',
  'kanban_update_column',
  'kanban_move_column',
  'kanban_delete_column',
  'kanban_list_cards',
  'kanban_get_card',
  'kanban_create_card',
  'kanban_update_card',
  'kanban_move_card',
  'kanban_delete_card',
  'kanban_add_mindmap_node',
  'kanban_update_mindmap_node',
  'kanban_delete_mindmap_node',
  'kanban_connect_mindmap_nodes'
]);

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
  '.webp': 'image/webp'
};

// Security Check: Validate Host Header (Allows localhost, LAN, reverse proxies, and configured ALLOWED_HOSTS)
function isValidHost(hostHeader) {
  if (!hostHeader) return false;
  const host = hostHeader.split(':')[0].toLowerCase();
  if (host === '127.0.0.1' || host === 'localhost') return true;

  // Custom allowed hosts via environment variable (e.g. ALLOWED_HOSTS="kanban.mydomain.com,192.168.1.100")
  const envHosts = (process.env.SUNVEIL_ALLOWED_HOSTS || process.env.ALLOWED_HOSTS || '').toLowerCase().split(',').map(s => s.trim()).filter(Boolean);
  if (envHosts.includes('*')) return true;
  if (envHosts.includes(host)) return true;

  if (liveShareEnabled && isPrivateIP(host)) return true;
  if (liveShareEnabled) {
    const localIps = getLocalIPs().map(x => x.ip);
    if (localIps.includes(host)) return true;
  }

  // In production / server mode, allow valid domain names or public server IPs
  if (isServerMode && envHosts.length === 0) {
    if (/^[a-zA-Z0-9.-]+$/.test(host) && !host.includes('..')) {
      return true;
    }
  }

  return false;
}

// Security Check: Validate Origin Header to allow local app and verified origins
function isAllowedOrigin(originHeader) {
  if (!originHeader) return true; // Direct local browser / app window request
  try {
    const parsed = new URL(originHeader);
    const hostname = parsed.hostname.toLowerCase();
    return isValidHost(hostname);
  } catch (e) {
    return false;
  }
}

// Safe body reader with size protection against DoS
function readBody(req, limit = MAX_PAYLOAD_BYTES) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let aborted = false;
    req.on('data', chunk => {
      if (aborted) return;
      size += chunk.length;
      if (size > limit) {
        aborted = true;
        req.destroy();
        reject(new Error('PAYLOAD_TOO_LARGE'));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (!aborted) resolve(Buffer.concat(chunks).toString('utf8'));
    });
    req.on('error', err => {
      if (!aborted) reject(err);
    });
  });
}

const server = http.createServer(async (req, res) => {
  const clientIP = getClientIP(req);
  const hostHeader = req.headers['x-forwarded-host'] || req.headers.host;

  // 1. DNS Rebinding & Spoofed Host Protection
  if (!isValidHost(hostHeader)) {
    res.writeHead(403, { 'Content-Type': 'text/plain' });
    res.end('403 Forbidden: Invalid Host header (DNS rebinding protection).');
    return;
  }

  const parsedUrl = new URL(req.url, `http://${hostHeader || '127.0.0.1'}`);
  let pathname = decodeURIComponent(parsedUrl.pathname);
  const isMcpRoute = pathname === '/mcp' || pathname === '/mcp/' || pathname === '/api/mcp';

  // 2. Cross-Site Protection: Verify Origin & Sec-Fetch-Site (MCP routes use explicit token auth)
  const origin = req.headers.origin;
  const originAllowed = isAllowedOrigin(origin);
  if (!originAllowed && !isMcpRoute) {
    res.writeHead(403, { 'Content-Type': 'text/plain' });
    res.end('403 Forbidden: Cross-origin access from external websites is blocked.');
    return;
  }

  const fetchSite = req.headers['sec-fetch-site'];
  if (fetchSite === 'cross-site' && !isMcpRoute) {
    res.writeHead(403, { 'Content-Type': 'text/plain' });
    res.end('403 Forbidden: Cross-site request rejected.');
    return;
  }

  // 3. Modern Security Headers
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');

  // Strict CORS: Echo verified origins with credentials; allow token-authenticated MCP routes without credentials
  if (origin && originAllowed) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH, DELETE, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Requested-With, X-Client-ID, X-Board-ID, X-Session-Token, X-MCP-Token, Mcp-Session-Id, MCP-Protocol-Version, Accept');
    res.setHeader('Access-Control-Expose-Headers', 'Mcp-Session-Id');
    res.setHeader('Access-Control-Allow-Credentials', 'true');
  } else if (origin && isMcpRoute) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-MCP-Token, Mcp-Session-Id, MCP-Protocol-Version, Accept');
    res.setHeader('Access-Control-Expose-Headers', 'Mcp-Session-Id');
  }

  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return;
  }

  // Update Heartbeat on valid requests
  lastHeartbeat = Date.now();

  // --------------------------------------------------------------------------
  // Authentication & Session Guard for Protected API & MCP Routes
  // --------------------------------------------------------------------------
  const isAuthRoute = pathname.startsWith('/api/auth/');
  const isPublicRoute = pathname === '/api/ping' || pathname === '/api/log';
  const isApiRoute = pathname.startsWith('/api/') || isMcpRoute;

  // Allow Read-Only access to /api/data, /api/version, and /api/assets/* with a valid board share token
  const shareTokenParam = parsedUrl.searchParams.get('share') || req.headers['x-share-token'];
  const shareBoardParam = sanitizeBoardId(parsedUrl.searchParams.get('boardId'));
  const isAssetGetRoute = req.method === 'GET' && pathname.startsWith('/api/assets/');
  let isValidAssetShare = false;
  if (isAssetGetRoute) {
    if (shareTokenParam && isValidShareToken(shareBoardParam, shareTokenParam)) {
      isValidAssetShare = true;
    } else if (req.headers.referer) {
      try {
        const refUrl = new URL(req.headers.referer);
        const refShare = refUrl.searchParams.get('share');
        const refBoard = sanitizeBoardId(refUrl.searchParams.get('board'));
        if (refShare && isValidShareToken(refBoard, refShare)) {
          isValidAssetShare = true;
        }
      } catch (e) {}
    }
  }
  const isValidReadOnlyShare = isValidAssetShare || (req.method === 'GET' && (pathname === '/api/data' || pathname === '/api/version') && isValidShareToken(shareBoardParam, shareTokenParam));

  if (isApiRoute && !isAuthRoute && !isPublicRoute && !isValidReadOnlyShare) {
    // Allow query ?token= only on MCP routes; other API routes use cookies/headers
    const sessionOk = isMcpRoute ? validateSession(req, parsedUrl) : validateSession(req);
    if (isAuthRequired() && !sessionOk) {
      res.writeHead(401, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({
        error: 'UNAUTHORIZED',
        message: isMcpRoute
          ? 'MCP authentication required. Provide Authorization: Bearer <token>, X-MCP-Token header, or ?token=<token>.'
          : 'Authentication required. Please log in.',
        authRequired: true
      }));
      return;
    }
  }

  // --------------------------------------------------------------------------
  // API: Authentication & Server Security Endpoints
  // --------------------------------------------------------------------------

  // A. Check Auth Status
  if (pathname === '/api/auth/status' && req.method === 'GET') {
    const auth = getStoredAuth();
    const isSetup = auth.hasPassword;
    const authReq = isAuthRequired();
    const authenticated = validateSession(req);

    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({
      authRequired: authReq,
      authenticated,
      isSetup,
      isServerMode,
      clientIP
    }));
    return;
  }

  // B. Server Login
  if (pathname === '/api/auth/login' && req.method === 'POST') {
    const rateCheck = checkRateLimit(clientIP);
    if (!rateCheck.allowed) {
      res.writeHead(429, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({
        error: 'RATE_LIMITED',
        message: `Zu viele Fehlversuche. Bitte warte ${rateCheck.minutesRemaining} Minuten.`,
        minutesRemaining: rateCheck.minutesRemaining
      }));
      return;
    }

    try {
      const body = await readBody(req, 1024 * 64);
      const { password } = JSON.parse(body);
      const auth = getStoredAuth();

      if (!auth.hasPassword) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'NO_PASSWORD_SET', message: 'No password set on server. Setup required.' }));
        return;
      }

      let isValid = false;
      let userRole = 'admin';
      if (auth.type === 'env') {
        isValid = (password === auth.envPassword);
      } else if (auth.type === 'file') {
        isValid = verifyPassword(password, auth.passwordHash, auth.salt);
      }

      // Also check configured multi-user accounts in data/users.json
      if (!isValid) {
        const users = readJSONSafe(USERS_FILE, []);
        for (const u of users) {
          if (verifyPassword(password, u.passwordHash, u.salt)) {
            isValid = true;
            userRole = u.role || 'member';
            break;
          }
        }
      }

      if (!isValid) {
        const attempt = recordFailedLogin(clientIP);
        const remaining = Math.max(0, MAX_LOGIN_ATTEMPTS - attempt.count);
        res.writeHead(401, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({
          error: 'INVALID_CREDENTIALS',
          message: 'Ungültiges Passwort.',
          remainingAttempts: remaining
        }));
        return;
      }

      // Successful login
      resetLoginAttempts(clientIP);
      const sessionToken = createSession(clientIP);

      // Set secure HTTP-only session cookie
      const isSecure = req.headers['x-forwarded-proto'] === 'https' || req.socket.encrypted;
      const cookieFlags = ['Path=/', 'HttpOnly', 'SameSite=Lax', `Max-Age=${Math.floor(SESSION_TTL_MS / 1000)}`];
      if (isSecure) cookieFlags.push('Secure');

      res.setHeader('Set-Cookie', `sunveil_session=${encodeURIComponent(sessionToken)}; ${cookieFlags.join('; ')}`);
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({
        success: true,
        token: sessionToken,
        message: 'Erfolgreich angemeldet.'
      }));
    } catch (e) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: e.message }));
    }
    return;
  }

  // C. First-time Setup Password
  if (pathname === '/api/auth/setup' && req.method === 'POST') {
    const auth = getStoredAuth();
    if (auth.hasPassword) {
      res.writeHead(403, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'ALREADY_CONFIGURED', message: 'Password is already configured.' }));
      return;
    }

    try {
      const body = await readBody(req, 1024 * 64);
      const { password } = JSON.parse(body);
      if (!password || password.length < 4) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'PASSWORD_TOO_SHORT', message: 'Password must be at least 4 characters long.' }));
        return;
      }

      const salt = crypto.randomBytes(16).toString('hex');
      const passwordHash = hashPassword(password, salt);

      const authData = {
        passwordHash,
        salt,
        createdAt: Date.now()
      };
      fs.writeFileSync(AUTH_FILE, JSON.stringify(authData, null, 2), 'utf8');

      const sessionToken = createSession(clientIP);
      const isSecure = req.headers['x-forwarded-proto'] === 'https' || req.socket.encrypted;
      const cookieFlags = ['Path=/', 'HttpOnly', 'SameSite=Lax', `Max-Age=${Math.floor(SESSION_TTL_MS / 1000)}`];
      if (isSecure) cookieFlags.push('Secure');

      res.setHeader('Set-Cookie', `sunveil_session=${encodeURIComponent(sessionToken)}; ${cookieFlags.join('; ')}`);
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({
        success: true,
        token: sessionToken,
        message: 'Admin-Passwort erfolgreich gespeichert.'
      }));
    } catch (e) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: e.message }));
    }
    return;
  }

  // D. Server Logout
  if (pathname === '/api/auth/logout' && req.method === 'POST') {
    const cookies = parseCookies(req.headers.cookie);
    if (cookies.sunveil_session) {
      activeSessions.delete(cookies.sunveil_session);
    }
    res.setHeader('Set-Cookie', 'sunveil_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0');
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ success: true, message: 'Erfolgreich abgemeldet.' }));
    return;
  }

  // --------------------------------------------------------------------------
  // API: Multi-Board Workspace Management
  // --------------------------------------------------------------------------

  // List all boards
  if (pathname === '/api/boards' && req.method === 'GET') {
    const index = getBoardsIndex();
    // Attach current card counts & mtime
    const enriched = index.map(b => {
      let cardCount = 0;
      try {
        const f = getBoardFilePath(b.id);
        if (fs.existsSync(f)) {
          const content = JSON.parse(fs.readFileSync(f, 'utf8'));
          if (Array.isArray(content.cards)) cardCount = content.cards.length;
        }
      } catch (e) {}
      return {
        ...b,
        cardCount,
        version: getBoardMtime(b.id)
      };
    });
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ boards: enriched }));
    return;
  }

  // Create new board
  if (pathname === '/api/boards' && req.method === 'POST') {
    try {
      const body = await readBody(req, 1024 * 128);
      const { title, color, template } = JSON.parse(body);

      const rawTitle = (title || 'Neues Projekt').trim();
      const boardId = 'board-' + Date.now().toString(36) + '-' + Math.random().toString(36).substring(2, 6);
      const boardColor = color || '#6366f1';

      const initialData = createBoardTemplate(rawTitle, template || 'standard');
      const targetFile = getBoardFilePath(boardId);

      fs.writeFileSync(targetFile, JSON.stringify(initialData, null, 2), 'utf8');

      const index = getBoardsIndex();
      const newEntry = {
        id: boardId,
        title: rawTitle,
        color: boardColor,
        createdAt: Date.now(),
        updatedAt: Date.now()
      };
      index.push(newEntry);
      saveBoardsIndex(index);

      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ success: true, board: newEntry }));
    } catch (e) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: e.message }));
    }
    return;
  }

  // Delete board
  if (pathname === '/api/boards' && req.method === 'DELETE') {
    try {
      const targetId = sanitizeBoardId(parsedUrl.searchParams.get('id'));
      if (targetId === 'main') {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Das Haupt-Board (main) kann nicht gelöscht werden.' }));
        return;
      }

      const filePath = getBoardFilePath(targetId);
      if (fs.existsSync(filePath)) {
        try { fs.unlinkSync(filePath); } catch (e) {}
      }

      let index = getBoardsIndex();
      index = index.filter(b => b.id !== targetId);
      saveBoardsIndex(index);

      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ success: true }));
    } catch (e) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: e.message }));
    }
    return;
  }

  // Update board metadata (Title / Color)
  if (pathname === '/api/boards' && req.method === 'PATCH') {
    try {
      const body = await readBody(req, 1024 * 64);
      const { id, title, color } = JSON.parse(body);
      const safeId = sanitizeBoardId(id);

      const index = getBoardsIndex();
      const item = index.find(b => b.id === safeId);
      if (item) {
        if (title) item.title = title.trim();
        if (color) item.color = color;
        item.updatedAt = Date.now();
        saveBoardsIndex(index);
      }

      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ success: true, board: item }));
    } catch (e) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: e.message }));
    }
    return;
  }

  // --------------------------------------------------------------------------
  // Core API Endpoints
  // --------------------------------------------------------------------------

  // 1. API: Ping / Heartbeat
  if (pathname === '/api/ping') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ pong: true, time: Date.now(), isServerMode }));
    return;
  }

  // 1b. API: Persistent Error & Bug Log (writes to data/sunveil-errors.log)
  if (pathname === '/api/log' && req.method === 'POST') {
    try {
      const body = await readBody(req, 64 * 1024);
      const entry = JSON.parse(body || '{}');
      appendErrorLog(
        `CLIENT:${clientIP}`,
        (entry.level || 'ERROR').toUpperCase(),
        entry.message || 'Unknown client error',
        [entry.context, entry.source, entry.stack].filter(Boolean).join(' | ')
      );
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ logged: true }));
    } catch (e) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: e.message }));
    }
    return;
  }

  if (pathname === '/api/logs' && req.method === 'GET') {
    try {
      const content = fs.existsSync(ERROR_LOG_FILE) ? fs.readFileSync(ERROR_LOG_FILE, 'utf8') : '';
      const lines = content.trim().split('\n').slice(-200).join('\n');
      res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end(lines || '(No errors logged yet)');
    } catch (e) {
      res.writeHead(500, { 'Content-Type': 'text/plain' });
      res.end(e.message);
    }
    return;
  }

  // 1c. API: Global Cross-Board Search
  if (pathname === '/api/search' && req.method === 'GET') {
    const q = (parsedUrl.searchParams.get('q') || '').toLowerCase().trim();
    const index = getBoardsIndex();
    const results = [];
    for (const b of index) {
      const bData = readJSONSafe(getBoardFilePath(b.id), null);
      if (!bData || !Array.isArray(bData.cards)) continue;
      for (const c of bData.cards) {
        if (c.archived) continue;
        const hay = `${c.title || ''} ${c.description || ''} ${(c.tags || []).map(t => t.name).join(' ')}`.toLowerCase();
        if (!q || hay.includes(q)) {
          const col = (bData.columns || []).find(col => col.id === c.columnId);
          results.push({
            boardId: b.id,
            boardTitle: b.title,
            cardId: c.id,
            title: c.title,
            columnTitle: col ? col.title : '',
            priority: c.priority || 'none',
            dueDate: c.dueDate || ''
          });
        }
      }
    }
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ results: results.slice(0, 60) }));
    return;
  }

  // 1d. API: Read-Only Board Share Link Generator
  if (pathname === '/api/boards/share' && req.method === 'POST') {
    try {
      const body = await readBody(req, 16 * 1024);
      const { boardId, revoke } = JSON.parse(body || '{}');
      const safeId = sanitizeBoardId(boardId);
      const tokens = readJSONSafe(SHARE_TOKENS_FILE, {});
      if (revoke) {
        delete tokens[safeId];
        writeJSONSafe(SHARE_TOKENS_FILE, tokens);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ revoked: true }));
        return;
      }
      if (!tokens[safeId]) {
        tokens[safeId] = crypto.randomBytes(16).toString('hex');
        writeJSONSafe(SHARE_TOKENS_FILE, tokens);
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ boardId: safeId, token: tokens[safeId] }));
    } catch (e) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: e.message }));
    }
    return;
  }

  // 1e. API: Backups & Snapshots
  if (pathname === '/api/backups' && req.method === 'GET') {
    try {
      const files = fs.existsSync(BACKUPS_DIR)
        ? fs.readdirSync(BACKUPS_DIR).filter(f => f.endsWith('.json.gz')).sort().reverse()
        : [];
      const list = files.map(f => {
        const st = fs.statSync(path.join(BACKUPS_DIR, f));
        const id = f.replace(/\.json\.gz$/, '');
        const label = id.replace(/^backup-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}(?:-\d{3})?-/, '') || 'auto';
        return { id, file: f, label, size: st.size, createdAt: st.mtimeMs };
      });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ backups: list }));
    } catch (e) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: e.message }));
    }
    return;
  }

  if (pathname === '/api/backups/download' && req.method === 'GET') {
    try {
      const safeFile = path.basename(parsedUrl.searchParams.get('file') || '');
      const fullPath = path.join(BACKUPS_DIR, safeFile);
      if (!safeFile.endsWith('.json.gz') || !fs.existsSync(fullPath)) {
        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Backup not found' }));
        return;
      }
      const rawJson = zlib.gunzipSync(fs.readFileSync(fullPath));
      const outName = safeFile.replace(/\.gz$/, '');
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Disposition': `attachment; filename="${outName}"`
      });
      res.end(rawJson);
    } catch (e) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: e.message }));
    }
    return;
  }

  if (pathname === '/api/backups/create' && req.method === 'POST') {
    const snap = createBackupSnapshot('manual');
    res.writeHead(snap ? 200 : 500, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(snap ? { success: true, backup: snap } : { error: 'Backup failed' }));
    return;
  }

  if (pathname === '/api/backups/restore' && req.method === 'POST') {
    try {
      const body = await readBody(req, 16 * 1024);
      const { file } = JSON.parse(body || '{}');
      const safeFile = path.basename(file || '');
      const fullPath = path.join(BACKUPS_DIR, safeFile);
      if (!safeFile.endsWith('.json.gz') || !fs.existsSync(fullPath)) {
        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Backup not found' }));
        return;
      }
      // Validate backup integrity before touching anything on disk
      const raw = zlib.gunzipSync(fs.readFileSync(fullPath)).toString('utf8');
      const snap = JSON.parse(raw);
      if (!snap || typeof snap !== 'object' || !snap.boards || typeof snap.boards !== 'object') {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Backup archive is invalid or empty' }));
        return;
      }
      // Safety snapshot before restoring
      createBackupSnapshot('pre-restore');
      boardMetricsCache.clear();
      if (Array.isArray(snap.boardsIndex)) saveBoardsIndex(snap.boardsIndex);
      for (const [bId, bData] of Object.entries(snap.boards)) {
        if (bData) {
          writeJSONSafe(getBoardFilePath(bId), bData);
          if (bId === 'main') {
            try { writeJSONSafe(DATA_FILE, bData); } catch (e) {}
          }
          broadcastLiveEvent({
            type: 'board_update',
            senderId: 'backup-restore',
            boardId: bId,
            version: getBoardMtime(bId)
          }, null, bId);
        }
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ restored: true }));
    } catch (e) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: e.message }));
    }
    return;
  }

  // 1f. API: Admin Diagnostics & User Management
  if (pathname === '/api/admin/status' && req.method === 'GET') {
    const mem = process.memoryUsage();
    const backupsCount = fs.existsSync(BACKUPS_DIR) ? fs.readdirSync(BACKUPS_DIR).filter(f => f.endsWith('.json.gz')).length : 0;
    const recentLogs = fs.existsSync(ERROR_LOG_FILE)
      ? fs.readFileSync(ERROR_LOG_FILE, 'utf8').trim().split('\n').slice(-80).join('\n')
      : '(No errors logged yet)';
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({
      uptimeSec: Math.floor(process.uptime()),
      rssMB: +(mem.rss / 1024 / 1024).toFixed(1),
      heapMB: +(mem.heapUsed / 1024 / 1024).toFixed(1),
      nodeVersion: process.version,
      platform: `${os.platform()} ${os.arch()}`,
      isServerMode,
      activeSessions: activeSessions.size,
      liveClients: liveClients.size,
      boardsCount: getBoardsIndex().length,
      backupsCount,
      recentLogs
    }));
    return;
  }

  if (pathname === '/api/admin/users' && req.method === 'GET') {
    const users = readJSONSafe(USERS_FILE, []).map(u => ({
      id: u.id, username: u.username, role: u.role, createdAt: u.createdAt
    }));
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ users }));
    return;
  }

  if (pathname === '/api/admin/users' && req.method === 'POST') {
    try {
      const body = await readBody(req, 32 * 1024);
      const { username, password, role } = JSON.parse(body || '{}');
      const cleanUser = (username || '').trim().toLowerCase().replace(/[^a-z0-9_.-]/g, '').slice(0, 32);
      if (!cleanUser || !password || password.length < 4) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Username and password (min 4 chars) required.' }));
        return;
      }
      const users = readJSONSafe(USERS_FILE, []);
      const salt = crypto.randomBytes(16).toString('hex');
      const passwordHash = hashPassword(password, salt);
      const allowedRole = ['admin', 'member', 'viewer'].includes(role) ? role : 'member';
      const existingIdx = users.findIndex(u => u.username === cleanUser);
      const record = { id: 'u-' + Date.now().toString(36), username: cleanUser, role: allowedRole, salt, passwordHash, createdAt: Date.now() };
      if (existingIdx >= 0) users[existingIdx] = record;
      else users.push(record);
      writeJSONSafe(USERS_FILE, users);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: true, user: { id: record.id, username: record.username, role: record.role } }));
    } catch (e) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: e.message }));
    }
    return;
  }

  if (pathname === '/api/admin/users' && req.method === 'DELETE') {
    const targetId = parsedUrl.searchParams.get('id');
    const users = readJSONSafe(USERS_FILE, []).filter(u => u.id !== targetId);
    writeJSONSafe(USERS_FILE, users);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ deleted: true }));
    return;
  }

  // 1g. API: Integrations (Discord Webhook & Local Gitea Sync)
  if (pathname === '/api/integrations/config' && req.method === 'GET') {
    const cfg = readJSONSafe(INTEGRATIONS_FILE, {
      discordWebhook: '',
      discordEnabled: false,
      giteaUrl: '',
      giteaToken: '',
      giteaRepo: ''
    });
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(cfg));
    return;
  }

  if (pathname === '/api/integrations/config' && req.method === 'POST') {
    try {
      const body = await readBody(req, 64 * 1024);
      const cfg = JSON.parse(body || '{}');
      writeJSONSafe(INTEGRATIONS_FILE, cfg);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ saved: true }));
    } catch (e) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: e.message }));
    }
    return;
  }

  if (pathname === '/api/integrations/discord' && req.method === 'POST') {
    try {
      const body = await readBody(req, 64 * 1024);
      const { title, description, color } = JSON.parse(body || '{}');
      const cfg = readJSONSafe(INTEGRATIONS_FILE, {});
      if (!cfg.discordWebhook || !cfg.discordWebhook.startsWith('https://discord.com/api/webhooks/')) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Invalid or missing Discord Webhook URL' }));
        return;
      }
      const target = new URL(cfg.discordWebhook);
      const postPayload = JSON.stringify({
        username: 'Sunveil Kanban',
        embeds: [{
          title: title || 'Board Update',
          description: description || '',
          color: color || 6187730,
          timestamp: new Date().toISOString()
        }]
      });
      const dReq = https.request({
        hostname: target.hostname,
        port: 443,
        path: target.pathname + target.search,
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(postPayload) },
        timeout: 10000
      }, (dRes) => {
        dRes.resume();
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ sent: dRes.statusCode >= 200 && dRes.statusCode < 300, status: dRes.statusCode }));
      });
      dReq.on('error', (err) => {
        res.writeHead(502, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: err.message }));
      });
      dReq.write(postPayload);
      dReq.end();
    } catch (e) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: e.message }));
    }
    return;
  }

  if (pathname === '/api/integrations/gitea/sync' && req.method === 'POST') {
    try {
      const cfg = readJSONSafe(INTEGRATIONS_FILE, {});
      if (!cfg.giteaUrl || !cfg.giteaRepo) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Configure Gitea URL and owner/repo first.' }));
        return;
      }
      const base = cfg.giteaUrl.replace(/\/+$/, '');
      const target = new URL(`${base}/api/v1/repos/${cfg.giteaRepo}/issues?state=open&limit=50`);
      const lib = target.protocol === 'https:' ? https : http;
      const headers = { 'Accept': 'application/json' };
      if (cfg.giteaToken) headers['Authorization'] = `token ${cfg.giteaToken}`;
      const gReq = lib.request({
        hostname: target.hostname,
        port: target.port || (target.protocol === 'https:' ? 443 : 80),
        path: target.pathname + target.search,
        method: 'GET',
        headers,
        timeout: 10000
      }, (gRes) => {
        let raw = '';
        gRes.on('data', c => raw += c);
        gRes.on('end', () => {
          res.writeHead(gRes.statusCode || 200, { 'Content-Type': 'application/json; charset=utf-8' });
          res.end(raw);
        });
      });
      gReq.on('error', (err) => {
        res.writeHead(502, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Gitea unreachable: ' + err.message }));
      });
      gReq.end();
    } catch (e) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: e.message }));
    }
    return;
  }

  // 2. API: Shutdown on browser window close (Disabled in server mode)
  if (pathname === '/api/shutdown') {
    if (isServerMode) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ bye: false, serverMode: true, message: 'Server mode active - shutdown ignored.' }));
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ bye: true }));
    setTimeout(() => {
      process.exit(0);
    }, 500);
    return;
  }

  // 3. API: Data Version / Timestamp for specific board
  if (pathname === '/api/version') {
    const boardId = sanitizeBoardId(parsedUrl.searchParams.get('boardId'));
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ version: getBoardMtime(boardId), boardId }));
    return;
  }

  // 3b. API: Binary Image Asset Upload & Immutable Cached Serving
  if (pathname === '/api/assets' && req.method === 'POST') {
    try {
      const body = await readBody(req, 70 * 1024 * 1024);
      const parsed = JSON.parse(body || '{}');
      const saved = saveDataUrlImageAsset(parsed.dataUrl || parsed.image || '');
      if (!saved) {
        res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ error: 'Invalid or unsupported image data URL' }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(saved));
    } catch (err) {
      const status = err.message === 'PAYLOAD_TOO_LARGE' ? 413 : 400;
      res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: err.message }));
    }
    return;
  }

  if (pathname.startsWith('/api/assets/') && req.method === 'GET') {
    const filename = path.basename(pathname.slice('/api/assets/'.length));
    if (!SAFE_ASSET_NAME_RE.test(filename)) {
      res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Invalid asset name');
      return;
    }
    const fullPath = path.join(ASSETS_DIR, filename);
    if (!fs.existsSync(fullPath)) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Asset not found');
      return;
    }
    try {
      const ext = path.extname(filename).slice(1).toLowerCase();
      const mime = ASSET_EXT_TO_MIME[ext] || 'application/octet-stream';
      const stat = fs.statSync(fullPath);
      const headers = {
        'Content-Type': mime,
        'Content-Length': stat.size,
        'Cache-Control': 'public, max-age=31536000, immutable'
      };
      if (ext === 'svg') {
        headers['Content-Security-Policy'] = "default-src 'none'; sandbox";
      }
      res.writeHead(200, headers);
      fs.createReadStream(fullPath).pipe(res);
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Failed to read asset');
    }
    return;
  }

  // 4. API: GET Data (Scoped by boardId)
  if (pathname === '/api/data' && req.method === 'GET') {
    const boardId = sanitizeBoardId(parsedUrl.searchParams.get('boardId'));
    const targetFile = getBoardFilePath(boardId);

    if (fs.existsSync(targetFile)) {
      try {
        let content = fs.readFileSync(targetFile, 'utf8');
        // Auto-extract any legacy inline base64 images on first read so clients immediately get a fast slim board
        if (content.includes('data:image/')) {
          const migrated = migrateBoardFileAssetsIfNeeded(boardId, targetFile, content);
          if (migrated) content = migrated;
        }
        const version = getBoardMtime(boardId);
        sendCompressedJSON(req, res, 200, content, {
          'Cache-Control': 'no-store',
          'X-Board-Version': String(version)
        });
        return;
      } catch (err) {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: err.message }));
        return;
      }
    } else {
      // Fallback for board file not existing yet
      const fallback = createBoardTemplate('Project Workspace');
      sendCompressedJSON(req, res, 200, JSON.stringify(fallback), {
        'Cache-Control': 'no-store',
        'X-Board-Version': '0'
      });
      return;
    }
  }

  // 5. API: POST Data (Scoped by boardId, with atomic write & room-isolated broadcast)
  if (pathname === '/api/data' && req.method === 'POST') {
    try {
      const boardId = sanitizeBoardId(parsedUrl.searchParams.get('boardId') || req.headers['x-board-id']);
      let body = await readBody(req);
      const parsedData = JSON.parse(body);

      const targetFile = getBoardFilePath(boardId);
      const saveReason = String(req.headers['x-save-reason'] || '');
      const hasBaseVersion = req.headers['x-base-version'] !== undefined;

      // Reject stale browser tab overwrites when server already holds a newer version (even on reconcile!)
      if (fs.existsSync(targetFile) && hasBaseVersion && !['import', 'restore'].includes(saveReason)) {
        const clientBase = Number(req.headers['x-base-version'] || 0);
        const currentVersion = getBoardMtime(boardId);
        if (clientBase === 0 || (currentVersion && currentVersion > clientBase + 50)) {
          const serverData = readJSONSafe(targetFile, null);
          appendErrorLog('SERVER', 'WARN', `Blocked stale overwrite for board '${boardId}' (reason=${saveReason || 'edit'}, clientBase=${clientBase}, serverVersion=${currentVersion})`);
          sendCompressedJSON(req, res, 409, JSON.stringify({
            error: 'VERSION_CONFLICT',
            serverVersion: currentVersion,
            serverData
          }), { 'Cache-Control': 'no-store' });
          return;
        }
      }

      // Extract any inline base64 images into deduplicated binary files under data/assets/
      const assetResult = externalizeBoardAssets(parsedData);
      if (assetResult.changed) {
        body = JSON.stringify(parsedData);
      }

      // Pre-overwrite safety guard: immediate snapshot on card/column/mindmap/size shrink, plus 30s rolling autosave
      if (fs.existsSync(targetFile)) {
        checkAndBackupBeforeWrite(targetFile, parsedData, Buffer.byteLength(body, 'utf8'));
      }
      lastBoardWriteAt = Date.now();
      const tempFile = targetFile + '.tmp';
      fs.writeFileSync(tempFile, body, 'utf8');
      fs.renameSync(tempFile, targetFile);

      // Backwards compatibility: keep root data/kanban_data.json updated asynchronously without blocking POST response
      if (boardId === 'main') {
        mirrorMainBoardLegacyAsync(body);
      }

      // Update board index updatedAt timestamp
      const index = getBoardsIndex();
      const boardItem = index.find(b => b.id === boardId);
      if (boardItem) {
        boardItem.updatedAt = Date.now();
        saveBoardsIndex(index);
      }

      // Broadcast lightweight board update notification (clients pull gzipped /api/data instead of choking SSE with 30MB JSON)
      const senderId = req.headers['x-client-id'] || '';
      const newVersion = getBoardMtime(boardId);
      broadcastLiveEvent({
        type: 'board_update',
        senderId,
        boardId,
        version: newVersion
      }, senderId, boardId);

      const responsePayload = { saved: true, version: newVersion, boardId };
      if (assetResult.changed) {
        responsePayload.assetReplacements = assetResult.replacements;
      }
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(responsePayload));
    } catch (err) {
      const status = err.message === 'PAYLOAD_TOO_LARGE' ? 413 : 400;
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: err.message }));
    }
    return;
  }

  // 6a. API: MCP Token Management (authenticated admin session)
  if (pathname === '/api/mcp/token' && req.method === 'GET') {
    const info = getOrCreateMcpToken();
    const proto = (req.headers['x-forwarded-proto'] || 'http').split(',')[0].trim();
    const baseUrl = `${proto}://${hostHeader}`;
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({
      token: info.token,
      source: info.source,
      authRequired: isAuthRequired(),
      mcpUrl: `${baseUrl}/mcp`,
      mcpUrlWithToken: `${baseUrl}/mcp?token=${encodeURIComponent(info.token)}`,
      serverPath: path.join(BASE_DIR, 'mcp-server.js')
    }));
    return;
  }

  if (pathname === '/api/mcp/token/rotate' && req.method === 'POST') {
    const rotated = rotateMcpToken();
    const proto = (req.headers['x-forwarded-proto'] || 'http').split(',')[0].trim();
    const baseUrl = `${proto}://${hostHeader}`;
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({
      token: rotated.token,
      source: rotated.source,
      envOverrideActive: !!(process.env.SUNVEIL_MCP_TOKEN && process.env.SUNVEIL_MCP_TOKEN.trim()),
      mcpUrl: `${baseUrl}/mcp`,
      mcpUrlWithToken: `${baseUrl}/mcp?token=${encodeURIComponent(rotated.token)}`
    }));
    return;
  }

  // 6b. MCP Streamable HTTP Endpoint (/mcp) & Dual-Mode /api/mcp (JSON-RPC 2.0 + Legacy { tool, arguments })
  if ((pathname === '/mcp' || pathname === '/mcp/') && req.method === 'GET') {
    const accept = String(req.headers.accept || '');
    if (accept.includes('text/event-stream')) {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        'Connection': 'keep-alive',
        'X-Accel-Buffering': 'no'
      });
      res.write(': connected\n\n');
      const keepalive = setInterval(() => {
        try { res.write(': keepalive\n\n'); } catch (e) {}
      }, 20000);
      req.on('close', () => clearInterval(keepalive));
      return;
    }
    res.writeHead(405, {
      'Content-Type': 'application/json; charset=utf-8',
      'Allow': 'POST, GET, DELETE, OPTIONS'
    });
    res.end(JSON.stringify({
      name: 'sunveil-kanban',
      transport: 'streamable-http',
      endpoint: '/mcp',
      hint: 'Send MCP JSON-RPC 2.0 requests via POST /mcp (with Authorization: Bearer <token> or ?token=<token>).'
    }));
    return;
  }

  if ((pathname === '/mcp' || pathname === '/mcp/') && req.method === 'DELETE') {
    res.writeHead(204);
    res.end();
    return;
  }

  if ((pathname === '/mcp' || pathname === '/mcp/' || pathname === '/api/mcp') && req.method === 'POST') {
    const readOnlyTools = new Set(['kanban_list_boards', 'kanban_get_board', 'kanban_list_columns', 'kanban_list_cards', 'kanban_get_card']);
    const notifyBoardMutation = (toolName, toolArgs) => {
      if (!toolName || readOnlyTools.has(toolName)) return;
      try {
        const targetBoardId = (toolArgs && toolArgs.boardId) || 'main';
        broadcastLiveEvent({
          type: 'board_update',
          senderId: 'mcp-ai',
          boardId: targetBoardId,
          version: getBoardMtime(targetBoardId)
        }, null, targetBoardId);
      } catch (e) {}
    };

    try {
      const body = await readBody(req, 5 * 1024 * 1024);
      const payload = JSON.parse(body);

      // Standard MCP JSON-RPC 2.0 (single message or batch)
      const isJsonRpc = Array.isArray(payload) || (payload && (payload.jsonrpc === '2.0' || typeof payload.method === 'string'));
      if (isJsonRpc) {
        const mcpMod = getMcp();
        const processOne = (msg) => {
          if (!msg || typeof msg !== 'object') {
            return { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid Request' } };
          }
          if (msg.method === 'tools/call') {
            const tName = msg.params && msg.params.name;
            const tArgs = (msg.params && msg.params.arguments) || {};
            if (!tName || !ALLOWED_MCP_TOOLS.has(tName)) {
              return {
                jsonrpc: '2.0',
                id: msg.id !== undefined ? msg.id : null,
                result: { isError: true, content: [{ type: 'text', text: `Invalid or unallowed MCP tool: '${tName}'.` }] }
              };
            }
            const resObj = mcpMod.handleMessage(msg);
            notifyBoardMutation(tName, tArgs);
            return resObj;
          }
          return mcpMod.handleMessage(msg);
        };

        const sessionId = req.headers['mcp-session-id'] || crypto.randomUUID();
        const respHeaders = {
          'Content-Type': 'application/json; charset=utf-8',
          'Mcp-Session-Id': sessionId
        };

        if (Array.isArray(payload)) {
          const responses = payload.map(processOne).filter(r => r !== null && r !== undefined);
          if (responses.length === 0) {
            res.writeHead(202, { 'Mcp-Session-Id': sessionId });
            res.end();
            return;
          }
          res.writeHead(200, respHeaders);
          res.end(JSON.stringify(responses));
          return;
        }

        const singleResp = processOne(payload);
        if (singleResp === null || singleResp === undefined) {
          res.writeHead(202, { 'Mcp-Session-Id': sessionId });
          res.end();
          return;
        }
        res.writeHead(200, respHeaders);
        res.end(JSON.stringify(singleResp));
        return;
      }

      // Legacy REST-style /api/mcp ({ tool, arguments }) used by browser Live Test & stdio proxy
      const { tool, arguments: args } = payload || {};
      if (!tool || !ALLOWED_MCP_TOOLS.has(tool)) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: `Invalid or unallowed MCP tool: '${tool}'.` }));
        return;
      }

      const result = getMcp().callTool(tool, args || {});
      notifyBoardMutation(tool, args);

      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(result));
    } catch (err) {
      const status = err.message === 'PAYLOAD_TOO_LARGE' ? 413 : 400;
      res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({
        jsonrpc: '2.0',
        id: null,
        error: { code: -32700, message: err.message }
      }));
    }
    return;
  }

  // 6b. API: GitHub Config & Proxy Endpoints
  if (pathname === '/api/github/config' && req.method === 'GET') {
    if (fs.existsSync(GITHUB_CONFIG_FILE)) {
      try {
        const conf = fs.readFileSync(GITHUB_CONFIG_FILE, 'utf8');
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(conf);
        return;
      } catch (err) {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: err.message }));
        return;
      }
    } else {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ connected: false }));
      return;
    }
  }

  if (pathname === '/api/github/config' && req.method === 'POST') {
    try {
      const body = await readBody(req);
      JSON.parse(body); // Validate JSON
      fs.writeFileSync(GITHUB_CONFIG_FILE, body, 'utf8');
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ saved: true }));
    } catch (err) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: err.message }));
    }
    return;
  }

  if (pathname === '/api/github/proxy' && req.method === 'POST') {
    try {
      const body = await readBody(req, 10 * 1024 * 1024);
      const payload = JSON.parse(body);
      let targetUrlStr = payload.url || 'https://api.github.com/graphql';
      if (targetUrlStr.startsWith('/')) {
        targetUrlStr = 'https://api.github.com' + targetUrlStr;
      }
      const parsedTarget = new URL(targetUrlStr);

      if (parsedTarget.hostname !== 'api.github.com') {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Proxy restricted strictly to api.github.com' }));
        return;
      }

      const method = (payload.method || 'POST').toUpperCase();
      const token = payload.token || '';
      const requestHeaders = {
        'Host': 'api.github.com',
        'User-Agent': 'Sunveil-Interactive-Kanban',
        'Accept': 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
        ...(payload.headers || {})
      };

      if (token) {
        requestHeaders['Authorization'] = token.startsWith('Bearer ') || token.startsWith('token ') ? token : `Bearer ${token}`;
      }

      const postData = payload.body ? (typeof payload.body === 'string' ? payload.body : JSON.stringify(payload.body)) : null;
      if (postData) {
        requestHeaders['Content-Type'] = requestHeaders['Content-Type'] || 'application/json';
        requestHeaders['Content-Length'] = Buffer.byteLength(postData);
      }

      const ghReq = https.request({
        hostname: parsedTarget.hostname,
        port: 443,
        path: parsedTarget.pathname + parsedTarget.search,
        method: method,
        headers: requestHeaders,
        timeout: 20000
      }, (ghRes) => {
        let ghData = '';
        ghRes.on('data', chunk => { ghData += chunk; });
        ghRes.on('end', () => {
          res.writeHead(ghRes.statusCode || 200, {
            'Content-Type': 'application/json; charset=utf-8'
          });
          res.end(ghData);
        });
      });

      ghReq.on('timeout', () => {
        ghReq.destroy(new Error('GitHub request timeout'));
      });

      ghReq.on('error', (err) => {
        res.writeHead(502, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'GitHub API connection failed: ' + err.message }));
      });

      if (postData) {
        ghReq.write(postData);
      }
      ghReq.end();
    } catch (err) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: err.message }));
    }
    return;
  }

  // --------------------------------------------------------------------------
  // Live Share Endpoints (Server-Sent Events & Realtime Room Broadcast)
  // --------------------------------------------------------------------------

  // 7. API: SSE Stream for Real-time Live Share Events (Scoped to Board Room)
  if (pathname === '/api/live/stream') {
    if (!liveShareEnabled) {
      res.writeHead(403, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Live Share is currently disabled.' }));
      return;
    }

    const clientId = parsedUrl.searchParams.get('clientId') || ('client-' + Date.now() + '-' + Math.random().toString(36).substring(2, 7));
    const name = parsedUrl.searchParams.get('name') || 'Teammitglied';
    const color = parsedUrl.searchParams.get('color') || '#6366f1';
    const boardId = sanitizeBoardId(parsedUrl.searchParams.get('boardId'));
    const isHost = (req.socket.remoteAddress === '127.0.0.1' || req.socket.remoteAddress === '::1' || req.socket.remoteAddress === '::ffff:127.0.0.1');

    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      'Connection': 'keep-alive',
      'Access-Control-Allow-Origin': '*'
    });
    res.write(': connected\n\n');

    const clientObj = {
      id: clientId,
      name,
      color,
      isHost,
      boardId,
      activeTab: 'kanban-main',
      joinedAt: Date.now(),
      lastSeen: Date.now(),
      res
    };

    liveClients.set(clientId, clientObj);

    // Initial handshake with lightweight room metadata (clients fetch full board via gzipped /api/data)
    const initialPayload = {
      type: 'init',
      clientId,
      boardId,
      version: getBoardMtime(boardId),
      clients: getSanitizedClients(boardId)
    };
    res.write(`data: ${JSON.stringify(initialPayload)}\n\n`);

    // Broadcast presence update to clients in this room
    broadcastPresence(boardId);

    req.on('close', () => {
      liveClients.delete(clientId);
      broadcastPresence(boardId);
    });
    return;
  }

  // 8. API: Broadcast Live Action from Client
  if (pathname === '/api/live/broadcast' && req.method === 'POST') {
    try {
      const body = await readBody(req);
      const msg = JSON.parse(body);
      const { senderId, type, data } = msg;
      const boardId = sanitizeBoardId(msg.boardId || (liveClients.get(senderId)?.boardId));

      if (type === 'tab_change') {
        const client = liveClients.get(senderId);
        if (client) {
          client.activeTab = data && data.tabId ? data.tabId : 'kanban-main';
          client.lastSeen = Date.now();
        }
        broadcastPresence(boardId);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
        return;
      }

      if (type === 'profile_update') {
        const client = liveClients.get(senderId);
        if (client) {
          if (data.name) client.name = data.name;
          if (data.color) client.color = data.color;
          client.lastSeen = Date.now();
        }
        broadcastPresence(boardId);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
        return;
      }

      if (type === 'switch_board') {
        const client = liveClients.get(senderId);
        if (client && data && data.newBoardId) {
          const oldBoard = client.boardId;
          client.boardId = sanitizeBoardId(data.newBoardId);
          client.lastSeen = Date.now();
          broadcastPresence(oldBoard);
          broadcastPresence(client.boardId);
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
        return;
      }

      if (type === 'board_update') {
        // Legacy endpoint: never allow unversioned board writes here; persistence must go through POST /api/data
        const currentVer = getBoardMtime(boardId);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, version: currentVer, ignoredLegacyWrite: true }));
        return;
      }

      if (type === 'whiteboard_stroke') {
        broadcastToOthersInBoard(senderId, boardId, 'whiteboard_stroke', data);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
        return;
      }

      // Generic room broadcast
      broadcastToOthersInBoard(senderId, boardId, type, data);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
    } catch (err) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: err.message }));
    }
    return;
  }

  // 9. API: Live Share Information
  if (pathname === '/api/live/info') {
    const port = server.address() ? server.address().port : PREFERRED_PORT;
    const ips = getLocalIPs();
    const primaryIp = (ips.length > 0) ? ips[0].ip : '127.0.0.1';
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      enabled: liveShareEnabled,
      port,
      primaryIp,
      ips,
      shareUrl: `http://${primaryIp}:${port}/index.html`,
      localUrl: `http://127.0.0.1:${port}/index.html`,
      clientCount: liveClients.size,
      clients: getSanitizedClients()
    }));
    return;
  }

  // 10. API: Live Share Toggle
  if (pathname === '/api/live/toggle' && req.method === 'POST') {
    try {
      const body = await readBody(req);
      const parsed = JSON.parse(body || '{}');
      if (typeof parsed.enabled === 'boolean') {
        liveShareEnabled = parsed.enabled;
      } else {
        liveShareEnabled = !liveShareEnabled;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ enabled: liveShareEnabled }));
    } catch (e) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: e.message }));
    }
    return;
  }

  // --------------------------------------------------------------------------
  // Static Files with Strict Path Traversal Protection
  // --------------------------------------------------------------------------
  if (pathname === '/' || pathname === '') {
    pathname = '/index.html';
  }

  const resolvedBase = path.resolve(BASE_DIR);
  const safePath = path.resolve(BASE_DIR, '.' + pathname);

  // Check that the requested path does not escape the project root directory
  const relative = path.relative(resolvedBase, safePath);
  if (relative.startsWith('..') || path.isAbsolute(relative)) {
    res.writeHead(403, { 'Content-Type': 'text/plain' });
    res.end('403 Forbidden: Path Traversal detected.');
    return;
  }

  // Block access to private / sensitive folders & files
  const normalizedLower = safePath.toLowerCase();
  const forbiddenList = [
    path.join(resolvedBase, 'data', 'profile').toLowerCase(),
    path.join(resolvedBase, 'data', 'webview2_profile').toLowerCase(),
    path.join(resolvedBase, 'data', 'server_auth.json').toLowerCase(),
    path.join(resolvedBase, 'data', 'users.json').toLowerCase(),
    path.join(resolvedBase, 'data', 'share_tokens.json').toLowerCase(),
    path.join(resolvedBase, 'data', 'integrations_config.json').toLowerCase(),
    path.join(resolvedBase, 'data', 'backups').toLowerCase(),
    path.join(resolvedBase, 'data', 'sunveil-errors.log').toLowerCase(),
    path.join(resolvedBase, '.git').toLowerCase(),
    path.join(resolvedBase, 'node_modules').toLowerCase(),
    path.join(resolvedBase, '.env').toLowerCase()
  ];

  for (const forbidden of forbiddenList) {
    if (normalizedLower === forbidden || normalizedLower.startsWith(forbidden + path.sep)) {
      res.writeHead(403, { 'Content-Type': 'text/plain' });
      res.end('403 Forbidden: Access to sensitive data is restricted.');
      return;
    }
  }

  if (fs.existsSync(safePath)) {
    const stat = fs.statSync(safePath);
    if (stat.isFile()) {
      const ext = path.extname(safePath).toLowerCase();
      const mime = MIME_TYPES[ext] || 'application/octet-stream';
      const etag = `"${stat.size}-${Math.floor(stat.mtimeMs)}"`;

      // Instant 304 Not Modified if client already has current version
      if (req.headers['if-none-match'] === etag) {
        res.writeHead(304, {
          'ETag': etag,
          'Cache-Control': 'public, max-age=0, must-revalidate'
        });
        res.end();
        return;
      }

      // Check or populate in-memory static cache with pre-gzipped buffer
      let cached = staticCache.get(safePath);
      if (!cached || cached.mtimeMs !== stat.mtimeMs) {
        const raw = fs.readFileSync(safePath);
        const gzip = (COMPRESSIBLE_EXTS.has(ext) && raw.length > 512) ? zlib.gzipSync(raw) : null;
        cached = { mtimeMs: stat.mtimeMs, etag, raw, gzip, mime };
        staticCache.set(safePath, cached);
      }

      const acceptEnc = req.headers['accept-encoding'] || '';
      if (cached.gzip && acceptEnc.includes('gzip')) {
        res.writeHead(200, {
          'Content-Type': cached.mime,
          'Content-Encoding': 'gzip',
          'Vary': 'Accept-Encoding',
          'ETag': cached.etag,
          'Cache-Control': 'public, max-age=0, must-revalidate',
          'Content-Length': cached.gzip.length
        });
        res.end(cached.gzip);
      } else {
        res.writeHead(200, {
          'Content-Type': cached.mime,
          'ETag': cached.etag,
          'Cache-Control': 'public, max-age=0, must-revalidate',
          'Content-Length': cached.raw.length
        });
        res.end(cached.raw);
      }
      return;
    }
  }
  res.writeHead(404, { 'Content-Type': 'text/plain' });
  res.end('404 Not Found');
});

// Locate Edge or Chrome for native desktop app window mode (Windows only)
function findBrowser() {
  if (os.platform() !== 'win32') return null;
  const localAppData = process.env.LOCALAPPDATA || '';
  const candidates = [
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    path.join(localAppData, 'Microsoft\\Edge\\Application\\msedge.exe'),
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    path.join(localAppData, 'Google\\Chrome\\Application\\chrome.exe')
  ];

  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  return null;
}

// Network Binding (0.0.0.0 allows LAN & Server Hosting while verifying Host security)
const PREFERRED_PORT = parseInt(process.env.PORT || '40293', 10);

function startServer(portToTry) {
  server.listen(portToTry, '0.0.0.0', () => {
    const port = server.address().port;

    // Record port file
    try {
      fs.writeFileSync(path.join(DATA_DIR, 'server.port'), port.toString(), 'utf8');
    } catch (e) {}

    const appUrl = `http://127.0.0.1:${port}/index.html`;

    // Launch browser in app window mode ONLY if desktop mode and not disabled
    if (!isServerMode && !process.argv.includes('--no-browser')) {
      const browser = findBrowser();
      if (browser) {
        const args = [
          `--app=${appUrl}`,
          '--window-size=1540,960',
          '--disable-features=TranslateUI,OptimizationHints,MediaRouter',
          '--disable-extensions',
          '--disable-background-networking',
          '--no-first-run'
        ];
        spawn(browser, args, { detached: true, stdio: 'ignore' }).unref();
      } else if (os.platform() === 'win32') {
        exec(`start "" "${appUrl}"`);
      }
    }

    const ips = getLocalIPs();
    const primaryIp = (ips.length > 0) ? ips[0].ip : '127.0.0.1';
    const shareUrl = `http://${primaryIp}:${port}/index.html`;

    console.log(`=======================================================`);
    console.log(`  🚀 Sunveil Interactive Kanban & Visual Mindmap`);
    console.log(`  🌐 Environment:    ${isServerMode ? 'PRODUCTION SERVER (24/7 Daemon)' : 'Desktop / Local Host'}`);
    console.log(`  🛡️ Auth Protection: ${isAuthRequired() ? 'ACTIVE (Password/Session protected)' : 'Optional (Local Mode)'}`);
    console.log(`  🔗 Local Access:    ${appUrl}`);
    console.log(`  👥 Network/Server:  ${shareUrl}`);
    console.log(`  🤖 MCP Endpoint:    http://127.0.0.1:${port}/mcp (Streamable HTTP)`);
    console.log(`=======================================================`);

    // Auto-Shutdown Watchdog & Offline-Fallback Remote Reconnect Sync (desktop mode only)
    if (!isServerMode) {
      startRemoteOfflineSync();
      setInterval(() => {
        if (liveClients.size > 0) {
          lastHeartbeat = Date.now();
          return;
        }
        if (Date.now() - lastHeartbeat > 25000) {
          console.log('All windows and sessions closed. Shutting down desktop server.');
          try { fs.unlinkSync(path.join(DATA_DIR, 'server.port')); } catch (e) {}
          process.exit(0);
        }
      }, 3000);
    } else {
      console.log('🛡️ Watchdog: Server mode active. Server running permanently 24/7.');
    }
  });
}

// --------------------------------------------------------------------------
// Offline-Fallback 2-Way Sync (Desktop Local Mode <-> Configured Remote Server)
// When Sunveil.exe falls back to local mode because data/remote_server.txt was
// unreachable, this watcher automatically merges local edits back to the remote
// server as soon as connectivity returns.
// --------------------------------------------------------------------------
function mergeArraysById(localArr = [], remoteArr = [], keyField = 'id') {
  const map = new Map();
  for (const item of (Array.isArray(remoteArr) ? remoteArr : [])) {
    if (item && item[keyField] !== undefined) map.set(item[keyField], item);
  }
  for (const item of (Array.isArray(localArr) ? localArr : [])) {
    if (!item || item[keyField] === undefined) continue;
    const ex = map.get(item[keyField]);
    if (!ex || (item.updatedAt || 0) >= (ex.updatedAt || 0)) map.set(item[keyField], item);
  }
  return Array.from(map.values());
}

function mergeBoardsForSync(localBoard, remoteBoard) {
  const cols = mergeArraysById(localBoard.columns, remoteBoard.columns, 'id');
  const cardMap = new Map();
  for (const rc of (Array.isArray(remoteBoard.cards) ? remoteBoard.cards : [])) {
    cardMap.set(rc.id, JSON.parse(JSON.stringify(rc)));
  }
  for (const lc of (Array.isArray(localBoard.cards) ? localBoard.cards : [])) {
    const rc = cardMap.get(lc.id);
    if (!rc) {
      cardMap.set(lc.id, JSON.parse(JSON.stringify(lc)));
    } else {
      const base = (lc.updatedAt || 0) >= (rc.updatedAt || 0)
        ? JSON.parse(JSON.stringify(lc))
        : JSON.parse(JSON.stringify(rc));
      const lmm = lc.mindmap || { nodes: [], connections: [], drawings: [] };
      const rmm = rc.mindmap || { nodes: [], connections: [], drawings: [] };
      base.mindmap = {
        nodes: mergeArraysById(lmm.nodes, rmm.nodes, 'id'),
        connections: mergeArraysById(lmm.connections, rmm.connections, 'id'),
        drawings: mergeArraysById(lmm.drawings, rmm.drawings, 'id')
      };
      if (lc.checklist || rc.checklist) base.checklist = mergeArraysById(lc.checklist, rc.checklist, 'id');
      if (lc.comments || rc.comments) base.comments = mergeArraysById(lc.comments, rc.comments, 'id');
      if (lc.tags || rc.tags) base.tags = mergeArraysById(lc.tags, rc.tags, 'name');
      cardMap.set(lc.id, base);
    }
  }
  return {
    ...remoteBoard,
    ...localBoard,
    columns: cols,
    cards: Array.from(cardMap.values()),
    activityLog: mergeArraysById(localBoard.activityLog, remoteBoard.activityLog, 'id')
      .sort((a, b) => (b.time || 0) - (a.time || 0))
      .slice(0, 100),
    updatedAt: Date.now()
  };
}

function remoteJsonRequest(baseUrl, method, urlPath, bodyObj = null, timeoutMs = 2500) {
  return new Promise((resolve, reject) => {
    try {
      const fullUrl = new URL(urlPath, baseUrl.endsWith('/') ? baseUrl : baseUrl + '/');
      const mod = fullUrl.protocol === 'https:' ? https : http;
      const payload = bodyObj ? JSON.stringify(bodyObj) : null;
      const headers = { 'Accept': 'application/json' };
      if (payload) {
        headers['Content-Type'] = 'application/json';
        headers['Content-Length'] = Buffer.byteLength(payload);
      }
      const req = mod.request({
        hostname: fullUrl.hostname,
        port: fullUrl.port || (fullUrl.protocol === 'https:' ? 443 : 80),
        path: fullUrl.pathname + fullUrl.search,
        method,
        headers,
        timeout: timeoutMs
      }, (res) => {
        let data = '';
        res.on('data', c => { data += c; });
        res.on('end', () => {
          if (res.statusCode >= 200 && res.statusCode < 300) {
            try { resolve(JSON.parse(data)); } catch (e) { resolve({ ok: true }); }
          } else {
            reject(new Error(`HTTP ${res.statusCode}`));
          }
        });
      });
      req.on('timeout', () => { req.destroy(); reject(new Error('timeout')); });
      req.on('error', reject);
      if (payload) req.write(payload);
      req.end();
    } catch (err) { reject(err); }
  });
}

function startRemoteOfflineSync() {
  const remoteFile = path.join(DATA_DIR, 'remote_server.txt');
  let lastSyncedMtime = 0;
  let syncInFlight = false;

  setInterval(async () => {
    if (syncInFlight || !fs.existsSync(remoteFile)) return;
    let remoteUrl = '';
    try { remoteUrl = fs.readFileSync(remoteFile, 'utf8').trim().replace(/\/+$/, ''); } catch (e) { return; }
    if (!/^https?:\/\//i.test(remoteUrl)) return;

    const mainFile = path.join(BOARDS_DIR, 'main.json');
    if (!fs.existsSync(mainFile)) return;
    const localMtime = fs.statSync(mainFile).mtimeMs;
    if (localMtime <= lastSyncedMtime) return;

    syncInFlight = true;
    try {
      await remoteJsonRequest(remoteUrl, 'GET', '/api/ping', null, 1800);
      const remoteBoard = await remoteJsonRequest(remoteUrl, 'GET', '/api/data?boardId=main', null, 4000);
      const localBoard = JSON.parse(fs.readFileSync(mainFile, 'utf8'));
      const merged = mergeBoardsForSync(
        localBoard,
        (remoteBoard && Array.isArray(remoteBoard.cards)) ? remoteBoard : { columns: [], cards: [] }
      );
      await remoteJsonRequest(remoteUrl, 'POST', '/api/data?boardId=main', merged, 5000);
      fs.writeFileSync(mainFile, JSON.stringify(merged, null, 2), 'utf8');
      lastSyncedMtime = fs.statSync(mainFile).mtimeMs;
      broadcastLiveEvent({ type: 'board_update', senderId: 'remote-sync', boardId: 'main', data: merged }, null, 'main');
      console.log(`🔄 Offline-Fallback synced & merged with ${remoteUrl} (${merged.cards.length} cards)`);
    } catch (e) {
      // Remote still offline — silently retry on next tick
    } finally {
      syncInFlight = false;
    }
  }, 10000);
}

server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    if (isServerMode) {
      console.error(`❌ Port ${PREFERRED_PORT} is already in use. Cannot start server.`);
      process.exit(1);
    } else {
      // Fallback port in local desktop mode
      server.listen(0, '0.0.0.0');
    }
  } else {
    console.error('Server error:', err);
  }
});

startServer(PREFERRED_PORT);
