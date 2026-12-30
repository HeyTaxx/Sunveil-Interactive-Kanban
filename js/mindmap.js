/**
 * Sunveil Mindmap - Infinite Canvas, Interactive Nodes, SVG Connectors & Image/Link Bubbles
 */

class MindmapEngine {
  constructor() {
    this.viewport = document.getElementById('mindmap-viewport');
    this.world = document.getElementById('mindmap-world');
    this.nodesContainer = document.getElementById('mindmap-nodes-container') || document.getElementById('mindmap-nodes');
    this.svgContainer = document.getElementById('mindmap-connections-svg') || document.getElementById('mindmap-svg');
    this.titleInput = document.getElementById('mindmap-active-title');
    this.parentColBadge = document.getElementById('mindmap-parent-col');
    this.zoomLevelText = document.getElementById('zoom-level-text');

    // Pan & Zoom state
    this.scale = 1.0;
    this.panX = -4500;
    this.panY = -4500;
    this.isPanning = false;
    this.startPanX = 0;
    this.startPanY = 0;

    // Node interaction state
    this.currentCardId = null;
    this.nodes = [];
    this.connections = [];
    this.dirtyNodeIds = new Set();
    this.draggedNode = null;
    this.selectedNodeId = null;
    this.dragOffset = { x: 0, y: 0 };

    // Connecting line state
    this.isConnecting = false;
    this.connectingFromNodeId = null;

    this.activeTool = 'select';
    this.initCanvasEvents();
    this.initToolbarEvents();
    this.initModalEvents();
  }

  openCardMindmap(cardOrId) {
    const cardId = typeof cardOrId === 'string' ? cardOrId : (cardOrId && cardOrId.id);
    if (cardId) this.loadCard(cardId);
  }

  loadCard(cardId, preserveViewport = false) {
    const isSameCard = (this.currentCardId === cardId);
    if (!isSameCard && this.currentCardId) {
      this.flushDirtyNodes();
    }
    this.dirtyNodeIds.clear();
    this.currentCardId = cardId;
    const card = window.store.getCard(cardId);
    if (!card) return;

    if (!this.viewport) this.viewport = document.getElementById('mindmap-viewport');
    if (!this.world) this.world = document.getElementById('mindmap-world');
    if (!this.nodesContainer) {
      this.nodesContainer = document.getElementById('mindmap-nodes-container') || document.getElementById('mindmap-nodes');
    }
    if (!this.svgContainer) {
      this.svgContainer = document.getElementById('mindmap-connections-svg') || document.getElementById('mindmap-svg');
    }

    const column = window.store.data.columns.find(c => c.id === card.columnId);
    if (this.parentColBadge) this.parentColBadge.textContent = column ? column.title : 'Kanban';
    if (this.titleInput) this.titleInput.value = card.title;

    // Initialize mindmap data if missing or malformed
    if (!card.mindmap || typeof card.mindmap !== 'object') {
      card.mindmap = { nodes: [], connections: [], drawings: [] };
    }
    if (!Array.isArray(card.mindmap.nodes)) card.mindmap.nodes = [];
    if (!Array.isArray(card.mindmap.connections)) card.mindmap.connections = [];
    if (!Array.isArray(card.mindmap.drawings)) card.mindmap.drawings = [];

    this.nodes = card.mindmap.nodes;
    this.connections = card.mindmap.connections;

    // Ensure center root node always exists with valid finite coordinates
    let centerNode = this.nodes.find(n => n.id === 'center-root' || n.isCenter);
    if (!centerNode) {
      centerNode = {
        id: 'center-root',
        isCenter: true,
        type: 'bubble',
        title: card.title,
        content: 'Double-click the canvas or use the toolbar to add notes, shapes, and links.',
        x: 4800,
        y: 4800,
        color: '#5e6ad2'
      };
      this.nodes.unshift(centerNode);
      if (window.store && window.store.hasLoadedFromServer) {
        card.updatedAt = Date.now();
        window.store.save();
      }
    } else {
      centerNode.title = card.title;
      if (!Number.isFinite(centerNode.x)) centerNode.x = 4800;
      if (!Number.isFinite(centerNode.y)) centerNode.y = 4800;
    }

    // Set Whiteboard drawings for this card (isolated so a whiteboard error never blocks nodes)
    try {
      if (window.whiteboard && window.whiteboard.setCard) {
        window.whiteboard.setCard(cardId, card.mindmap.drawings || []);
      }
    } catch (e) {
      console.error('Whiteboard setCard error:', e);
    }

    // Render nodes & SVG lines
    this.renderNodes();
    this.renderConnections();

    // Center canvas view only when opening a card (never snap camera back during background sync!)
    if (!preserveViewport || !isSameCard) {
      this.centerViewOn(centerNode.x, centerNode.y, true);
      requestAnimationFrame(() => {
        if (this.currentCardId === cardId) {
          if (window.whiteboard && window.whiteboard.resizeCanvas) {
            window.whiteboard.resizeCanvas();
          }
          this.centerViewOn(centerNode.x, centerNode.y, true);
          this.renderConnections();
        }
      });
    } else {
      this.applyTransformNow();
    }
  }

  centerViewOn(worldX, worldY, immediate = false) {
    const safeX = Number.isFinite(worldX) ? worldX : 4800;
    const safeY = Number.isFinite(worldY) ? worldY : 4800;
    const rect = this.viewport ? this.viewport.getBoundingClientRect() : { width: 0, height: 0 };
    const width = rect.width || (this.viewport && this.viewport.clientWidth) || window.innerWidth || 1200;
    const height = rect.height || (this.viewport && this.viewport.clientHeight) || (window.innerHeight - 94) || 800;
    this.scale = 1.0;
    this.panX = -(safeX * this.scale) + (width / 2) - 120;
    this.panY = -(safeY * this.scale) + (height / 2) - 50;
    if (immediate) {
      this.applyTransformNow();
    } else {
      this.updateTransform();
    }
  }

  applyTransformNow() {
    if (this._transformRaf) {
      cancelAnimationFrame(this._transformRaf);
      this._transformRaf = null;
    }
    if (this.world) {
      this.world.style.transform = `translate(${Math.round(this.panX)}px, ${Math.round(this.panY)}px) scale(${this.scale})`;
    }
    if (this.zoomLevelText) {
      this.zoomLevelText.textContent = `${Math.round(this.scale * 100)}%`;
    }
    try {
      if (window.whiteboard && window.whiteboard.renderNow) {
        window.whiteboard.renderNow();
      }
    } catch (e) {}
    try {
      this.renderMinimap();
    } catch (e) {}
  }

  centerOnMainCard() {
    const center = this.nodes.find(n => n.id === 'center-root' || n.isCenter) || this.nodes[0];
    if (center) {
      this.centerViewOn(center.x, center.y);
      this.showToast(window.i18n ? window.i18n.t('toast_centered') : 'Centered on main card');
    } else {
      this.scale = 1.0;
      this.updateTransform();
    }
  }

  selectNode(nodeId) {
    this.selectedNodeId = nodeId;
    if (this.nodesContainer) {
      this.nodesContainer.querySelectorAll('.mind-node').forEach(el => {
        el.classList.toggle('selected', el.dataset.nodeId === nodeId);
      });
    }
  }

  deleteSelectedNode() {
    if (!this.selectedNodeId) return false;
    const id = this.selectedNodeId;
    this.selectedNodeId = null;
    this.deleteNode(id);
    return true;
  }

  updateTransform() {
    if (this._transformRaf) return;
    this._transformRaf = requestAnimationFrame(() => {
      this._transformRaf = null;
      // 2D translate + scale (no translate3d / will-change) keeps HTML text razor-sharp at any zoom!
      this.world.style.transform = `translate(${Math.round(this.panX)}px, ${Math.round(this.panY)}px) scale(${this.scale})`;
      if (this.zoomLevelText) {
        this.zoomLevelText.textContent = `${Math.round(this.scale * 100)}%`;
      }
      if (window.whiteboard && window.whiteboard.renderNow) {
        window.whiteboard.renderNow();
      }
      this.renderMinimap();
    });
  }

  renderMinimap() {
    const mm = document.getElementById('canvas-minimap');
    if (!mm || !this.viewport) return;
    const ctx = mm.getContext('2d');
    const W = mm.width, H = mm.height;
    ctx.clearRect(0, 0, W, H);

    // Collect world bounds of all nodes & shapes
    let minX = 4200, minY = 4400, maxX = 5600, maxY = 5300;
    for (const n of this.nodes) {
      minX = Math.min(minX, n.x - 100);
      minY = Math.min(minY, n.y - 100);
      maxX = Math.max(maxX, n.x + 300);
      maxY = Math.max(maxY, n.y + 180);
    }
    if (window.whiteboard && Array.isArray(window.whiteboard.strokes)) {
      for (const s of window.whiteboard.strokes) {
        const b = window.whiteboard.getBoundingBox(s);
        if (b) {
          minX = Math.min(minX, b.x - 80);
          minY = Math.min(minY, b.y - 80);
          maxX = Math.max(maxX, b.x + b.w + 80);
          maxY = Math.max(maxY, b.y + b.h + 80);
        }
      }
    }

    const spanX = Math.max(800, maxX - minX);
    const spanY = Math.max(600, maxY - minY);
    const s = Math.min((W - 12) / spanX, (H - 12) / spanY);
    const ox = (W - spanX * s) / 2 - minX * s;
    const oy = (H - spanY * s) / 2 - minY * s;
    this._minimapTransform = { s, ox, oy };

    // Draw whiteboard shapes on minimap
    if (window.whiteboard && Array.isArray(window.whiteboard.strokes)) {
      ctx.fillStyle = 'rgba(148, 163, 184, 0.35)';
      for (const st of window.whiteboard.strokes) {
        const b = window.whiteboard.getBoundingBox(st);
        if (b) ctx.fillRect(b.x * s + ox, b.y * s + oy, Math.max(3, b.w * s), Math.max(2, b.h * s));
      }
    }

    // Draw mindmap nodes on minimap
    for (const n of this.nodes) {
      ctx.fillStyle = n.isCenter ? '#5e6ad2' : (n.color || '#71717a');
      ctx.fillRect(n.x * s + ox, n.y * s + oy, Math.max(6, 180 * s), Math.max(4, 65 * s));
    }

    // Draw current viewport box
    const vw = this.viewport.clientWidth || 1200;
    const vh = this.viewport.clientHeight || 800;
    const vx = (-this.panX / this.scale) * s + ox;
    const vy = (-this.panY / this.scale) * s + oy;
    const vbw = (vw / this.scale) * s;
    const vbh = (vh / this.scale) * s;
    ctx.strokeStyle = '#ededef';
    ctx.lineWidth = 1.25;
    ctx.strokeRect(vx, vy, vbw, vbh);
  }

  screenToWorld(clientX, clientY) {
    const rect = this.viewport.getBoundingClientRect();
    const vx = clientX - rect.left;
    const vy = clientY - rect.top;
    const wx = (vx - this.panX) / this.scale;
    const wy = (vy - this.panY) / this.scale;
    return { x: wx, y: wy };
  }

  worldToScreen(worldX, worldY) {
    const rect = this.viewport.getBoundingClientRect();
    return {
      x: (worldX * this.scale) + this.panX + rect.left,
      y: (worldY * this.scale) + this.panY + rect.top
    };
  }

  initCanvasEvents() {
    // Canvas Pan via middle click, right click, or when Pan tool active; plus locked Bubble placement
    this.viewport.addEventListener('mousedown', (e) => {
      if (e.target.closest('.mind-node') || e.target.closest('.floating-toolbar') ||
          e.target.closest('.canvas-properties-panel') || e.target.closest('.canvas-library-drawer') ||
          e.target.closest('.canvas-bottom-left-bar')) return;

      // Clear selected mindmap node when clicking empty canvas
      if (e.button === 0 && this.selectedNodeId) {
        this.selectNode(null);
      }

      // If Bubble tool is locked, clicking anywhere places a new bubble there
      if (e.button === 0 && this.activeTool === 'add-bubble') {
        const pt = this.screenToWorld(e.clientX, e.clientY);
        this.addBubbleAt(pt.x - 100, pt.y - 40);
        if (!window.whiteboard || !window.whiteboard.toolLocked) {
          this.setActiveTool('select');
        }
        e.preventDefault();
        return;
      }

      const isRightClick = e.button === 2;
      const isMiddleClick = e.button === 1;
      const isPanTool = this.activeTool === 'pan' || e.spaceKey;

      if (isRightClick || isMiddleClick || (isPanTool && e.button === 0)) {
        this.isPanning = true;
        this.startPanX = e.clientX - this.panX;
        this.startPanY = e.clientY - this.panY;
        this.viewport.classList.add('panning');
        e.preventDefault();
      }
    });

    window.addEventListener('mousemove', (e) => {
      if (this.isPanning) {
        this.panX = e.clientX - this.startPanX;
        this.panY = e.clientY - this.startPanY;
        this.updateTransform();
      }

      if (this.draggedNode) {
        const pt = this.screenToWorld(e.clientX, e.clientY);
        this.draggedNode.x = pt.x - this.dragOffset.x;
        this.draggedNode.y = pt.y - this.dragOffset.y;
        this.updateNodeElementPosition(this.draggedNode);
        if (!this._connRaf) {
          this._connRaf = requestAnimationFrame(() => {
            this._connRaf = null;
            this.renderConnections();
          });
        }
      }
    });

    window.addEventListener('mouseup', () => {
      if (this.isPanning) {
        this.isPanning = false;
        this.viewport.classList.remove('panning');
      }

      if (this.draggedNode) {
        this.draggedNode.updatedAt = Date.now();
        this.draggedNode = null;
        this.saveMindmap();
      }
    });

    // Disable default context menu on viewport for smooth navigation
    this.viewport.addEventListener('contextmenu', (e) => {
      e.preventDefault();
    });

    // Zoom via Mouse Wheel
    this.viewport.addEventListener('wheel', (e) => {
      e.preventDefault();
      const zoomFactor = e.deltaY < 0 ? 1.1 : 0.9;
      const newScale = Math.min(Math.max(this.scale * zoomFactor, 0.25), 3.0);

      const rect = this.viewport.getBoundingClientRect();
      const mouseX = e.clientX - rect.left;
      const mouseY = e.clientY - rect.top;

      this.panX = mouseX - (mouseX - this.panX) * (newScale / this.scale);
      this.panY = mouseY - (mouseY - this.panY) * (newScale / this.scale);
      this.scale = newScale;

      this.updateTransform();
    }, { passive: false });

    // Double-click on empty canvas to add a new Bubble (skip if hitting a whiteboard shape)
    this.viewport.addEventListener('dblclick', (e) => {
      if (e.target.closest('.mind-node') || e.target.closest('.floating-toolbar') ||
          e.target.closest('.canvas-properties-panel') || e.target.closest('.canvas-library-drawer') ||
          e.target.closest('.canvas-bottom-left-bar') || e.target.closest('#canvas-inline-editor')) return;
      const pt = this.screenToWorld(e.clientX, e.clientY);
      if (window.whiteboard && window.whiteboard.hitTestElement(pt.x, pt.y)) {
        return; // Let WhiteboardEngine open inline text editor on the shape
      }
      this.addBubbleAt(pt.x - 100, pt.y - 40);
    });

    // Sync card title on top breadcrumb input
    this.titleInput.addEventListener('input', () => {
      const newTitle = this.titleInput.value.trim() || 'Unbenannt';
      window.store.updateCardTitle(this.currentCardId, newTitle);
      window.tabsManager.updateTabTitle(this.currentCardId, newTitle);
      const centerNode = this.nodes.find(n => n.id === 'center-root' || n.isCenter);
      if (centerNode) {
        centerNode.title = newTitle;
        const centerEl = document.getElementById(`node-elem-${centerNode.id}`);
        if (centerEl) {
          const t = centerEl.querySelector('.node-title-editable');
          if (t) t.textContent = newTitle;
        }
      }
    });
  }

  initToolbarEvents() {
    const toolbar = document.getElementById('mindmap-toolbar');

    // Tool switcher
    if (toolbar) {
      toolbar.querySelectorAll('.tool-btn[data-tool]').forEach(btn => {
        btn.addEventListener('click', () => {
          const tool = btn.dataset.tool;
          this.setActiveTool(tool);
        });
      });
    }

    // Tool Lock toggle (with clear open/closed padlock icon)
    const lockBtn = document.getElementById('btn-tool-lock');
    const updateLockUI = (locked) => {
      if (!lockBtn) return;
      lockBtn.classList.toggle('active', locked);
      lockBtn.innerHTML = locked
        ? `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><rect x="3" y="11" width="18" height="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>`
        : `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="11" width="18" height="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 9.9-1"/></svg>`;
    };
    updateLockUI(false);
    if (lockBtn) {
      lockBtn.addEventListener('click', () => {
        const locked = !window.whiteboard.toolLocked;
        window.whiteboard.setToolLocked(locked);
        updateLockUI(locked);
        this.showToast(window.i18n ? window.i18n.t(locked ? 'toast_tool_locked' : 'toast_tool_unlocked') : (locked ? '🔒 Tool locked' : '🔓 Tool unlocked'));
      });
    }

    // Canvas Light / Dark Theme Toggle (uses DOM class as single source of truth so both directions always work)
    const themeBtn = document.getElementById('btn-toggle-canvas-theme');
    this.applyCanvasTheme = (theme) => {
      const mindmapSection = document.getElementById('mindmap-view');
      const icon = document.getElementById('canvas-theme-icon');
      const label = document.getElementById('canvas-theme-label');
      const isLight = theme === 'light';
      if (mindmapSection) {
        if (isLight) mindmapSection.classList.add('canvas-light-theme');
        else mindmapSection.classList.remove('canvas-light-theme');
      }
      if (icon) {
        icon.innerHTML = isLight
          ? `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg>`
          : `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"/></svg>`;
      }
      if (label) {
        const key = isLight ? 'canvas_theme_dark' : 'canvas_theme_light';
        label.setAttribute('data-i18n', key);
        label.textContent = window.i18n ? window.i18n.t(key) : (isLight ? 'Dark' : 'Light');
      }
      localStorage.setItem('sunveil_canvas_theme', theme);
      if (window.whiteboard) {
        window.whiteboard.canvasTheme = theme;
        // Adapt default stroke color & flip default ink strokes so drawings remain visible
        if (isLight && window.whiteboard.strokeColor === '#e2e8f0') {
          window.whiteboard.strokeColor = '#1e293b';
        } else if (!isLight && window.whiteboard.strokeColor === '#1e293b') {
          window.whiteboard.strokeColor = '#e2e8f0';
        }
        window.whiteboard.syncPropertiesPanel();
        window.whiteboard.renderNow();
      }
      this.renderLibraryDrawer();
    };
    this.applyCanvasTheme(localStorage.getItem('sunveil_canvas_theme') || 'dark');
    if (themeBtn) {
      themeBtn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        const mindmapSection = document.getElementById('mindmap-view');
        const currentlyLight = mindmapSection ? mindmapSection.classList.contains('canvas-light-theme') : (localStorage.getItem('sunveil_canvas_theme') === 'light');
        this.applyCanvasTheme(currentlyLight ? 'dark' : 'light');
      });
    }

    // Sketch (Hand-Drawn) vs Clean Toggle
    const sketchBtn = document.getElementById('btn-toggle-sketch-mode');
    const updateSketchBtnUI = () => {
      const isSketch = window.whiteboard ? window.whiteboard.sketchMode : true;
      if (sketchBtn) sketchBtn.classList.toggle('active', isSketch);
      const lbl = document.getElementById('sketch-mode-label');
      if (lbl) lbl.textContent = isSketch ? 'Sketch' : 'Clean';
    };
    updateSketchBtnUI();
    if (sketchBtn) {
      sketchBtn.addEventListener('click', () => {
        const next = !(window.whiteboard && window.whiteboard.sketchMode);
        window.whiteboard.setSketchMode(next);
        updateSketchBtnUI();
        this.showToast(next ? '✏️ Handgezeichneter Sketch-Stil aktiv' : '📐 Clean/Modern-Stil aktiv');
      });
    }

    // Library Drawer ("Bibliothek")
    const libBtn = document.getElementById('btn-toggle-library');
    const libDrawer = document.getElementById('canvas-library-drawer');
    const closeLibBtn = document.getElementById('btn-close-library');
    if (libBtn && libDrawer) {
      libBtn.addEventListener('click', () => {
        libDrawer.classList.toggle('open');
        if (libDrawer.classList.contains('open')) this.renderLibraryDrawer();
      });
    }
    if (closeLibBtn && libDrawer) {
      closeLibBtn.addEventListener('click', () => libDrawer.classList.remove('open'));
    }

    // Left Properties Panel Controls
    const panel = document.getElementById('canvas-properties-panel');
    if (panel) {
      panel.querySelectorAll('#prop-stroke-swatches .swatch-btn').forEach(btn => {
        btn.addEventListener('click', () => {
          panel.querySelectorAll('#prop-stroke-swatches .swatch-btn').forEach(b => b.classList.remove('active'));
          btn.classList.add('active');
          window.whiteboard.setColor(btn.dataset.stroke);
        });
      });
      const customStroke = document.getElementById('prop-stroke-custom');
      if (customStroke) {
        customStroke.addEventListener('input', () => window.whiteboard.setColor(customStroke.value));
      }

      panel.querySelectorAll('#prop-bg-swatches .swatch-btn').forEach(btn => {
        btn.addEventListener('click', () => {
          panel.querySelectorAll('#prop-bg-swatches .swatch-btn').forEach(b => b.classList.remove('active'));
          btn.classList.add('active');
          window.whiteboard.setBgColor(btn.dataset.bg);
        });
      });
      const customBg = document.getElementById('prop-bg-custom');
      if (customBg) {
        customBg.addEventListener('input', () => window.whiteboard.setBgColor(customBg.value + '33'));
      }

      panel.querySelectorAll('#prop-stroke-widths .prop-chip').forEach(btn => {
        btn.addEventListener('click', () => {
          panel.querySelectorAll('#prop-stroke-widths .prop-chip').forEach(b => b.classList.remove('active'));
          btn.classList.add('active');
          window.whiteboard.setStrokeSize(btn.dataset.size);
        });
      });

      panel.querySelectorAll('#prop-stroke-styles .prop-chip').forEach(btn => {
        btn.addEventListener('click', () => {
          panel.querySelectorAll('#prop-stroke-styles .prop-chip').forEach(b => b.classList.remove('active'));
          btn.classList.add('active');
          window.whiteboard.setStrokeStyle(btn.dataset.dash);
        });
      });

      panel.querySelectorAll('#prop-font-families .prop-chip').forEach(btn => {
        btn.addEventListener('click', () => {
          panel.querySelectorAll('#prop-font-families .prop-chip').forEach(b => b.classList.remove('active'));
          btn.classList.add('active');
          window.whiteboard.setFontFamily(btn.dataset.font);
        });
      });

      const opSlider = document.getElementById('prop-opacity-slider');
      const opVal = document.getElementById('prop-opacity-val');
      if (opSlider) {
        opSlider.addEventListener('input', () => {
          if (opVal) opVal.textContent = `${opSlider.value}%`;
          window.whiteboard.setOpacity(parseInt(opSlider.value, 10) / 100);
        });
      }

      const bindBtn = (id, fn) => {
        const el = document.getElementById(id);
        if (el) el.addEventListener('click', fn);
      };
      bindBtn('btn-layer-back', () => window.whiteboard.changeLayer('back'));
      bindBtn('btn-layer-backward', () => window.whiteboard.changeLayer('backward'));
      bindBtn('btn-layer-forward', () => window.whiteboard.changeLayer('forward'));
      bindBtn('btn-layer-front', () => window.whiteboard.changeLayer('front'));
      bindBtn('btn-prop-duplicate', () => window.whiteboard.duplicateSelected());
      bindBtn('btn-prop-to-card', () => window.whiteboard.convertSelectedToKanbanCard());
      bindBtn('btn-prop-save-lib', () => window.whiteboard.saveSelectionToLibrary());
      bindBtn('btn-prop-delete', () => {
        if (window.whiteboard && window.whiteboard.selectedIds.size > 0) {
          window.whiteboard.deleteSelected();
        } else if (this.selectedNodeId) {
          this.deleteSelectedNode();
        }
      });
    }

    // Center / Main Position Button
    const centerBtn = document.getElementById('btn-center-canvas');
    if (centerBtn) {
      centerBtn.addEventListener('click', () => this.centerOnMainCard());
    }

    // Drawing Undo, Redo & Clear
    const undoBtn = document.getElementById('btn-draw-undo');
    if (undoBtn) {
      undoBtn.addEventListener('click', () => {
        if (window.whiteboard.undo()) {
          this.showToast('↩ Rückgängig gemacht');
        }
      });
    }

    const redoBtn = document.getElementById('btn-draw-redo');
    if (redoBtn) {
      redoBtn.addEventListener('click', () => {
        if (window.whiteboard.redo()) {
          this.showToast('↪ Wiederhergestellt');
        }
      });
    }

    const clearBtn = document.getElementById('btn-draw-clear');
    if (clearBtn) {
      clearBtn.addEventListener('click', () => {
        const clearConfirm = window.i18n ? window.i18n.t('tool_clear') : 'Möchtest du wirklich alle Zeichnungen dieser Karte leeren?';
        if (confirm(clearConfirm)) {
          window.whiteboard.clear();
          this.showToast('Zeichnungen gelöscht');
        }
      });
    }

    // Zoom Controls (Bottom-Left Pill)
    document.getElementById('btn-zoom-in').addEventListener('click', () => {
      this.scale = Math.min(this.scale * 1.2, 3.0);
      this.updateTransform();
    });
    document.getElementById('btn-zoom-out').addEventListener('click', () => {
      this.scale = Math.max(this.scale / 1.2, 0.25);
      this.updateTransform();
    });
    document.getElementById('btn-zoom-reset').addEventListener('click', () => {
      const center = this.nodes.find(n => n.id === 'center-root' || n.isCenter);
      if (center) {
        this.centerViewOn(center.x, center.y);
      } else {
        this.scale = 1.0;
        this.updateTransform();
      }
    });

    // Mindmap PNG & SVG Export
    document.getElementById('btn-export-mindmap-img').addEventListener('click', () => {
      this.exportMindmapAsImage();
    });
    const svgBtn = document.getElementById('btn-export-mindmap-svg');
    if (svgBtn) {
      svgBtn.addEventListener('click', () => this.exportMindmapAsSVG());
    }

    // Minimap click-to-jump navigation
    const mm = document.getElementById('canvas-minimap');
    if (mm) {
      mm.addEventListener('click', (e) => {
        if (!this._minimapTransform) return;
        const rect = mm.getBoundingClientRect();
        const mx = e.clientX - rect.left;
        const my = e.clientY - rect.top;
        const { s, ox, oy } = this._minimapTransform;
        const worldX = (mx - ox) / s;
        const worldY = (my - oy) / s;
        this.centerViewOn(worldX, worldY);
      });
    }

    // Clipboard Image Paste (Ctrl+V) & File Drag-and-Drop directly onto Canvas
    window.addEventListener('paste', (e) => {
      if (!window.tabsManager || window.tabsManager.activeTabId === 'kanban-main') return;
      if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA' || e.target.isContentEditable) return;
      const items = e.clipboardData && e.clipboardData.items;
      if (!items) return;
      for (const item of items) {
        if (item.type && item.type.startsWith('image/')) {
          const file = item.getAsFile();
          if (!file) continue;
          e.preventDefault();
          const reader = new FileReader();
          reader.onload = (ev) => {
            this.createImageNode(ev.target.result);
            this.showToast('Image pasted to canvas');
          };
          reader.readAsDataURL(file);
          return;
        }
      }
    });

    if (this.viewport) {
      this.viewport.addEventListener('dragover', (e) => {
        if (e.dataTransfer && Array.from(e.dataTransfer.types || []).includes('Files')) {
          e.preventDefault();
        }
      });
      this.viewport.addEventListener('drop', (e) => {
        const files = e.dataTransfer && e.dataTransfer.files;
        if (!files || files.length === 0) return;
        const file = files[0];
        if (file.type && file.type.startsWith('image/')) {
          e.preventDefault();
          const reader = new FileReader();
          reader.onload = (ev) => {
            this.createImageNode(ev.target.result);
            this.showToast('Image dropped onto canvas');
          };
          reader.readAsDataURL(file);
        }
      });

      // Throttled Live Cursor broadcast over Live Share
      let lastCursorSent = 0;
      this.viewport.addEventListener('mousemove', (e) => {
        const now = Date.now();
        if (now - lastCursorSent < 75) return;
        if (!window.liveShare || !window.liveShare.connected || !this.currentCardId) return;
        lastCursorSent = now;
        const pt = this.screenToWorld(e.clientX, e.clientY);
        window.liveShare.broadcastCursor && window.liveShare.broadcastCursor(this.currentCardId, pt);
      });
    }

    // Back to Kanban button
    document.getElementById('btn-back-to-kanban').addEventListener('click', () => {
      window.tabsManager.switchToTab('kanban-main');
    });
  }

  renderLibraryDrawer() {
    const container = document.getElementById('canvas-library-items');
    if (!container || !window.whiteboard) return;
    container.innerHTML = '';

    const custom = window.whiteboard.getCustomLibrary();
    const builtIn = window.whiteboard.getBuiltInTemplates();

    const addSection = (title, items, isCustom) => {
      if (items.length === 0) return;
      const heading = document.createElement('div');
      heading.className = 'library-section-title';
      heading.textContent = title;
      container.appendChild(heading);

      const grid = document.createElement('div');
      grid.className = 'library-grid';
      items.forEach(tpl => {
        const card = document.createElement('div');
        card.className = 'library-item-card';
        card.innerHTML = `
          <span class="library-item-icon">${tpl.icon || '📦'}</span>
          <span class="library-item-name">${this.escape(tpl.name)}</span>
          ${isCustom ? `<button class="library-del-btn" title="Entfernen">&times;</button>` : ''}
        `;
        card.addEventListener('click', (e) => {
          if (e.target.closest('.library-del-btn')) {
            e.stopPropagation();
            window.whiteboard.deleteCustomLibraryItem(tpl.id);
            return;
          }
          window.whiteboard.insertTemplate(tpl);
          this.showToast(`📚 "${tpl.name}" eingefügt`);
        });
        grid.appendChild(card);
      });
      container.appendChild(grid);
    };

    if (custom.length > 0) {
      addSection('Eigene Vorlagen', custom, true);
    }
    addSection('Diagramm & UI Vorlagen', builtIn, false);
  }

  initModalEvents() {
    // Image Modal
    const imgModal = document.getElementById('modal-image-prompt');
    const closeImg = () => { imgModal.style.display = 'none'; };
    document.getElementById('btn-close-image-modal').onclick = closeImg;
    document.getElementById('btn-cancel-image-modal').onclick = closeImg;

    document.getElementById('btn-confirm-image-modal').onclick = () => {
      const url = document.getElementById('img-url-input').value.trim();
      if (url) {
        this.createImageNode(url);
        closeImg();
        document.getElementById('img-url-input').value = '';
      }
    };

    const localInput = document.getElementById('local-img-input');
    localInput.addEventListener('change', (e) => {
      const file = e.target.files[0];
      if (file) {
        const reader = new FileReader();
        reader.onload = (event) => {
          this.createImageNode(event.target.result);
          closeImg();
          localInput.value = '';
        };
        reader.readAsDataURL(file);
      }
    });

    // Link Modal
    const linkModal = document.getElementById('modal-link-prompt');
    const closeLink = () => { linkModal.style.display = 'none'; };
    document.getElementById('btn-close-link-modal').onclick = closeLink;
    document.getElementById('btn-cancel-link-modal').onclick = closeLink;

    document.getElementById('btn-confirm-link-modal').onclick = () => {
      const title = document.getElementById('link-title-input').value.trim() || 'Web Link';
      let url = document.getElementById('link-url-input').value.trim();
      if (url) {
        if (!url.startsWith('http://') && !url.startsWith('https://')) {
          url = 'https://' + url;
        }
        this.createLinkNode(title, url);
        closeLink();
        document.getElementById('link-title-input').value = '';
        document.getElementById('link-url-input').value = '';
      }
    };
  }

  setActiveTool(tool) {
    this.activeTool = tool;
    const toolbar = document.getElementById('mindmap-toolbar');
    if (toolbar) {
      toolbar.querySelectorAll('.tool-btn[data-tool]').forEach(btn => {
        btn.classList.toggle('active', btn.dataset.tool === tool);
      });
    }

    // Update canvas viewport classes for cursor feedback
    this.viewport.classList.remove('panning', 'drawing', 'erasing', 'laser-mode');

    const drawTools = ['draw-rect', 'draw-diamond', 'draw-ellipse', 'draw-arrow', 'draw-line', 'draw-pen', 'draw-highlighter', 'draw-text'];
    if (tool === 'pan') {
      this.viewport.classList.add('panning');
    } else if (drawTools.includes(tool)) {
      this.viewport.classList.add('drawing');
    } else if (tool === 'eraser') {
      this.viewport.classList.add('erasing');
    } else if (tool === 'laser') {
      this.viewport.classList.add('drawing', 'laser-mode');
    }

    // Update subtle contextual hint under toolbar (localized via i18n)
    const hintEl = document.getElementById('canvas-tool-hint');
    if (hintEl) {
      const hintKeyMap = {
        'select': 'hint_select',
        'pan': 'hint_pan',
        'draw-rect': 'hint_rect',
        'draw-diamond': 'hint_diamond',
        'draw-ellipse': 'hint_ellipse',
        'draw-arrow': 'hint_arrow',
        'draw-line': 'hint_line',
        'draw-pen': 'hint_pen',
        'draw-highlighter': 'hint_highlighter',
        'draw-text': 'hint_text',
        'eraser': 'hint_eraser',
        'laser': 'hint_laser',
        'add-bubble': 'hint_bubble'
      };
      const k = hintKeyMap[tool] || 'hint_select';
      hintEl.setAttribute('data-i18n', k);
      hintEl.textContent = window.i18n ? window.i18n.t(k) : 'Click & drag to select · Double-click to edit · Press Delete to remove';
    }

    // Pass tool to Whiteboard engine
    window.whiteboard.setTool(tool);

    // Direct actions on button trigger
    const center = this.screenToWorld(window.innerWidth / 2, window.innerHeight / 2);
    if (tool === 'add-bubble') {
      if (!window.whiteboard || !window.whiteboard.toolLocked) {
        this.addBubbleAt(center.x, center.y);
        this.setActiveTool('select');
      }
      // If tool is locked, stay in add-bubble mode so user can click anywhere to place bubbles!
    } else if (tool === 'add-text') {
      this.addTextNodeAt(center.x, center.y);
      this.setActiveTool('select');
    } else if (tool === 'add-image') {
      document.getElementById('modal-image-prompt').style.display = 'flex';
      this.setActiveTool('select');
    } else if (tool === 'add-link') {
      document.getElementById('modal-link-prompt').style.display = 'flex';
      this.setActiveTool('select');
    }
  }

  // --------------------------------------------------------------------------
  // Rich Text & Dirty-Node Synchronization Helpers
  // --------------------------------------------------------------------------
  getRichTextHelper() {
    return window.SunveilRichText || {
      sanitizeRichHtml: (html) => this.escape(html || ''),
      plainTextToHtml: (txt) => this.escape(txt || '').replace(/\r\n|\r|\n/g, '<br>'),
      htmlToPlainText: (html) => String(html || '').replace(/<[^>]+>/g, ''),
      insertHtmlAtSelection: () => false
    };
  }

  getNodeContentHtml(node) {
    const rt = this.getRichTextHelper();
    if (node && typeof node.contentHtml === 'string' && node.contentHtml.trim() !== '') {
      return rt.sanitizeRichHtml(node.contentHtml);
    }
    return rt.plainTextToHtml((node && node.content) || '');
  }

  hasDirtyNodes() {
    return this.dirtyNodeIds && this.dirtyNodeIds.size > 0;
  }

  syncSingleNodeFromDom(node, el) {
    if (!node || !el) return false;
    const rt = this.getRichTextHelper();
    let changed = false;

    const titleEl = el.querySelector('.node-title-editable');
    if (titleEl) {
      const nextTitle = titleEl.textContent.trim();
      if (nextTitle !== (node.title || '')) {
        node.title = nextTitle;
        changed = true;
      }
    }

    const contentEl = el.querySelector('.node-content-editable');
    if (contentEl) {
      const cleanHtml = rt.sanitizeRichHtml(contentEl.innerHTML);
      const plainText = cleanHtml ? rt.htmlToPlainText(cleanHtml) : '';
      if (cleanHtml !== (node.contentHtml || '') || plainText !== (node.content || '')) {
        node.contentHtml = cleanHtml;
        node.content = plainText;
        changed = true;
      }
    }

    const codeEl = el.querySelector('.node-code-editable');
    if (codeEl) {
      const nextCode = codeEl.textContent;
      if (nextCode !== (node.content || '')) {
        node.content = nextCode;
        changed = true;
      }
    }

    if (changed) {
      node.updatedAt = Date.now();
    }
    this.dirtyNodeIds.delete(node.id);
    return changed;
  }

  flushDirtyNodes() {
    if (!this.dirtyNodeIds || this.dirtyNodeIds.size === 0) return false;
    let anyChanged = false;
    const ids = Array.from(this.dirtyNodeIds);
    this.dirtyNodeIds.clear();
    for (const nodeId of ids) {
      const node = this.nodes.find(n => n.id === nodeId);
      const el = document.getElementById(`node-elem-${nodeId}`);
      if (node && el && this.syncSingleNodeFromDom(node, el)) {
        anyChanged = true;
      }
    }
    if (anyChanged && this.currentCardId && window.store) {
      const card = window.store.getCard(this.currentCardId);
      if (card && card.mindmap) {
        card.mindmap.nodes = this.nodes;
        card.mindmap.connections = this.connections;
        card.updatedAt = Date.now();
      }
    }
    return anyChanged;
  }

  appendNodeElement(node) {
    if (!this.nodesContainer || !node) return null;
    const existing = document.getElementById(`node-elem-${node.id}`);
    if (existing) existing.remove();
    const nodeEl = this.createNodeElement(node);
    this.nodesContainer.appendChild(nodeEl);
    this.updateNodeElementPosition(node);
    return nodeEl;
  }

  // --------------------------------------------------------------------------
  // Node Creation Helpers
  // --------------------------------------------------------------------------
  addBubbleAt(x, y) {
    this.flushDirtyNodes();
    const defaultTitle = window.i18n ? window.i18n.t('default_new_bubble') : 'New Thought';
    const newNode = {
      id: 'node-' + Date.now(),
      type: 'bubble',
      title: defaultTitle,
      content: '',
      contentHtml: '',
      x: x,
      y: y,
      color: '#38bdf8',
      updatedAt: Date.now()
    };
    this.nodes.push(newNode);

    // Automatically connect to center root node
    const center = this.nodes.find(n => n.id === 'center-root' || n.isCenter);
    if (center) {
      this.connections.push({
        id: 'conn-' + Date.now(),
        fromId: center.id,
        toId: newNode.id,
        color: newNode.color
      });
    }

    this.appendNodeElement(newNode);
    this.renderConnections();
    this.saveMindmap();
    this.showToast(window.i18n ? window.i18n.t('toast_changes_saved') : 'Node added');
  }

  addTextNodeAt(x, y) {
    this.flushDirtyNodes();
    const defaultText = window.i18n ? window.i18n.t('default_new_text') : 'Note';
    const newNode = {
      id: 'node-' + Date.now(),
      type: 'text',
      title: defaultText,
      content: '',
      contentHtml: '',
      x: x,
      y: y,
      color: '#ffffff',
      updatedAt: Date.now()
    };
    this.nodes.push(newNode);
    this.appendNodeElement(newNode);
    this.saveMindmap();
  }

  async uploadImageAsset(dataUrl) {
    if (typeof dataUrl !== 'string' || !dataUrl.startsWith('data:image/')) return dataUrl;
    try {
      const res = await fetch('/api/assets', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ dataUrl })
      });
      if (res.ok) {
        const json = await res.json();
        if (json && typeof json.url === 'string' && json.url.startsWith('/api/assets/')) {
          return json.url;
        }
      }
    } catch (e) {
      // Offline fallback: keep inline data URL locally until next online sync externalizes it
    }
    return dataUrl;
  }

  async createImageNode(imgSrc) {
    this.flushDirtyNodes();
    const resolvedSrc = await this.uploadImageAsset(imgSrc);
    const center = this.screenToWorld(window.innerWidth / 2, window.innerHeight / 2);
    const newNode = {
      id: 'node-img-' + Date.now(),
      type: 'image',
      title: 'Image Note',
      imgSrc: resolvedSrc,
      x: center.x - 140,
      y: center.y - 120,
      color: '#f43f5e',
      updatedAt: Date.now()
    };
    this.nodes.push(newNode);

    // Auto connect to center root
    const root = this.nodes.find(n => n.id === 'center-root' || n.isCenter);
    if (root) {
      this.connections.push({
        id: 'conn-' + Date.now(),
        fromId: root.id,
        toId: newNode.id,
        color: '#f43f5e'
      });
    }

    this.appendNodeElement(newNode);
    this.renderConnections();
    this.saveMindmap();
    this.showToast(window.i18n ? window.i18n.t('toast_changes_saved') : 'Image inserted');
  }

  createLinkNode(title, url) {
    this.flushDirtyNodes();
    const center = this.screenToWorld(window.innerWidth / 2, window.innerHeight / 2);
    const newNode = {
      id: 'node-link-' + Date.now(),
      type: 'link',
      title: title,
      url: url,
      content: '',
      x: center.x - 120,
      y: center.y - 40,
      color: '#f59e0b',
      updatedAt: Date.now()
    };
    this.nodes.push(newNode);

    const root = this.nodes.find(n => n.id === 'center-root' || n.isCenter);
    if (root) {
      this.connections.push({
        id: 'conn-' + Date.now(),
        fromId: root.id,
        toId: newNode.id,
        color: '#f59e0b'
      });
    }

    this.appendNodeElement(newNode);
    this.renderConnections();
    this.saveMindmap();
    this.showToast(window.i18n ? window.i18n.t('toast_changes_saved') : 'Link added');
  }

  addCodeNodeAt(x, y) {
    this.flushDirtyNodes();
    const newNode = {
      id: 'node-code-' + Date.now(),
      type: 'code',
      title: 'Code Snippet',
      language: 'js',
      content: '// Write code here...\nfunction init() {\n  return true;\n}',
      x: x,
      y: y,
      color: '#5e6ad2',
      updatedAt: Date.now()
    };
    this.nodes.push(newNode);
    this.appendNodeElement(newNode);
    this.renderConnections();
    this.saveMindmap();
    this.showToast('Code block added');
  }

  addTableNodeAt(x, y) {
    this.flushDirtyNodes();
    const newNode = {
      id: 'node-table-' + Date.now(),
      type: 'table',
      title: 'Data Table',
      rows: [
        ['Item', 'Status', 'Owner'],
        ['Task A', 'In Progress', 'Team'],
        ['Task B', 'Planned', '—']
      ],
      x: x,
      y: y,
      color: '#22c55e',
      updatedAt: Date.now()
    };
    this.nodes.push(newNode);
    this.appendNodeElement(newNode);
    this.renderConnections();
    this.saveMindmap();
    this.showToast('Table added');
  }

  deleteNode(nodeId) {
    const node = this.nodes.find(n => n.id === nodeId);
    if (node && (node.isCenter || node.id === 'center-root')) {
      alert(window.i18n ? window.i18n.t('cannot_delete_root') : 'Cannot delete the main root node of this card.');
      return;
    }

    this.flushDirtyNodes();
    this.dirtyNodeIds.delete(nodeId);
    this.nodes = this.nodes.filter(n => n.id !== nodeId);
    this.connections = this.connections.filter(c => c.fromId !== nodeId && c.toId !== nodeId);

    const el = document.getElementById(`node-elem-${nodeId}`);
    if (el) el.remove();
    this.renderConnections();
    this.saveMindmap();
    this.showToast(window.i18n ? window.i18n.t('toast_node_removed') : 'Node removed');
  }

  // --------------------------------------------------------------------------
  // Rendering & DOM Management
  // --------------------------------------------------------------------------
  renderNodes() {
    if (!this.nodesContainer) return;
    this.flushDirtyNodes();
    this.nodesContainer.innerHTML = '';
    for (const node of this.nodes) {
      const nodeEl = this.createNodeElement(node);
      this.nodesContainer.appendChild(nodeEl);
      this.updateNodeElementPosition(node);
    }
  }

  createNodeElement(node) {
    const el = document.createElement('div');
    el.className = `mind-node ${node.isCenter ? 'center-root-node' : ''} ${node.type}-node`;
    el.id = `node-elem-${node.id}`;
    el.dataset.nodeId = node.id;

    if (node.color && !node.isCenter) {
      el.style.borderLeft = `4px solid ${node.color}`;
    }

    // Inner Content based on node type
    let bodyHtml = '';
    const tDel = window.i18n ? window.i18n.t('node_delete') : 'Löschen';
    const tTheme = window.i18n ? window.i18n.t('theme_badge') : 'THEMA';
    const tHandle = window.i18n ? window.i18n.t('node_connector_handle') : 'Ziehen, um Verbindungspfeil zu erstellen';

    if (node.type === 'image') {
      bodyHtml = `
        <div class="node-header">
          <span class="node-title-editable" contenteditable="true" spellcheck="false">${this.escape(node.title)}</span>
          <div class="node-actions">
            <button class="node-btn-sm btn-del" title="${tDel}">&times;</button>
          </div>
        </div>
        <div class="node-img-wrapper">
          <img src="${node.imgSrc}" alt="${this.escape(node.title)}" loading="lazy" decoding="async">
        </div>
      `;
    } else if (node.type === 'link') {
      bodyHtml = `
        <div class="node-header">
          <span class="node-title-editable" contenteditable="true" spellcheck="false">${this.escape(node.title)}</span>
          <div class="node-actions">
            <button class="node-btn-sm btn-del" title="${tDel}">&times;</button>
          </div>
        </div>
        <a href="${node.url}" target="_blank" rel="noopener noreferrer" class="link-preview-box">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/>
            <path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/>
          </svg>
          <span class="link-url-text">${this.escape(node.url)}</span>
        </a>
      `;
    } else if (node.type === 'code') {
      bodyHtml = `
        <div class="node-header">
          <span class="node-badge-code">CODE</span>
          <span class="node-title-editable" contenteditable="true" spellcheck="false">${this.escape(node.title || 'Code Snippet')}</span>
          <div class="node-actions">
            <button class="node-btn-sm btn-copy-code" title="Copy code">Copy</button>
            <button class="node-btn-sm btn-del" title="${tDel}">&times;</button>
          </div>
        </div>
        <pre class="node-code-editable" contenteditable="true" spellcheck="false">${this.escape(node.content || '')}</pre>
      `;
    } else if (node.type === 'table') {
      const rows = Array.isArray(node.rows) && node.rows.length ? node.rows : [['Col 1', 'Col 2'], ['', '']];
      node.rows = rows;
      const rowsHtml = rows.map((row, rIdx) => `
        <tr>
          ${row.map((cell, cIdx) => {
            const tag = rIdx === 0 ? 'th' : 'td';
            return `<${tag} contenteditable="true" spellcheck="false" data-r="${rIdx}" data-c="${cIdx}">${this.escape(cell)}</${tag}>`;
          }).join('')}
        </tr>
      `).join('');
      bodyHtml = `
        <div class="node-header">
          <span class="node-badge-table">TABLE</span>
          <span class="node-title-editable" contenteditable="true" spellcheck="false">${this.escape(node.title || 'Table')}</span>
          <div class="node-actions">
            <button class="node-btn-sm btn-add-row" title="Add Row">+R</button>
            <button class="node-btn-sm btn-add-col" title="Add Column">+C</button>
            <button class="node-btn-sm btn-del" title="${tDel}">&times;</button>
          </div>
        </div>
        <div class="node-table-wrap">
          <table class="node-table">${rowsHtml}</table>
        </div>
      `;
    } else {
      // Standard Bubble / Note (preserves sanitized rich formatting)
      bodyHtml = `
        <div class="node-header">
          ${node.isCenter ? `<span class="center-badge">${tTheme}</span>` : ''}
          <span class="node-title-editable" contenteditable="true" spellcheck="false">${this.escape(node.title)}</span>
          ${!node.isCenter ? `
            <div class="node-actions">
              <button class="node-btn-sm btn-del" title="${tDel}">&times;</button>
            </div>
          ` : ''}
        </div>
        <div class="node-content-editable" contenteditable="true" spellcheck="false">${this.getNodeContentHtml(node)}</div>
      `;
    }

    el.innerHTML = bodyHtml;

    // Connector handles for linking bubbles
    const handleRight = document.createElement('div');
    handleRight.className = 'node-connector-handle right';
    handleRight.title = tHandle;
    el.appendChild(handleRight);

    // Event Listeners for dragging node
    el.addEventListener('mousedown', (e) => {
      if (e.target.closest('.node-connector-handle')) {
        this.startConnecting(node.id, e);
        return;
      }
      if (e.target.isContentEditable || e.target.closest('[contenteditable="true"]') || e.target.closest('.btn-del') || e.target.closest('.node-btn-sm') || e.target.closest('a')) {
        return; // Don't drag when interacting with text, rich elements, or buttons
      }
      if (e.button === 0) {
        this.selectNode(node.id);
        this.draggedNode = node;
        const pt = this.screenToWorld(e.clientX, e.clientY);
        this.dragOffset = {
          x: pt.x - node.x,
          y: pt.y - node.y
        };
        e.stopPropagation();
      }
    });

    // Content Editable changes (zero layout reflow & zero serialization mid-keystroke)
    const titleEl = el.querySelector('.node-title-editable');
    if (titleEl) {
      titleEl.addEventListener('input', () => {
        this.dirtyNodeIds.add(node.id);
        if (node.isCenter) {
          const nextTitle = titleEl.textContent.trim();
          node.title = nextTitle;
          this.titleInput.value = nextTitle;
          window.store.updateCardTitle(this.currentCardId, nextTitle);
          window.tabsManager.updateTabTitle(this.currentCardId, nextTitle);
        }
        this.saveMindmap({ typing: true });
      });
      titleEl.addEventListener('blur', () => {
        if (this.dirtyNodeIds.has(node.id)) {
          this.syncSingleNodeFromDom(node, el);
          this.saveMindmap();
        }
      });
    }

    const contentEl = el.querySelector('.node-content-editable');
    if (contentEl) {
      contentEl.addEventListener('input', () => {
        this.dirtyNodeIds.add(node.id);
        this.saveMindmap({ typing: true });
      });

      // Preserve sanitized rich HTML on paste (bullets, outlines, bold, italic, colors, headings, links)
      contentEl.addEventListener('paste', (e) => {
        const cd = e.clipboardData;
        if (!cd) return;
        const rawHtml = cd.getData('text/html');
        if (rawHtml && /<[a-z][\s\S]*>/i.test(rawHtml)) {
          const rt = this.getRichTextHelper();
          const cleanHtml = rt.sanitizeRichHtml(rawHtml);
          if (cleanHtml) {
            e.preventDefault();
            rt.insertHtmlAtSelection(contentEl, cleanHtml);
            this.dirtyNodeIds.add(node.id);
            this.syncSingleNodeFromDom(node, el);
            this.saveMindmap({ typing: true });
            requestAnimationFrame(() => this.renderConnections());
            return;
          }
        }
        // Plain-text paste: allow native insertion, then sync on next frame
        this.dirtyNodeIds.add(node.id);
        requestAnimationFrame(() => {
          this.syncSingleNodeFromDom(node, el);
          this.saveMindmap({ typing: true });
          this.renderConnections();
        });
      });

      // Indent / outdent inside lists or insert spaces with Tab instead of leaving the node
      contentEl.addEventListener('keydown', (e) => {
        if (e.key === 'Tab') {
          e.preventDefault();
          const sel = window.getSelection();
          const anchor = sel && sel.anchorNode;
          const anchorEl = anchor && (anchor.nodeType === 1 ? anchor : anchor.parentElement);
          const inList = anchorEl && anchorEl.closest('li');
          if (inList) {
            document.execCommand(e.shiftKey ? 'outdent' : 'indent');
          } else if (!e.shiftKey) {
            document.execCommand('insertText', false, '  ');
          }
          this.dirtyNodeIds.add(node.id);
          this.saveMindmap({ typing: true });
        }
      });

      // Allow Ctrl+Click / Cmd+Click to open pasted links while keeping normal click editable
      contentEl.addEventListener('click', (e) => {
        const link = e.target.closest && e.target.closest('a[href]');
        if (link && (e.ctrlKey || e.metaKey)) {
          e.preventDefault();
          window.open(link.href, '_blank', 'noopener,noreferrer');
        }
      });

      contentEl.addEventListener('blur', () => {
        if (this.dirtyNodeIds.has(node.id)) {
          this.syncSingleNodeFromDom(node, el);
          this.saveMindmap();
          requestAnimationFrame(() => this.renderConnections());
        }
      });
    }

    const codeEl = el.querySelector('.node-code-editable');
    if (codeEl) {
      codeEl.addEventListener('input', () => {
        this.dirtyNodeIds.add(node.id);
        this.saveMindmap({ typing: true });
      });
      codeEl.addEventListener('blur', () => {
        if (this.dirtyNodeIds.has(node.id)) {
          this.syncSingleNodeFromDom(node, el);
          this.saveMindmap();
        }
      });
      codeEl.addEventListener('keydown', (e) => {
        if (e.key === 'Tab') {
          e.preventDefault();
          document.execCommand('insertText', false, '  ');
        }
      });
      const copyBtn = el.querySelector('.btn-copy-code');
      if (copyBtn) {
        copyBtn.onclick = (e) => {
          e.stopPropagation();
          this.syncSingleNodeFromDom(node, el);
          if (window.copyTextToClipboard) {
            window.copyTextToClipboard(node.content || '');
          } else if (navigator.clipboard) {
            navigator.clipboard.writeText(node.content || '');
          }
          this.showToast('Code copied');
        };
      }
    }

    if (node.type === 'table') {
      el.querySelectorAll('th[data-r], td[data-r]').forEach(cell => {
        cell.addEventListener('input', () => {
          const r = parseInt(cell.dataset.r, 10);
          const c = parseInt(cell.dataset.c, 10);
          if (node.rows[r]) {
            node.rows[r][c] = cell.textContent;
            node.updatedAt = Date.now();
            this.saveMindmap({ typing: true });
          }
        });
      });
      const btnRow = el.querySelector('.btn-add-row');
      if (btnRow) {
        btnRow.onclick = (e) => {
          e.stopPropagation();
          const cols = node.rows[0] ? node.rows[0].length : 2;
          node.rows.push(new Array(cols).fill(''));
          node.updatedAt = Date.now();
          this.renderNodes();
          this.renderConnections();
          this.saveMindmap();
        };
      }
      const btnCol = el.querySelector('.btn-add-col');
      if (btnCol) {
        btnCol.onclick = (e) => {
          e.stopPropagation();
          node.rows.forEach((row, idx) => row.push(idx === 0 ? `Col ${row.length + 1}` : ''));
          node.updatedAt = Date.now();
          this.renderNodes();
          this.renderConnections();
          this.saveMindmap();
        };
      }
    }

    // Delete button
    const delBtn = el.querySelector('.btn-del');
    if (delBtn) {
      delBtn.onclick = (e) => {
        e.stopPropagation();
        this.deleteNode(node.id);
      };
    }

    return el;
  }

  updateNodeElementPosition(node) {
    const el = document.getElementById(`node-elem-${node.id}`);
    if (el) {
      el.style.left = `${node.x}px`;
      el.style.top = `${node.y}px`;
    }
  }

  getNodeBorderIntersection(rect, targetCenter) {
    const cx = rect.x + rect.w / 2;
    const cy = rect.y + rect.h / 2;
    const dx = targetCenter.x - cx;
    const dy = targetCenter.y - cy;

    if (Math.abs(dx) < 0.0001 && Math.abs(dy) < 0.0001) {
      return { x: cx, y: cy, side: 'center' };
    }

    const hw = rect.w / 2;
    const hh = rect.h / 2;

    // Check which edge the ray from (cx, cy) to targetCenter intersects
    if (Math.abs(dy * hw) <= Math.abs(dx * hh)) {
      // Intersects Left or Right vertical edge
      if (dx > 0) {
        return {
          x: cx + hw,
          y: cy + dy * (hw / Math.abs(dx)),
          side: 'right'
        };
      } else {
        return {
          x: cx - hw,
          y: cy + dy * (hw / Math.abs(dx)),
          side: 'left'
        };
      }
    } else {
      // Intersects Top or Bottom horizontal edge
      if (dy > 0) {
        return {
          x: cx + dx * (hh / Math.abs(dy)),
          y: cy + hh,
          side: 'bottom'
        };
      } else {
        return {
          x: cx + dx * (hh / Math.abs(dy)),
          y: cy - hh,
          side: 'top'
        };
      }
    }
  }

  // --------------------------------------------------------------------------
  // SVG Connection Lines
  // --------------------------------------------------------------------------
  renderConnections() {
    if (!this.svgContainer) return;
    this.svgContainer.innerHTML = '';

    for (const conn of this.connections) {
      const fromNode = this.nodes.find(n => n.id === conn.fromId);
      const toNode = this.nodes.find(n => n.id === conn.toId);
      if (!fromNode || !toNode) continue;

      const fromEl = document.getElementById(`node-elem-${fromNode.id}`);
      const toEl = document.getElementById(`node-elem-${toNode.id}`);
      if (!fromEl || !toEl) continue;

      const fromW = fromEl.offsetWidth || 180;
      const fromH = fromEl.offsetHeight || 60;
      const toW = toEl.offsetWidth || 180;
      const toH = toEl.offsetHeight || 60;

      const fromRect = { x: fromNode.x, y: fromNode.y, w: fromW, h: fromH };
      const toRect = { x: toNode.x, y: toNode.y, w: toW, h: toH };

      const fromCenter = { x: fromRect.x + fromW / 2, y: fromRect.y + fromH / 2 };
      const toCenter = { x: toRect.x + toW / 2, y: toRect.y + toH / 2 };

      // Calculate intersection points precisely on the outer boundary of each box
      const p1 = this.getNodeBorderIntersection(fromRect, toCenter);
      const p2 = this.getNodeBorderIntersection(toRect, fromCenter);

      // Smooth curvature depending on which side the line leaves and enters
      const dist = Math.hypot(p2.x - p1.x, p2.y - p1.y);
      const curvature = Math.min(Math.max(dist * 0.45, 35), 180);

      let cp1x = p1.x;
      let cp1y = p1.y;
      let cp2x = p2.x;
      let cp2y = p2.y;

      if (p1.side === 'right') cp1x += curvature;
      else if (p1.side === 'left') cp1x -= curvature;
      else if (p1.side === 'bottom') cp1y += curvature;
      else if (p1.side === 'top') cp1y -= curvature;

      if (p2.side === 'right') cp2x += curvature;
      else if (p2.side === 'left') cp2x -= curvature;
      else if (p2.side === 'bottom') cp2y += curvature;
      else if (p2.side === 'top') cp2y -= curvature;

      const pathData = `M ${p1.x} ${p1.y} C ${cp1x} ${cp1y}, ${cp2x} ${cp2y}, ${p2.x} ${p2.y}`;

      const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      path.setAttribute('d', pathData);
      path.setAttribute('fill', 'none');
      path.setAttribute('stroke', conn.color || 'rgba(99, 102, 241, 0.45)');
      path.setAttribute('stroke-width', '2.5');
      path.setAttribute('stroke-linecap', 'round');
      path.style.transition = 'stroke 0.2s';

      this.svgContainer.appendChild(path);
    }
  }

  startConnecting(fromNodeId, e) {
    this.isConnecting = true;
    this.connectingFromNodeId = fromNodeId;
    e.stopPropagation();

    const onMove = (moveEvt) => {
      // Can show a temporary preview connector if desired
    };

    const onUp = (upEvt) => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      this.isConnecting = false;

      const targetNodeEl = upEvt.target.closest('.mind-node');
      if (targetNodeEl) {
        const toNodeId = targetNodeEl.dataset.nodeId;
        if (toNodeId && toNodeId !== this.connectingFromNodeId) {
          // Check if already connected
          const exists = this.connections.some(c => 
            (c.fromId === this.connectingFromNodeId && c.toId === toNodeId) ||
            (c.fromId === toNodeId && c.toId === this.connectingFromNodeId)
          );
          if (!exists) {
            this.connections.push({
              id: 'conn-' + Date.now(),
              fromId: this.connectingFromNodeId,
              toId: toNodeId,
              color: '#6366f1'
            });
            this.renderConnections();
            this.saveMindmap();
            this.showToast(window.i18n ? window.i18n.t('toast_connection_created') : 'Verbindung erstellt');
          }
        }
      }
    };

    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  }

  // --------------------------------------------------------------------------
  // Export & Utilities
  // --------------------------------------------------------------------------
  saveMindmap(options = {}) {
    if (!this.currentCardId) return;
    const card = window.store.getCard(this.currentCardId);
    if (card) {
      card.mindmap.nodes = this.nodes;
      card.mindmap.connections = this.connections;
      card.updatedAt = Date.now();
      window.store.save(options && options.typing ? 1000 : 350);
    }
  }

  exportMindmapAsImage() {
    const link = document.createElement('a');
    link.download = `Mindmap_${this.titleInput.value || 'Card'}.png`;
    link.href = (window.whiteboard && window.whiteboard.exportCroppedDataURL)
      ? window.whiteboard.exportCroppedDataURL(this.nodes, this.connections)
      : window.whiteboard.canvas.toDataURL('image/png');
    link.click();
    this.showToast(window.i18n ? window.i18n.t('toast_export_downloaded') : 'Export downloaded');
  }

  exportMindmapAsSVG() {
    const isLight = window.whiteboard && window.whiteboard.canvasTheme === 'light';
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const n of this.nodes) {
      minX = Math.min(minX, n.x); minY = Math.min(minY, n.y);
      maxX = Math.max(maxX, n.x + 220); maxY = Math.max(maxY, n.y + 90);
    }
    if (window.whiteboard) {
      for (const s of window.whiteboard.strokes) {
        const b = window.whiteboard.getBoundingBox(s);
        if (b) {
          minX = Math.min(minX, b.x); minY = Math.min(minY, b.y);
          maxX = Math.max(maxX, b.x + b.w); maxY = Math.max(maxY, b.y + b.h);
        }
      }
    }
    if (!isFinite(minX)) { minX = 4600; minY = 4600; maxX = 5200; maxY = 5000; }
    const pad = 60;
    const vx = minX - pad, vy = minY - pad, vw = (maxX - minX) + pad * 2, vh = (maxY - minY) + pad * 2;
    let svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${vx} ${vy} ${vw} ${vh}" width="${Math.min(2400, vw)}" height="${Math.min(1800, vh)}">`;
    svg += `<rect x="${vx}" y="${vy}" width="${vw}" height="${vh}" fill="${isLight ? '#ffffff' : '#0c0c0e'}"/>`;
    for (const n of this.nodes) {
      svg += `<rect x="${n.x}" y="${n.y}" width="210" height="72" rx="9" fill="${isLight ? '#ffffff' : '#16161a'}" stroke="${n.color || '#3f3f4a'}" stroke-width="2"/>`;
      svg += `<text x="${n.x + 14}" y="${n.y + 30}" fill="${isLight ? '#0f172a' : '#ededef'}" font-family="Inter,sans-serif" font-size="14" font-weight="600">${this.escape(n.title)}</text>`;
    }
    if (window.whiteboard) {
      for (const s of window.whiteboard.strokes) {
        const col = s.color || '#ededef';
        const sw = s.size || 3;
        if (s.tool === 'rect') {
          svg += `<rect x="${s.x}" y="${s.y}" width="${s.w}" height="${s.h}" rx="10" fill="${s.bgColor || 'none'}" stroke="${col}" stroke-width="${sw}"/>`;
        } else if (s.tool === 'ellipse') {
          svg += `<ellipse cx="${s.x + s.w / 2}" cy="${s.y + s.h / 2}" rx="${Math.abs(s.w / 2)}" ry="${Math.abs(s.h / 2)}" fill="${s.bgColor || 'none'}" stroke="${col}" stroke-width="${sw}"/>`;
        } else if (s.tool === 'line' || s.tool === 'arrow') {
          svg += `<line x1="${s.startX}" y1="${s.startY}" x2="${s.endX}" y2="${s.endY}" stroke="${col}" stroke-width="${sw}"/>`;
        } else if (s.points && s.points.length > 1) {
          const pts = s.points.map(p => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');
          svg += `<polyline points="${pts}" fill="none" stroke="${col}" stroke-width="${sw}" stroke-linecap="round"/>`;
        }
      }
    }
    svg += '</svg>';
    const blob = new Blob([svg], { type: 'image/svg+xml' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `Mindmap_${this.titleInput.value || 'Card'}.svg`;
    a.click();
    URL.revokeObjectURL(url);
    this.showToast('Vector SVG exported');
  }

  showToast(msg) {
    const toast = document.getElementById('toast-notification');
    const msgEl = document.getElementById('toast-message');
    if (toast && msgEl) {
      msgEl.textContent = msg;
      toast.classList.add('visible');
      clearTimeout(this.toastTimeout);
      this.toastTimeout = setTimeout(() => {
        toast.classList.remove('visible');
      }, 2400);
    }
  }

  escape(str) {
    return (str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
  }
}

window.mindmapApp = new MindmapEngine();
