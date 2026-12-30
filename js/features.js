/**
 * Sunveil Power Features Controller
 * Manages: Card Detail Drawer, List & Calendar Views, Archive & Activity Feed,
 * Ctrl+K Command Palette (Cross-Board Search), Focus Timer, Discord/Gitea Integrations,
 * Backups, Read-Only Share Links, Multi-User Admin & Server Health/Log Viewer.
 */

class SunveilFeatures {
  constructor() {
    this.activeDrawerCardId = null;
    this.activeView = 'board'; // 'board' | 'list' | 'calendar'
    this.activeUtilTab = 'activity'; // 'activity' | 'archive'
    this.timerInterval = null;
    this.timerRunningCardId = null;
    this.cmdkSelectedIdx = 0;
    this.cmdkItems = [];
    this.integrationsConfig = { discordEnabled: false, discordWebhook: '' };

    this.initCardDrawer();
    this.initViewSwitcher();
    this.initUtilityDrawer();
    this.initCommandPalette();
    this.initAdminModal();
    this.loadIntegrationsConfig();
  }

  escape(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  toast(msg) {
    const toast = document.getElementById('toast-notification');
    const msgEl = document.getElementById('toast-message');
    if (toast && msgEl) {
      msgEl.textContent = msg;
      toast.classList.add('visible');
      clearTimeout(this._toastTimer);
      this._toastTimer = setTimeout(() => toast.classList.remove('visible'), 2400);
    }
  }

  // --------------------------------------------------------------------------
  // 1. Card Detail Drawer (Markdown, Checklist, Timer, Priority, Comments)
  // --------------------------------------------------------------------------
  initCardDrawer() {
    const drawer = document.getElementById('card-detail-drawer');
    if (!drawer) return;

    const close = () => {
      drawer.classList.remove('open');
      this.activeDrawerCardId = null;
    };
    const btnClose = document.getElementById('btn-close-card-drawer');
    if (btnClose) btnClose.addEventListener('click', close);

    let drawerRenderTimer = null;
    const scheduleKanbanRender = () => {
      clearTimeout(drawerRenderTimer);
      drawerRenderTimer = setTimeout(() => {
        drawerRenderTimer = null;
        if (window.kanbanApp) window.kanbanApp.render();
      }, 220);
    };

    const bindInput = (id, field, evt = 'input') => {
      const el = document.getElementById(id);
      if (!el) return;
      el.addEventListener(evt, () => {
        if (!this.activeDrawerCardId) return;
        const val = el.value;
        if (field === 'title') {
          const nextTitle = val.trim() || 'Untitled';
          window.store.updateCardTitle(this.activeDrawerCardId, nextTitle);
          // Update visible card title DOM in-place instead of rebuilding the whole board on every keystroke
          const cardEl = document.querySelector(`.kanban-card[data-card-id="${this.activeDrawerCardId}"] .card-title-text`);
          if (cardEl && document.activeElement !== cardEl) {
            cardEl.textContent = nextTitle;
          }
          if (window.tabsManager) window.tabsManager.updateTabTitle(this.activeDrawerCardId, nextTitle);
        } else if (field === 'columnId') {
          window.store.moveCard(this.activeDrawerCardId, val, 0);
          if (window.kanbanApp) window.kanbanApp.render();
        } else {
          window.store.updateCardMeta(this.activeDrawerCardId, { [field]: val });
          if (field === 'description') {
            // Description is not rendered on board cards — skip board DOM rebuild while typing
            return;
          }
          if (evt === 'input') {
            scheduleKanbanRender();
          } else if (window.kanbanApp) {
            window.kanbanApp.render();
          }
        }
      });
    };

    bindInput('drawer-card-title', 'title', 'input');
    bindInput('drawer-card-column', 'columnId', 'change');
    bindInput('drawer-card-priority', 'priority', 'change');
    bindInput('drawer-card-due', 'dueDate', 'change');
    bindInput('drawer-card-assignee', 'assignee', 'input');
    bindInput('drawer-card-recurrence', 'recurrence', 'change');
    bindInput('drawer-card-blocker', 'blockedBy', 'change');
    bindInput('drawer-card-cover', 'coverImage', 'input');
    bindInput('drawer-card-desc', 'description', 'input');

    // Markdown Preview Toggle
    const btnPreview = document.getElementById('btn-toggle-md-preview');
    const descEl = document.getElementById('drawer-card-desc');
    const previewEl = document.getElementById('drawer-md-preview');
    if (btnPreview && descEl && previewEl) {
      btnPreview.addEventListener('click', () => {
        const showing = previewEl.style.display !== 'none';
        if (showing) {
          previewEl.style.display = 'none';
          descEl.style.display = 'block';
          btnPreview.textContent = 'Preview';
        } else {
          previewEl.innerHTML = this.renderSimpleMarkdown(descEl.value);
          previewEl.style.display = 'block';
          descEl.style.display = 'none';
          btnPreview.textContent = 'Edit';
        }
      });
    }

    // Add Tag
    const btnAddTag = document.getElementById('btn-drawer-add-tag');
    const tagInput = document.getElementById('drawer-new-tag-name');
    const tagColor = document.getElementById('drawer-new-tag-color');
    const addTag = () => {
      if (!this.activeDrawerCardId || !tagInput) return;
      const name = tagInput.value.trim();
      if (!name) return;
      const card = window.store.getCard(this.activeDrawerCardId);
      if (!card) return;
      if (!Array.isArray(card.tags)) card.tags = [];
      card.tags.push({ name, color: tagColor ? tagColor.value : '#5e6ad2' });
      tagInput.value = '';
      window.store.save();
      this.renderDrawerTags(card);
      if (window.kanbanApp) window.kanbanApp.render();
    };
    if (btnAddTag) btnAddTag.addEventListener('click', addTag);
    if (tagInput) tagInput.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); addTag(); } });

    // Add Checklist Item
    const btnAddCheck = document.getElementById('btn-drawer-add-check');
    const checkInput = document.getElementById('drawer-new-check-input');
    const addCheck = () => {
      if (!this.activeDrawerCardId || !checkInput) return;
      const text = checkInput.value.trim();
      if (!text) return;
      const card = window.store.getCard(this.activeDrawerCardId);
      if (!card) return;
      if (!Array.isArray(card.checklist)) card.checklist = [];
      card.checklist.push({ id: 'chk-' + Date.now().toString(36), text, done: false });
      checkInput.value = '';
      window.store.save();
      this.renderDrawerChecklist(card);
      if (window.kanbanApp) window.kanbanApp.render();
    };
    if (btnAddCheck) btnAddCheck.addEventListener('click', addCheck);
    if (checkInput) checkInput.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); addCheck(); } });

    // Add Comment
    const btnAddComment = document.getElementById('btn-drawer-add-comment');
    const commentInput = document.getElementById('drawer-new-comment-input');
    const addComment = () => {
      if (!this.activeDrawerCardId || !commentInput) return;
      const text = commentInput.value.trim();
      if (!text) return;
      const card = window.store.getCard(this.activeDrawerCardId);
      if (!card) return;
      if (!Array.isArray(card.comments)) card.comments = [];
      const author = (window.liveShare && window.liveShare.userName) ? window.liveShare.userName : 'User';
      card.comments.push({ id: 'cmt-' + Date.now().toString(36), author, text, createdAt: Date.now() });
      commentInput.value = '';
      window.store.logActivity(`Commented on "${card.title}"`);
      window.store.save();
      this.renderDrawerComments(card);
    };
    if (btnAddComment) btnAddComment.addEventListener('click', addComment);
    if (commentInput) commentInput.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); addComment(); } });

    // Focus Timer Toggle
    const btnTimer = document.getElementById('btn-drawer-timer');
    if (btnTimer) {
      btnTimer.addEventListener('click', () => {
        if (!this.activeDrawerCardId) return;
        this.toggleCardTimer(this.activeDrawerCardId);
      });
    }

    // Drawer Footer Actions
    const btnOpenMindmap = document.getElementById('btn-drawer-open-mindmap');
    if (btnOpenMindmap) {
      btnOpenMindmap.addEventListener('click', () => {
        const id = this.activeDrawerCardId;
        close();
        if (id && window.tabsManager) window.tabsManager.openCardTab(id);
      });
    }
    const btnArchive = document.getElementById('btn-drawer-archive');
    if (btnArchive) {
      btnArchive.addEventListener('click', () => {
        if (!this.activeDrawerCardId) return;
        window.store.archiveCard(this.activeDrawerCardId);
        close();
        if (window.kanbanApp) window.kanbanApp.render();
        this.toast('Card moved to Archive');
      });
    }
    const btnDelete = document.getElementById('btn-drawer-delete');
    if (btnDelete) {
      btnDelete.addEventListener('click', () => {
        if (!this.activeDrawerCardId) return;
        if (confirm('Permanently delete this card?')) {
          window.store.deleteCard(this.activeDrawerCardId);
          close();
          if (window.kanbanApp) window.kanbanApp.render();
          this.toast('Card deleted');
        }
      });
    }
  }

  openCardDrawer(cardId) {
    const card = window.store.getCard(cardId);
    const drawer = document.getElementById('card-detail-drawer');
    if (!card || !drawer) return;

    this.activeDrawerCardId = cardId;
    const colSelect = document.getElementById('drawer-card-column');
    if (colSelect) {
      colSelect.innerHTML = window.store.data.columns
        .map(c => `<option value="${c.id}" ${c.id === card.columnId ? 'selected' : ''}>${this.escape(c.title)}</option>`)
        .join('');
    }
    document.getElementById('drawer-card-title').value = card.title || '';
    document.getElementById('drawer-card-priority').value = card.priority || 'none';
    document.getElementById('drawer-card-due').value = card.dueDate || '';
    document.getElementById('drawer-card-assignee').value = card.assignee || '';
    const recEl = document.getElementById('drawer-card-recurrence');
    if (recEl) recEl.value = card.recurrence || 'none';
    const blockerEl = document.getElementById('drawer-card-blocker');
    if (blockerEl) {
      const otherCards = (window.store.data.cards || []).filter(c => c.id !== card.id && !c.archived);
      blockerEl.innerHTML = `<option value="">None</option>` + otherCards
        .map(c => `<option value="${c.id}" ${card.blockedBy === c.id ? 'selected' : ''}>${this.escape(c.title)}</option>`)
        .join('');
    }
    const coverEl = document.getElementById('drawer-card-cover');
    if (coverEl) coverEl.value = card.coverImage || '';
    document.getElementById('drawer-card-desc').value = card.description || '';
    document.getElementById('drawer-card-desc').style.display = 'block';
    document.getElementById('drawer-md-preview').style.display = 'none';
    document.getElementById('btn-toggle-md-preview').textContent = 'Preview';

    this.updateTimerDisplay(card);
    this.renderDrawerTags(card);
    this.renderDrawerChecklist(card);
    this.renderDrawerComments(card);

    drawer.classList.add('open');
  }

  renderSimpleMarkdown(md) {
    return this.escape(md || '*No description yet.*')
      .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
      .replace(/\*(.+?)\*/g, '<em>$1</em>')
      .replace(/`([^`]+)`/g, '<code>$1</code>')
      .replace(/^- (.+)$/gm, '• $1')
      .replace(/\n/g, '<br>');
  }

  renderDrawerTags(card) {
    const el = document.getElementById('drawer-tags-list');
    if (!el) return;
    const tags = Array.isArray(card.tags) ? card.tags : [];
    el.innerHTML = tags.map((t, idx) => `
      <span class="card-tag" style="background:${t.color}20; color:${t.color}; border:1px solid ${t.color}40; display:inline-flex; align-items:center; gap:5px;">
        ${this.escape(t.name)}
        <button data-tag-idx="${idx}" style="background:none; border:none; color:inherit; cursor:pointer; font-size:12px; line-height:1;">&times;</button>
      </span>
    `).join('');
    el.querySelectorAll('button[data-tag-idx]').forEach(btn => {
      btn.addEventListener('click', () => {
        card.tags.splice(parseInt(btn.dataset.tagIdx, 10), 1);
        window.store.save();
        this.renderDrawerTags(card);
        if (window.kanbanApp) window.kanbanApp.render();
      });
    });
  }

  renderDrawerChecklist(card) {
    const el = document.getElementById('drawer-checklist-items');
    const prog = document.getElementById('drawer-checklist-progress');
    const bar = document.getElementById('drawer-checklist-bar');
    if (!el) return;
    const list = Array.isArray(card.checklist) ? card.checklist : [];
    const done = list.filter(i => i.done).length;
    if (prog) prog.textContent = `${done}/${list.length}`;
    if (bar) bar.style.width = list.length ? `${Math.round((done / list.length) * 100)}%` : '0%';

    el.innerHTML = list.map((item, idx) => `
      <div class="checklist-row ${item.done ? 'done' : ''}">
        <label style="display:flex; align-items:center; gap:8px; flex:1; cursor:pointer;">
          <input type="checkbox" data-chk-idx="${idx}" ${item.done ? 'checked' : ''}>
          <span>${this.escape(item.text)}</span>
        </label>
        <button class="btn-del-tiny" data-chk-del="${idx}">&times;</button>
      </div>
    `).join('');

    el.querySelectorAll('input[data-chk-idx]').forEach(cb => {
      cb.addEventListener('change', () => {
        list[parseInt(cb.dataset.chkIdx, 10)].done = cb.checked;
        window.store.save();
        this.renderDrawerChecklist(card);
        if (window.kanbanApp) window.kanbanApp.render();
      });
    });
    el.querySelectorAll('button[data-chk-del]').forEach(btn => {
      btn.addEventListener('click', () => {
        list.splice(parseInt(btn.dataset.chkDel, 10), 1);
        window.store.save();
        this.renderDrawerChecklist(card);
        if (window.kanbanApp) window.kanbanApp.render();
      });
    });
  }

  renderDrawerComments(card) {
    const el = document.getElementById('drawer-comments-list');
    if (!el) return;
    const comments = Array.isArray(card.comments) ? card.comments : [];
    if (comments.length === 0) {
      el.innerHTML = '<div class="muted-small">No comments yet.</div>';
      return;
    }
    el.innerHTML = comments.map(c => `
      <div class="comment-item">
        <div class="comment-meta"><strong>${this.escape(c.author)}</strong><span>${new Date(c.createdAt).toLocaleString()}</span></div>
        <div class="comment-text">${this.escape(c.text)}</div>
      </div>
    `).join('');
  }

  toggleCardTimer(cardId) {
    const btn = document.getElementById('btn-drawer-timer');
    if (this.timerRunningCardId === cardId) {
      clearInterval(this.timerInterval);
      this.timerInterval = null;
      this.timerRunningCardId = null;
      if (btn) btn.classList.remove('active');
      window.store.save();
      if (window.kanbanApp) window.kanbanApp.render();
      return;
    }
    clearInterval(this.timerInterval);
    this.timerRunningCardId = cardId;
    if (btn) btn.classList.add('active');
    this.timerInterval = setInterval(() => {
      const card = window.store.getCard(cardId);
      if (!card) return;
      card.timeSpent = (card.timeSpent || 0) + 1;
      if (this.activeDrawerCardId === cardId) this.updateTimerDisplay(card);
    }, 1000);
  }

  updateTimerDisplay(card) {
    const el = document.getElementById('drawer-timer-text');
    const btn = document.getElementById('btn-drawer-timer');
    const sec = card.timeSpent || 0;
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    if (el) el.textContent = `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
    if (btn) btn.classList.toggle('active', this.timerRunningCardId === card.id);
  }

  // --------------------------------------------------------------------------
  // 2. View Switcher (Board / List / Calendar)
  // --------------------------------------------------------------------------
  initViewSwitcher() {
    const switcher = document.getElementById('kanban-view-switcher');
    if (!switcher) return;
    switcher.querySelectorAll('.view-tab').forEach(btn => {
      btn.addEventListener('click', () => {
        this.setView(btn.dataset.view);
      });
    });
  }

  setView(view) {
    this.activeView = view;
    document.querySelectorAll('#kanban-view-switcher .view-tab').forEach(b => {
      b.classList.toggle('active', b.dataset.view === view);
    });
    const cols = document.getElementById('kanban-columns');
    const swim = document.getElementById('kanban-swimlanes-view');
    const list = document.getElementById('kanban-list-view');
    const cal = document.getElementById('kanban-calendar-view');
    const analytics = document.getElementById('kanban-analytics-view');

    const swimMode = window.studioExtras ? window.studioExtras.swimlaneMode : 'none';
    if (cols) cols.style.display = (view === 'board' && swimMode === 'none') ? 'flex' : 'none';
    if (swim) swim.style.display = (view === 'board' && swimMode !== 'none') ? 'block' : 'none';
    if (list) list.style.display = view === 'list' ? 'block' : 'none';
    if (cal) cal.style.display = view === 'calendar' ? 'block' : 'none';
    if (analytics) analytics.style.display = view === 'analytics' ? 'block' : 'none';
    this.renderActiveAltView();
  }

  renderActiveAltView() {
    if (this.activeView === 'list') this.renderListView();
    else if (this.activeView === 'calendar') this.renderCalendarView();
    else if (this.activeView === 'analytics' && window.studioExtras) window.studioExtras.renderAnalyticsView();
    else if (this.activeView === 'board' && window.studioExtras && window.studioExtras.swimlaneMode !== 'none') {
      window.studioExtras.renderSwimlanes();
    }
  }

  renderListView() {
    const container = document.getElementById('kanban-list-view');
    if (!container || !window.store) return;
    let html = '<div class="list-view-wrap">';
    for (const col of window.store.data.columns) {
      const cards = window.store.getCardsInColumn(col.id);
      html += `
        <div class="list-group">
          <div class="list-group-header">
            <span class="column-dot" style="background:${col.color || '#5e6ad2'}"></span>
            <strong>${this.escape(col.title)}</strong>
            <span class="column-count">${cards.length}</span>
          </div>
          <div class="list-rows">
            ${cards.length === 0 ? '<div class="list-empty">No cards</div>' : cards.map(c => {
              const chk = Array.isArray(c.checklist) ? c.checklist : [];
              const chkText = chk.length ? `${chk.filter(i => i.done).length}/${chk.length}` : '—';
              return `
                <div class="list-row" data-list-card="${c.id}">
                  <span class="list-row-title">${this.escape(c.title)}</span>
                  <span class="list-row-meta">${c.priority && c.priority !== 'none' ? c.priority.toUpperCase() : '—'}</span>
                  <span class="list-row-meta">${c.dueDate || '—'}</span>
                  <span class="list-row-meta">${chkText}</span>
                  <span class="list-row-meta">${this.escape(c.assignee || '—')}</span>
                  <button class="btn-link-sm" data-list-mindmap="${c.id}">Mindmap</button>
                </div>
              `;
            }).join('')}
          </div>
        </div>
      `;
    }
    html += '</div>';
    container.innerHTML = html;
    container.querySelectorAll('.list-row').forEach(row => {
      row.addEventListener('click', (e) => {
        if (e.target.closest('[data-list-mindmap]')) {
          window.tabsManager.openCardTab(row.dataset.listCard);
          return;
        }
        this.openCardDrawer(row.dataset.listCard);
      });
    });
  }

  renderCalendarView() {
    const container = document.getElementById('kanban-calendar-view');
    if (!container || !window.store) return;
    const now = new Date();
    const year = now.getFullYear();
    const month = now.getMonth();
    const firstDay = new Date(year, month, 1);
    const daysInMonth = new Date(year, month + 1, 0).getDate();
    const startWeekday = (firstDay.getDay() + 6) % 7; // Monday = 0
    const monthName = now.toLocaleString(undefined, { month: 'long', year: 'numeric' });

    const allCards = (window.store.data.cards || []).filter(c => !c.archived);
    const byDate = {};
    const unscheduled = [];
    for (const c of allCards) {
      if (c.dueDate) {
        if (!byDate[c.dueDate]) byDate[c.dueDate] = [];
        byDate[c.dueDate].push(c);
      } else {
        unscheduled.push(c);
      }
    }

    let cells = '';
    for (let i = 0; i < startWeekday; i++) cells += '<div class="cal-cell empty"></div>';
    for (let d = 1; d <= daysInMonth; d++) {
      const iso = `${year}-${String(month + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
      const isToday = iso === now.toISOString().slice(0, 10);
      const dayCards = byDate[iso] || [];
      cells += `
        <div class="cal-cell ${isToday ? 'today' : ''}">
          <div class="cal-day-num">${d}</div>
          ${dayCards.map(c => `<div class="cal-card-chip" data-cal-card="${c.id}">${this.escape(c.title)}</div>`).join('')}
        </div>
      `;
    }

    container.innerHTML = `
      <div class="cal-layout">
        <div class="cal-main">
          <div class="cal-header"><h3>${this.escape(monthName)}</h3></div>
          <div class="cal-weekdays"><span>Mon</span><span>Tue</span><span>Wed</span><span>Thu</span><span>Fri</span><span>Sat</span><span>Sun</span></div>
          <div class="cal-grid">${cells}</div>
        </div>
        <div class="cal-sidebar">
          <h4>Unscheduled (${unscheduled.length})</h4>
          <div class="cal-unscheduled-list">
            ${unscheduled.map(c => `<div class="cal-card-chip" data-cal-card="${c.id}">${this.escape(c.title)}</div>`).join('')}
          </div>
        </div>
      </div>
    `;
    container.querySelectorAll('[data-cal-card]').forEach(el => {
      el.addEventListener('click', () => this.openCardDrawer(el.dataset.calCard));
    });
  }

  // --------------------------------------------------------------------------
  // 3. Activity Feed & Archive Drawer
  // --------------------------------------------------------------------------
  initUtilityDrawer() {
    const btnOpen = document.getElementById('btn-open-utility-drawer');
    const drawer = document.getElementById('utility-drawer');
    const btnClose = document.getElementById('btn-close-utility-drawer');
    if (!drawer) return;

    if (btnOpen) {
      btnOpen.addEventListener('click', () => {
        drawer.classList.toggle('open');
        if (drawer.classList.contains('open')) this.renderUtilityDrawer();
      });
    }
    if (btnClose) btnClose.addEventListener('click', () => drawer.classList.remove('open'));
    drawer.querySelectorAll('[data-util-tab]').forEach(btn => {
      btn.addEventListener('click', () => {
        this.activeUtilTab = btn.dataset.utilTab;
        drawer.querySelectorAll('[data-util-tab]').forEach(b => b.classList.toggle('active', b === btn));
        this.renderUtilityDrawer();
      });
    });
  }

  renderUtilityDrawer() {
    const body = document.getElementById('utility-drawer-body');
    if (!body || !window.store) return;

    if (this.activeUtilTab === 'activity') {
      const log = window.store.data.activityLog || [];
      if (log.length === 0) {
        body.innerHTML = '<div class="muted-small">No activity recorded yet.</div>';
        return;
      }
      body.innerHTML = log.map(item => `
        <div class="activity-row">
          <div class="activity-text"><strong>${this.escape(item.author)}</strong> ${this.escape(item.text)}</div>
          <div class="muted-small">${new Date(item.time).toLocaleString()}</div>
        </div>
      `).join('');
    } else {
      const archived = window.store.getArchivedCards();
      if (archived.length === 0) {
        body.innerHTML = '<div class="muted-small">Archive is empty.</div>';
        return;
      }
      body.innerHTML = `
        <div style="display:flex; justify-content:flex-end; margin-bottom:10px;">
          <button class="btn btn-secondary danger-text" id="btn-purge-archive">Empty Archive</button>
        </div>
        ${archived.map(c => `
          <div class="archive-row">
            <span>${this.escape(c.title)}</span>
            <button class="btn btn-secondary" data-restore-card="${c.id}">Restore</button>
          </div>
        `).join('')}
      `;
      const purgeBtn = document.getElementById('btn-purge-archive');
      if (purgeBtn) {
        purgeBtn.addEventListener('click', () => {
          if (confirm('Permanently delete all archived cards?')) {
            window.store.purgeArchivedCards();
            this.renderUtilityDrawer();
          }
        });
      }
      body.querySelectorAll('[data-restore-card]').forEach(btn => {
        btn.addEventListener('click', () => {
          window.store.restoreCard(btn.dataset.restoreCard);
          this.renderUtilityDrawer();
          if (window.kanbanApp) window.kanbanApp.render();
          this.toast('Card restored');
        });
      });
    }
  }

  // --------------------------------------------------------------------------
  // 4. Command Palette (Ctrl+K) & Global Cross-Board Search
  // --------------------------------------------------------------------------
  initCommandPalette() {
    const modal = document.getElementById('modal-command-palette');
    const input = document.getElementById('cmdk-input');
    const btnOpen = document.getElementById('btn-open-cmdk');
    if (!modal || !input) return;

    const open = () => {
      modal.style.display = 'flex';
      input.value = '';
      this.cmdkSelectedIdx = 0;
      this.refreshCmdkResults('');
      setTimeout(() => input.focus(), 20);
    };
    const close = () => { modal.style.display = 'none'; };

    this.openCommandPalette = open;
    if (btnOpen) btnOpen.addEventListener('click', open);
    modal.addEventListener('click', (e) => { if (e.target === modal) close(); });

    input.addEventListener('input', () => {
      this.cmdkSelectedIdx = 0;
      this.refreshCmdkResults(input.value.trim());
    });
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') { close(); return; }
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        this.cmdkSelectedIdx = Math.min(this.cmdkSelectedIdx + 1, Math.max(0, this.cmdkItems.length - 1));
        this.highlightCmdkRow();
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        this.cmdkSelectedIdx = Math.max(0, this.cmdkSelectedIdx - 1);
        this.highlightCmdkRow();
      } else if (e.key === 'Enter' && this.cmdkItems[this.cmdkSelectedIdx]) {
        e.preventDefault();
        const item = this.cmdkItems[this.cmdkSelectedIdx];
        close();
        item.run();
      }
    });

    window.addEventListener('keydown', (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        if (modal.style.display === 'flex') close();
        else open();
      }
    });
  }

  async refreshCmdkResults(query) {
    const q = query.toLowerCase();
    const commands = [
      { type: 'Action', title: 'New Quick Card', run: () => document.getElementById('btn-quick-new-card')?.click() },
      { type: 'Action', title: 'New Column', run: () => document.getElementById('btn-add-column')?.click() },
      { type: 'Action', title: 'Create New Board', run: () => document.getElementById('btn-show-create-board')?.click() },
      { type: 'View', title: 'Switch to Board View', run: () => { window.tabsManager.switchToTab('kanban-main'); this.setView('board'); } },
      { type: 'View', title: 'Switch to List View', run: () => { window.tabsManager.switchToTab('kanban-main'); this.setView('list'); } },
      { type: 'View', title: 'Switch to Calendar View', run: () => { window.tabsManager.switchToTab('kanban-main'); this.setView('calendar'); } },
      { type: 'Tool', title: 'Open Settings, Backups & Integrations', run: () => this.openAdminModal() },
      { type: 'Tool', title: 'Open Activity & Archive', run: () => document.getElementById('btn-open-utility-drawer')?.click() },
      { type: 'Canvas', title: 'Center Canvas on Main Card', run: () => window.mindmapApp && window.mindmapApp.centerOnMainCard() }
    ].filter(c => !q || c.title.toLowerCase().includes(q));

    let remoteCards = [];
    try {
      const res = await fetch(`/api/search?q=${encodeURIComponent(query)}`, { cache: 'no-store' });
      if (res.ok) {
        const json = await res.json();
        remoteCards = (json.results || []).slice(0, 12).map(r => ({
          type: r.boardTitle || 'Card',
          title: r.title,
          subtitle: r.columnTitle,
          run: async () => {
            if (r.boardId !== window.store.activeBoardId) {
              await window.store.switchBoard(r.boardId);
            }
            this.openCardDrawer(r.cardId);
          }
        }));
      }
    } catch (e) {
      remoteCards = (window.store.data.cards || [])
        .filter(c => !c.archived && (!q || c.title.toLowerCase().includes(q)))
        .slice(0, 12)
        .map(c => ({ type: 'Card', title: c.title, subtitle: '', run: () => this.openCardDrawer(c.id) }));
    }

    this.cmdkItems = [...remoteCards, ...commands];
    const container = document.getElementById('cmdk-results');
    if (!container) return;
    if (this.cmdkItems.length === 0) {
      container.innerHTML = '<div class="cmdk-empty">No matching cards or commands.</div>';
      return;
    }
    container.innerHTML = this.cmdkItems.map((item, idx) => `
      <div class="cmdk-row ${idx === this.cmdkSelectedIdx ? 'active' : ''}" data-cmdk-idx="${idx}">
        <span class="cmdk-badge">${this.escape(item.type)}</span>
        <span class="cmdk-title">${this.escape(item.title)}</span>
        ${item.subtitle ? `<span class="cmdk-sub">${this.escape(item.subtitle)}</span>` : ''}
      </div>
    `).join('');
    container.querySelectorAll('.cmdk-row').forEach(row => {
      row.addEventListener('click', () => {
        const item = this.cmdkItems[parseInt(row.dataset.cmdkIdx, 10)];
        document.getElementById('modal-command-palette').style.display = 'none';
        if (item) item.run();
      });
    });
  }

  highlightCmdkRow() {
    document.querySelectorAll('#cmdk-results .cmdk-row').forEach((r, idx) => {
      r.classList.toggle('active', idx === this.cmdkSelectedIdx);
      if (idx === this.cmdkSelectedIdx) r.scrollIntoView({ block: 'nearest' });
    });
  }

  // --------------------------------------------------------------------------
  // 5. Admin, Integrations (Discord/Gitea), Backups, Users & Health Modal
  // --------------------------------------------------------------------------
  initAdminModal() {
    const modal = document.getElementById('modal-admin-settings');
    const btnOpen = document.getElementById('btn-open-admin');
    const btnClose = document.getElementById('btn-close-admin-modal');
    if (!modal) return;

    this.openAdminModal = () => {
      modal.style.display = 'flex';
      this.loadIntegrationsConfig();
      this.loadBackupsList();
      this.loadUsersList();
      this.loadHealthStatus();
    };
    const close = () => { modal.style.display = 'none'; };

    if (btnOpen) btnOpen.addEventListener('click', () => this.openAdminModal());
    if (btnClose) btnClose.addEventListener('click', close);
    modal.addEventListener('click', e => { if (e.target === modal) close(); });

    // Tabs
    modal.querySelectorAll('#admin-tab-nav button').forEach(btn => {
      btn.addEventListener('click', () => {
        const target = btn.dataset.adminTab;
        modal.querySelectorAll('#admin-tab-nav button').forEach(b => b.classList.toggle('active', b === btn));
        modal.querySelectorAll('.admin-panel').forEach(p => {
          p.style.display = (p.id === `admin-panel-${target}`) ? 'block' : 'none';
        });
        if (target === 'backups') this.loadBackupsList();
        if (target === 'users') this.loadUsersList();
        if (target === 'health') this.loadHealthStatus();
      });
    });

    // Integrations actions
    document.getElementById('btn-save-integrations')?.addEventListener('click', async () => {
      const cfg = {
        discordWebhook: document.getElementById('int-discord-url').value.trim(),
        discordEnabled: document.getElementById('int-discord-enabled').checked,
        giteaUrl: document.getElementById('int-gitea-url').value.trim(),
        giteaRepo: document.getElementById('int-gitea-repo').value.trim(),
        giteaToken: document.getElementById('int-gitea-token').value.trim()
      };
      this.integrationsConfig = cfg;
      const res = await fetch('/api/integrations/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(cfg)
      });
      if (res.ok) this.toast('Integrations config saved');
    });

    document.getElementById('btn-test-discord')?.addEventListener('click', async () => {
      // Save first so server has latest URL
      document.getElementById('btn-save-integrations')?.click();
      setTimeout(async () => {
        const res = await fetch('/api/integrations/discord', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ title: 'Sunveil Test Notification', description: 'Discord webhook connection verified!' })
        });
        const j = await res.json();
        this.toast(j.sent ? 'Discord message sent!' : ('Discord error: ' + (j.error || j.status)));
      }, 200);
    });

    document.getElementById('btn-sync-gitea')?.addEventListener('click', async () => {
      const res = await fetch('/api/integrations/gitea/sync', { method: 'POST' });
      const data = await res.json();
      if (!res.ok || !Array.isArray(data)) {
        this.toast('Gitea sync error: ' + (data.error || res.status));
        return;
      }
      const firstCol = window.store.data.columns[0];
      if (!firstCol) return;
      let added = 0;
      for (const issue of data) {
        const exists = window.store.data.cards.some(c => c.giteaId === issue.id);
        if (!exists) {
          const card = window.store.addCard(firstCol.id, `#${issue.number} ${issue.title}`);
          card.giteaId = issue.id;
          card.description = issue.body || '';
          card.tags = [{ name: 'Gitea', color: '#22c55e' }];
          added++;
        }
      }
      window.store.save();
      if (window.kanbanApp) window.kanbanApp.render();
      this.toast(`Imported ${added} Gitea issues`);
    });

    // Backups
    document.getElementById('btn-create-backup')?.addEventListener('click', async () => {
      const res = await fetch('/api/backups/create', { method: 'POST' });
      if (res.ok) {
        this.toast('Snapshot created');
        this.loadBackupsList();
      }
    });

    // Read-Only Share Link
    document.getElementById('btn-generate-share-link')?.addEventListener('click', async () => {
      const res = await fetch('/api/boards/share', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ boardId: window.store.activeBoardId })
      });
      const j = await res.json();
      if (j.token) {
        const url = `${window.location.origin}/index.html?board=${encodeURIComponent(j.boardId)}&share=${encodeURIComponent(j.token)}`;
        document.getElementById('share-readonly-url').value = url;
        this.toast('Read-only share link ready');
      }
    });
    document.getElementById('btn-copy-share-link')?.addEventListener('click', () => {
      const val = document.getElementById('share-readonly-url').value;
      if (val && window.copyTextToClipboard) window.copyTextToClipboard(val).then(() => this.toast('Link copied'));
    });
    document.getElementById('btn-revoke-share-link')?.addEventListener('click', async () => {
      await fetch('/api/boards/share', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ boardId: window.store.activeBoardId, revoke: true })
      });
      document.getElementById('share-readonly-url').value = '';
      this.toast('Share link revoked');
    });

    // Users
    document.getElementById('btn-add-user')?.addEventListener('click', async () => {
      const username = document.getElementById('new-user-name').value.trim();
      const password = document.getElementById('new-user-pass').value;
      const role = document.getElementById('new-user-role').value;
      const res = await fetch('/api/admin/users', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, password, role })
      });
      if (res.ok) {
        document.getElementById('new-user-name').value = '';
        document.getElementById('new-user-pass').value = '';
        this.loadUsersList();
        this.toast('User saved');
      }
    });

    document.getElementById('btn-refresh-health')?.addEventListener('click', () => this.loadHealthStatus());
  }

  async loadIntegrationsConfig() {
    try {
      const res = await fetch('/api/integrations/config', { cache: 'no-store' });
      if (!res.ok) return;
      const cfg = await res.json();
      this.integrationsConfig = cfg;
      const dUrl = document.getElementById('int-discord-url');
      const dEn = document.getElementById('int-discord-enabled');
      const gUrl = document.getElementById('int-gitea-url');
      const gRepo = document.getElementById('int-gitea-repo');
      const gTok = document.getElementById('int-gitea-token');
      if (dUrl) dUrl.value = cfg.discordWebhook || '';
      if (dEn) dEn.checked = !!cfg.discordEnabled;
      if (gUrl) gUrl.value = cfg.giteaUrl || '';
      if (gRepo) gRepo.value = cfg.giteaRepo || '';
      if (gTok) gTok.value = cfg.giteaToken || '';
    } catch (e) {}
  }

  notifyDiscordIfEnabled(title, description) {
    if (!this.integrationsConfig || !this.integrationsConfig.discordEnabled || !this.integrationsConfig.discordWebhook) return;
    fetch('/api/integrations/discord', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title, description })
    }).catch(() => {});
  }

  async loadBackupsList() {
    const el = document.getElementById('admin-backups-list');
    if (el) {
      try {
        const res = await fetch('/api/backups', { cache: 'no-store' });
        if (res.ok) {
          const { backups } = await res.json();
          if (!backups || backups.length === 0) {
            el.innerHTML = '<div class="muted-small">No server snapshots yet.</div>';
          } else {
            el.innerHTML = backups.map(b => `
              <div class="admin-list-row">
                <div>
                  <strong>${this.escape(b.id)}</strong>
                  <span class="muted-small" style="margin-left:6px; text-transform:uppercase; font-size:10px; opacity:0.85;">[${this.escape(b.label || 'auto')}]</span>
                  <div class="muted-small">${(b.size / 1024).toFixed(1)} KB · ${new Date(b.createdAt).toLocaleString()}</div>
                </div>
                <div style="display:flex; gap:6px;">
                  <a class="btn btn-secondary" href="/api/backups/download?file=${encodeURIComponent(b.file)}" download>JSON</a>
                  <button class="btn btn-secondary" data-restore-backup="${this.escape(b.file)}">Restore</button>
                </div>
              </div>
            `).join('');
            el.querySelectorAll('[data-restore-backup]').forEach(btn => {
              btn.addEventListener('click', async () => {
                if (!confirm('Restore all boards from this snapshot? (A safety backup is created automatically)')) return;
                const r = await fetch('/api/backups/restore', {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({ file: btn.dataset.restoreBackup })
                });
                if (r.ok) {
                  this.toast('Backup restored! Reloading...');
                  setTimeout(() => window.location.reload(), 600);
                } else {
                  this.toast('Backup restore failed.');
                }
              });
            });
          }
        }
      } catch (e) {
        console.error('[Features] Failed to load server backups:', e);
      }
    }

    // Also render Local IndexedDB Crash-Recovery Snapshots (works even offline)
    const localEl = document.getElementById('local-backups-list');
    if (localEl && window.store && typeof window.store.getLocalSnapshots === 'function') {
      try {
        const localSnaps = await window.store.getLocalSnapshots();
        if (!localSnaps || localSnaps.length === 0) {
          localEl.innerHTML = '<div class="muted-small">No local snapshots recorded yet for this board.</div>';
        } else {
          localEl.innerHTML = localSnaps.map(s => `
            <div class="admin-list-row">
              <div>
                <strong>${new Date(s.savedAt).toLocaleString()}</strong>
                <span class="muted-small" style="margin-left:6px; text-transform:uppercase; font-size:10px; opacity:0.85;">[${this.escape(s.reason)}]</span>
                <div class="muted-small">${s.cardCount} cards · ${(s.byteSize / 1024).toFixed(1)} KB</div>
              </div>
              <button class="btn btn-secondary" data-restore-local="${this.escape(s.id)}">Restore</button>
            </div>
          `).join('');
          localEl.querySelectorAll('[data-restore-local]').forEach(btn => {
            btn.addEventListener('click', async () => {
              if (!confirm('Restore active board from this local crash-recovery snapshot?')) return;
              const ok = await window.store.restoreLocalSnapshot(btn.dataset.restoreLocal);
              if (ok) {
                this.toast('Local snapshot restored & syncing to server.');
                this.loadBackupsList();
              } else {
                this.toast('Failed to restore local snapshot.');
              }
            });
          });
        }
      } catch (e) {
        console.error('[Features] Failed to load local snapshots:', e);
      }
    }
  }

  async loadUsersList() {
    const el = document.getElementById('admin-users-list');
    if (!el) return;
    try {
      const res = await fetch('/api/admin/users', { cache: 'no-store' });
      if (!res.ok) return;
      const { users } = await res.json();
      if (!users || users.length === 0) {
        el.innerHTML = '<div class="muted-small">Only master server password active.</div>';
        return;
      }
      el.innerHTML = users.map(u => `
        <div class="admin-list-row">
          <div><strong>${this.escape(u.username)}</strong> <span class="cmdk-badge">${this.escape(u.role)}</span></div>
          <button class="btn btn-secondary danger-text" data-del-user="${this.escape(u.id)}">Remove</button>
        </div>
      `).join('');
      el.querySelectorAll('[data-del-user]').forEach(btn => {
        btn.addEventListener('click', async () => {
          await fetch(`/api/admin/users?id=${encodeURIComponent(btn.dataset.delUser)}`, { method: 'DELETE' });
          this.loadUsersList();
        });
      });
    } catch (e) {}
  }

  async loadHealthStatus() {
    const statsEl = document.getElementById('admin-health-stats');
    const logsEl = document.getElementById('admin-error-logs');
    if (!statsEl) return;
    try {
      const res = await fetch('/api/admin/status', { cache: 'no-store' });
      if (!res.ok) return;
      const s = await res.json();
      const hrs = Math.floor(s.uptimeSec / 3600);
      const mins = Math.floor((s.uptimeSec % 3600) / 60);
      statsEl.innerHTML = `
        <div class="health-stat"><span>Uptime</span><strong>${hrs}h ${mins}m</strong></div>
        <div class="health-stat"><span>Memory (RSS)</span><strong>${s.rssMB} MB</strong></div>
        <div class="health-stat"><span>Live Clients</span><strong>${s.liveClients}</strong></div>
        <div class="health-stat"><span>Boards</span><strong>${s.boardsCount}</strong></div>
        <div class="health-stat"><span>Backups</span><strong>${s.backupsCount}</strong></div>
        <div class="health-stat"><span>Runtime</span><strong>Node ${this.escape(s.nodeVersion)}</strong></div>
      `;
      if (logsEl) logsEl.textContent = s.recentLogs || '(No errors logged yet)';
    } catch (e) {}
  }
}

document.addEventListener('DOMContentLoaded', () => {
  window.sunveilFeatures = new SunveilFeatures();
});
