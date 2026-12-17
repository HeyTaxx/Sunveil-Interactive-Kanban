/**
 * Sunveil Studio Extras
 * Implements: Card Templates, Recurring Cards, Bulk-Select, Swimlanes,
 * Sprint Analytics, Board Themes, Focus/Zen Mode, Notification Center,
 * Text-to-Diagram Generator, Code & Table Node triggers, and Presentation Mode.
 */

class StudioExtras {
  constructor() {
    this.selectedCardIds = new Set();
    this.swimlaneMode = 'none'; // 'none' | 'priority' | 'assignee'
    this.zenMode = false;
    this.dismissedNotifs = false;
    this.presenting = false;
    this.slideIndex = 0;
    this.slides = [];

    this.initTemplates();
    this.initBulkActions();
    this.initSwimlanes();
    this.initBoardThemes();
    this.initZenMode();
    this.initNotifications();
    this.initDiagramGenerator();
    this.initCanvasNodeButtons();
    this.initPresentationMode();

    // Check recurring cards and update notifications once store is ready
    setTimeout(() => {
      this.checkRecurringCards();
      this.refreshNotifications();
      this.applySavedTheme();
    }, 350);
  }

  escape(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  toast(msg) {
    if (window.features && window.features.toast) {
      window.features.toast(msg);
      return;
    }
    const toast = document.getElementById('toast-notification');
    const msgEl = document.getElementById('toast-message');
    if (toast && msgEl) {
      msgEl.textContent = msg;
      toast.classList.add('visible');
      clearTimeout(this._toastTimer);
      this._toastTimer = setTimeout(() => toast.classList.remove('visible'), 2400);
    }
  }

  onBoardRendered() {
    this.updateBulkBar();
    this.refreshNotifications();
    if (window.features && window.features.activeView === 'analytics') {
      this.renderAnalyticsView();
    } else if (this.swimlaneMode !== 'none' && (!window.features || window.features.activeView === 'board')) {
      this.renderSwimlanes();
    }
  }

  // --------------------------------------------------------------------------
  // 1. Card Templates
  // --------------------------------------------------------------------------
  initTemplates() {
    const picker = document.getElementById('card-template-picker');
    if (!picker) return;

    const TEMPLATES = {
      bug: {
        title: '[Bug] Issue Title',
        priority: 'high',
        tags: [{ name: 'Bug', color: '#ef4444' }],
        description: '**Steps to Reproduce:**\n- Step 1\n- Step 2\n\n**Expected:**\n...\n\n**Actual:**\n...',
        checklist: [
          { id: 't1', text: 'Reproduce locally', done: false },
          { id: 't2', text: 'Identify root cause', done: false },
          { id: 't3', text: 'Implement fix & verify', done: false }
        ]
      },
      feature: {
        title: '[Feature] New Capability',
        priority: 'medium',
        tags: [{ name: 'Feature', color: '#5e6ad2' }],
        description: '**Goal:**\nDescribe the user value.\n\n**Scope:**\n- Requirement A\n- Requirement B',
        checklist: [
          { id: 't1', text: 'Design / wireframe', done: false },
          { id: 't2', text: 'Core implementation', done: false },
          { id: 't3', text: 'QA & documentation', done: false }
        ]
      },
      asset: {
        title: '[Asset] 3D / UI Art Asset',
        priority: 'medium',
        tags: [{ name: 'Art', color: '#a855f7' }, { name: 'Asset', color: '#0ea5e9' }],
        description: '**Reference & Style Notes:**\nTarget polycount / resolution and moodboard notes.',
        checklist: [
          { id: 't1', text: 'Blockout / sketch', done: false },
          { id: 't2', text: 'Final textures / polish', done: false },
          { id: 't3', text: 'Engine import & test', done: false }
        ]
      },
      sprint: {
        title: 'Sprint Review & Retrospective',
        priority: 'low',
        recurrence: 'weekly',
        tags: [{ name: 'Sprint', color: '#22c55e' }],
        description: '**Highlights:**\n- What went well?\n- What can be improved?\n- Action items for next sprint.',
        checklist: [
          { id: 't1', text: 'Review completed cards', done: false },
          { id: 't2', text: 'Archive finished work', done: false },
          { id: 't3', text: 'Prioritize next backlog', done: false }
        ]
      }
    };

    picker.addEventListener('change', () => {
      const key = picker.value;
      picker.value = '';
      if (!key || !TEMPLATES[key] || !window.store) return;
      const firstCol = window.store.data.columns[0];
      if (!firstCol) return;

      const tpl = TEMPLATES[key];
      const card = window.store.addCard(firstCol.id, tpl.title);
      if (card) {
        window.store.updateCardMeta(card.id, {
          priority: tpl.priority || 'none',
          description: tpl.description || '',
          recurrence: tpl.recurrence || 'none',
          tags: JSON.parse(JSON.stringify(tpl.tags || [])),
          checklist: tpl.checklist.map((item, i) => ({
            id: 'chk-' + Date.now().toString(36) + '-' + i,
            text: item.text,
            done: false
          }))
        });
        if (window.kanbanApp) window.kanbanApp.render();
        if (window.features) window.features.openCardDrawer(card.id);
        this.toast(`Created from ${key} template`);
      }
    });
  }

  // --------------------------------------------------------------------------
  // 2. Recurring Cards Auto-Reset
  // --------------------------------------------------------------------------
  checkRecurringCards() {
    if (!window.store || !window.store.data || !window.store.hasLoadedFromServer) return;
    const cols = window.store.data.columns || [];
    if (cols.length < 2) return;
    const firstColId = cols[0].id;
    const lastColId = cols[cols.length - 1].id;
    const now = Date.now();
    const INTERVALS = {
      daily: 24 * 60 * 60 * 1000,
      weekly: 7 * 24 * 60 * 60 * 1000,
      monthly: 30 * 24 * 60 * 60 * 1000
    };

    let changed = false;
    for (const card of (window.store.data.cards || [])) {
      if (card.archived || !card.recurrence || card.recurrence === 'none') continue;
      if (card.columnId !== lastColId) continue;
      const ms = INTERVALS[card.recurrence];
      if (!ms) continue;
      const lastRef = card.lastResetAt || card.updatedAt || card.createdAt || 0;
      if (now - lastRef >= ms) {
        card.columnId = firstColId;
        card.lastResetAt = now;
        if (Array.isArray(card.checklist)) {
          card.checklist.forEach(item => { item.done = false; });
        }
        window.store.logActivity(`Recurring card "${card.title}" reset to ${cols[0].title}`);
        changed = true;
      }
    }
    if (changed) {
      window.store.save();
      if (window.kanbanApp) window.kanbanApp.render();
    }
  }

  // --------------------------------------------------------------------------
  // 3. Bulk-Select / Mass Editing
  // --------------------------------------------------------------------------
  toggleBulkSelect(cardId) {
    if (this.selectedCardIds.has(cardId)) {
      this.selectedCardIds.delete(cardId);
    } else {
      this.selectedCardIds.add(cardId);
    }
    const cardEl = document.querySelector(`.kanban-card[data-card-id="${cardId}"]`);
    if (cardEl) cardEl.classList.toggle('bulk-selected', this.selectedCardIds.has(cardId));
    this.updateBulkBar();
  }

  clearBulkSelect() {
    this.selectedCardIds.clear();
    document.querySelectorAll('.kanban-card.bulk-selected').forEach(el => el.classList.remove('bulk-selected'));
    this.updateBulkBar();
  }

  updateBulkBar() {
    const bar = document.getElementById('bulk-action-bar');
    const countLabel = document.getElementById('bulk-count-label');
    const colSelect = document.getElementById('bulk-move-col');
    if (!bar) return;

    const count = this.selectedCardIds.size;
    bar.style.display = count > 0 ? 'flex' : 'none';
    if (countLabel) countLabel.textContent = `${count} selected`;

    if (colSelect && window.store && window.store.data) {
      const cur = colSelect.value;
      colSelect.innerHTML = (window.store.data.columns || [])
        .map(c => `<option value="${c.id}">${this.escape(c.title)}</option>`)
        .join('');
      if (cur) colSelect.value = cur;
    }
  }

  initBulkActions() {
    const btnMove = document.getElementById('btn-bulk-move');
    const btnPrio = document.getElementById('btn-bulk-prio');
    const btnArchive = document.getElementById('btn-bulk-archive');
    const btnClear = document.getElementById('btn-bulk-clear');

    if (btnMove) {
      btnMove.addEventListener('click', () => {
        const colId = document.getElementById('bulk-move-col')?.value;
        if (!colId || !this.selectedCardIds.size) return;
        const count = this.selectedCardIds.size;
        this.selectedCardIds.forEach(id => window.store.moveCard(id, colId, 0));
        this.clearBulkSelect();
        if (window.kanbanApp) window.kanbanApp.render();
        this.toast(`Moved ${count} cards`);
      });
    }

    if (btnPrio) {
      btnPrio.addEventListener('click', () => {
        const prio = document.getElementById('bulk-set-prio')?.value || 'none';
        if (!this.selectedCardIds.size) return;
        const count = this.selectedCardIds.size;
        this.selectedCardIds.forEach(id => window.store.updateCardMeta(id, { priority: prio }));
        this.clearBulkSelect();
        if (window.kanbanApp) window.kanbanApp.render();
        this.toast(`Updated priority on ${count} cards`);
      });
    }

    if (btnArchive) {
      btnArchive.addEventListener('click', () => {
        if (!this.selectedCardIds.size) return;
        const count = this.selectedCardIds.size;
        this.selectedCardIds.forEach(id => window.store.archiveCard(id));
        this.clearBulkSelect();
        if (window.kanbanApp) window.kanbanApp.render();
        this.toast(`Archived ${count} cards`);
      });
    }

    if (btnClear) {
      btnClear.addEventListener('click', () => this.clearBulkSelect());
    }
  }

  // --------------------------------------------------------------------------
  // 4. Swimlanes (Group horizontally by Priority or Assignee)
  // --------------------------------------------------------------------------
  initSwimlanes() {
    const sel = document.getElementById('kanban-swimlane-select');
    if (!sel) return;
    sel.addEventListener('change', () => {
      this.swimlaneMode = sel.value || 'none';
      if (window.features) {
        window.features.setView('board');
      } else {
        const cols = document.getElementById('kanban-columns');
        const swim = document.getElementById('kanban-swimlanes-view');
        if (cols) cols.style.display = this.swimlaneMode === 'none' ? 'flex' : 'none';
        if (swim) swim.style.display = this.swimlaneMode !== 'none' ? 'block' : 'none';
        if (this.swimlaneMode !== 'none') this.renderSwimlanes();
      }
    });
  }

  renderSwimlanes() {
    const container = document.getElementById('kanban-swimlanes-view');
    if (!container || !window.store) return;

    const cols = window.store.data.columns || [];
    const cards = (window.store.data.cards || []).filter(c => !c.archived);

    let groups = [];
    if (this.swimlaneMode === 'priority') {
      const order = [
        { key: 'urgent', label: 'Urgent', color: '#ef4444' },
        { key: 'high', label: 'High', color: '#f97316' },
        { key: 'medium', label: 'Medium', color: '#eab308' },
        { key: 'low', label: 'Low', color: '#3b82f6' },
        { key: 'none', label: 'No Priority', color: '#71717a' }
      ];
      groups = order.map(g => ({
        ...g,
        cards: cards.filter(c => (c.priority || 'none') === g.key)
      })).filter(g => g.cards.length > 0);
    } else if (this.swimlaneMode === 'assignee') {
      const map = new Map();
      for (const c of cards) {
        const key = (c.assignee || '').trim() || 'Unassigned';
        if (!map.has(key)) map.set(key, []);
        map.get(key).push(c);
      }
      groups = Array.from(map.entries()).map(([label, list]) => ({
        key: label,
        label,
        color: '#5e6ad2',
        cards: list
      }));
    }

    if (groups.length === 0) {
      container.innerHTML = '<div class="muted-small" style="padding:24px;">No active cards to group.</div>';
      return;
    }

    let html = '<div class="swimlanes-wrap">';
    for (const g of groups) {
      html += `
        <div class="swimlane-band">
          <div class="swimlane-header">
            <span class="column-dot" style="background:${g.color};"></span>
            <strong>${this.escape(g.label)}</strong>
            <span class="column-count">${g.cards.length}</span>
          </div>
          <div class="swimlane-cols" style="grid-template-columns: repeat(${Math.max(1, cols.length)}, minmax(220px, 1fr));">
            ${cols.map(col => {
              const colCards = g.cards.filter(c => c.columnId === col.id);
              return `
                <div class="swimlane-col">
                  <div class="swimlane-col-label">${this.escape(col.title)} <span>(${colCards.length})</span></div>
                  ${colCards.map(c => `
                    <div class="swimlane-card" data-swim-card="${c.id}">
                      <div class="swimlane-card-title">${this.escape(c.title)}</div>
                      <div class="swimlane-card-meta">
                        ${c.dueDate ? `<span>${this.escape(c.dueDate)}</span>` : ''}
                        ${c.assignee ? `<span>@${this.escape(c.assignee)}</span>` : ''}
                      </div>
                    </div>
                  `).join('')}
                </div>
              `;
            }).join('')}
          </div>
        </div>
      `;
    }
    html += '</div>';
    container.innerHTML = html;

    container.querySelectorAll('.swimlane-card').forEach(el => {
      el.addEventListener('click', () => {
        if (window.features) window.features.openCardDrawer(el.dataset.swimCard);
      });
      el.addEventListener('dblclick', () => {
        if (window.tabsManager) window.tabsManager.openCardTab(el.dataset.swimCard);
      });
    });
  }

  // --------------------------------------------------------------------------
  // 5. Sprint & Analytics View
  // --------------------------------------------------------------------------
  renderAnalyticsView() {
    const container = document.getElementById('kanban-analytics-view');
    if (!container || !window.store) return;

    const cols = window.store.data.columns || [];
    const cards = (window.store.data.cards || []).filter(c => !c.archived);
    const total = cards.length;
    const lastCol = cols[cols.length - 1];
    const doneCount = lastCol ? cards.filter(c => c.columnId === lastCol.id).length : 0;
    const donePct = total ? Math.round((doneCount / total) * 100) : 0;

    const today = new Date().toISOString().slice(0, 10);
    const overdue = cards.filter(c => c.dueDate && c.dueDate < today && (!lastCol || c.columnId !== lastCol.id)).length;
    const blocked = cards.filter(c => {
      if (!c.blockedBy) return false;
      const b = window.store.getCard(c.blockedBy);
      return b && !b.archived && (!lastCol || b.columnId !== lastCol.id);
    }).length;

    let totalSeconds = 0;
    let checkTotal = 0;
    let checkDone = 0;
    for (const c of cards) {
      totalSeconds += (c.timeSpent || 0);
      if (Array.isArray(c.checklist)) {
        checkTotal += c.checklist.length;
        checkDone += c.checklist.filter(i => i.done).length;
      }
    }
    const hrs = Math.floor(totalSeconds / 3600);
    const mins = Math.floor((totalSeconds % 3600) / 60);
    const checkPct = checkTotal ? Math.round((checkDone / checkTotal) * 100) : 0;

    const colBars = cols.map(col => {
      const cnt = cards.filter(c => c.columnId === col.id).length;
      const pct = total ? Math.round((cnt / total) * 100) : 0;
      return `
        <div class="analytics-bar-row">
          <div class="analytics-bar-label"><span>${this.escape(col.title)}</span><span>${cnt} (${pct}%)</span></div>
          <div class="analytics-bar-track"><div class="analytics-bar-fill" style="width:${pct}%; background:${col.color || '#5e6ad2'};"></div></div>
        </div>
      `;
    }).join('');

    const prios = [
      { k: 'urgent', label: 'Urgent', color: '#ef4444' },
      { k: 'high', label: 'High', color: '#f97316' },
      { k: 'medium', label: 'Medium', color: '#eab308' },
      { k: 'low', label: 'Low', color: '#3b82f6' },
      { k: 'none', label: 'None', color: '#52525b' }
    ];
    const prioBars = prios.map(p => {
      const cnt = cards.filter(c => (c.priority || 'none') === p.k).length;
      const pct = total ? Math.round((cnt / total) * 100) : 0;
      return `
        <div class="analytics-bar-row">
          <div class="analytics-bar-label"><span>${p.label}</span><span>${cnt}</span></div>
          <div class="analytics-bar-track"><div class="analytics-bar-fill" style="width:${pct}%; background:${p.color};"></div></div>
        </div>
      `;
    }).join('');

    container.innerHTML = `
      <div class="analytics-wrap">
        <div class="analytics-kpi-grid">
          <div class="analytics-kpi"><div class="kpi-label">Active Cards</div><div class="kpi-val">${total}</div></div>
          <div class="analytics-kpi"><div class="kpi-label">Completion</div><div class="kpi-val">${donePct}%</div><div class="kpi-sub">${doneCount} in ${this.escape(lastCol ? lastCol.title : 'Done')}</div></div>
          <div class="analytics-kpi"><div class="kpi-label">Overdue</div><div class="kpi-val ${overdue > 0 ? 'kpi-danger' : ''}">${overdue}</div></div>
          <div class="analytics-kpi"><div class="kpi-label">Blocked</div><div class="kpi-val ${blocked > 0 ? 'kpi-warn' : ''}">${blocked}</div></div>
          <div class="analytics-kpi"><div class="kpi-label">Checklist Progress</div><div class="kpi-val">${checkPct}%</div><div class="kpi-sub">${checkDone} / ${checkTotal} items</div></div>
          <div class="analytics-kpi"><div class="kpi-label">Tracked Focus Time</div><div class="kpi-val">${hrs}h ${mins}m</div></div>
        </div>
        <div class="analytics-charts-grid">
          <div class="analytics-card">
            <h4>Cards by Column</h4>
            ${colBars || '<div class="muted-small">No columns</div>'}
          </div>
          <div class="analytics-card">
            <h4>Cards by Priority</h4>
            ${prioBars}
          </div>
        </div>
      </div>
    `;
  }

  // --------------------------------------------------------------------------
  // 6. Board Themes (Obsidian / Warm Charcoal / Midnight Slate / Paper Light)
  // --------------------------------------------------------------------------
  initBoardThemes() {
    const sel = document.getElementById('board-theme-select');
    if (!sel) return;
    sel.addEventListener('change', () => {
      this.applyTheme(sel.value, true);
    });
  }

  applySavedTheme() {
    const saved = (window.store && window.store.data && window.store.data.theme)
      || localStorage.getItem('sunveil_board_theme')
      || 'obsidian';
    this.applyTheme(saved, false);
  }

  applyTheme(theme, persist = true) {
    const valid = ['obsidian', 'charcoal', 'slate', 'light'].includes(theme) ? theme : 'obsidian';
    document.body.classList.remove('theme-charcoal', 'theme-slate', 'theme-light');
    if (valid !== 'obsidian') {
      document.body.classList.add(`theme-${valid}`);
    }
    const sel = document.getElementById('board-theme-select');
    if (sel) sel.value = valid;
    if (persist) {
      try { localStorage.setItem('sunveil_board_theme', valid); } catch (e) {}
      if (window.store && window.store.data) {
        window.store.data.theme = valid;
        window.store.save();
      }
    }
  }

  // --------------------------------------------------------------------------
  // 7. Focus / Zen Mode (F shortcut)
  // --------------------------------------------------------------------------
  initZenMode() {
    const btn = document.getElementById('btn-toggle-zen');
    const exitBtn = document.getElementById('btn-exit-zen');
    const toggle = (force) => {
      this.zenMode = typeof force === 'boolean' ? force : !this.zenMode;
      document.body.classList.toggle('zen-mode', this.zenMode);
      if (exitBtn) exitBtn.style.display = this.zenMode ? 'inline-flex' : 'none';
      if (window.whiteboard && window.whiteboard.resizeCanvas) {
        setTimeout(() => window.whiteboard.resizeCanvas(), 80);
      }
    };
    if (btn) btn.addEventListener('click', () => toggle());
    if (exitBtn) exitBtn.addEventListener('click', () => toggle(false));

    document.addEventListener('keydown', (e) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const tag = (e.target.tagName || '').toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select' || e.target.isContentEditable) return;
      if (e.key === 'f' || e.key === 'F') {
        toggle();
      } else if (e.key === 'Escape' && this.zenMode) {
        toggle(false);
      }
    });
  }

  // --------------------------------------------------------------------------
  // 8. Global Notification Center (Bell)
  // --------------------------------------------------------------------------
  initNotifications() {
    const btn = document.getElementById('btn-open-notifications');
    const pop = document.getElementById('notif-popover');
    const clearBtn = document.getElementById('btn-clear-notifs');
    if (!btn || !pop) return;

    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const opening = pop.style.display === 'none' || !pop.style.display;
      pop.style.display = opening ? 'block' : 'none';
      if (opening) {
        this.dismissedNotifs = false;
        this.refreshNotifications();
      }
    });

    if (clearBtn) {
      clearBtn.addEventListener('click', () => {
        this.dismissedNotifs = true;
        this.refreshNotifications();
        pop.style.display = 'none';
      });
    }

    document.addEventListener('click', (e) => {
      if (!e.target.closest('.notif-dropdown-wrap')) {
        pop.style.display = 'none';
      }
    });
  }

  refreshNotifications() {
    const listEl = document.getElementById('notif-list');
    const dotEl = document.getElementById('notif-unread-dot');
    if (!listEl || !window.store || !window.store.data) return;

    const cols = window.store.data.columns || [];
    const lastCol = cols[cols.length - 1];
    const today = new Date().toISOString().slice(0, 10);
    const items = [];

    if (!this.dismissedNotifs) {
      for (const c of (window.store.data.cards || [])) {
        if (c.archived) continue;
        const isDone = lastCol && c.columnId === lastCol.id;
        if (!isDone && c.dueDate && c.dueDate < today) {
          items.push({ type: 'overdue', cardId: c.id, title: c.title, meta: `Overdue since ${c.dueDate}` });
        } else if (!isDone && c.dueDate === today) {
          items.push({ type: 'today', cardId: c.id, title: c.title, meta: 'Due today' });
        }
        if (c.blockedBy) {
          const blocker = window.store.getCard(c.blockedBy);
          if (blocker && !blocker.archived && (!lastCol || blocker.columnId !== lastCol.id)) {
            items.push({ type: 'blocked', cardId: c.id, title: c.title, meta: `Blocked by "${blocker.title}"` });
          }
        }
      }
    }

    if (dotEl) dotEl.style.display = items.length > 0 ? 'block' : 'none';

    const activity = (window.store.data.activity || []).slice(0, 5);
    if (items.length === 0 && activity.length === 0) {
      listEl.innerHTML = '<div class="muted-small" style="padding:14px;">All clear — no alerts.</div>';
      return;
    }

    listEl.innerHTML = items.map(it => `
      <div class="notif-item notif-${it.type}" data-notif-card="${it.cardId}">
        <div class="notif-title">${this.escape(it.title)}</div>
        <div class="notif-meta">${this.escape(it.meta)}</div>
      </div>
    `).join('') + (activity.length ? `
      <div class="notif-divider">Recent Activity</div>
      ${activity.map(a => `
        <div class="notif-item notif-activity">
          <div class="notif-title">${this.escape(a.message)}</div>
          <div class="notif-meta">${new Date(a.at).toLocaleTimeString()}</div>
        </div>
      `).join('')}
    ` : '');

    listEl.querySelectorAll('[data-notif-card]').forEach(el => {
      el.addEventListener('click', () => {
        const pop = document.getElementById('notif-popover');
        if (pop) pop.style.display = 'none';
        if (window.features) window.features.openCardDrawer(el.dataset.notifCard);
      });
    });
  }

  // --------------------------------------------------------------------------
  // 9. Text-to-Diagram / Outline Generator
  // --------------------------------------------------------------------------
  initDiagramGenerator() {
    const btnOpen = document.getElementById('btn-open-diagram-gen');
    const modal = document.getElementById('modal-diagram-gen');
    const btnClose = document.getElementById('btn-close-diagram-gen');
    const btnRun = document.getElementById('btn-run-diagram-gen');
    const input = document.getElementById('diagram-gen-input');
    const modeSel = document.getElementById('diagram-gen-mode');

    if (btnOpen && modal) {
      btnOpen.addEventListener('click', () => {
        modal.style.display = 'flex';
        if (input) input.focus();
      });
    }
    if (btnClose && modal) btnClose.addEventListener('click', () => { modal.style.display = 'none'; });
    if (modal) {
      modal.addEventListener('click', (e) => { if (e.target === modal) modal.style.display = 'none'; });
    }
    if (btnRun) {
      btnRun.addEventListener('click', () => {
        const text = (input ? input.value : '').trim();
        if (!text) return;
        const mode = modeSel ? modeSel.value : 'whiteboard';
        this.generateDiagramFromText(text, mode);
        if (modal) modal.style.display = 'none';
      });
    }
  }

  generateDiagramFromText(rawText, mode) {
    if (!window.mindmapApp) return;
    const lines = rawText.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
    const labels = [];
    const edges = [];

    for (const line of lines) {
      if (line.includes('->') || line.includes('=>')) {
        const parts = line.split(/->|=>/).map(s => s.trim()).filter(Boolean);
        parts.forEach(p => { if (!labels.includes(p)) labels.push(p); });
        for (let i = 0; i < parts.length - 1; i++) {
          edges.push([parts[i], parts[i + 1]]);
        }
      } else {
        const clean = line.replace(/^[-*•\d.)]+\s*/, '').trim();
        if (clean && !labels.includes(clean)) labels.push(clean);
      }
    }

    if (labels.length === 0) return;
    const center = window.mindmapApp.screenToWorld(window.innerWidth / 2, window.innerHeight / 2);
    const colsPerRow = Math.min(4, Math.max(2, Math.ceil(Math.sqrt(labels.length))));
    const spacingX = 240;
    const spacingY = 130;
    const startX = center.x - ((colsPerRow - 1) * spacingX) / 2;
    const startY = center.y - 100;

    if (mode === 'whiteboard' && window.whiteboard) {
      const boxMap = {};
      const boxW = 170;
      const boxH = 56;
      labels.forEach((label, idx) => {
        const col = idx % colsPerRow;
        const row = Math.floor(idx / colsPerRow);
        const x = startX + col * spacingX - boxW / 2;
        const y = startY + row * spacingY - boxH / 2;
        const id = 'diag-r-' + Date.now().toString(36) + '-' + idx;
        boxMap[label] = { x, y, w: boxW, h: boxH };
        window.whiteboard.strokes.push({
          id,
          type: 'rect',
          x, y, w: boxW, h: boxH,
          color: '#ededef',
          fillColor: 'rgba(94, 106, 210, 0.14)',
          size: 2,
          opacity: 1,
          sketch: window.whiteboard.sketchMode,
          text: label
        });
      });

      edges.forEach(([from, to], idx) => {
        const a = boxMap[from];
        const b = boxMap[to];
        if (!a || !b) return;
        window.whiteboard.strokes.push({
          id: 'diag-a-' + Date.now().toString(36) + '-' + idx,
          type: 'arrow',
          x1: a.x + a.w,
          y1: a.y + a.h / 2,
          x2: b.x,
          y2: b.y + b.h / 2,
          color: '#5e6ad2',
          size: 2,
          opacity: 1,
          sketch: window.whiteboard.sketchMode
        });
      });

      window.whiteboard.renderNow();
      if (window.whiteboard.save) window.whiteboard.save();
      this.toast(`Generated ${labels.length} flowchart shapes`);
    } else {
      const nodeMap = {};
      labels.forEach((label, idx) => {
        const col = idx % colsPerRow;
        const row = Math.floor(idx / colsPerRow);
        const id = 'node-diag-' + Date.now().toString(36) + '-' + idx;
        const n = {
          id,
          type: 'bubble',
          title: label,
          content: '',
          x: startX + col * spacingX - 90,
          y: startY + row * spacingY - 35,
          color: '#5e6ad2'
        };
        window.mindmapApp.nodes.push(n);
        nodeMap[label] = id;
      });
      edges.forEach(([from, to], idx) => {
        if (nodeMap[from] && nodeMap[to]) {
          window.mindmapApp.connections.push({
            id: 'conn-diag-' + Date.now().toString(36) + '-' + idx,
            fromId: nodeMap[from],
            toId: nodeMap[to],
            color: '#5e6ad2'
          });
        }
      });
      window.mindmapApp.renderNodes();
      window.mindmapApp.renderConnections();
      window.mindmapApp.saveMindmap();
      this.toast(`Generated ${labels.length} mindmap nodes`);
    }
  }

  // --------------------------------------------------------------------------
  // 10. Code Block & Table Node Buttons
  // --------------------------------------------------------------------------
  initCanvasNodeButtons() {
    const btnCode = document.getElementById('btn-add-code-node');
    const btnTable = document.getElementById('btn-add-table-node');

    if (btnCode) {
      btnCode.addEventListener('click', () => {
        if (!window.mindmapApp) return;
        const center = window.mindmapApp.screenToWorld(window.innerWidth / 2, window.innerHeight / 2);
        window.mindmapApp.addCodeNodeAt(center.x - 140, center.y - 70);
      });
    }
    if (btnTable) {
      btnTable.addEventListener('click', () => {
        if (!window.mindmapApp) return;
        const center = window.mindmapApp.screenToWorld(window.innerWidth / 2, window.innerHeight / 2);
        window.mindmapApp.addTableNodeAt(center.x - 160, center.y - 70);
      });
    }
  }

  // --------------------------------------------------------------------------
  // 11. Presentation Mode (Fly-Through Slides)
  // --------------------------------------------------------------------------
  initPresentationMode() {
    const btnStart = document.getElementById('btn-start-presentation');
    const btnPrev = document.getElementById('btn-slide-prev');
    const btnNext = document.getElementById('btn-slide-next');
    const btnExit = document.getElementById('btn-slide-exit');

    if (btnStart) btnStart.addEventListener('click', () => this.startPresentation());
    if (btnPrev) btnPrev.addEventListener('click', () => this.goToSlide(this.slideIndex - 1));
    if (btnNext) btnNext.addEventListener('click', () => this.goToSlide(this.slideIndex + 1));
    if (btnExit) btnExit.addEventListener('click', () => this.stopPresentation());

    document.addEventListener('keydown', (e) => {
      if (!this.presenting) return;
      if (e.key === 'ArrowRight' || e.key === ' ') {
        e.preventDefault();
        this.goToSlide(this.slideIndex + 1);
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        this.goToSlide(this.slideIndex - 1);
      } else if (e.key === 'Escape') {
        e.preventDefault();
        this.stopPresentation();
      }
    });
  }

  startPresentation() {
    if (!window.mindmapApp || !window.mindmapApp.nodes || window.mindmapApp.nodes.length === 0) {
      this.toast('No nodes to present');
      return;
    }
    this.slides = [...window.mindmapApp.nodes];
    this.slideIndex = 0;
    this.presenting = true;
    document.body.classList.add('presenting-mode');
    const hud = document.getElementById('presentation-hud');
    if (hud) hud.style.display = 'flex';
    this.goToSlide(0);
  }

  goToSlide(idx) {
    if (!this.slides.length || !window.mindmapApp) return;
    this.slideIndex = (idx + this.slides.length) % this.slides.length;
    const node = this.slides[this.slideIndex];
    const label = document.getElementById('slide-counter-label');
    if (label) label.textContent = `Slide ${this.slideIndex + 1} / ${this.slides.length}`;

    window.mindmapApp.scale = 1.15;
    if (window.mindmapApp.centerViewOn) {
      window.mindmapApp.centerViewOn(node.x + 120, node.y + 50);
    }
    document.querySelectorAll('.mind-node.slide-focus').forEach(el => el.classList.remove('slide-focus'));
    const el = document.getElementById(`node-elem-${node.id}`);
    if (el) el.classList.add('slide-focus');
  }

  stopPresentation() {
    this.presenting = false;
    document.body.classList.remove('presenting-mode');
    document.querySelectorAll('.mind-node.slide-focus').forEach(el => el.classList.remove('slide-focus'));
    const hud = document.getElementById('presentation-hud');
    if (hud) hud.style.display = 'none';
  }
}

document.addEventListener('DOMContentLoaded', () => {
  window.studioExtras = new StudioExtras();
});
