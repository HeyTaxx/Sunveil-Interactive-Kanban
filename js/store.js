/**
 * Sunveil Store - Dual Persistence: Local Disk File (via Native Host API) & LocalStorage
 */

const STORAGE_KEY = 'sunveil_kanban_mindmap_v1';

class DataStore {
  constructor() {
    this.activeBoardId = this.detectBoardId();
    this.boardsList = [];
    this.data = this.loadFromStorage() || this.createDefaultDataset();
    this.listeners = [];
    this.saveDebounceTimer = null;
    this.isSaving = false;

    this.lastLoadedVersion = 0;
    this.lastLocalSaveAt = 0;
    this.hasLoadedFromServer = false;
    this.isDirty = false;
    this._editSeq = 0;
    this._lastInputAt = 0;
    this._idbPutTimer = null;
    this._idbSnapTimer = null;
    this._lsSkippedBoardId = null;
    this._lastStatusKey = '';
    this._pendingResave = false;
    this._pendingSaveReason = 'edit';
    this.isSyncing = false;
    this.isReconciling = false;
    this.offlinePendingSync = this.loadOfflinePendingFlag();
    this.offlineDeletedCards = this.loadOfflineTombstones('cards');
    this.offlineDeletedCols = this.loadOfflineTombstones('cols');

    // Load from disk API if running via native executable/server
    this.syncFromDisk();

    // Start background sync for external/MCP changes & offline reconnect reconciliation
    this.startLiveSync();
    this.startOfflineReconnectWatcher();

    // Listen for URL changes via history navigation
    window.addEventListener('popstate', () => {
      const currentUrlBoard = this.detectBoardId();
      if (currentUrlBoard !== this.activeBoardId) {
        this.switchBoard(currentUrlBoard, false);
      }
    });

    // Only flush on unload/hide if this tab actually has unsaved local edits
    window.addEventListener('beforeunload', () => {
      if (this.isDirty || this.saveDebounceTimer || (window.mindmapApp && window.mindmapApp.hasDirtyNodes && window.mindmapApp.hasDirtyNodes())) {
        this.saveImmediate('flush');
      }
    });
    window.addEventListener('pagehide', () => {
      if (this.isDirty || this.saveDebounceTimer || (window.mindmapApp && window.mindmapApp.hasDirtyNodes && window.mindmapApp.hasDirtyNodes())) {
        this.saveImmediate('flush');
      }
    });
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') {
        if (this.isDirty || this.saveDebounceTimer || (window.mindmapApp && window.mindmapApp.hasDirtyNodes && window.mindmapApp.hasDirtyNodes())) {
          this.saveImmediate('flush');
        }
      } else if (document.visibilityState === 'visible') {
        this.checkDiskVersion();
      }
    });
  }

  detectBoardId() {
    try {
      const params = new URLSearchParams(window.location.search);
      const b = params.get('board');
      if (b) {
        return b.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 50) || 'main';
      }
    } catch (e) {}
    return 'main';
  }

  getStorageKey() {
    return `${STORAGE_KEY}_${this.activeBoardId}`;
  }

  async syncFromDisk(isExternalUpdate = false) {
    if (this.isSyncing) return;
    this.isSyncing = true;
    try {
      const res = await fetch(`/api/data?boardId=${encodeURIComponent(this.activeBoardId)}`, { cache: 'no-store' });
      if (res.ok) {
        const headerVer = Number((res.headers && res.headers.get && res.headers.get('X-Board-Version')) || 0);
        const diskData = await res.json();
        if (diskData && Array.isArray(diskData.columns) && Array.isArray(diskData.cards)) {
          // On initial app/tab load, the SERVER is ALWAYS authoritative — never let an old local cache overwrite collaborators!
          if (!this.hasLoadedFromServer && !this.isDirty) {
            if (this.offlinePendingSync && this.loadOfflineDirtyFlag()) {
              // Preserve any previous offline edits safely in IndexedDB local snapshots instead of overwriting the live server
              try {
                const idbSnap = await this.idbGetBoard(this.activeBoardId);
                const toPreserve = (idbSnap && idbSnap.data && Array.isArray(idbSnap.data.cards)) ? idbSnap.data : this.data;
                if (toPreserve && Array.isArray(toPreserve.cards) && toPreserve.cards.length > 0) {
                  await this.idbSaveLocalSnapshot(this.activeBoardId, toPreserve, 'offline-unsynced', true);
                  this.showStorageWarning('Loaded latest server board. Previous unsynced local state was saved in Backups -> Local Snapshots.');
                }
              } catch (e) {}
            }
            if (this.offlinePendingSync) {
              this.setOfflinePending(false, false);
              this.offlineDeletedCards = {};
              this.offlineDeletedCols = {};
              this.saveOfflineTombstones('cards', {});
              this.saveOfflineTombstones('cols', {});
            }
          } else if (this.isDirty) {
            // User actively edited in THIS tab while sync was running -> merge onto latest server version
            this.isSyncing = false;
            await this.reconcileAndSync(diskData, headerVer);
            return;
          }

          this.data = diskData;
          this.hasLoadedFromServer = true;
          this.isDirty = false;
          if (headerVer) {
            this.lastLoadedVersion = headerVer;
          } else {
            try {
              const vRes = await fetch(`/api/version?boardId=${encodeURIComponent(this.activeBoardId)}`, { cache: 'no-store' });
              if (vRes.ok) {
                const vData = await vRes.json();
                if (vData && vData.version) this.lastLoadedVersion = vData.version;
              }
            } catch (e) {}
          }

          this.saveToStorage(null, { immediate: false });
          this.notifyListeners();

          if (window.kanbanApp) {
            window.kanbanApp.render();
          }
          if (window.tabsManager && window.tabsManager.activeTabId !== 'kanban-main' && window.mindmapApp) {
            const activeCardId = window.tabsManager.activeTabId.replace('card-tab-', '');
            const card = this.getCard(activeCardId);
            // Avoid tearing down an active mindmap editor while the user is mid-typing
            if (card && !this.isActivelyEditing()) {
              window.mindmapApp.loadCard(card.id, true);
            }
          }

          if (isExternalUpdate) {
            this.updateStatusIndicator('Disk synchronisiert');
            const toast = document.getElementById('toast-notification');
            const msgEl = document.getElementById('toast-message');
            if (toast && msgEl) {
              msgEl.textContent = '🔄 Board synchronisiert!';
              toast.classList.add('visible');
              setTimeout(() => toast.classList.remove('visible'), 2000);
            }
          }
          console.log(`✅ Board "${this.activeBoardId}" erfolgreich geladen (v=${this.lastLoadedVersion}).`);
        }
      } else if (res.status === 404) {
        // Brand-new board that doesn't exist on server yet
        if (this.isDirty) this.saveImmediate();
      }
    } catch (e) {
      // Running standalone in browser without server: hydrate from IndexedDB if newer than localStorage
      try {
        const idbSnap = await this.idbGetBoard(this.activeBoardId);
        const localTs = (this.data && this.data.updatedAt) || 0;
        if (idbSnap && idbSnap.data && Array.isArray(idbSnap.data.cards)) {
          const idbTs = idbSnap.savedAt || idbSnap.data.updatedAt || 0;
          if (idbTs > localTs) {
            this.data = idbSnap.data;
            this.lastLocalPersistAt = idbTs;
            if (window.kanbanApp) window.kanbanApp.render();
            this.notifyListeners();
          }
        }
      } catch (idbErr) {}
      console.log('ℹ️ Verwende lokalen Offline-Speicher.');
    } finally {
      this.isSyncing = false;
    }
  }

  startLiveSync() {
    window.addEventListener('focus', () => this.checkDiskVersion());
    this._syncTick = 0;
    setInterval(() => {
      this._syncTick++;
      // When SSE Live Share is connected, push updates are instant — poll disk only every 15s for MCP edits
      const sseActive = window.liveShare && window.liveShare.connected;
      if (sseActive && (this._syncTick % 3 !== 0)) return;
      this.checkDiskVersion();
    }, 5000);
  }

  isActivelyEditing() {
    if (Date.now() - (this._lastInputAt || 0) < 3000) return true;
    const el = document.activeElement;
    if (!el) return false;
    const isEditor = el.isContentEditable || el.tagName === 'TEXTAREA' || (el.tagName === 'INPUT' && !['button', 'checkbox', 'radio', 'submit'].includes((el.type || '').toLowerCase()));
    return Boolean(isEditor && this.isDirty);
  }

  async checkDiskVersion() {
    // Skip if actively typing, saving, dirty, reconciling, or within 2.5s of our own save
    if (this.isSaving || this.saveDebounceTimer || this.isSyncing || this.isReconciling || this.isDirty || this.isActivelyEditing()) return;
    if (Date.now() - (this.lastLocalSaveAt || 0) < 2500) return;
    try {
      const res = await fetch(`/api/version?boardId=${encodeURIComponent(this.activeBoardId)}`, { cache: 'no-store' });
      if (res.ok) {
        const { version } = await res.json();
        // If this tab never loaded from the server yet (e.g. opened before login), pull the live board first!
        if (!this.hasLoadedFromServer || !this.lastLoadedVersion) {
          await this.syncFromDisk(false);
          return;
        }
        if (version && version > this.lastLoadedVersion + 50) {
          console.log(`🔄 Externe Änderung am Board "${this.activeBoardId}" erkannt. Lade neu...`);
          await this.syncFromDisk(true);
        }
      }
    } catch (e) {}
  }

  createDefaultDataset() {
    const colBacklogId = 'col-1';
    const colProgressId = 'col-2';
    const colReviewId = 'col-3';
    const colDoneId = 'col-4';

    const cardDemoId = 'card-demo-1';
    const card2Id = 'card-demo-2';
    const card3Id = 'card-demo-3';

    return {
      title: '🚀 Project Workspace',
      columns: [
        { id: colBacklogId, title: '💡 Ideas & Concepts', color: '#6366f1' },
        { id: colProgressId, title: '⚡ In Progress', color: '#38bdf8' },
        { id: colReviewId, title: '🔍 Review & Testing', color: '#f59e0b' },
        { id: colDoneId, title: '✅ Done', color: '#10b981' }
      ],
      cards: [
        {
          id: cardDemoId,
          columnId: colProgressId,
          title: 'Visual Mindmap & Canvas Demo',
          order: 0,
          tags: [{ name: 'UI / UX', color: '#6366f1' }, { name: 'Interactive', color: '#38bdf8' }],
          mindmap: {
            nodes: [
              {
                id: 'center-root',
                isCenter: true,
                type: 'bubble',
                title: 'Visual Mindmap & Canvas Demo',
                content: 'Central mindmap for this task. All notes, links, and sketches are collected here.',
                x: 4800,
                y: 4800,
                color: '#6366f1'
              },
              {
                id: 'node-sub-1',
                type: 'bubble',
                title: '🎨 Color Palette & Themes',
                content: 'Sleek dark mode with accents in Indigo, Sky Blue, and Emerald.',
                x: 4400,
                y: 4680,
                color: '#38bdf8'
              },
              {
                id: 'node-sub-2',
                type: 'bubble',
                title: '✏️ Freehand Sketching',
                content: 'Use the pen tool to handwrite notes, sketch arrows, and draw diagrams freely!',
                x: 5200,
                y: 4680,
                color: '#10b981'
              },
              {
                id: 'node-sub-3',
                type: 'link',
                title: 'Web Documentation & Docs',
                url: 'https://developer.mozilla.org',
                content: 'Embedded links and web resources inside mindmap bubbles.',
                x: 4800,
                y: 5120,
                color: '#f59e0b'
              }
            ],
            connections: [
              { id: 'conn-1', fromId: 'center-root', toId: 'node-sub-1', color: '#38bdf8' },
              { id: 'conn-2', fromId: 'center-root', toId: 'node-sub-2', color: '#10b981' },
              { id: 'conn-3', fromId: 'center-root', toId: 'node-sub-3', color: '#f59e0b' }
            ],
            drawings: [
              {
                tool: 'arrow',
                color: '#38bdf8',
                size: 3,
                startX: 4580,
                startY: 4720,
                endX: 4760,
                endY: 4800
              },
              {
                tool: 'pen',
                color: '#10b981',
                size: 3,
                points: [
                  { x: 5080, y: 4720 },
                  { x: 5090, y: 4725 },
                  { x: 5110, y: 4740 },
                  { x: 5140, y: 4755 },
                  { x: 5170, y: 4760 }
                ]
              }
            ]
          }
        },
        {
          id: card2Id,
          columnId: colBacklogId,
          title: 'Local Architecture & Performance',
          order: 0,
          tags: [{ name: 'Core', color: '#f59e0b' }],
          mindmap: {
            nodes: [
              {
                id: 'center-root',
                isCenter: true,
                type: 'bubble',
                title: 'Local Architecture & Performance',
                content: 'Saves instantly in local browser storage and synchronizes to local disk files with zero dependencies.',
                x: 4800,
                y: 4800,
                color: '#f59e0b'
              }
            ],
            connections: [],
            drawings: []
          }
        },
        {
          id: card3Id,
          columnId: colDoneId,
          title: 'Edge Tab Integration',
          order: 0,
          tags: [{ name: 'Done', color: '#10b981' }],
          mindmap: {
            nodes: [
              {
                id: 'center-root',
                isCenter: true,
                type: 'bubble',
                title: 'Edge Tab Integration',
                content: 'Quickly switch between the master Kanban board and multiple open card mindmaps.',
                x: 4800,
                y: 4800,
                color: '#10b981'
              }
            ],
            connections: [],
            drawings: []
          }
        }
      ]
    };
  }

  loadFromStorage() {
    try {
      const key = this.getStorageKey();
      let raw = localStorage.getItem(key);
      if (!raw && this.activeBoardId === 'main') {
        raw = localStorage.getItem(STORAGE_KEY);
      }
      if (!raw) return null;
      return JSON.parse(raw);
    } catch (e) {
      console.warn('LocalStorage nicht verfügbar:', e);
      return null;
    }
  }

  openIndexedDB() {
    if (this._idbPromise) return this._idbPromise;
    if (typeof indexedDB === 'undefined') return Promise.resolve(null);
    this._idbPromise = new Promise((resolve) => {
      try {
        const req = indexedDB.open('sunveil_kanban_db', 3);
        req.onupgradeneeded = (e) => {
          const db = e.target.result;
          if (!db.objectStoreNames.contains('boards')) {
            db.createObjectStore('boards', { keyPath: 'boardId' });
          }
          if (!db.objectStoreNames.contains('snapshots')) {
            const snapStore = db.createObjectStore('snapshots', { keyPath: 'id' });
            snapStore.createIndex('by_board', 'boardId', { unique: false });
          }
          if (!db.objectStoreNames.contains('snapshot_meta')) {
            const metaStore = db.createObjectStore('snapshot_meta', { keyPath: 'id' });
            metaStore.createIndex('by_board', 'boardId', { unique: false });
          }
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = (err) => {
          console.error('[Store] IndexedDB open failed:', err);
          resolve(null);
        };
      } catch (e) {
        console.error('[Store] IndexedDB unavailable:', e);
        resolve(null);
      }
    });
    return this._idbPromise;
  }

  parseSnapshotTimestampFromId(id, boardId) {
    if (!id || typeof id !== 'string') return 0;
    const prefix = `${boardId}-`;
    if (id.startsWith(prefix)) {
      const rest = id.slice(prefix.length);
      const ts = parseInt(rest.split('-')[0], 10);
      if (Number.isFinite(ts) && ts > 0) return ts;
    }
    const m = id.match(/-(\d{10,14})-/);
    return m ? parseInt(m[1], 10) : 0;
  }

  async getSnapshotKeysForBoard(db, boardId) {
    return new Promise((resolve) => {
      try {
        const tx = db.transaction('snapshots', 'readonly');
        const idx = tx.objectStore('snapshots').index('by_board');
        const keys = [];
        // openKeyCursor reads ONLY primary keys without deserializing multi-MB board payloads
        const req = idx.openKeyCursor(IDBKeyRange.only(boardId));
        req.onsuccess = (e) => {
          const cursor = e.target.result;
          if (cursor) {
            keys.push(cursor.primaryKey);
            cursor.continue();
          } else {
            resolve(keys);
          }
        };
        req.onerror = () => resolve(keys);
      } catch (e) {
        resolve([]);
      }
    });
  }

  async pruneLocalSnapshots(db, boardId, maxKeep) {
    const keys = await this.getSnapshotKeysForBoard(db, boardId);
    if (keys.length <= maxKeep) return;
    keys.sort((a, b) => this.parseSnapshotTimestampFromId(b, boardId) - this.parseSnapshotTimestampFromId(a, boardId));
    const toDelete = keys.slice(maxKeep);
    const stores = db.objectStoreNames.contains('snapshot_meta') ? ['snapshots', 'snapshot_meta'] : ['snapshots'];
    await new Promise((resolve) => {
      try {
        const tx = db.transaction(stores, 'readwrite');
        const snapStore = tx.objectStore('snapshots');
        const metaStore = stores.includes('snapshot_meta') ? tx.objectStore('snapshot_meta') : null;
        for (const id of toDelete) {
          snapStore.delete(id);
          if (metaStore) metaStore.delete(id);
        }
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => resolve(false);
      } catch (e) {
        resolve(false);
      }
    });
  }

  async idbSaveLocalSnapshot(boardId, boardData, reason = 'auto', force = false, preByteSize = 0) {
    const now = Date.now();
    // Auto-snapshots run at most every 2 minutes and never while the user is actively typing
    if (!force) {
      if (this._lastLocalSnapAt && (now - this._lastLocalSnapAt < 120 * 1000)) return false;
      if (now - (this._lastInputAt || 0) < 3000) return false;
    }
    const db = await this.openIndexedDB();
    if (!db || !db.objectStoreNames.contains('snapshots')) return false;
    this._lastLocalSnapAt = now;
    try {
      const byteSize = preByteSize || (force ? JSON.stringify(boardData).length : 0);
      const id = `${boardId}-${now}-${Math.random().toString(36).slice(2, 6)}`;
      const meta = {
        id,
        boardId,
        reason,
        savedAt: now,
        cardCount: Array.isArray(boardData.cards) ? boardData.cards.length : 0,
        byteSize
      };
      // IndexedDB performs structured cloning internally — no redundant JSON.parse(JSON.stringify(...))
      const record = { ...meta, data: boardData };
      const stores = db.objectStoreNames.contains('snapshot_meta') ? ['snapshots', 'snapshot_meta'] : ['snapshots'];
      await new Promise((resolve) => {
        const tx = db.transaction(stores, 'readwrite');
        tx.objectStore('snapshots').put(record);
        if (stores.includes('snapshot_meta')) {
          tx.objectStore('snapshot_meta').put(meta);
        }
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => resolve(false);
      });
      // Keep fewer local snapshots for large media-heavy boards to avoid multi-hundred-MB IndexedDB bloat
      const maxKeep = byteSize > 1024 * 1024 ? 15 : 40;
      await this.pruneLocalSnapshots(db, boardId, maxKeep);
      return true;
    } catch (e) {
      console.error('[Store] Local snapshot save failed:', e);
      return false;
    }
  }

  async getLocalSnapshots(boardId = this.activeBoardId) {
    const db = await this.openIndexedDB();
    if (!db || !db.objectStoreNames.contains('snapshots')) return [];
    const byId = new Map();

    // 1. Read lightweight metadata store (no multi-MB board payloads deserialized)
    if (db.objectStoreNames.contains('snapshot_meta')) {
      const metaRows = await new Promise((resolve) => {
        try {
          const tx = db.transaction('snapshot_meta', 'readonly');
          const idx = tx.objectStore('snapshot_meta').index('by_board');
          const req = idx.getAll(boardId);
          req.onsuccess = () => resolve(req.result || []);
          req.onerror = () => resolve([]);
        } catch (e) {
          resolve([]);
        }
      });
      for (const r of metaRows) {
        byId.set(r.id, {
          id: r.id,
          boardId: r.boardId,
          reason: r.reason || 'auto',
          savedAt: r.savedAt || this.parseSnapshotTimestampFromId(r.id, boardId),
          cardCount: r.cardCount || 0,
          byteSize: r.byteSize || 0
        });
      }
    }

    // 2. Include any legacy v2 snapshot keys via openKeyCursor (zero payload deserialization)
    const keys = await this.getSnapshotKeysForBoard(db, boardId);
    for (const id of keys) {
      if (!byId.has(id)) {
        byId.set(id, {
          id,
          boardId,
          reason: 'auto',
          savedAt: this.parseSnapshotTimestampFromId(id, boardId),
          cardCount: 0,
          byteSize: 0
        });
      }
    }

    return Array.from(byId.values()).sort((a, b) => b.savedAt - a.savedAt);
  }

  async restoreLocalSnapshot(snapshotId) {
    const db = await this.openIndexedDB();
    if (!db || !db.objectStoreNames.contains('snapshots')) return false;
    const record = await new Promise((resolve) => {
      try {
        const tx = db.transaction('snapshots', 'readonly');
        const req = tx.objectStore('snapshots').get(snapshotId);
        req.onsuccess = () => resolve(req.result || null);
        req.onerror = () => resolve(null);
      } catch (e) {
        resolve(null);
      }
    });
    if (!record || !record.data || !Array.isArray(record.data.cards)) return false;
    // Save current state as a safety snapshot before restoring
    await this.idbSaveLocalSnapshot(this.activeBoardId, this.data, 'pre-restore', true);
    this.data = JSON.parse(JSON.stringify(record.data));
    this.data.updatedAt = Date.now();
    this.isDirty = true;
    this.saveImmediate('restore');
    if (window.kanbanApp) window.kanbanApp.render();
    return true;
  }

  async idbPutBoard(boardId, boardData) {
    const db = await this.openIndexedDB();
    if (!db) return false;
    return new Promise((resolve) => {
      try {
        const tx = db.transaction('boards', 'readwrite');
        const store = tx.objectStore('boards');
        const savedAt = Date.now();
        store.put({ boardId, data: boardData, savedAt });
        tx.oncomplete = () => {
          this.lastLocalPersistAt = savedAt;
          this.saveLocalPersistTimestamp(savedAt, boardId);
          resolve(true);
        };
        tx.onerror = (err) => {
          console.error('[Store] IndexedDB write failed:', err);
          resolve(false);
        };
      } catch (e) {
        console.error('[Store] IndexedDB transaction error:', e);
        resolve(false);
      }
    });
  }

  async idbGetBoard(boardId) {
    const db = await this.openIndexedDB();
    if (!db) return null;
    return new Promise((resolve) => {
      try {
        const tx = db.transaction('boards', 'readonly');
        const req = tx.objectStore('boards').get(boardId);
        req.onsuccess = () => resolve(req.result || null);
        req.onerror = () => resolve(null);
      } catch (e) {
        console.error('[Store] IndexedDB read error:', e);
        resolve(null);
      }
    });
  }

  showStorageWarning(message) {
    const now = Date.now();
    if (this._lastStorageWarnAt && now - this._lastStorageWarnAt < 8000) return;
    this._lastStorageWarnAt = now;
    const toast = document.getElementById('toast-notification');
    const msgEl = document.getElementById('toast-message');
    if (toast && msgEl) {
      msgEl.textContent = message;
      toast.classList.add('visible');
      setTimeout(() => toast.classList.remove('visible'), 4500);
    }
  }

  scheduleIdleIdbPersist(boardId, byteSize = 0, lsSaved = false) {
    if (this._idbPutTimer) {
      clearTimeout(this._idbPutTimer);
      this._idbPutTimer = null;
    }
    const runPersist = () => {
      this._idbPutTimer = null;
      // If the user resumed typing, defer IndexedDB structured-clone write until idle
      if (Date.now() - (this._lastInputAt || 0) < 1200) {
        this._idbPutTimer = setTimeout(runPersist, 1500);
        return;
      }
      const targetBoardId = this.activeBoardId;
      if (targetBoardId !== boardId) return;
      this.idbPutBoard(targetBoardId, this.data).then((idbOk) => {
        if (idbOk) {
          this.scheduleIdleSnapshot(targetBoardId, byteSize);
        } else if (!lsSaved) {
          console.error('[Store] Local persistence failed in both localStorage and IndexedDB.');
          this.showStorageWarning('Local backup storage full — keep server connection active to avoid data loss.');
        }
      });
    };

    const delay = byteSize > 512 * 1024 ? 1500 : 400;
    this._idbPutTimer = setTimeout(() => {
      if (typeof requestIdleCallback === 'function') {
        requestIdleCallback(() => runPersist(), { timeout: 2500 });
      } else {
        runPersist();
      }
    }, delay);
  }

  scheduleIdleSnapshot(boardId, byteSize = 0) {
    if (this._idbSnapTimer) return;
    const now = Date.now();
    if (this._lastLocalSnapAt && (now - this._lastLocalSnapAt < 120 * 1000)) return;
    this._idbSnapTimer = setTimeout(() => {
      this._idbSnapTimer = null;
      if (Date.now() - (this._lastInputAt || 0) < 3000) return;
      if (this.activeBoardId !== boardId) return;
      const exec = () => this.idbSaveLocalSnapshot(boardId, this.data, 'auto', false, byteSize);
      if (typeof requestIdleCallback === 'function') {
        requestIdleCallback(exec, { timeout: 4000 });
      } else {
        exec();
      }
    }, 3000);
  }

  saveToStorage(preSerializedJson = null, options = {}) {
    const now = Date.now();
    const boardId = this.activeBoardId;
    const immediate = Boolean(options && options.immediate);
    const MAX_SYNC_LOCALSTORAGE_CHARS = 512 * 1024;
    let lsSaved = false;
    let byteSize = 0;

    try {
      const jsonStr = typeof preSerializedJson === 'string' ? preSerializedJson : JSON.stringify(this.data);
      byteSize = jsonStr.length;
      if (byteSize <= MAX_SYNC_LOCALSTORAGE_CHARS) {
        const key = this.getStorageKey();
        localStorage.setItem(key, jsonStr);
        lsSaved = true;
        this._lsSkippedBoardId = null;
        this.lastLocalPersistAt = now;
        this.saveLocalPersistTimestamp(now, boardId);
      } else if (this._lsSkippedBoardId !== boardId) {
        // Skip synchronous multi-MB localStorage writes (WebView2/Chromium blocks main thread for hundreds of ms)
        // Clear stale localStorage copy once so outdated data never flashes on startup; IndexedDB holds full board
        this._lsSkippedBoardId = boardId;
        try {
          localStorage.removeItem(this.getStorageKey());
          if (boardId === 'main') localStorage.removeItem(STORAGE_KEY);
        } catch (rmErr) {}
      }
    } catch (e) {
      this._lsSkippedBoardId = boardId;
      try {
        localStorage.removeItem(this.getStorageKey());
        if (boardId === 'main') localStorage.removeItem(STORAGE_KEY);
      } catch (rmErr) {}
      console.warn('[Store] localStorage quota reached, relying on IndexedDB:', e.message || e);
    }

    if (immediate) {
      if (this._idbPutTimer) {
        clearTimeout(this._idbPutTimer);
        this._idbPutTimer = null;
      }
      this.idbPutBoard(boardId, this.data).then((idbOk) => {
        if (idbOk) {
          this.scheduleIdleSnapshot(boardId, byteSize);
        } else if (!lsSaved) {
          console.error('[Store] Local persistence failed in both localStorage and IndexedDB.');
          this.showStorageWarning('Local backup storage full — keep server connection active to avoid data loss.');
        }
      });
    } else {
      this.scheduleIdleIdbPersist(boardId, byteSize, lsSaved);
    }
  }

  // Auto-Save: Debounced generously so rapid typing never triggers multi-MB serialization mid-word
  save(delayMs = 900) {
    const now = Date.now();
    this._editSeq++;
    this._lastInputAt = now;
    this.isDirty = true;
    this.data.updatedAt = now;
    const text = window.i18n ? window.i18n.t('status_saving') : 'Saving...';
    this.updateStatusIndicator(text, 'saving');
    clearTimeout(this.saveDebounceTimer);
    this.saveDebounceTimer = setTimeout(() => {
      this.saveDebounceTimer = null;
      this.saveImmediate('edit');
    }, Math.max(150, Number(delayMs) || 900));
  }

  saveImmediate(saveReason = 'edit') {
    if (this.saveDebounceTimer) {
      clearTimeout(this.saveDebounceTimer);
      this.saveDebounceTimer = null;
    }
    if (window.mindmapApp && typeof window.mindmapApp.flushDirtyNodes === 'function') {
      window.mindmapApp.flushDirtyNodes();
    }
    // Never write back to disk/storage if this tab never had user edits (prevents stale tab overwrites!)
    if (!this.isDirty && saveReason !== 'import' && saveReason !== 'restore') {
      return;
    }
    // Serialize ONCE and share across storage + network save
    let jsonString = null;
    try {
      this.data.updatedAt = Date.now();
      jsonString = JSON.stringify(this.data);
    } catch (e) {
      console.error('[Store] Board serialization failed:', e);
      return;
    }
    const isUrgentFlush = saveReason !== 'edit';
    this.saveToStorage(jsonString, { immediate: isUrgentFlush });
    this.saveToDisk(saveReason, jsonString);
    this.notifyListeners();
  }

  async saveToDisk(saveReason = 'edit', preSerializedJson = null) {
    // If we already have queued offline changes, reconcile with server first instead of blind overwrite
    if (this.offlinePendingSync && saveReason !== 'import' && saveReason !== 'restore') {
      await this.reconcileAndSync();
      return;
    }

    // If this tab hasn't loaded the authoritative server board yet, merge instead of blind-overwriting!
    if (!this.hasLoadedFromServer && saveReason !== 'import' && saveReason !== 'restore') {
      this.setOfflinePending(true, true);
      await this.reconcileAndSync();
      return;
    }

    if (this.isSaving) {
      this._pendingResave = true;
      this._pendingSaveReason = saveReason;
      return;
    }

    const savingBoardId = this.activeBoardId;
    const saveSeq = this._editSeq;
    this.isSaving = true;
    this.lastLocalSaveAt = Date.now();
    this.data.updatedAt = this.lastLocalSaveAt;
    try {
      // Reuse pre-serialized JSON to avoid redundant multi-MB JSON.stringify on the main thread
      const jsonString = typeof preSerializedJson === 'string' ? preSerializedJson : JSON.stringify(this.data);
      const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
      const timer = ctrl ? setTimeout(() => ctrl.abort(), 20000) : null;
      const res = await fetch(`/api/data?boardId=${encodeURIComponent(savingBoardId)}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-client-id': (window.liveShare && window.liveShare.clientId) ? window.liveShare.clientId : '',
          'x-board-id': savingBoardId,
          'x-base-version': String(this.lastLoadedVersion || 0),
          'x-save-reason': saveReason
        },
        body: jsonString,
        signal: ctrl ? ctrl.signal : undefined
      });
      if (timer) clearTimeout(timer);
      if (res.ok) {
        const resJson = await res.json();
        if (resJson && resJson.version && savingBoardId === this.activeBoardId) {
          this.lastLoadedVersion = resJson.version;
        }
        if (resJson && Array.isArray(resJson.assetReplacements) && resJson.assetReplacements.length > 0 && savingBoardId === this.activeBoardId) {
          this.applyAssetReplacements(resJson.assetReplacements);
        }
        this.hasLoadedFromServer = true;
        // Only mark clean if no newer edits arrived while this request was in flight
        if (this._editSeq === saveSeq && !this._pendingResave && !this.saveDebounceTimer) {
          this.isDirty = false;
        }
        // Clear any stale offline tombstones once an online save succeeds
        if (Object.keys(this.offlineDeletedCards).length > 0 || Object.keys(this.offlineDeletedCols).length > 0) {
          this.offlineDeletedCards = {};
          this.offlineDeletedCols = {};
          this.saveOfflineTombstones('cards', {});
          this.saveOfflineTombstones('cols', {});
        }
        this.lastLocalSaveAt = Date.now();
        if (!this.isDirty) {
          this.updateStatusIndicator(window.i18n ? window.i18n.t('status_saved') : 'Saved', 'saved');
        }
      } else if (res.status === 409) {
        // Server has a newer version from another tab/device -> merge safely instead of overwriting!
        const conflict = await res.json().catch(() => ({}));
        console.warn('[Store] Server version conflict (409) — merging with latest server state.');
        this.isSaving = false;
        if (conflict && conflict.serverData) {
          if (this.isDirty) {
            await this.reconcileAndSync(conflict.serverData, conflict.serverVersion || 0);
          } else {
            this.data = conflict.serverData;
            this.lastLoadedVersion = conflict.serverVersion || Date.now();
            this.hasLoadedFromServer = true;
            this.saveToStorage(null, { immediate: false });
            if (window.kanbanApp) window.kanbanApp.render();
          }
        } else {
          await this.reconcileAndSync();
        }
        return;
      } else {
        if (res.status === 401) {
          this.showStorageWarning('Session expired — please log in again to save changes to the server.');
          this.setOfflinePending(true, this.isDirty);
          this.updateStatusIndicator('Login required', 'offline');
          return;
        } else if (res.status === 413) {
          this.showStorageWarning('Board exceeds server payload limit — remove oversized images to save.');
          return;
        }
        throw new Error(`HTTP ${res.status}`);
      }
    } catch (e) {
      console.error('[Store] Server save failed, queuing offline sync:', e.message || e);
      // Server unreachable / offline -> queue local changes for automatic 2-way merge on reconnect
      this.setOfflinePending(true, this.isDirty);
      this.updateStatusIndicator('Offline (Queued)', 'offline');
    } finally {
      this.isSaving = false;
      if (this._pendingResave && savingBoardId === this.activeBoardId) {
        const nextReason = this._pendingSaveReason || 'edit';
        this._pendingResave = false;
        if (nextReason === 'edit' && Date.now() - (this._lastInputAt || 0) < 900) {
          // User is still typing — debounce rather than immediately re-serializing mid-word
          this.save(900);
        } else {
          if (window.mindmapApp && typeof window.mindmapApp.flushDirtyNodes === 'function') {
            window.mindmapApp.flushDirtyNodes();
          }
          this.saveToDisk(nextReason);
        }
      }
    }
  }

  applyAssetReplacements(replacements) {
    if (!Array.isArray(replacements) || !this.data || !Array.isArray(this.data.cards)) return;
    let changed = false;
    for (const rep of replacements) {
      if (!rep || !rep.cardId || !rep.url) continue;
      const card = this.data.cards.find(c => c.id === rep.cardId);
      if (!card) continue;
      if (rep.field === 'coverImage') {
        card.coverImage = rep.url;
        changed = true;
      } else if (rep.field === 'imgSrc' && rep.nodeId && card.mindmap && Array.isArray(card.mindmap.nodes)) {
        const node = card.mindmap.nodes.find(n => n.id === rep.nodeId);
        if (node) {
          node.imgSrc = rep.url;
          changed = true;
          const imgEl = document.querySelector(`#node-elem-${CSS.escape(rep.nodeId)} .node-img-wrapper img`);
          if (imgEl && imgEl.getAttribute('src') !== rep.url) {
            imgEl.setAttribute('src', rep.url);
          }
        }
      }
    }
    if (changed) {
      // Persist slimmed URL-based board back to local storage/IndexedDB on idle
      this._lsSkippedBoardId = null;
      this.saveToStorage(null, { immediate: false });
    }
  }

  // --------------------------------------------------------------------------
  // Offline-First Queue, Reconnect Watcher & Smart 2-Way Merge Sync
  // --------------------------------------------------------------------------
  getOfflineKey(suffix) {
    return `sunveil_offline_${suffix}_${this.activeBoardId}`;
  }

  loadOfflinePendingFlag() {
    try { return localStorage.getItem(this.getOfflineKey('pending')) === '1'; } catch (e) { return false; }
  }

  loadOfflineDirtyFlag() {
    try { return localStorage.getItem(this.getOfflineKey('dirty')) === '1'; } catch (e) { return false; }
  }

  loadOfflinePendingTimestamp() {
    try { return Number(localStorage.getItem(this.getOfflineKey('pending_at')) || 0); } catch (e) { return 0; }
  }

  loadLocalPersistTimestamp(boardId = this.activeBoardId) {
    try { return Number(localStorage.getItem(`sunveil_local_saved_at_${boardId}`) || 0); } catch (e) { return 0; }
  }

  saveLocalPersistTimestamp(ts, boardId = this.activeBoardId) {
    try { localStorage.setItem(`sunveil_local_saved_at_${boardId}`, String(ts)); } catch (e) {}
  }

  setOfflinePending(val, hasRealEdits = false) {
    this.offlinePendingSync = !!val;
    try {
      if (val) {
        localStorage.setItem(this.getOfflineKey('pending'), '1');
        if (hasRealEdits) {
          localStorage.setItem(this.getOfflineKey('dirty'), '1');
        }
        if (!localStorage.getItem(this.getOfflineKey('pending_at'))) {
          localStorage.setItem(this.getOfflineKey('pending_at'), String(Date.now()));
        }
      } else {
        localStorage.removeItem(this.getOfflineKey('pending'));
        localStorage.removeItem(this.getOfflineKey('dirty'));
        localStorage.removeItem(this.getOfflineKey('pending_at'));
      }
    } catch (e) {}
  }

  loadOfflineTombstones(kind) {
    try {
      const raw = localStorage.getItem(this.getOfflineKey(`del_${kind}`));
      return raw ? JSON.parse(raw) : {};
    } catch (e) { return {}; }
  }

  saveOfflineTombstones(kind, map) {
    try {
      if (Object.keys(map).length > 0) {
        localStorage.setItem(this.getOfflineKey(`del_${kind}`), JSON.stringify(map));
      } else {
        localStorage.removeItem(this.getOfflineKey(`del_${kind}`));
      }
    } catch (e) {}
  }

  startOfflineReconnectWatcher() {
    window.addEventListener('online', () => {
      if (this.offlinePendingSync && this.isDirty && this.hasLoadedFromServer) {
        this.reconcileAndSync();
      } else {
        this.checkDiskVersion();
      }
    });
    window.addEventListener('offline', () => {
      this.updateStatusIndicator('Offline (Local)', 'offline');
    });
    setInterval(() => {
      if (!this.offlinePendingSync || !this.isDirty || !this.hasLoadedFromServer || this.isReconciling) return;
      this.reconcileAndSync();
    }, 5000);
  }

  mergeById(localArr = [], remoteArr = [], keyField = 'id') {
    const map = new Map();
    for (const item of (Array.isArray(remoteArr) ? remoteArr : [])) {
      if (item && item[keyField] !== undefined) map.set(item[keyField], item);
    }
    for (const item of (Array.isArray(localArr) ? localArr : [])) {
      if (!item || item[keyField] === undefined) continue;
      const existing = map.get(item[keyField]);
      // Remote wins ties (strictly newer local item only) so old local caches never overwrite newer remote nodes/drawings
      if (!existing || (item.updatedAt || 0) > (existing.updatedAt || 0)) {
        map.set(item[keyField], item);
      }
    }
    return Array.from(map.values());
  }

  mergeBoardData(localBoard, remoteBoard, deletedCards = {}, deletedCols = {}) {
    const localCols = Array.isArray(localBoard.columns) ? localBoard.columns : [];
    const remoteCols = Array.isArray(remoteBoard.columns) ? remoteBoard.columns : [];
    const colMap = new Map();
    for (const c of remoteCols) {
      if (deletedCols[c.id] && (c.updatedAt || 0) <= deletedCols[c.id]) continue;
      colMap.set(c.id, { ...c });
    }
    for (const c of localCols) {
      if (deletedCols[c.id]) continue;
      const ex = colMap.get(c.id);
      if (!ex || (c.updatedAt || 0) > (ex.updatedAt || 0)) {
        colMap.set(c.id, { ...c });
      }
    }

    const localCards = Array.isArray(localBoard.cards) ? localBoard.cards : [];
    const remoteCards = Array.isArray(remoteBoard.cards) ? remoteBoard.cards : [];
    const cardMap = new Map();
    for (const c of remoteCards) {
      if (deletedCards[c.id] && (c.updatedAt || 0) <= deletedCards[c.id]) continue;
      cardMap.set(c.id, JSON.parse(JSON.stringify(c)));
    }
    let addedFromLocal = 0;
    for (const lc of localCards) {
      if (deletedCards[lc.id]) continue;
      const rc = cardMap.get(lc.id);
      if (!rc) {
        cardMap.set(lc.id, JSON.parse(JSON.stringify(lc)));
        addedFromLocal++;
      } else {
        const localNewer = (lc.updatedAt || 0) > (rc.updatedAt || 0);
        const base = localNewer ? JSON.parse(JSON.stringify(lc)) : JSON.parse(JSON.stringify(rc));
        // Union-merge mindmap nodes, connections, drawings, checklist, comments & tags so neither side loses ideas
        const lmm = lc.mindmap || { nodes: [], connections: [], drawings: [] };
        const rmm = rc.mindmap || { nodes: [], connections: [], drawings: [] };
        base.mindmap = {
          nodes: this.mergeById(lmm.nodes, rmm.nodes, 'id'),
          connections: this.mergeById(lmm.connections, rmm.connections, 'id'),
          drawings: this.mergeById(lmm.drawings, rmm.drawings, 'id')
        };
        if (lc.checklist || rc.checklist) {
          base.checklist = this.mergeById(lc.checklist, rc.checklist, 'id');
        }
        if (lc.comments || rc.comments) {
          base.comments = this.mergeById(lc.comments, rc.comments, 'id');
        }
        if (lc.tags || rc.tags) {
          base.tags = this.mergeById(lc.tags, rc.tags, 'name');
        }
        cardMap.set(lc.id, base);
      }
    }

    const mergedActivity = this.mergeById(localBoard.activityLog || [], remoteBoard.activityLog || [], 'id')
      .sort((a, b) => (b.time || 0) - (a.time || 0))
      .slice(0, 100);

    return {
      merged: {
        ...remoteBoard,
        ...localBoard,
        title: (localBoard.updatedAt || 0) >= (remoteBoard.updatedAt || 0)
          ? (localBoard.title || remoteBoard.title)
          : (remoteBoard.title || localBoard.title),
        columns: Array.from(colMap.values()),
        cards: Array.from(cardMap.values()),
        activityLog: mergedActivity,
        updatedAt: Date.now()
      },
      addedFromLocal
    };
  }

  async reconcileAndSync(prefetchedRemote = null, prefetchedVersion = 0) {
    if (this.isReconciling) return false;
    // Never push onto the server if this tab has no unsaved edits
    if (!this.isDirty) {
      this.setOfflinePending(false, false);
      await this.syncFromDisk(false);
      return true;
    }
    this.isReconciling = true;
    try {
      let remoteData = prefetchedRemote;
      let remoteVersion = prefetchedVersion || 0;
      if (!remoteData) {
        const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
        const timer = ctrl ? setTimeout(() => ctrl.abort(), 3000) : null;
        const ping = await fetch('/api/ping', { cache: 'no-store', signal: ctrl ? ctrl.signal : undefined });
        if (timer) clearTimeout(timer);
        if (!ping.ok) return false;

        const rRes = await fetch(`/api/data?boardId=${encodeURIComponent(this.activeBoardId)}`, { cache: 'no-store' });
        if (!rRes.ok) return false;
        remoteVersion = Number((rRes.headers && rRes.headers.get && rRes.headers.get('X-Board-Version')) || 0);
        remoteData = await rRes.json();
      }
      if (!remoteVersion) {
        try {
          const vRes = await fetch(`/api/version?boardId=${encodeURIComponent(this.activeBoardId)}`, { cache: 'no-store' });
          if (vRes.ok) {
            const vJson = await vRes.json();
            remoteVersion = (vJson && vJson.version) ? vJson.version : 0;
          }
        } catch (e) {}
      }

      this.updateStatusIndicator('Syncing...', 'saving');
      if (window.mindmapApp && typeof window.mindmapApp.flushDirtyNodes === 'function') {
        window.mindmapApp.flushDirtyNodes();
      }
      const { merged, addedFromLocal } = this.mergeBoardData(
        this.data,
        remoteData && Array.isArray(remoteData.cards) ? remoteData : { columns: [], cards: [] },
        this.offlineDeletedCards,
        this.offlineDeletedCols
      );

      const mergedJson = JSON.stringify(merged);
      const postRes = await fetch(`/api/data?boardId=${encodeURIComponent(this.activeBoardId)}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-client-id': (window.liveShare && window.liveShare.clientId) ? window.liveShare.clientId : '',
          'x-board-id': this.activeBoardId,
          'x-base-version': String(remoteVersion || this.lastLoadedVersion || 0),
          'x-save-reason': 'reconcile'
        },
        body: mergedJson
      });
      if (!postRes.ok) throw new Error(`Sync POST failed: ${postRes.status}`);

      const postJson = await postRes.json();
      if (postJson && postJson.version) this.lastLoadedVersion = postJson.version;

      this.data = merged;
      this.hasLoadedFromServer = true;
      this.isDirty = false;
      this.setOfflinePending(false, false);
      this.offlineDeletedCards = {};
      this.offlineDeletedCols = {};
      this.saveOfflineTombstones('cards', {});
      this.saveOfflineTombstones('cols', {});
      this.saveToStorage(mergedJson, { immediate: false });
      this.notifyListeners();

      if (window.kanbanApp) window.kanbanApp.render();
      if (window.tabsManager && window.tabsManager.activeTabId !== 'kanban-main' && window.mindmapApp && !this.isActivelyEditing()) {
        window.mindmapApp.loadCard(window.tabsManager.activeTabId, true);
      }

      this.updateStatusIndicator('Synced', 'saved');
      const toast = document.getElementById('toast-notification');
      const msgEl = document.getElementById('toast-message');
      if (toast && msgEl) {
        msgEl.textContent = addedFromLocal > 0
          ? `Back online — synced ${addedFromLocal} offline card(s) with server`
          : 'Back online — offline changes merged & synced';
        toast.classList.add('visible');
        setTimeout(() => toast.classList.remove('visible'), 3200);
      }
      return true;
    } catch (e) {
      this.updateStatusIndicator('Offline (Queued)', 'offline');
      return false;
    } finally {
      this.isReconciling = false;
    }
  }

  // --- Multi-Board Management Operations ---
  async fetchBoardsList() {
    try {
      const res = await fetch('/api/boards', { cache: 'no-store' });
      if (res.ok) {
        const json = await res.json();
        if (Array.isArray(json.boards)) {
          this.boardsList = json.boards;
          return this.boardsList;
        }
      }
    } catch (e) {
      console.warn('Boards-Liste konnte nicht vom Server geladen werden:', e);
    }
    // Fallback: local single board
    this.boardsList = [{
      id: 'main',
      title: this.data.title || '🚀 Project Workspace',
      color: '#6366f1',
      cardCount: this.data.cards ? this.data.cards.length : 0
    }];
    return this.boardsList;
  }

  async createBoard(title, color = '#6366f1', template = 'standard') {
    try {
      const res = await fetch('/api/boards', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title, color, template })
      });
      if (res.ok) {
        const json = await res.json();
        if (json.board) {
          await this.fetchBoardsList();
          await this.switchBoard(json.board.id);
          return json.board;
        }
      }
    } catch (e) {
      console.error('Fehler beim Erstellen des Boards:', e);
    }
    return null;
  }

  async switchBoard(newBoardId, updateUrl = true) {
    if (!newBoardId || newBoardId === this.activeBoardId) return;

    // 1. Flush any pending saves on current board
    if (this._idbPutTimer) {
      clearTimeout(this._idbPutTimer);
      this._idbPutTimer = null;
    }
    if (this._idbSnapTimer) {
      clearTimeout(this._idbSnapTimer);
      this._idbSnapTimer = null;
    }
    if (this.isDirty || this.saveDebounceTimer || (window.mindmapApp && window.mindmapApp.hasDirtyNodes && window.mindmapApp.hasDirtyNodes())) {
      if (this.saveDebounceTimer) {
        clearTimeout(this.saveDebounceTimer);
        this.saveDebounceTimer = null;
      }
      this.saveImmediate('flush');
    }

    // 2. Set new board ID
    this.activeBoardId = newBoardId.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 50) || 'main';
    this._lsSkippedBoardId = null;

    // 3. Update browser URL query
    if (updateUrl && window.history && window.history.pushState) {
      const url = new URL(window.location.href);
      if (this.activeBoardId === 'main') {
        url.searchParams.delete('board');
      } else {
        url.searchParams.set('board', this.activeBoardId);
      }
      window.history.pushState({ board: this.activeBoardId }, '', url.toString());
    }

    // 4. Close old board's card tabs & switch cleanly back to Kanban main view
    if (window.tabsManager) {
      if (window.tabsManager.openTabs && window.tabsManager.closeTab) {
        for (const oldCardId of Array.from(window.tabsManager.openTabs.keys())) {
          window.tabsManager.closeTab(oldCardId);
        }
      }
      if (window.tabsManager.switchToTab) {
        window.tabsManager.switchToTab('kanban-main');
      }
    }

    // 5. Reload offline sync state scoped to the newly selected board
    this.offlinePendingSync = this.loadOfflinePendingFlag();
    this.offlineDeletedCards = this.loadOfflineTombstones('cards');
    this.offlineDeletedCols = this.loadOfflineTombstones('cols');

    // 6. Notify Live Share engine room switch
    if (window.liveShare) {
      window.liveShare.switchBoard(this.activeBoardId);
    }

    // 7. Load data from disk/localStorage
    this.lastLoadedVersion = 0;
    this.hasLoadedFromServer = false;
    this.isDirty = false;
    this.data = this.loadFromStorage() || this.createDefaultDataset();
    await this.syncFromDisk(false);

    // 8. Update UI elements
    if (window.kanbanApp) {
      window.kanbanApp.render();
    }
    this.notifyListeners();
  }

  async deleteBoard(boardId) {
    if (boardId === 'main') {
      alert('Das Hauptboard (main) kann nicht gelöscht werden.');
      return false;
    }
    try {
      const res = await fetch(`/api/boards?id=${encodeURIComponent(boardId)}`, {
        method: 'DELETE'
      });
      if (res.ok) {
        if (this.activeBoardId === boardId) {
          await this.switchBoard('main');
        }
        await this.fetchBoardsList();
        return true;
      }
    } catch (e) {
      console.error('Fehler beim Löschen des Boards:', e);
    }
    return false;
  }

  updateStatusIndicator(text, mode = '') {
    const statusKey = `${mode}|${text}`;
    if (this._lastStatusKey === statusKey) return;
    this._lastStatusKey = statusKey;
    const statusText = document.querySelector('#save-status .status-text');
    const statusDot = document.querySelector('#save-status .status-dot');
    const statusPill = document.getElementById('save-status');
    if (statusText && statusDot) {
      statusText.textContent = text;
      const lower = (text || '').toLowerCase();
      if (mode === 'offline' || lower.includes('offline')) {
        statusDot.style.background = '#f97316';
        statusDot.style.boxShadow = 'none';
        if (statusPill) statusPill.classList.add('is-offline');
      } else if (mode === 'saving' || lower.includes('sav') || lower.includes('speicher') || lower.includes('syncing')) {
        statusDot.style.background = '#eab308';
        statusDot.style.boxShadow = 'none';
        if (statusPill) statusPill.classList.remove('is-offline');
      } else {
        statusDot.style.background = '#22c55e';
        statusDot.style.boxShadow = 'none';
        if (statusPill) statusPill.classList.remove('is-offline');
      }
    }
  }

  subscribe(callback) {
    this.listeners.push(callback);
    return () => {
      this.listeners = this.listeners.filter(cb => cb !== callback);
    };
  }

  notifyListeners() {
    for (const cb of this.listeners) {
      try {
        cb(this.data);
      } catch (e) { }
    }
  }

  // --- Board Title ---
  setBoardTitle(title) {
    this.data.title = title || 'Neues Kanban Board';
    this.save();
  }

  // --- Columns ---
  addColumn(title, color = '#6366f1') {
    const newCol = {
      id: 'col-' + Date.now(),
      title: title || 'Neue Spalte',
      color: color,
      updatedAt: Date.now()
    };
    this.data.columns.push(newCol);
    this.save();
    return newCol;
  }

  updateColumnTitle(colId, newTitle) {
    const col = this.data.columns.find(c => c.id === colId);
    if (col) {
      col.title = newTitle;
      col.updatedAt = Date.now();
      this.save();
    }
  }

  deleteColumn(colId) {
    if (this.offlinePendingSync) {
      this.offlineDeletedCols[colId] = Date.now();
      this.saveOfflineTombstones('cols', this.offlineDeletedCols);
    }
    this.data.cards = this.data.cards.filter(c => c.columnId !== colId);
    this.data.columns = this.data.columns.filter(c => c.id !== colId);
    this.save();
  }

  moveColumn(colId, targetIndex) {
    const fromIndex = this.data.columns.findIndex(c => c.id === colId);
    if (fromIndex === -1) return;
    const [col] = this.data.columns.splice(fromIndex, 1);
    
    if (targetIndex < 0) targetIndex = 0;
    if (targetIndex > this.data.columns.length) targetIndex = this.data.columns.length;

    this.data.columns.splice(targetIndex, 0, col);
    this.save();
  }

  // --- Cards ---
  addCard(columnId, title) {
    const cardId = 'card-' + Date.now();
    const cardTitle = title || 'Neue Karte';
    const newCard = {
      id: cardId,
      columnId: columnId,
      title: cardTitle,
      order: this.getCardsInColumn(columnId).length,
      createdAt: Date.now(),
      updatedAt: Date.now(),
      tags: [],
      mindmap: {
        nodes: [
          {
            id: 'center-root',
            isCenter: true,
            type: 'bubble',
            title: cardTitle,
            content: 'Doppelklicke hier oder nutze die Werkzeuge links, um Gedanken, Skizzen und Links zu verknüpfen.',
            x: 4800,
            y: 4800,
            color: '#6366f1'
          }
        ],
        connections: [],
        drawings: []
      }
    };
    this.data.cards.push(newCard);
    this.save();
    return newCard;
  }

  getCard(cardId) {
    return this.data.cards.find(c => c.id === cardId);
  }

  getCardsInColumn(columnId) {
    return this.data.cards
      .filter(c => c.columnId === columnId && !c.archived)
      .sort((a, b) => a.order - b.order);
  }

  getArchivedCards() {
    return (this.data.cards || []).filter(c => c.archived);
  }

  updateCardMeta(cardId, patch) {
    const card = this.getCard(cardId);
    if (!card) return;
    Object.assign(card, patch, { updatedAt: Date.now() });
    this.save();
  }

  archiveCard(cardId) {
    const card = this.getCard(cardId);
    if (!card) return;
    card.archived = true;
    card.archivedAt = Date.now();
    this.logActivity(`Archived "${card.title}"`);
    this.save();
  }

  restoreCard(cardId) {
    const card = this.getCard(cardId);
    if (!card) return;
    card.archived = false;
    delete card.archivedAt;
    this.logActivity(`Restored "${card.title}"`);
    this.save();
  }

  purgeArchivedCards() {
    this.data.cards = this.data.cards.filter(c => !c.archived);
    this.save();
  }

  setColumnWipLimit(columnId, limit) {
    const col = this.data.columns.find(c => c.id === columnId);
    if (col) {
      const n = parseInt(limit, 10);
      col.wipLimit = (n > 0) ? n : 0;
      this.save();
    }
  }

  toggleColumnCollapsed(columnId) {
    const col = this.data.columns.find(c => c.id === columnId);
    if (col) {
      col.collapsed = !col.collapsed;
      this.save();
    }
  }

  logActivity(text) {
    if (!Array.isArray(this.data.activityLog)) this.data.activityLog = [];
    const author = (window.liveShare && window.liveShare.userName) ? window.liveShare.userName : 'User';
    this.data.activityLog.unshift({
      id: 'act-' + Date.now().toString(36),
      text,
      author,
      time: Date.now()
    });
    if (this.data.activityLog.length > 100) {
      this.data.activityLog = this.data.activityLog.slice(0, 100);
    }
  }

  updateCardTitle(cardId, newTitle) {
    const card = this.getCard(cardId);
    if (card) {
      card.title = newTitle;
      card.updatedAt = Date.now();
      if (card.mindmap && card.mindmap.nodes) {
        const center = card.mindmap.nodes.find(n => n.id === 'center-root' || n.isCenter);
        if (center) {
          center.title = newTitle;
        }
      }
      this.save();
    }
  }

  moveCard(cardId, targetColumnId, newIndex) {
    const card = this.getCard(cardId);
    if (!card) return;

    const oldColumnId = card.columnId;
    card.columnId = targetColumnId;
    card.updatedAt = Date.now();

    const cardsInDest = this.getCardsInColumn(targetColumnId).filter(c => c.id !== cardId);
    if (newIndex < 0) newIndex = 0;
    if (newIndex > cardsInDest.length) newIndex = cardsInDest.length;

    cardsInDest.splice(newIndex, 0, card);
    cardsInDest.forEach((c, idx) => {
      c.order = idx;
    });

    if (oldColumnId !== targetColumnId) {
      const cardsInOld = this.getCardsInColumn(oldColumnId);
      cardsInOld.forEach((c, idx) => {
        c.order = idx;
      });
      const destCol = this.data.columns.find(c => c.id === targetColumnId);
      if (destCol) {
        this.logActivity(`Moved "${card.title}" → ${destCol.title}`);
        if (window.sunveilFeatures && window.sunveilFeatures.notifyDiscordIfEnabled) {
          window.sunveilFeatures.notifyDiscordIfEnabled('Card Moved', `**${card.title}** → ${destCol.title}`);
        }
      }
    }

    this.save();
  }

  deleteCard(cardId) {
    if (this.offlinePendingSync) {
      this.offlineDeletedCards[cardId] = Date.now();
      this.saveOfflineTombstones('cards', this.offlineDeletedCards);
    }
    this.data.cards = this.data.cards.filter(c => c.id !== cardId);
    this.save();
  }

  // --- Mindmap Operations ---
  updateCardMindmap(cardId, mindmapData) {
    const card = this.getCard(cardId);
    if (card) {
      card.mindmap = mindmapData;
      card.updatedAt = Date.now();
      this.save();
    }
  }

  // --- Export / Import ---
  exportJSON() {
    if (window.mindmapApp && typeof window.mindmapApp.flushDirtyNodes === 'function') {
      window.mindmapApp.flushDirtyNodes();
    }
    const str = JSON.stringify(this.data, null, 2);
    const blob = new Blob([str], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `Sunveil_Kanban_${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
  }

  importJSON(jsonString) {
    try {
      const parsed = JSON.parse(jsonString);
      if (parsed && Array.isArray(parsed.columns) && Array.isArray(parsed.cards)) {
        this.data = parsed;
        this.data.updatedAt = Date.now();
        this.isDirty = true;
        this.saveImmediate('import');
        return true;
      }
    } catch (e) {
      console.error('Ungültige JSON-Datei:', e);
    }
    return false;
  }
}

window.store = new DataStore();
