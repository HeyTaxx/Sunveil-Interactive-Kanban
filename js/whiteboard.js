/**
 * Sunveil Whiteboard Engine v2 — Excalidraw-Inspired Vector & Freehand Canvas
 * Supports: Rectangles, Diamonds, Ellipses, Smart Curved Arrows, Lines, Freehand Pen,
 * Highlighter, Text, Hand-Drawn (Sketch) vs Clean style, Dash styles, Opacity, Fonts,
 * Multi-Selection, Resize/Curve Handles, Layer Ordering, Undo/Redo, Laser Pointer,
 * Library Templates & Convert-to-Kanban-Card.
 */

class WhiteboardEngine {
  constructor() {
    this.canvas = document.getElementById('whiteboard-canvas');
    this.ctx = this.canvas.getContext('2d', { alpha: true, desynchronized: true });
    this.viewport = document.getElementById('mindmap-viewport');
    this.inlineEditor = document.getElementById('canvas-inline-editor');
    this.contextMenu = document.getElementById('canvas-context-menu');

    // HiDPI Viewport-sized canvas (uses ~8 MB instead of 400 MB for 10000x10000!)
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.cssWidth = 1280;
    this.cssHeight = 800;
    this.renderPending = false;

    // Active tool & styling defaults
    this.currentTool = 'select'; // select | pan | draw-rect | draw-diamond | draw-ellipse | draw-arrow | draw-line | draw-pen | draw-highlighter | draw-text | eraser | laser
    this.toolLocked = false;
    this.sketchMode = localStorage.getItem('sunveil_sketch_mode') !== 'false'; // Default ON (hand-drawn feel)
    this.canvasTheme = localStorage.getItem('sunveil_canvas_theme') || 'dark'; // 'dark' | 'light'

    this.strokeColor = this.canvasTheme === 'light' ? '#1e293b' : '#e2e8f0';
    this.bgColor = 'transparent';
    this.strokeSize = 4;
    this.strokeStyle = 'solid'; // 'solid' | 'dashed' | 'dotted'
    this.opacity = 1.0;
    this.fontFamily = 'hand'; // 'hand' | 'sans' | 'mono'

    // Drawing & interaction state
    this.isDrawing = false;
    this.currentStroke = null;
    this.strokes = []; // Array of vector/freehand elements
    this.selectedIds = new Set();

    // Drag / Resize / Marquee / Curve-Handle state
    this.interactionMode = null; // 'move' | 'resize' | 'curve' | 'marquee' | null
    this.resizeHandle = null; // 'nw' | 'ne' | 'sw' | 'se'
    this.dragStartWorld = { x: 0, y: 0 };
    this.initialSnapshots = new Map(); // id -> deep copy before drag/resize
    this.marqueeRect = null;
    this.editingStrokeId = null;

    // Laser pointer state (fading trails)
    this.laserTrails = []; // [{ points: [{x, y, t}], color }]
    this.activeLaserTrail = null;
    this.laserAnimFrame = null;

    // History stacks (Undo / Redo)
    this.undoStack = [];
    this.redoStack = [];
    this.maxHistory = 50;

    this.cardId = null;

    this.initEvents();
    this.initContextMenu();

    // Size canvas AFTER all state arrays (this.strokes, this.selectedIds, etc.) are initialized
    this.resizeCanvas();
    if (typeof ResizeObserver !== 'undefined' && this.viewport) {
      new ResizeObserver(() => this.resizeCanvas()).observe(this.viewport);
    }
    window.addEventListener('resize', () => this.resizeCanvas());
  }

  // --------------------------------------------------------------------------
  // Card & Tool Configuration
  // --------------------------------------------------------------------------
  setCard(cardId, initialDrawings = []) {
    this.closeInlineEditor(true);
    this.cardId = cardId;
    this.strokes = Array.isArray(initialDrawings)
      ? initialDrawings.map(s => this.normalizeStroke(s))
      : [];
    this.selectedIds.clear();
    this.undoStack = [];
    this.redoStack = [];
    this.render();
    this.syncPropertiesPanel();
  }

  normalizeStroke(s) {
    if (!s || typeof s !== 'object') return s;
    if (!s.id) s.id = 'el-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 7);
    if (s.seed === undefined) s.seed = Math.floor(Math.random() * 100000);
    if (s.opacity === undefined) s.opacity = 1;
    if (!s.strokeStyle) s.strokeStyle = 'solid';
    if (s.sketch === undefined) s.sketch = false; // Preserve legacy strokes cleanly
    return s;
  }

  setTool(tool) {
    this.closeInlineEditor(true);
    this.currentTool = tool;
    if (tool !== 'select') {
      this.selectedIds.clear();
      this.render();
    }
    this.syncPropertiesPanel();
  }

  setToolLocked(locked) {
    this.toolLocked = !!locked;
  }

  setSketchMode(enabled) {
    this.sketchMode = !!enabled;
    localStorage.setItem('sunveil_sketch_mode', this.sketchMode ? 'true' : 'false');
    if (this.selectedIds.size > 0) {
      this.pushHistory();
      this.forEachSelected(el => { el.sketch = this.sketchMode; });
      this.saveToCard();
      this.render();
    }
  }

  setColor(color) {
    this.strokeColor = color;
    if (this.selectedIds.size > 0) {
      this.pushHistory();
      this.forEachSelected(el => { el.color = color; });
      this.saveToCard();
      this.render();
    }
  }

  setBgColor(color) {
    this.bgColor = color;
    if (this.selectedIds.size > 0) {
      this.pushHistory();
      this.forEachSelected(el => { el.bgColor = color; });
      this.saveToCard();
      this.render();
    }
  }

  setStrokeSize(size) {
    this.strokeSize = parseInt(size, 10) || 4;
    if (this.selectedIds.size > 0) {
      this.pushHistory();
      this.forEachSelected(el => { el.size = this.strokeSize; });
      this.saveToCard();
      this.render();
    }
  }

  setStrokeStyle(style) {
    this.strokeStyle = style;
    if (this.selectedIds.size > 0) {
      this.pushHistory();
      this.forEachSelected(el => { el.strokeStyle = style; });
      this.saveToCard();
      this.render();
    }
  }

  setOpacity(val) {
    const num = Math.max(0.1, Math.min(1, parseFloat(val)));
    this.opacity = num;
    if (this.selectedIds.size > 0) {
      this.pushHistory();
      this.forEachSelected(el => { el.opacity = num; });
      this.saveToCard();
      this.render();
    }
  }

  setFontFamily(font) {
    this.fontFamily = font;
    if (this.selectedIds.size > 0) {
      this.pushHistory();
      this.forEachSelected(el => { el.fontFamily = font; });
      this.saveToCard();
      this.render();
    }
  }

  forEachSelected(fn) {
    for (const s of this.strokes) {
      if (this.selectedIds.has(s.id)) fn(s);
    }
  }

  getSelectedElements() {
    return this.strokes.filter(s => this.selectedIds.has(s.id));
  }

  // --------------------------------------------------------------------------
  // Events & Pointer Handling
  // --------------------------------------------------------------------------
  initEvents() {
    const viewport = document.getElementById('mindmap-viewport');
    if (viewport) {
      viewport.addEventListener('mousedown', (e) => this.onViewportMouseDown(e));
      viewport.addEventListener('dblclick', (e) => this.onViewportDblClick(e));
      viewport.addEventListener('contextmenu', (e) => this.onViewportContextMenu(e));
    }

    window.addEventListener('mousemove', (e) => this.onMouseMove(e));
    window.addEventListener('mouseup', (e) => this.onMouseUp(e));

    // Touch support
    this.canvas.addEventListener('touchstart', (e) => this.onTouchStart(e), { passive: false });
    window.addEventListener('touchmove', (e) => this.onTouchMove(e), { passive: false });
    window.addEventListener('touchend', (e) => this.onTouchEnd(e));

    // Inline editor finish on blur or Ctrl+Enter
    if (this.inlineEditor) {
      this.inlineEditor.addEventListener('blur', () => this.closeInlineEditor(true));
      this.inlineEditor.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') {
          e.stopPropagation();
          this.closeInlineEditor(true);
        } else if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
          e.preventDefault();
          this.closeInlineEditor(true);
        }
      });
    }
  }

  initContextMenu() {
    if (!this.contextMenu) return;
    document.addEventListener('click', (e) => {
      if (!e.target.closest('#canvas-context-menu')) {
        this.contextMenu.style.display = 'none';
      }
    });

    this.contextMenu.querySelectorAll('.ctx-item').forEach(btn => {
      btn.addEventListener('click', () => {
        const action = btn.dataset.action;
        this.contextMenu.style.display = 'none';
        if (action === 'edit-text') {
          const sel = this.getSelectedElements();
          if (sel.length === 1) this.openInlineEditor(sel[0]);
        } else if (action === 'to-kanban-card') {
          this.convertSelectedToKanbanCard();
        } else if (action === 'duplicate') {
          this.duplicateSelected();
        } else if (action === 'save-library') {
          this.saveSelectionToLibrary();
        } else if (action === 'layer-front') {
          this.changeLayer('front');
        } else if (action === 'layer-back') {
          this.changeLayer('back');
        } else if (action === 'delete') {
          this.deleteSelected();
        }
      });
    });
  }

  getWorldCoords(e) {
    if (!window.mindmapApp) return { x: 0, y: 0 };
    return window.mindmapApp.screenToWorld(e.clientX, e.clientY);
  }

  isDrawMode() {
    return [
      'draw-rect', 'draw-diamond', 'draw-ellipse',
      'draw-arrow', 'draw-line', 'draw-pen',
      'draw-highlighter', 'draw-text', 'eraser', 'laser'
    ].includes(this.currentTool);
  }

  onViewportMouseDown(e) {
    if (e.target.closest('.mind-node') || e.target.closest('.floating-toolbar') ||
        e.target.closest('.canvas-properties-panel') || e.target.closest('.canvas-library-drawer') ||
        e.target.closest('.canvas-bottom-left-bar') || e.target.closest('#canvas-inline-editor') ||
        e.target.closest('#canvas-context-menu')) {
      return;
    }

    if (this.contextMenu) this.contextMenu.style.display = 'none';
    if (e.button !== 0) return; // Only left click

    const pt = this.getWorldCoords(e);

    // 1. SELECT MODE: Check handles, elements, or marquee
    if (this.currentTool === 'select') {
      // Check resize or curve handle on single selected element
      if (this.selectedIds.size === 1) {
        const el = this.getSelectedElements()[0];
        if (el) {
          const curveHit = this.hitTestCurveHandle(el, pt.x, pt.y);
          if (curveHit) {
            this.pushHistory();
            this.interactionMode = 'curve';
            this.dragStartWorld = pt;
            this.initialSnapshots.clear();
            this.initialSnapshots.set(el.id, JSON.parse(JSON.stringify(el)));
            e.preventDefault();
            return;
          }
          const handle = this.hitTestResizeHandle(el, pt.x, pt.y);
          if (handle) {
            this.pushHistory();
            this.interactionMode = 'resize';
            this.resizeHandle = handle;
            this.dragStartWorld = pt;
            this.initialSnapshots.clear();
            this.initialSnapshots.set(el.id, JSON.parse(JSON.stringify(el)));
            e.preventDefault();
            return;
          }
        }
      }

      // Hit test top-most element
      const hitEl = this.hitTestElement(pt.x, pt.y);
      if (hitEl) {
        if (e.shiftKey) {
          if (this.selectedIds.has(hitEl.id)) this.selectedIds.delete(hitEl.id);
          else this.selectedIds.add(hitEl.id);
        } else if (!this.selectedIds.has(hitEl.id)) {
          this.selectedIds.clear();
          this.selectedIds.add(hitEl.id);
        }

        this.pushHistory();
        this.interactionMode = 'move';
        this.dragStartWorld = pt;
        this.initialSnapshots.clear();
        this.forEachSelected(el => {
          this.initialSnapshots.set(el.id, JSON.parse(JSON.stringify(el)));
        });
        this.render();
        this.syncPropertiesPanel();
        e.preventDefault();
        return;
      } else {
        // Start Marquee selection box
        if (!e.shiftKey) this.selectedIds.clear();
        this.interactionMode = 'marquee';
        this.dragStartWorld = pt;
        this.marqueeRect = { x: pt.x, y: pt.y, w: 0, h: 0 };
        this.render();
        this.syncPropertiesPanel();
        return;
      }
    }

    // 2. DRAW / LASER / ERASER MODES
    if (!this.isDrawMode()) return;

    // Laser pointer
    if (this.currentTool === 'laser') {
      this.isDrawing = true;
      this.activeLaserTrail = {
        points: [{ x: pt.x, y: pt.y, t: Date.now() }],
        color: '#f43f5e'
      };
      this.laserTrails.push(this.activeLaserTrail);
      this.startLaserLoop();
      return;
    }

    // Text tool: click to place & immediately type
    if (this.currentTool === 'draw-text') {
      this.pushHistory();
      const textEl = this.normalizeStroke({
        tool: 'text',
        x: pt.x,
        y: pt.y,
        w: 220,
        h: 44,
        text: '',
        color: this.strokeColor,
        bgColor: 'transparent',
        size: this.strokeSize,
        fontFamily: this.fontFamily,
        opacity: this.opacity,
        sketch: this.sketchMode
      });
      this.strokes.push(textEl);
      this.selectedIds.clear();
      this.selectedIds.add(textEl.id);
      this.render();
      this.openInlineEditor(textEl);
      if (!this.toolLocked && window.mindmapApp) {
        window.mindmapApp.setActiveTool('select');
      }
      return;
    }

    this.isDrawing = true;

    if (this.currentTool === 'eraser') {
      this.pushHistory();
      this.eraseAt(pt.x, pt.y);
      return;
    }

    const baseProps = {
      id: 'el-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 6),
      color: this.strokeColor,
      bgColor: this.bgColor,
      size: this.strokeSize,
      strokeStyle: this.strokeStyle,
      opacity: this.opacity,
      fontFamily: this.fontFamily,
      sketch: this.sketchMode,
      seed: Math.floor(Math.random() * 100000)
    };

    if (['draw-rect', 'draw-diamond', 'draw-ellipse'].includes(this.currentTool)) {
      const shapeMap = {
        'draw-rect': 'rect',
        'draw-diamond': 'diamond',
        'draw-ellipse': 'ellipse'
      };
      this.currentStroke = {
        ...baseProps,
        tool: shapeMap[this.currentTool],
        x: pt.x,
        y: pt.y,
        w: 0,
        h: 0,
        text: ''
      };
    } else if (this.currentTool === 'draw-arrow' || this.currentTool === 'draw-line') {
      this.currentStroke = {
        ...baseProps,
        tool: this.currentTool === 'draw-arrow' ? 'arrow' : 'line',
        startX: pt.x,
        startY: pt.y,
        endX: pt.x,
        endY: pt.y,
        cx: null,
        cy: null
      };
    } else {
      // Pen or Highlighter
      this.currentStroke = {
        ...baseProps,
        tool: this.currentTool === 'draw-highlighter' ? 'highlighter' : 'pen',
        size: this.currentTool === 'draw-highlighter' ? this.strokeSize * 3.5 : this.strokeSize,
        points: [pt]
      };
    }
  }

  onMouseMove(e) {
    const pt = this.getWorldCoords(e);

    // Handle Select interactions (with Smart Snapping Alignment Guides!)
    if (this.interactionMode === 'move') {
      let dx = pt.x - this.dragStartWorld.x;
      let dy = pt.y - this.dragStartWorld.y;
      this.activeGuides = [];

      // Smart snap to other shapes' edges & centers within 7px
      if (this.selectedIds.size === 1) {
        const el = this.getSelectedElements()[0];
        const snap = this.initialSnapshots.get(el.id);
        if (el && snap && ['rect', 'diamond', 'ellipse', 'text'].includes(el.tool)) {
          const testX = snap.x + dx;
          const testY = snap.y + dy;
          const w = Math.abs(el.w || 100);
          const h = Math.abs(el.h || 40);
          const thresh = 7;
          for (const other of this.strokes) {
            if (other.id === el.id) continue;
            const ob = this.getBoundingBox(other);
            if (!ob) continue;
            if (Math.abs(testX - ob.x) < thresh) { dx = ob.x - snap.x; this.activeGuides.push({ x: ob.x }); }
            else if (Math.abs((testX + w / 2) - (ob.x + ob.w / 2)) < thresh) { dx = (ob.x + ob.w / 2 - w / 2) - snap.x; this.activeGuides.push({ x: ob.x + ob.w / 2 }); }
            if (Math.abs(testY - ob.y) < thresh) { dy = ob.y - snap.y; this.activeGuides.push({ y: ob.y }); }
            else if (Math.abs((testY + h / 2) - (ob.y + ob.h / 2)) < thresh) { dy = (ob.y + ob.h / 2 - h / 2) - snap.y; this.activeGuides.push({ y: ob.y + ob.h / 2 }); }
          }
        }
      }

      this.forEachSelected(el => {
        const snap = this.initialSnapshots.get(el.id);
        if (!snap) return;
        this.translateElement(el, snap, dx, dy);
      });
      this.render();
      return;
    }

    if (this.interactionMode === 'resize' && this.selectedIds.size === 1) {
      const el = this.getSelectedElements()[0];
      const snap = this.initialSnapshots.get(el.id);
      if (el && snap) {
        this.resizeElement(el, snap, this.resizeHandle, pt.x - this.dragStartWorld.x, pt.y - this.dragStartWorld.y);
        this.render();
      }
      return;
    }

    if (this.interactionMode === 'curve' && this.selectedIds.size === 1) {
      const el = this.getSelectedElements()[0];
      if (el && (el.tool === 'arrow' || el.tool === 'line')) {
        // Compute quadratic control point so curve passes nicely near mouse
        const midX = (el.startX + el.endX) / 2;
        const midY = (el.startY + el.endY) / 2;
        el.cx = 2 * pt.x - midX;
        el.cy = 2 * pt.y - midY;
        this.render();
      }
      return;
    }

    if (this.interactionMode === 'marquee' && this.marqueeRect) {
      this.marqueeRect = {
        x: Math.min(this.dragStartWorld.x, pt.x),
        y: Math.min(this.dragStartWorld.y, pt.y),
        w: Math.abs(pt.x - this.dragStartWorld.x),
        h: Math.abs(pt.y - this.dragStartWorld.y)
      };
      this.render();
      return;
    }

    if (!this.isDrawing) return;

    // Laser pointer
    if (this.currentTool === 'laser' && this.activeLaserTrail) {
      const now = Date.now();
      this.activeLaserTrail.points.push({ x: pt.x, y: pt.y, t: now });
      if (window.liveShare && this.cardId && this.activeLaserTrail.points.length % 3 === 0) {
        window.liveShare.broadcastLaser && window.liveShare.broadcastLaser(this.cardId, pt);
      }
      return;
    }

    if (this.currentTool === 'eraser') {
      this.eraseAt(pt.x, pt.y);
      return;
    }

    if (!this.currentStroke) return;

    if (['rect', 'diamond', 'ellipse'].includes(this.currentStroke.tool)) {
      this.currentStroke.w = pt.x - this.currentStroke.x;
      this.currentStroke.h = pt.y - this.currentStroke.y;
    } else if (this.currentStroke.tool === 'arrow' || this.currentStroke.tool === 'line') {
      this.currentStroke.endX = pt.x;
      this.currentStroke.endY = pt.y;
    } else {
      this.currentStroke.points.push(pt);
    }

    this.render();
  }

  onMouseUp() {
    // Finish Select interactions
    if (this.interactionMode === 'move' || this.interactionMode === 'resize' || this.interactionMode === 'curve') {
      this.interactionMode = null;
      this.resizeHandle = null;
      this.activeGuides = [];
      this.initialSnapshots.clear();
      this.saveToCard();
      this.render();
      return;
    }

    if (this.interactionMode === 'marquee') {
      if (this.marqueeRect && (this.marqueeRect.w > 5 || this.marqueeRect.h > 5)) {
        for (const s of this.strokes) {
          const b = this.getBoundingBox(s);
          if (b && this.rectsIntersect(this.marqueeRect, b)) {
            this.selectedIds.add(s.id);
          }
        }
      }
      this.interactionMode = null;
      this.marqueeRect = null;
      this.render();
      this.syncPropertiesPanel();
      return;
    }

    if (!this.isDrawing) return;
    this.isDrawing = false;

    if (this.currentTool === 'laser') {
      this.activeLaserTrail = null;
      return;
    }

    if (this.currentStroke) {
      // Normalize negative width/height for shapes
      const finished = this.currentStroke;
      this.currentStroke = null;

      if (['rect', 'diamond', 'ellipse'].includes(finished.tool)) {
        if (finished.w < 0) { finished.x += finished.w; finished.w = Math.abs(finished.w); }
        if (finished.h < 0) { finished.y += finished.h; finished.h = Math.abs(finished.h); }
        // Ignore accidental tiny clicks (< 8px)
        if (finished.w < 8 && finished.h < 8) {
          this.render();
          return;
        }
      } else if (finished.tool === 'arrow' || finished.tool === 'line') {
        if (Math.hypot(finished.endX - finished.startX, finished.endY - finished.startY) < 6) {
          this.render();
          return;
        }
      }

      this.pushHistory();
      this.strokes.push(finished);

      // Auto-select newly drawn geometric shapes & return to select tool if unlocked
      const isShape = ['rect', 'diamond', 'ellipse', 'arrow', 'line'].includes(finished.tool);
      if (isShape && !this.toolLocked) {
        this.selectedIds.clear();
        this.selectedIds.add(finished.id);
        if (window.mindmapApp) window.mindmapApp.setActiveTool('select');
      }

      this.saveToCard();
      this.render();
      this.syncPropertiesPanel();

      if (window.liveShare && this.cardId) {
        window.liveShare.broadcastStroke(this.cardId, finished);
      }
    }
  }

  onViewportDblClick(e) {
    if (e.target.closest('.mind-node') || e.target.closest('.floating-toolbar') ||
        e.target.closest('.canvas-properties-panel') || e.target.closest('.canvas-library-drawer')) {
      return;
    }
    const pt = this.getWorldCoords(e);
    const hitEl = this.hitTestElement(pt.x, pt.y);
    if (hitEl && ['rect', 'diamond', 'ellipse', 'text'].includes(hitEl.tool)) {
      e.stopPropagation();
      this.selectedIds.clear();
      this.selectedIds.add(hitEl.id);
      this.render();
      this.openInlineEditor(hitEl);
    }
  }

  onViewportContextMenu(e) {
    if (e.target.closest('.mind-node')) return;
    const pt = this.getWorldCoords(e);
    const hitEl = this.hitTestElement(pt.x, pt.y);
    if (hitEl && this.contextMenu) {
      e.preventDefault();
      e.stopPropagation();
      if (!this.selectedIds.has(hitEl.id)) {
        this.selectedIds.clear();
        this.selectedIds.add(hitEl.id);
        this.render();
        this.syncPropertiesPanel();
      }
      this.contextMenu.style.left = Math.min(e.clientX, window.innerWidth - 220) + 'px';
      this.contextMenu.style.top = Math.min(e.clientY, window.innerHeight - 260) + 'px';
      this.contextMenu.style.display = 'flex';
    }
  }

  onTouchStart(e) {
    if (!this.isDrawMode() || e.touches.length !== 1) return;
    e.preventDefault();
    const touch = e.touches[0];
    this.onViewportMouseDown({ button: 0, clientX: touch.clientX, clientY: touch.clientY, target: this.canvas, preventDefault: () => {} });
  }

  onTouchMove(e) {
    if (!this.isDrawing || e.touches.length !== 1) return;
    e.preventDefault();
    const touch = e.touches[0];
    this.onMouseMove({ clientX: touch.clientX, clientY: touch.clientY });
  }

  onTouchEnd() {
    if (this.isDrawing) this.onMouseUp();
  }

  // --------------------------------------------------------------------------
  // Inline Text Editing inside Shapes & Text Elements
  // --------------------------------------------------------------------------
  openInlineEditor(el) {
    if (!this.inlineEditor || !window.mindmapApp) return;
    this.editingStrokeId = el.id;

    const screenPos = window.mindmapApp.worldToScreen(el.x, el.y);
    const scale = window.mindmapApp.scale || 1;
    const w = Math.max(120, (el.w || 200) * scale);
    const h = Math.max(40, (el.h || 44) * scale);

    this.inlineEditor.value = el.text || '';
    this.inlineEditor.style.display = 'block';
    this.inlineEditor.style.left = screenPos.x + 'px';
    this.inlineEditor.style.top = screenPos.y + 'px';
    this.inlineEditor.style.width = w + 'px';
    this.inlineEditor.style.height = h + 'px';
    this.inlineEditor.style.fontFamily = this.resolveFontCSS(el.fontFamily || this.fontFamily);
    this.inlineEditor.style.fontSize = Math.round((el.fontFamily === 'hand' ? 22 : 16) * scale) + 'px';
    this.inlineEditor.style.color = el.color || this.strokeColor;
    this.inlineEditor.style.textAlign = el.tool === 'text' ? 'left' : 'center';

    setTimeout(() => {
      this.inlineEditor.focus();
      this.inlineEditor.select();
    }, 10);
  }

  closeInlineEditor(save = true) {
    if (!this.editingStrokeId || !this.inlineEditor) return;
    const el = this.strokes.find(s => s.id === this.editingStrokeId);
    if (el && save) {
      const val = this.inlineEditor.value;
      if (el.tool === 'text' && !val.trim()) {
        // Remove empty standalone text element
        this.strokes = this.strokes.filter(s => s.id !== el.id);
        this.selectedIds.delete(el.id);
      } else {
        el.text = val;
        if (el.tool === 'text') {
          const lines = val.split('\n');
          const maxLen = Math.max(...lines.map(l => l.length), 4);
          el.w = Math.max(100, maxLen * 12 + 24);
          el.h = Math.max(36, lines.length * 28 + 16);
        }
      }
      this.saveToCard();
    }
    this.editingStrokeId = null;
    this.inlineEditor.style.display = 'none';
    this.render();
  }

  // --------------------------------------------------------------------------
  // Geometry, Hit Testing, Transform & Handles
  // --------------------------------------------------------------------------
  getBoundingBox(s) {
    if (['rect', 'diamond', 'ellipse', 'text'].includes(s.tool)) {
      const x = Math.min(s.x, s.x + (s.w || 0));
      const y = Math.min(s.y, s.y + (s.h || 0));
      return { x, y, w: Math.abs(s.w || 100), h: Math.abs(s.h || 40) };
    }
    if (s.tool === 'arrow' || s.tool === 'line') {
      const xs = [s.startX, s.endX];
      const ys = [s.startY, s.endY];
      if (s.cx !== null && s.cx !== undefined) xs.push(s.cx);
      if (s.cy !== null && s.cy !== undefined) ys.push(s.cy);
      const minX = Math.min(...xs);
      const minY = Math.min(...ys);
      return { x: minX, y: minY, w: Math.max(12, Math.max(...xs) - minX), h: Math.max(12, Math.max(...ys) - minY) };
    }
    if (s.points && s.points.length > 0) {
      let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
      for (const p of s.points) {
        if (p.x < minX) minX = p.x;
        if (p.y < minY) minY = p.y;
        if (p.x > maxX) maxX = p.x;
        if (p.y > maxY) maxY = p.y;
      }
      return { x: minX - 4, y: minY - 4, w: Math.max(12, maxX - minX + 8), h: Math.max(12, maxY - minY + 8) };
    }
    return null;
  }

  rectsIntersect(a, b) {
    return !(a.x + a.w < b.x || b.x + b.w < a.x || a.y + a.h < b.y || b.y + b.h < a.y);
  }

  hitTestElement(x, y) {
    // Search top-most (last drawn) first
    for (let i = this.strokes.length - 1; i >= 0; i--) {
      const s = this.strokes[i];
      if (['rect', 'diamond', 'ellipse', 'text'].includes(s.tool)) {
        const b = this.getBoundingBox(s);
        if (b && x >= b.x - 6 && x <= b.x + b.w + 6 && y >= b.y - 6 && y <= b.y + b.h + 6) {
          return s;
        }
      } else if (s.tool === 'arrow' || s.tool === 'line') {
        if (s.cx !== null && s.cx !== undefined && s.cy !== null && s.cy !== undefined) {
          // Sample quadratic bezier
          for (let t = 0; t <= 1; t += 0.05) {
            const bx = (1 - t) * (1 - t) * s.startX + 2 * (1 - t) * t * s.cx + t * t * s.endX;
            const by = (1 - t) * (1 - t) * s.startY + 2 * (1 - t) * t * s.cy + t * t * s.endY;
            if (Math.hypot(x - bx, y - by) <= 14) return s;
          }
        } else if (this.isPointNearLine(x, y, s.startX, s.startY, s.endX, s.endY, 14)) {
          return s;
        }
      } else if (s.points) {
        if (s.points.some(p => Math.hypot(p.x - x, p.y - y) <= Math.max(14, s.size))) {
          return s;
        }
      }
    }
    return null;
  }

  hitTestResizeHandle(el, x, y) {
    if (!['rect', 'diamond', 'ellipse', 'text'].includes(el.tool)) return null;
    const b = this.getBoundingBox(el);
    if (!b) return null;
    const pad = 6;
    const handles = {
      nw: { x: b.x - pad, y: b.y - pad },
      ne: { x: b.x + b.w + pad, y: b.y - pad },
      sw: { x: b.x - pad, y: b.y + b.h + pad },
      se: { x: b.x + b.w + pad, y: b.y + b.h + pad }
    };
    for (const [key, pos] of Object.entries(handles)) {
      if (Math.hypot(x - pos.x, y - pos.y) <= 12) return key;
    }
    return null;
  }

  hitTestCurveHandle(el, x, y) {
    if (el.tool !== 'arrow' && el.tool !== 'line') return false;
    const mid = this.getArrowMidpoint(el);
    return Math.hypot(x - mid.x, y - mid.y) <= 14;
  }

  getArrowMidpoint(el) {
    if (el.cx !== null && el.cx !== undefined && el.cy !== null && el.cy !== undefined) {
      return {
        x: 0.25 * el.startX + 0.5 * el.cx + 0.25 * el.endX,
        y: 0.25 * el.startY + 0.5 * el.cy + 0.25 * el.endY
      };
    }
    return { x: (el.startX + el.endX) / 2, y: (el.startY + el.endY) / 2 };
  }

  translateElement(el, snap, dx, dy) {
    if (['rect', 'diamond', 'ellipse', 'text'].includes(el.tool)) {
      el.x = snap.x + dx;
      el.y = snap.y + dy;
    } else if (el.tool === 'arrow' || el.tool === 'line') {
      el.startX = snap.startX + dx;
      el.startY = snap.startY + dy;
      el.endX = snap.endX + dx;
      el.endY = snap.endY + dy;
      if (snap.cx !== null && snap.cx !== undefined) {
        el.cx = snap.cx + dx;
        el.cy = snap.cy + dy;
      }
    } else if (el.points && snap.points) {
      el.points = snap.points.map(p => ({ x: p.x + dx, y: p.y + dy }));
    }
  }

  resizeElement(el, snap, handle, dx, dy) {
    const minSize = 24;
    if (handle === 'se') {
      el.w = Math.max(minSize, snap.w + dx);
      el.h = Math.max(minSize, snap.h + dy);
    } else if (handle === 'sw') {
      const newW = Math.max(minSize, snap.w - dx);
      el.x = snap.x + (snap.w - newW);
      el.w = newW;
      el.h = Math.max(minSize, snap.h + dy);
    } else if (handle === 'ne') {
      const newH = Math.max(minSize, snap.h - dy);
      el.y = snap.y + (snap.h - newH);
      el.w = Math.max(minSize, snap.w + dx);
      el.h = newH;
    } else if (handle === 'nw') {
      const newW = Math.max(minSize, snap.w - dx);
      const newH = Math.max(minSize, snap.h - dy);
      el.x = snap.x + (snap.w - newW);
      el.y = snap.y + (snap.h - newH);
      el.w = newW;
      el.h = newH;
    }
  }

  eraseAt(x, y, radius = 24) {
    const beforeCount = this.strokes.length;
    this.strokes = this.strokes.filter(s => {
      if (['rect', 'diamond', 'ellipse', 'text'].includes(s.tool)) {
        const b = this.getBoundingBox(s);
        return !(b && x >= b.x - radius / 2 && x <= b.x + b.w + radius / 2 && y >= b.y - radius / 2 && y <= b.y + b.h + radius / 2);
      }
      if (s.tool === 'arrow' || s.tool === 'line') {
        return !this.isPointNearLine(x, y, s.startX, s.startY, s.endX, s.endY, radius);
      }
      if (s.points) {
        return !s.points.some(p => Math.hypot(p.x - x, p.y - y) <= radius);
      }
      return true;
    });

    if (this.strokes.length !== beforeCount) {
      this.saveToCard();
      this.render();
    }

    // Also allow Eraser to remove non-root Mindmap bubbles when swept/clicked over them!
    if (window.mindmapApp && Array.isArray(window.mindmapApp.nodes)) {
      const hitNode = window.mindmapApp.nodes.find(n => {
        if (n.isCenter || n.id === 'center-root') return false;
        const el = document.getElementById(`node-elem-${n.id}`);
        const w = el ? el.offsetWidth : 180;
        const h = el ? el.offsetHeight : 70;
        return x >= n.x && x <= n.x + w && y >= n.y && y <= n.y + h;
      });
      if (hitNode) {
        window.mindmapApp.deleteNode(hitNode.id);
      }
    }
  }

  isPointNearLine(px, py, x1, y1, x2, y2, threshold) {
    const l2 = (x2 - x1) ** 2 + (y2 - y1) ** 2;
    if (l2 === 0) return Math.hypot(px - x1, py - y1) <= threshold;
    let t = ((px - x1) * (x2 - x1) + (py - y1) * (y2 - y1)) / l2;
    t = Math.max(0, Math.min(1, t));
    const projX = x1 + t * (x2 - x1);
    const projY = y1 + t * (y2 - y1);
    return Math.hypot(px - projX, py - projY) <= threshold;
  }

  // --------------------------------------------------------------------------
  // Rendering (Clean & Deterministic Hand-Drawn Sketch Style)
  // --------------------------------------------------------------------------
  seededRandom(seed) {
    let s = (seed || 1) % 2147483647;
    if (s <= 0) s += 2147483646;
    return () => {
      s = (s * 16807) % 2147483647;
      return (s - 1) / 2147483646;
    };
  }

  resolveFontCSS(fontKey) {
    if (fontKey === 'hand') return "'Caveat', 'Segoe Print', cursive";
    if (fontKey === 'mono') return "'Consolas', 'Courier New', monospace";
    return "'Outfit', 'Inter', sans-serif";
  }

  applyDash(ctx, strokeStyle, width) {
    if (strokeStyle === 'dashed') {
      ctx.setLineDash([Math.max(8, width * 3), Math.max(6, width * 2)]);
    } else if (strokeStyle === 'dotted') {
      ctx.setLineDash([width, Math.max(5, width * 2)]);
    } else {
      ctx.setLineDash([]);
    }
  }

  resizeCanvas() {
    if (!this.canvas) return;
    const rect = this.viewport ? this.viewport.getBoundingClientRect() : null;
    const w = Math.max(1, Math.floor((rect && rect.width) || window.innerWidth || 1280));
    const h = Math.max(1, Math.floor((rect && rect.height) || window.innerHeight || 800));
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);

    const targetW = Math.floor(w * this.dpr);
    const targetH = Math.floor(h * this.dpr);
    if (this.canvas.width !== targetW || this.canvas.height !== targetH) {
      this.cssWidth = w;
      this.cssHeight = h;
      this.canvas.width = targetW;
      this.canvas.height = targetH;
      this.renderNow();
    }
  }

  // Coalesces multiple mousemove/pan/zoom calls per frame into 1 smooth 60/120fps paint
  render() {
    if (this.renderPending) return;
    this.renderPending = true;
    requestAnimationFrame(() => {
      this.renderPending = false;
      this.renderNow();
    });
  }

  renderNow() {
    const ctx = this.ctx;
    if (!ctx || !this.canvas) return;

    // Ensure canvas matches current viewport size (e.g. first time mindmap tab becomes visible)
    if (this.viewport && this.viewport.clientWidth > 0) {
      const targetW = Math.floor(this.viewport.clientWidth * this.dpr);
      const targetH = Math.floor(this.viewport.clientHeight * this.dpr);
      if (this.canvas.width !== targetW || this.canvas.height !== targetH) {
        this.cssWidth = this.viewport.clientWidth;
        this.cssHeight = this.viewport.clientHeight;
        this.canvas.width = targetW;
        this.canvas.height = targetH;
      }
    }

    // 1. Reset transform & clear only visible viewport pixels (~50x faster than 10000x10000!)
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);

    // 2. Apply Mindmap camera transform in HiDPI
    const scale = (window.mindmapApp && window.mindmapApp.scale) ? window.mindmapApp.scale : 1;
    const panX = (window.mindmapApp && window.mindmapApp.panX !== undefined) ? window.mindmapApp.panX : 0;
    const panY = (window.mindmapApp && window.mindmapApp.panY !== undefined) ? window.mindmapApp.panY : 0;
    ctx.setTransform(scale * this.dpr, 0, 0, scale * this.dpr, panX * this.dpr, panY * this.dpr);

    // 3. Viewport Culling: skip strokes completely outside visible world rectangle
    const margin = 140 / scale;
    const visRect = {
      x: (-panX / scale) - margin,
      y: (-panY / scale) - margin,
      w: (this.cssWidth / scale) + margin * 2,
      h: (this.cssHeight / scale) + margin * 2
    };

    for (const stroke of this.strokes) {
      const b = this.getBoundingBox(stroke);
      if (b && !this.rectsIntersect(visRect, b)) continue;
      this.drawStroke(stroke);
    }

    // Draw active preview stroke
    if (this.currentStroke) {
      this.drawStroke(this.currentStroke);
    }

    // Draw selection outlines & handles
    if (this.selectedIds.size > 0) {
      this.drawSelectionOverlays();
    }

    // Draw marquee selection box
    if (this.marqueeRect) {
      ctx.save();
      ctx.fillStyle = 'rgba(99, 102, 241, 0.12)';
      ctx.strokeStyle = '#6366f1';
      ctx.lineWidth = 1.5 / scale;
      ctx.setLineDash([5 / scale, 4 / scale]);
      ctx.fillRect(this.marqueeRect.x, this.marqueeRect.y, this.marqueeRect.w, this.marqueeRect.h);
      ctx.strokeRect(this.marqueeRect.x, this.marqueeRect.y, this.marqueeRect.w, this.marqueeRect.h);
      ctx.restore();
    }

    // Draw smart snapping alignment guides
    if (Array.isArray(this.activeGuides) && this.activeGuides.length > 0) {
      ctx.save();
      ctx.strokeStyle = '#5e6ad2';
      ctx.lineWidth = 1 / scale;
      ctx.setLineDash([4 / scale, 4 / scale]);
      for (const g of this.activeGuides) {
        ctx.beginPath();
        if (g.x !== undefined) { ctx.moveTo(g.x, visRect.y); ctx.lineTo(g.x, visRect.y + visRect.h); }
        if (g.y !== undefined) { ctx.moveTo(visRect.x, g.y); ctx.lineTo(visRect.x + visRect.w, g.y); }
        ctx.stroke();
      }
      ctx.restore();
    }

    // Draw fading laser trails
    if (this.laserTrails.length > 0) {
      this.drawLaserTrails();
    }
  }

  exportCroppedDataURL(mindmapNodes = [], mindmapConnections = []) {
    const isLight = this.canvasTheme === 'light';
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const s of this.strokes) {
      const b = this.getBoundingBox(s);
      if (b) {
        minX = Math.min(minX, b.x);
        minY = Math.min(minY, b.y);
        maxX = Math.max(maxX, b.x + b.w);
        maxY = Math.max(maxY, b.y + b.h);
      }
    }
    for (const n of (mindmapNodes || [])) {
      minX = Math.min(minX, n.x);
      minY = Math.min(minY, n.y);
      maxX = Math.max(maxX, n.x + 240);
      maxY = Math.max(maxY, n.y + 100);
    }
    if (!isFinite(minX)) {
      return this.canvas.toDataURL('image/png');
    }
    const pad = 60;
    const w = Math.min(4096, Math.max(400, Math.ceil(maxX - minX + pad * 2)));
    const h = Math.min(4096, Math.max(300, Math.ceil(maxY - minY + pad * 2)));
    const off = document.createElement('canvas');
    off.width = w * 2;
    off.height = h * 2;
    const prevCtx = this.ctx;
    this.ctx = off.getContext('2d');
    this.ctx.scale(2, 2);
    this.ctx.fillStyle = isLight ? '#ffffff' : '#0c0c0e';
    this.ctx.fillRect(0, 0, w, h);
    this.ctx.translate(-minX + pad, -minY + pad);

    // Draw mindmap connections & nodes first
    for (const conn of (mindmapConnections || [])) {
      const a = mindmapNodes.find(n => n.id === conn.fromId);
      const b = mindmapNodes.find(n => n.id === conn.toId);
      if (a && b) {
        this.ctx.save();
        this.ctx.strokeStyle = conn.color || '#5e6ad2';
        this.ctx.lineWidth = 2;
        this.ctx.beginPath();
        this.ctx.moveTo(a.x + 105, a.y + 36);
        this.ctx.lineTo(b.x + 105, b.y + 36);
        this.ctx.stroke();
        this.ctx.restore();
      }
    }
    for (const n of (mindmapNodes || [])) {
      this.ctx.save();
      this.ctx.fillStyle = isLight ? '#ffffff' : '#16161a';
      this.ctx.strokeStyle = n.isCenter ? '#5e6ad2' : (n.color || '#3f3f4a');
      this.ctx.lineWidth = n.isCenter ? 2 : 1.5;
      this.roundedRectPath(this.ctx, n.x, n.y, 210, 74, 9);
      this.ctx.fill();
      this.ctx.stroke();
      this.ctx.fillStyle = isLight ? '#0f172a' : '#ededef';
      this.ctx.font = '600 14px Inter, sans-serif';
      this.ctx.fillText((n.title || '').slice(0, 28), n.x + 14, n.y + 30);
      if (n.content) {
        this.ctx.fillStyle = isLight ? '#475569' : '#8a8a93';
        this.ctx.font = '400 12px Inter, sans-serif';
        this.ctx.fillText((n.content || '').slice(0, 34), n.x + 14, n.y + 52);
      }
      this.ctx.restore();
    }

    for (const s of this.strokes) this.drawStroke(s);
    this.ctx = prevCtx;
    return off.toDataURL('image/png');
  }

  drawStroke(stroke) {
    const ctx = this.ctx;
    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    const baseAlpha = stroke.opacity !== undefined ? stroke.opacity : 1;
    ctx.globalAlpha = stroke.tool === 'highlighter' ? baseAlpha * 0.35 : baseAlpha;
    ctx.strokeStyle = stroke.color || '#e2e8f0';
    ctx.fillStyle = stroke.bgColor && stroke.bgColor !== 'transparent' ? stroke.bgColor : 'transparent';
    ctx.lineWidth = stroke.size || 4;
    this.applyDash(ctx, stroke.strokeStyle, ctx.lineWidth);

    const isSketch = !!stroke.sketch;
    const rand = this.seededRandom(stroke.seed || 42);

    if (stroke.tool === 'rect') {
      const x = Math.min(stroke.x, stroke.x + stroke.w);
      const y = Math.min(stroke.y, stroke.y + stroke.h);
      const w = Math.abs(stroke.w);
      const h = Math.abs(stroke.h);
      const r = Math.min(14, w / 4, h / 4);

      if (stroke.bgColor && stroke.bgColor !== 'transparent') {
        this.roundedRectPath(ctx, x, y, w, h, r);
        ctx.fill();
      }
      if (isSketch) {
        this.drawSketchRoundedRect(ctx, x, y, w, h, r, rand);
      } else {
        this.roundedRectPath(ctx, x, y, w, h, r);
        ctx.stroke();
      }
      if (stroke.text && stroke.id !== this.editingStrokeId) {
        this.drawShapeText(ctx, stroke, x, y, w, h, 'center');
      }
    } else if (stroke.tool === 'diamond') {
      const x = Math.min(stroke.x, stroke.x + stroke.w);
      const y = Math.min(stroke.y, stroke.y + stroke.h);
      const w = Math.abs(stroke.w);
      const h = Math.abs(stroke.h);
      const pts = [
        { x: x + w / 2, y: y },
        { x: x + w, y: y + h / 2 },
        { x: x + w / 2, y: y + h },
        { x: x, y: y + h / 2 }
      ];
      if (stroke.bgColor && stroke.bgColor !== 'transparent') {
        ctx.beginPath();
        ctx.moveTo(pts[0].x, pts[0].y);
        for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
        ctx.closePath();
        ctx.fill();
      }
      if (isSketch) {
        for (let pass = 0; pass < 2; pass++) {
          for (let i = 0; i < pts.length; i++) {
            const p1 = pts[i];
            const p2 = pts[(i + 1) % pts.length];
            this.drawSketchLine(ctx, p1.x, p1.y, p2.x, p2.y, rand, 2.2);
          }
        }
      } else {
        ctx.beginPath();
        ctx.moveTo(pts[0].x, pts[0].y);
        for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
        ctx.closePath();
        ctx.stroke();
      }
      if (stroke.text && stroke.id !== this.editingStrokeId) {
        this.drawShapeText(ctx, stroke, x + w * 0.15, y + h * 0.15, w * 0.7, h * 0.7, 'center');
      }
    } else if (stroke.tool === 'ellipse') {
      const x = Math.min(stroke.x, stroke.x + stroke.w);
      const y = Math.min(stroke.y, stroke.y + stroke.h);
      const w = Math.abs(stroke.w);
      const h = Math.abs(stroke.h);
      const cx = x + w / 2;
      const cy = y + h / 2;
      const rx = Math.max(1, w / 2);
      const ry = Math.max(1, h / 2);

      if (stroke.bgColor && stroke.bgColor !== 'transparent') {
        ctx.beginPath();
        ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
        ctx.fill();
      }
      if (isSketch) {
        this.drawSketchEllipse(ctx, cx, cy, rx, ry, rand);
      } else {
        ctx.beginPath();
        ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
        ctx.stroke();
      }
      if (stroke.text && stroke.id !== this.editingStrokeId) {
        this.drawShapeText(ctx, stroke, x + w * 0.12, y + h * 0.12, w * 0.76, h * 0.76, 'center');
      }
    } else if (stroke.tool === 'text') {
      if (stroke.bgColor && stroke.bgColor !== 'transparent') {
        this.roundedRectPath(ctx, stroke.x, stroke.y, stroke.w || 160, stroke.h || 40, 8);
        ctx.fill();
      }
      if (stroke.text && stroke.id !== this.editingStrokeId) {
        this.drawShapeText(ctx, stroke, stroke.x, stroke.y, stroke.w || 220, stroke.h || 44, 'left');
      }
    } else if (stroke.tool === 'arrow' || stroke.tool === 'line') {
      this.drawArrowOrLine(ctx, stroke, isSketch, rand);
    } else if (stroke.points && stroke.points.length > 0) {
      // Pen or Highlighter
      ctx.beginPath();
      if (stroke.points.length === 1) {
        ctx.arc(stroke.points[0].x, stroke.points[0].y, ctx.lineWidth / 2, 0, Math.PI * 2);
        ctx.fillStyle = stroke.color;
        ctx.fill();
      } else {
        ctx.moveTo(stroke.points[0].x, stroke.points[0].y);
        for (let i = 1; i < stroke.points.length - 1; i++) {
          const xc = (stroke.points[i].x + stroke.points[i + 1].x) / 2;
          const yc = (stroke.points[i].y + stroke.points[i + 1].y) / 2;
          ctx.quadraticCurveTo(stroke.points[i].x, stroke.points[i].y, xc, yc);
        }
        const last = stroke.points[stroke.points.length - 1];
        ctx.lineTo(last.x, last.y);
        ctx.stroke();
      }
    }

    ctx.restore();
  }

  roundedRectPath(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.lineTo(x + w - r, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + r);
    ctx.lineTo(x + w, y + h - r);
    ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
    ctx.lineTo(x + r, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - r);
    ctx.lineTo(x, y + r);
    ctx.quadraticCurveTo(x, y, x + r, y);
    ctx.closePath();
  }

  drawSketchLine(ctx, x1, y1, x2, y2, rand, roughness = 2.0) {
    const jitter = () => (rand() - 0.5) * roughness * 2;
    const midX = (x1 + x2) / 2 + jitter();
    const midY = (y1 + y2) / 2 + jitter();
    ctx.beginPath();
    ctx.moveTo(x1 + jitter() * 0.5, y1 + jitter() * 0.5);
    ctx.quadraticCurveTo(midX, midY, x2 + jitter() * 0.5, y2 + jitter() * 0.5);
    ctx.stroke();
  }

  drawSketchRoundedRect(ctx, x, y, w, h, r, rand) {
    for (let pass = 0; pass < 2; pass++) {
      const o = () => (rand() - 0.5) * 2.4;
      ctx.beginPath();
      ctx.moveTo(x + r + o(), y + o());
      ctx.quadraticCurveTo(x + w / 2 + o(), y + o(), x + w - r + o(), y + o());
      ctx.quadraticCurveTo(x + w + o(), y + o(), x + w + o(), y + r + o());
      ctx.quadraticCurveTo(x + w + o(), y + h / 2 + o(), x + w + o(), y + h - r + o());
      ctx.quadraticCurveTo(x + w + o(), y + h + o(), x + w - r + o(), y + h + o());
      ctx.quadraticCurveTo(x + w / 2 + o(), y + h + o(), x + r + o(), y + h + o());
      ctx.quadraticCurveTo(x + o(), y + h + o(), x + o(), y + h - r + o());
      ctx.quadraticCurveTo(x + o(), y + h / 2 + o(), x + o(), y + r + o());
      ctx.quadraticCurveTo(x + o(), y + o(), x + r + o(), y + o());
      ctx.stroke();
    }
  }

  drawSketchEllipse(ctx, cx, cy, rx, ry, rand) {
    const steps = 28;
    for (let pass = 0; pass < 2; pass++) {
      ctx.beginPath();
      for (let i = 0; i <= steps; i++) {
        const angle = (i / steps) * Math.PI * 2 + (pass * 0.15);
        const rxJ = rx + (rand() - 0.5) * 3.0;
        const ryJ = ry + (rand() - 0.5) * 3.0;
        const px = cx + Math.cos(angle) * rxJ;
        const py = cy + Math.sin(angle) * ryJ;
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.stroke();
    }
  }

  drawArrowOrLine(ctx, s, isSketch, rand) {
    const hasCurve = s.cx !== null && s.cx !== undefined && s.cy !== null && s.cy !== undefined;
    const passes = isSketch ? 2 : 1;

    for (let p = 0; p < passes; p++) {
      const j = () => isSketch ? (rand() - 0.5) * 2.5 : 0;
      ctx.beginPath();
      ctx.moveTo(s.startX + j(), s.startY + j());
      if (hasCurve) {
        ctx.quadraticCurveTo(s.cx + j(), s.cy + j(), s.endX + j(), s.endY + j());
      } else {
        const mx = (s.startX + s.endX) / 2 + j();
        const my = (s.startY + s.endY) / 2 + j();
        if (isSketch) ctx.quadraticCurveTo(mx, my, s.endX + j(), s.endY + j());
        else ctx.lineTo(s.endX, s.endY);
      }
      ctx.stroke();
    }

    if (s.tool === 'arrow') {
      ctx.setLineDash([]);
      const headlen = Math.max(15, (s.size || 4) * 3.8);
      const fromX = hasCurve ? s.cx : s.startX;
      const fromY = hasCurve ? s.cy : s.startY;
      const angle = Math.atan2(s.endY - fromY, s.endX - fromX);

      ctx.beginPath();
      ctx.moveTo(s.endX - headlen * Math.cos(angle - Math.PI / 6), s.endY - headlen * Math.sin(angle - Math.PI / 6));
      ctx.lineTo(s.endX, s.endY);
      ctx.lineTo(s.endX - headlen * Math.cos(angle + Math.PI / 6), s.endY - headlen * Math.sin(angle + Math.PI / 6));
      ctx.stroke();
    }
  }

  drawShapeText(ctx, stroke, x, y, w, h, align = 'center') {
    const fontKey = stroke.fontFamily || 'hand';
    const fontSize = fontKey === 'hand' ? 24 : (fontKey === 'mono' ? 15 : 17);
    const lineHeight = fontSize * 1.25;

    ctx.save();
    ctx.setLineDash([]);
    ctx.fillStyle = stroke.color || '#e2e8f0';
    ctx.font = `${fontKey === 'hand' ? '600' : '500'} ${fontSize}px ${this.resolveFontCSS(fontKey)}`;
    ctx.textAlign = align;
    ctx.textBaseline = 'middle';

    const lines = (stroke.text || '').split('\n');
    const totalH = lines.length * lineHeight;
    const startY = align === 'center' ? y + (h - totalH) / 2 + lineHeight / 2 : y + lineHeight / 2 + 4;
    const drawX = align === 'center' ? x + w / 2 : x + 8;

    for (let i = 0; i < lines.length; i++) {
      ctx.fillText(lines[i], drawX, startY + i * lineHeight, Math.max(60, w - 16));
    }
    ctx.restore();
  }

  drawSelectionOverlays() {
    const ctx = this.ctx;
    ctx.save();
    for (const el of this.getSelectedElements()) {
      const b = this.getBoundingBox(el);
      if (!b) continue;
      const pad = 6;

      ctx.strokeStyle = '#6366f1';
      ctx.lineWidth = 1.5;
      ctx.setLineDash([5, 4]);
      ctx.strokeRect(b.x - pad, b.y - pad, b.w + pad * 2, b.h + pad * 2);

      // Resize handles for single shape selection
      if (this.selectedIds.size === 1 && ['rect', 'diamond', 'ellipse', 'text'].includes(el.tool)) {
        ctx.setLineDash([]);
        ctx.fillStyle = '#ffffff';
        ctx.strokeStyle = '#6366f1';
        ctx.lineWidth = 2;
        const corners = [
          [b.x - pad, b.y - pad],
          [b.x + b.w + pad, b.y - pad],
          [b.x - pad, b.y + b.h + pad],
          [b.x + b.w + pad, b.y + b.h + pad]
        ];
        for (const [hx, hy] of corners) {
          ctx.beginPath();
          ctx.rect(hx - 4.5, hy - 4.5, 9, 9);
          ctx.fill();
          ctx.stroke();
        }
      }

      // Curve midpoint handle for arrows/lines
      if (this.selectedIds.size === 1 && (el.tool === 'arrow' || el.tool === 'line')) {
        const mid = this.getArrowMidpoint(el);
        ctx.setLineDash([]);
        ctx.fillStyle = '#38bdf8';
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(mid.x, mid.y, 6, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      }
    }
    ctx.restore();
  }

  // --------------------------------------------------------------------------
  // Laser Pointer Fading Animation (Local & Live Share)
  // --------------------------------------------------------------------------
  addRemoteLaserPoint(pt, color = '#38bdf8') {
    const now = Date.now();
    let trail = this.laserTrails.find(t => t.remote && (now - t.lastUpdate < 300));
    if (!trail) {
      trail = { points: [], color, remote: true, lastUpdate: now };
      this.laserTrails.push(trail);
    }
    trail.points.push({ x: pt.x, y: pt.y, t: now });
    trail.lastUpdate = now;
    this.startLaserLoop();
  }

  startLaserLoop() {
    if (this.laserAnimFrame) return;
    const tick = () => {
      const now = Date.now();
      const lifetime = 1300; // 1.3s fade out
      for (const trail of this.laserTrails) {
        trail.points = trail.points.filter(p => (now - p.t) < lifetime);
      }
      this.laserTrails = this.laserTrails.filter(t => t.points.length > 0);
      this.render();
      if (this.laserTrails.length > 0) {
        this.laserAnimFrame = requestAnimationFrame(tick);
      } else {
        this.laserAnimFrame = null;
      }
    };
    this.laserAnimFrame = requestAnimationFrame(tick);
  }

  drawLaserTrails() {
    const ctx = this.ctx;
    const now = Date.now();
    const lifetime = 1300;

    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    for (const trail of this.laserTrails) {
      const pts = trail.points;
      if (pts.length < 2) continue;
      for (let i = 1; i < pts.length; i++) {
        const age = now - pts[i].t;
        const alpha = Math.max(0, 1 - age / lifetime);
        ctx.beginPath();
        ctx.strokeStyle = trail.color || '#f43f5e';
        ctx.globalAlpha = alpha * 0.9;
        ctx.lineWidth = Math.max(2, alpha * 7);
        ctx.shadowColor = trail.color || '#f43f5e';
        ctx.shadowBlur = 12;
        ctx.moveTo(pts[i - 1].x, pts[i - 1].y);
        ctx.lineTo(pts[i].x, pts[i].y);
        ctx.stroke();
      }
      // Bright dot at laser tip
      const tip = pts[pts.length - 1];
      ctx.beginPath();
      ctx.fillStyle = '#ffffff';
      ctx.globalAlpha = 0.95;
      ctx.arc(tip.x, tip.y, 4, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  // --------------------------------------------------------------------------
  // History (Undo / Redo), Layers, Duplicate, Delete, Kanban Integration
  // --------------------------------------------------------------------------
  pushHistory() {
    this.undoStack.push(JSON.stringify(this.strokes));
    if (this.undoStack.length > this.maxHistory) this.undoStack.shift();
    this.redoStack = [];
  }

  undo() {
    if (this.undoStack.length === 0) return false;
    this.redoStack.push(JSON.stringify(this.strokes));
    this.strokes = JSON.parse(this.undoStack.pop());
    this.selectedIds.clear();
    this.saveToCard();
    this.render();
    this.syncPropertiesPanel();
    return true;
  }

  redo() {
    if (this.redoStack.length === 0) return false;
    this.undoStack.push(JSON.stringify(this.strokes));
    this.strokes = JSON.parse(this.redoStack.pop());
    this.selectedIds.clear();
    this.saveToCard();
    this.render();
    this.syncPropertiesPanel();
    return true;
  }

  clear() {
    if (this.strokes.length === 0) return;
    this.pushHistory();
    this.strokes = [];
    this.selectedIds.clear();
    this.saveToCard();
    this.render();
  }

  deleteSelected() {
    if (this.selectedIds.size === 0) return;
    this.pushHistory();
    this.strokes = this.strokes.filter(s => !this.selectedIds.has(s.id));
    this.selectedIds.clear();
    this.saveToCard();
    this.render();
    this.syncPropertiesPanel();
  }

  duplicateSelected() {
    const sel = this.getSelectedElements();
    if (sel.length === 0) return;
    this.pushHistory();
    this.selectedIds.clear();
    for (const orig of sel) {
      const copy = JSON.parse(JSON.stringify(orig));
      copy.id = 'el-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 6);
      copy.seed = Math.floor(Math.random() * 100000);
      this.translateElement(copy, orig, 28, 28);
      this.strokes.push(copy);
      this.selectedIds.add(copy.id);
    }
    this.saveToCard();
    this.render();
  }

  changeLayer(direction) {
    if (this.selectedIds.size === 0) return;
    this.pushHistory();
    const selected = this.strokes.filter(s => this.selectedIds.has(s.id));
    const others = this.strokes.filter(s => !this.selectedIds.has(s.id));

    if (direction === 'front') {
      this.strokes = [...others, ...selected];
    } else if (direction === 'back') {
      this.strokes = [...selected, ...others];
    } else if (direction === 'forward') {
      for (let i = this.strokes.length - 2; i >= 0; i--) {
        if (this.selectedIds.has(this.strokes[i].id) && !this.selectedIds.has(this.strokes[i + 1].id)) {
          [this.strokes[i], this.strokes[i + 1]] = [this.strokes[i + 1], this.strokes[i]];
        }
      }
    } else if (direction === 'backward') {
      for (let i = 1; i < this.strokes.length; i++) {
        if (this.selectedIds.has(this.strokes[i].id) && !this.selectedIds.has(this.strokes[i - 1].id)) {
          [this.strokes[i], this.strokes[i - 1]] = [this.strokes[i - 1], this.strokes[i]];
        }
      }
    }
    this.saveToCard();
    this.render();
  }

  convertSelectedToKanbanCard() {
    const sel = this.getSelectedElements();
    if (sel.length === 0 || !window.store) return;
    const textCandidate = sel.map(s => (s.text || '').trim()).filter(Boolean).join(' — ');
    const defaultTitle = textCandidate || 'Neue Aufgabe aus Whiteboard';
    const title = prompt('Titel für die neue Kanban-Karte:', defaultTitle);
    if (!title || !title.trim()) return;

    const firstCol = window.store.data.columns[0];
    if (firstCol) {
      window.store.addCard(firstCol.id, title.trim());
      if (window.kanbanApp) window.kanbanApp.render();
      if (window.mindmapApp) {
        window.mindmapApp.showToast(`📌 Kanban-Karte "${title.trim()}" erstellt!`);
      }
    }
  }

  // --------------------------------------------------------------------------
  // Element Library ("Bibliothek" Templates + Custom Saved Items)
  // --------------------------------------------------------------------------
  getBuiltInTemplates() {
    const defaultStroke = this.canvasTheme === 'light' ? '#1e293b' : '#e2e8f0';
    return [
      {
        id: 'tpl-sticky',
        name: 'Sticky Note',
        icon: '📝',
        elements: [
          { tool: 'rect', x: 0, y: 0, w: 200, h: 150, color: '#f59e0b', bgColor: 'rgba(245,158,11,0.22)', size: 3, strokeStyle: 'solid', fontFamily: 'hand', sketch: true, text: 'Notiz / Idee...' }
        ]
      },
      {
        id: 'tpl-list-card',
        name: 'Bestenliste / Box',
        icon: '📋',
        elements: [
          { tool: 'rect', x: 0, y: 0, w: 240, h: 190, color: defaultStroke, bgColor: 'transparent', size: 3, strokeStyle: 'solid', fontFamily: 'hand', sketch: true, text: 'Liste\n1. Punkt A\n2. Punkt B\n3. Punkt C' },
          { tool: 'rect', x: 20, y: 140, w: 180, h: 32, color: '#94a3b8', bgColor: 'transparent', size: 2, strokeStyle: 'dashed', fontFamily: 'hand', sketch: true, text: '' }
        ]
      },
      {
        id: 'tpl-flowchart',
        name: 'Flowchart Entscheidung',
        icon: '🔀',
        elements: [
          { tool: 'diamond', x: 0, y: 0, w: 170, h: 120, color: '#6366f1', bgColor: 'rgba(99,102,241,0.18)', size: 3, strokeStyle: 'solid', fontFamily: 'hand', sketch: true, text: 'Bedingung?' },
          { tool: 'arrow', startX: 170, startY: 60, endX: 250, endY: 60, color: '#10b981', size: 3, strokeStyle: 'solid', sketch: true },
          { tool: 'rect', x: 255, y: 25, w: 140, h: 70, color: '#10b981', bgColor: 'rgba(16,185,129,0.16)', size: 3, strokeStyle: 'solid', fontFamily: 'hand', sketch: true, text: 'Ja -> Aktion' }
        ]
      },
      {
        id: 'tpl-wireframe',
        name: 'UI Wireframe Box',
        icon: '🖥️',
        elements: [
          { tool: 'rect', x: 0, y: 0, w: 280, h: 180, color: defaultStroke, bgColor: 'rgba(56,189,248,0.08)', size: 3, strokeStyle: 'solid', fontFamily: 'sans', sketch: true, text: '' },
          { tool: 'line', startX: 0, startY: 36, endX: 280, endY: 36, color: defaultStroke, size: 2, strokeStyle: 'solid', sketch: true },
          { tool: 'text', x: 14, y: 6, w: 200, h: 28, color: defaultStroke, fontFamily: 'sans', text: '● ● ●   App Screen' }
        ]
      },
      {
        id: 'tpl-pros-cons',
        name: 'Pro / Contra',
        icon: '⚖️',
        elements: [
          { tool: 'rect', x: 0, y: 0, w: 180, h: 160, color: '#10b981', bgColor: 'rgba(16,185,129,0.15)', size: 3, strokeStyle: 'solid', fontFamily: 'hand', sketch: true, text: '✅ Pro\n• Schnell\n• Sicher' },
          { tool: 'rect', x: 200, y: 0, w: 180, h: 160, color: '#ef4444', bgColor: 'rgba(239,68,68,0.15)', size: 3, strokeStyle: 'solid', fontFamily: 'hand', sketch: true, text: '❌ Contra\n• Aufwand' }
        ]
      },
      {
        id: 'tpl-server-arch',
        name: 'Server / API Knoten',
        icon: '🌐',
        elements: [
          { tool: 'ellipse', x: 0, y: 0, w: 140, h: 90, color: '#38bdf8', bgColor: 'rgba(56,189,248,0.16)', size: 3, strokeStyle: 'solid', fontFamily: 'mono', sketch: true, text: 'Client' },
          { tool: 'arrow', startX: 145, startY: 45, endX: 225, endY: 45, color: '#38bdf8', size: 3, strokeStyle: 'solid', sketch: true },
          { tool: 'rect', x: 230, y: 5, w: 150, h: 80, color: '#6366f1', bgColor: 'rgba(99,102,241,0.16)', size: 3, strokeStyle: 'solid', fontFamily: 'mono', sketch: true, text: 'API Server' }
        ]
      }
    ];
  }

  getCustomLibrary() {
    try {
      const raw = localStorage.getItem('sunveil_canvas_library');
      return raw ? JSON.parse(raw) : [];
    } catch (e) {
      return [];
    }
  }

  saveSelectionToLibrary() {
    const sel = this.getSelectedElements();
    if (sel.length === 0) {
      if (window.mindmapApp) window.mindmapApp.showToast('Bitte zuerst ein Element auswählen.');
      return;
    }
    const name = prompt('Name für das Bibliothek-Element:', 'Meine Vorlage');
    if (!name || !name.trim()) return;

    // Normalize coordinates relative to top-left of selection
    let minX = Infinity, minY = Infinity;
    for (const s of sel) {
      const b = this.getBoundingBox(s);
      if (b) { minX = Math.min(minX, b.x); minY = Math.min(minY, b.y); }
    }
    const cloned = sel.map(orig => {
      const c = JSON.parse(JSON.stringify(orig));
      this.translateElement(c, orig, -minX, -minY);
      return c;
    });

    const lib = this.getCustomLibrary();
    lib.unshift({ id: 'custom-' + Date.now(), name: name.trim(), icon: '⭐', elements: cloned, custom: true });
    localStorage.setItem('sunveil_canvas_library', JSON.stringify(lib));
    if (window.mindmapApp) {
      window.mindmapApp.renderLibraryDrawer();
      window.mindmapApp.showToast(`⭐ "${name.trim()}" in Bibliothek gespeichert!`);
    }
  }

  deleteCustomLibraryItem(id) {
    const lib = this.getCustomLibrary().filter(item => item.id !== id);
    localStorage.setItem('sunveil_canvas_library', JSON.stringify(lib));
    if (window.mindmapApp) window.mindmapApp.renderLibraryDrawer();
  }

  insertTemplate(template) {
    if (!template || !Array.isArray(template.elements) || !window.mindmapApp) return;
    const center = window.mindmapApp.screenToWorld(window.innerWidth / 2, window.innerHeight / 2);
    this.pushHistory();
    this.selectedIds.clear();

    for (const item of template.elements) {
      const el = this.normalizeStroke(JSON.parse(JSON.stringify(item)));
      el.id = 'el-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 6);
      el.seed = Math.floor(Math.random() * 100000);
      this.translateElement(el, item, center.x - 100, center.y - 70);
      this.strokes.push(el);
      this.selectedIds.add(el.id);
    }

    window.mindmapApp.setActiveTool('select');
    this.saveToCard();
    this.render();
    this.syncPropertiesPanel();
  }

  // --------------------------------------------------------------------------
  // Properties Panel UI Sync
  // --------------------------------------------------------------------------
  syncPropertiesPanel() {
    const panel = document.getElementById('canvas-properties-panel');
    if (!panel) return;

    const show = this.selectedIds.size > 0 || (this.isDrawMode() && this.currentTool !== 'eraser' && this.currentTool !== 'laser');
    panel.classList.toggle('visible', show);

    const activeEl = this.selectedIds.size === 1 ? this.getSelectedElements()[0] : null;
    const curStroke = activeEl ? activeEl.color : this.strokeColor;
    const curBg = activeEl ? (activeEl.bgColor || 'transparent') : this.bgColor;
    const curSize = activeEl ? activeEl.size : this.strokeSize;
    const curDash = activeEl ? (activeEl.strokeStyle || 'solid') : this.strokeStyle;
    const curFont = activeEl ? (activeEl.fontFamily || 'hand') : this.fontFamily;
    const curOpacity = Math.round(((activeEl && activeEl.opacity !== undefined) ? activeEl.opacity : this.opacity) * 100);

    panel.querySelectorAll('#prop-stroke-swatches .swatch-btn').forEach(b => {
      b.classList.toggle('active', b.dataset.stroke === curStroke);
    });
    panel.querySelectorAll('#prop-bg-swatches .swatch-btn').forEach(b => {
      b.classList.toggle('active', b.dataset.bg === curBg);
    });
    panel.querySelectorAll('#prop-stroke-widths .prop-chip').forEach(b => {
      b.classList.toggle('active', parseInt(b.dataset.size, 10) === curSize);
    });
    panel.querySelectorAll('#prop-stroke-styles .prop-chip').forEach(b => {
      b.classList.toggle('active', b.dataset.dash === curDash);
    });
    panel.querySelectorAll('#prop-font-families .prop-chip').forEach(b => {
      b.classList.toggle('active', b.dataset.font === curFont);
    });

    const slider = document.getElementById('prop-opacity-slider');
    const opLabel = document.getElementById('prop-opacity-val');
    if (slider) slider.value = curOpacity;
    if (opLabel) opLabel.textContent = `${curOpacity}%`;
  }

  saveToCard() {
    if (!this.cardId || !window.store) return;
    const card = window.store.getCard(this.cardId);
    if (card && card.mindmap) {
      card.mindmap.drawings = this.strokes;
      card.updatedAt = Date.now();
      window.store.save();
    }
  }
}

window.whiteboard = new WhiteboardEngine();
