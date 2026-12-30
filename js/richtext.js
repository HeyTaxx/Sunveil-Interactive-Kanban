/**
 * Sunveil Rich Text Utilities - Safe HTML Sanitization & Off-DOM Plain-Text Conversion
 * Preserves copy-pasted formatting (bullet lists, numbered outlines, bold, italic,
 * underline, headings, highlights, colors, links, code, indentation) while stripping
 * unsafe markup and light/dark page-background noise.
 */

(function initSunveilRichText(globalScope) {
  const DROP_SUBTREE_TAGS = new Set([
    'SCRIPT', 'STYLE', 'IFRAME', 'OBJECT', 'EMBED', 'SVG', 'MATH',
    'FORM', 'INPUT', 'TEXTAREA', 'SELECT', 'BUTTON', 'META', 'LINK',
    'BASE', 'TITLE', 'NOSCRIPT', 'HEAD', 'AUDIO', 'VIDEO', 'CANVAS', 'IMG'
  ]);

  const ALLOWED_TAGS = new Set([
    'B', 'STRONG', 'I', 'EM', 'U', 'S', 'DEL', 'STRIKE', 'SUB', 'SUP',
    'MARK', 'CODE', 'PRE', 'BLOCKQUOTE', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6',
    'P', 'DIV', 'SPAN', 'BR', 'HR', 'UL', 'OL', 'LI', 'A', 'DL', 'DT', 'DD',
    'SMALL', 'KBD', 'Q', 'CITE'
  ]);

  const BLOCK_TAGS = new Set([
    'P', 'DIV', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6',
    'BLOCKQUOTE', 'PRE', 'UL', 'OL', 'LI', 'DL', 'DT', 'DD', 'HR'
  ]);

  const SAFE_LIST_TYPES = new Set([
    'disc', 'circle', 'square', 'decimal', 'lower-alpha', 'upper-alpha',
    'lower-roman', 'upper-roman', 'none', '1', 'a', 'A', 'i', 'I'
  ]);

  const NAMED_ACCENT_COLORS = {
    red: [220, 38, 38],
    crimson: [220, 20, 60],
    coral: [255, 127, 80],
    tomato: [255, 99, 71],
    orange: [249, 115, 22],
    gold: [234, 179, 8],
    yellow: [234, 179, 8],
    lime: [132, 204, 22],
    green: [34, 197, 94],
    emerald: [16, 185, 129],
    teal: [20, 184, 166],
    cyan: [6, 182, 212],
    aqua: [6, 182, 212],
    skyblue: [56, 189, 248],
    blue: [59, 130, 246],
    royalblue: [65, 105, 225],
    indigo: [99, 102, 241],
    purple: [168, 85, 247],
    violet: [139, 92, 246],
    magenta: [217, 70, 239],
    fuchsia: [217, 70, 239],
    pink: [236, 72, 153],
    hotpink: [255, 105, 180],
    deeppink: [255, 20, 147],
    brown: [180, 83, 9]
  };

  function escapeHtml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function extractHtmlFragment(rawHtml) {
    const str = String(rawHtml || '');
    const startMarker = '<!--StartFragment-->';
    const endMarker = '<!--EndFragment-->';
    const startIdx = str.indexOf(startMarker);
    if (startIdx !== -1) {
      const from = startIdx + startMarker.length;
      const endIdx = str.indexOf(endMarker, from);
      return endIdx !== -1 ? str.slice(from, endIdx) : str.slice(from);
    }
    return str;
  }

  function parseColorRgb(rawVal) {
    const val = String(rawVal || '').trim().toLowerCase();
    if (!val || val === 'transparent' || val === 'inherit' || val === 'initial' || val === 'unset' || val === 'currentcolor' || val === 'windowtext') {
      return null;
    }
    if (NAMED_ACCENT_COLORS[val]) {
      const [r, g, b] = NAMED_ACCENT_COLORS[val];
      return { r, g, b, a: 1, normalized: val };
    }
    const hex3 = val.match(/^#([0-9a-f]{3})$/);
    if (hex3) {
      const h = hex3[1];
      return {
        r: parseInt(h[0] + h[0], 16),
        g: parseInt(h[1] + h[1], 16),
        b: parseInt(h[2] + h[2], 16),
        a: 1,
        normalized: val
      };
    }
    const hex6 = val.match(/^#([0-9a-f]{6})$/);
    if (hex6) {
      const h = hex6[1];
      return {
        r: parseInt(h.slice(0, 2), 16),
        g: parseInt(h.slice(2, 4), 16),
        b: parseInt(h.slice(4, 6), 16),
        a: 1,
        normalized: val
      };
    }
    const rgbMatch = val.match(/^rgba?\(\s*(\d+(?:\.\d+)?)\s*[,\s]\s*(\d+(?:\.\d+)?)\s*[,\s]\s*(\d+(?:\.\d+)?)(?:\s*[,/]\s*(\d*(?:\.\d+)?)(%)?)?\s*\)$/);
    if (rgbMatch) {
      const r = Math.min(255, Math.max(0, Math.round(parseFloat(rgbMatch[1]))));
      const g = Math.min(255, Math.max(0, Math.round(parseFloat(rgbMatch[2]))));
      const b = Math.min(255, Math.max(0, Math.round(parseFloat(rgbMatch[3]))));
      let a = 1;
      if (rgbMatch[4] !== undefined && rgbMatch[4] !== '') {
        a = parseFloat(rgbMatch[4]);
        if (rgbMatch[5] === '%') a = a / 100;
      }
      if (!Number.isFinite(a) || a < 0.05) return null;
      const out = a < 0.99 ? `rgba(${r}, ${g}, ${b}, ${Math.round(a * 100) / 100})` : `rgb(${r}, ${g}, ${b})`;
      return { r, g, b, a, normalized: out };
    }
    return null;
  }

  function sanitizeColor(rawVal, isBackground) {
    const parsed = parseColorRgb(rawVal);
    if (!parsed) return '';
    const { r, g, b, normalized } = parsed;
    const chroma = Math.max(r, g, b) - Math.min(r, g, b);
    const lum = 0.299 * r + 0.587 * g + 0.114 * b;

    if (isBackground) {
      // Strip white/near-white and dark-mode page backgrounds pasted from docs or websites
      if (chroma < 26 && (lum > 225 || lum < 50)) return '';
      return normalized;
    }

    // Strip default black/dark-gray and white/near-white body text so pasted text remains readable in both Dark and Light canvas themes
    if (chroma < 28 && (lum < 82 || lum > 212)) return '';
    return normalized;
  }

  function clampLengthPx(rawVal, minPx, maxPx) {
    const val = String(rawVal || '').trim().toLowerCase();
    const m = val.match(/^(-?\d+(?:\.\d+)?)(px|pt|em|rem)$/);
    if (!m) return '';
    let n = parseFloat(m[1]);
    const unit = m[2];
    if (!Number.isFinite(n)) return '';
    if (unit === 'pt') n = n * 1.3333;
    else if (unit === 'em' || unit === 'rem') n = n * 13;
    const clamped = Math.round(Math.min(maxPx, Math.max(minPx, n)) * 10) / 10;
    if (clamped <= 0 && minPx === 0) return '';
    return `${clamped}px`;
  }

  function sanitizeFontFamily(rawVal) {
    const val = String(rawVal || '').trim();
    if (!val || /url\s*\(|expression\s*\(|javascript:|@import|[;{}<>]/i.test(val)) return '';
    // Keep meaningful stylistic fonts (serif, mono, cursive, fantasy, display) and drop bloated generic system stacks
    const lower = val.toLowerCase();
    const cleaned = val
      .split(',')
      .map(s => s.trim().replace(/^['"]|['"]$/g, ''))
      .filter(s => s && /^[a-zA-Z0-9\s\-_]+$/.test(s))
      .slice(0, 3);
    if (cleaned.length === 0) return '';
    const genericDefaults = new Set([
      'inter', 'arial', 'helvetica', 'helvetica neue', 'segoe ui', 'roboto',
      'sans-serif', 'system-ui', '-apple-system', 'blinkmacsystemfont', 'calibri', 'aptos'
    ]);
    if (cleaned.every(f => genericDefaults.has(f.toLowerCase()))) return '';
    if (lower.includes('mono') || lower.includes('consolas') || lower.includes('courier')) {
      return cleaned.map(f => (f.includes(' ') ? `'${f}'` : f)).join(', ');
    }
    return cleaned.map(f => (f.includes(' ') ? `'${f}'` : f)).join(', ');
  }

  function sanitizeInlineStyle(rawStyle) {
    if (!rawStyle || typeof rawStyle !== 'string') return '';
    if (/url\s*\(|expression\s*\(|javascript:|@import|behavior\s*:/i.test(rawStyle)) return '';

    const out = [];
    const declarations = rawStyle.split(';');
    for (const decl of declarations) {
      const colonIdx = decl.indexOf(':');
      if (colonIdx === -1) continue;
      const prop = decl.slice(0, colonIdx).trim().toLowerCase();
      const val = decl.slice(colonIdx + 1).replace(/!important/gi, '').trim();
      if (!prop || !val) continue;

      if (prop === 'font-weight') {
        const lower = val.toLowerCase();
        const num = parseInt(lower, 10);
        if (lower === 'bold' || lower === 'bolder' || (Number.isFinite(num) && num >= 600 && num <= 900)) {
          out.push(`font-weight:${Number.isFinite(num) ? num : 700}`);
        }
      } else if (prop === 'font-style') {
        const lower = val.toLowerCase();
        if (lower === 'italic' || lower === 'oblique') {
          out.push(`font-style:${lower}`);
        }
      } else if (prop === 'text-decoration' || prop === 'text-decoration-line') {
        const parts = [];
        if (/\bunderline\b/i.test(val)) parts.push('underline');
        if (/\bline-through\b/i.test(val)) parts.push('line-through');
        if (parts.length > 0) out.push(`text-decoration:${parts.join(' ')}`);
      } else if (prop === 'color') {
        const c = sanitizeColor(val, false);
        if (c) out.push(`color:${c}`);
      } else if (prop === 'background-color' || prop === 'background') {
        const bg = sanitizeColor(val, true);
        if (bg) out.push(`background-color:${bg}`);
      } else if (prop === 'font-size') {
        const sz = clampLengthPx(val, 10, 26);
        // Only keep explicitly larger/smaller sizes so normal body copy inherits card size cleanly
        if (sz && sz !== '13px' && sz !== '14px' && sz !== '15px' && sz !== '16px') {
          out.push(`font-size:${sz}`);
        }
      } else if (prop === 'font-family') {
        const ff = sanitizeFontFamily(val);
        if (ff) out.push(`font-family:${ff}`);
      } else if (prop === 'text-align') {
        const lower = val.toLowerCase();
        if (lower === 'center' || lower === 'right') {
          out.push(`text-align:${lower}`);
        }
      } else if (prop === 'margin-left' || prop === 'padding-left') {
        const px = clampLengthPx(val, 0, 64);
        if (px) out.push(`${prop}:${px}`);
      } else if (prop === 'list-style-type') {
        const lower = val.toLowerCase();
        if (SAFE_LIST_TYPES.has(lower)) out.push(`list-style-type:${lower}`);
      }
    }
    return out.join(';');
  }

  function isGoogleDocsNonBoldWrapper(el) {
    const tag = el.tagName;
    if (tag !== 'B' && tag !== 'STRONG') return false;
    const rawStyle = el.getAttribute('style') || '';
    return /font-weight\s*:\s*(normal|400|300)\b/i.test(rawStyle);
  }

  function sanitizeNode(node, doc) {
    if (node.nodeType === 3) {
      return doc.createTextNode(node.nodeValue || '');
    }
    if (node.nodeType !== 1) {
      return null;
    }

    const tag = node.tagName.toUpperCase();
    if (DROP_SUBTREE_TAGS.has(tag)) {
      return null;
    }

    // Convert Google Docs <b style="font-weight:normal"> wrapper into plain fragment
    if (isGoogleDocsNonBoldWrapper(node)) {
      const frag = doc.createDocumentFragment();
      for (const child of Array.from(node.childNodes)) {
        const cleanChild = sanitizeNode(child, doc);
        if (cleanChild) frag.appendChild(cleanChild);
      }
      return frag;
    }

    // Convert legacy <font color face size> tags to styled <span>
    if (tag === 'FONT') {
      const span = doc.createElement('span');
      const styleParts = [];
      const col = sanitizeColor(node.getAttribute('color'), false);
      if (col) styleParts.push(`color:${col}`);
      const ff = sanitizeFontFamily(node.getAttribute('face'));
      if (ff) styleParts.push(`font-family:${ff}`);
      const sizeAttr = parseInt(node.getAttribute('size'), 10);
      const sizeMap = { 1: '10px', 2: '11px', 4: '15px', 5: '18px', 6: '22px', 7: '26px' };
      if (sizeMap[sizeAttr]) styleParts.push(`font-size:${sizeMap[sizeAttr]}`);
      const existingStyle = sanitizeInlineStyle(node.getAttribute('style'));
      if (existingStyle) styleParts.push(existingStyle);
      if (styleParts.length > 0) span.setAttribute('style', styleParts.join(';'));
      for (const child of Array.from(node.childNodes)) {
        const cleanChild = sanitizeNode(child, doc);
        if (cleanChild) span.appendChild(cleanChild);
      }
      if (!span.hasAttribute('style')) {
        const frag = doc.createDocumentFragment();
        while (span.firstChild) frag.appendChild(span.firstChild);
        return frag;
      }
      return span;
    }

    // Preserve tabular outlines pasted from docs/web without mashing cells together
    if (tag === 'TR') {
      const div = doc.createElement('div');
      let first = true;
      for (const child of Array.from(node.childNodes)) {
        const cleanChild = sanitizeNode(child, doc);
        if (cleanChild) {
          if (!first) div.appendChild(doc.createTextNode(' · '));
          div.appendChild(cleanChild);
          first = false;
        }
      }
      return div;
    }

    // Unwrap unknown container tags (e.g., section, article, main, table, tbody, td)
    if (!ALLOWED_TAGS.has(tag)) {
      const frag = doc.createDocumentFragment();
      for (const child of Array.from(node.childNodes)) {
        const cleanChild = sanitizeNode(child, doc);
        if (cleanChild) frag.appendChild(cleanChild);
      }
      return frag;
    }

    const outEl = doc.createElement(tag.toLowerCase());

    // Copy safe attributes only
    const cleanStyle = sanitizeInlineStyle(node.getAttribute('style'));
    if (cleanStyle) {
      outEl.setAttribute('style', cleanStyle);
    }

    if (tag === 'A') {
      const href = (node.getAttribute('href') || '').trim();
      if (/^(https?:|mailto:)/i.test(href)) {
        outEl.setAttribute('href', href);
        outEl.setAttribute('target', '_blank');
        outEl.setAttribute('rel', 'noopener noreferrer');
      } else {
        // Unsafe link protocol -> unwrap to plain children
        const frag = doc.createDocumentFragment();
        for (const child of Array.from(node.childNodes)) {
          const cleanChild = sanitizeNode(child, doc);
          if (cleanChild) frag.appendChild(cleanChild);
        }
        return frag;
      }
    }

    if (tag === 'OL') {
      const start = parseInt(node.getAttribute('start'), 10);
      if (Number.isFinite(start) && start > 0) outEl.setAttribute('start', String(start));
      const listType = (node.getAttribute('type') || '').trim();
      if (SAFE_LIST_TYPES.has(listType)) outEl.setAttribute('type', listType);
    }

    if (tag === 'UL') {
      const listType = (node.getAttribute('type') || '').trim().toLowerCase();
      if (SAFE_LIST_TYPES.has(listType)) outEl.setAttribute('type', listType);
    }

    for (const child of Array.from(node.childNodes)) {
      const cleanChild = sanitizeNode(child, doc);
      if (cleanChild) outEl.appendChild(cleanChild);
    }

    // Unwrap plain attribute-less <span> to keep stored HTML lean
    if (tag === 'SPAN' && !outEl.hasAttribute('style')) {
      const frag = doc.createDocumentFragment();
      while (outEl.firstChild) frag.appendChild(outEl.firstChild);
      return frag;
    }

    return outEl;
  }

  function wrapOrphanListItems(root, doc) {
    let cur = root.firstChild;
    while (cur) {
      if (cur.nodeType === 1 && cur.tagName === 'LI') {
        const ul = doc.createElement('ul');
        root.insertBefore(ul, cur);
        while (cur && cur.nodeType === 1 && cur.tagName === 'LI') {
          const next = cur.nextSibling;
          ul.appendChild(cur);
          cur = next;
        }
      } else {
        cur = cur.nextSibling;
      }
    }
  }

  function trimInterBlockWhitespace(container, insidePre = false) {
    if (!container || insidePre) return;
    const parentTag = container.tagName ? container.tagName.toUpperCase() : '';
    const isList = parentTag === 'UL' || parentTag === 'OL';
    const children = Array.from(container.childNodes);

    for (const child of children) {
      if (child.nodeType === 3) {
        const val = child.nodeValue || '';
        if (isList && !val.trim()) {
          container.removeChild(child);
          continue;
        }
        if (/^[\r\n\t ]+$/.test(val) && /[\r\n]/.test(val)) {
          const prev = child.previousSibling;
          const next = child.nextSibling;
          const prevIsBlock = !prev || (prev.nodeType === 1 && BLOCK_TAGS.has(prev.tagName.toUpperCase()));
          const nextIsBlock = !next || (next.nodeType === 1 && BLOCK_TAGS.has(next.tagName.toUpperCase()));
          if (prevIsBlock || nextIsBlock) {
            container.removeChild(child);
            continue;
          }
        }
      } else if (child.nodeType === 1) {
        const childTag = child.tagName.toUpperCase();
        trimInterBlockWhitespace(child, childTag === 'PRE' || childTag === 'CODE');
      }
    }
  }

  function sanitizeRichHtml(rawHtml) {
    if (!rawHtml || typeof rawHtml !== 'string') return '';
    if (typeof document === 'undefined') return escapeHtml(rawHtml);

    const fragmentHtml = extractHtmlFragment(rawHtml);
    const tpl = document.createElement('template');
    tpl.innerHTML = fragmentHtml;

    const outRoot = document.createElement('div');
    for (const child of Array.from(tpl.content.childNodes)) {
      const clean = sanitizeNode(child, document);
      if (clean) outRoot.appendChild(clean);
    }

    wrapOrphanListItems(outRoot, document);
    trimInterBlockWhitespace(outRoot, false);

    const plainCheck = (outRoot.textContent || '').replace(/\u00a0/g, ' ').trim();
    if (!plainCheck && !outRoot.querySelector('hr')) {
      return '';
    }
    return outRoot.innerHTML;
  }

  function plainTextToHtml(text) {
    if (!text) return '';
    return escapeHtml(String(text)).replace(/\r\n|\r|\n/g, '<br>');
  }

  function htmlToPlainText(html) {
    if (!html || typeof html !== 'string') return '';
    if (typeof document === 'undefined') {
      return html.replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, '');
    }

    const tpl = document.createElement('template');
    tpl.innerHTML = html;
    const lines = [];

    const walk = (node, listDepth = 0, olCounter = null) => {
      if (node.nodeType === 3) {
        lines.push(node.nodeValue || '');
        return;
      }
      if (node.nodeType !== 1) return;
      const tag = node.tagName.toUpperCase();
      if (DROP_SUBTREE_TAGS.has(tag)) return;

      if (tag === 'BR') {
        lines.push('\n');
        return;
      }
      if (tag === 'HR') {
        lines.push('\n---\n');
        return;
      }
      if (tag === 'UL' || tag === 'OL') {
        const startNum = tag === 'OL' ? (parseInt(node.getAttribute('start'), 10) || 1) : 1;
        const counter = tag === 'OL' ? { value: startNum } : null;
        if (lines.length > 0 && !lines[lines.length - 1].endsWith('\n')) {
          lines.push('\n');
        }
        for (const child of Array.from(node.childNodes)) {
          walk(child, listDepth + 1, counter);
        }
        if (lines.length > 0 && !lines[lines.length - 1].endsWith('\n')) {
          lines.push('\n');
        }
        return;
      }
      if (tag === 'LI') {
        const indent = '  '.repeat(Math.max(0, listDepth - 1));
        const marker = olCounter ? `${olCounter.value++}. ` : '• ';
        if (lines.length > 0 && !lines[lines.length - 1].endsWith('\n')) {
          lines.push('\n');
        }
        lines.push(indent + marker);
        for (const child of Array.from(node.childNodes)) {
          walk(child, listDepth, null);
        }
        if (lines.length > 0 && !lines[lines.length - 1].endsWith('\n')) {
          lines.push('\n');
        }
        return;
      }

      const isBlock = BLOCK_TAGS.has(tag);
      if (isBlock && lines.length > 0 && !lines[lines.length - 1].endsWith('\n')) {
        lines.push('\n');
      }
      for (const child of Array.from(node.childNodes)) {
        walk(child, listDepth, null);
      }
      if (isBlock && lines.length > 0 && !lines[lines.length - 1].endsWith('\n')) {
        lines.push('\n');
      }
    };

    for (const child of Array.from(tpl.content.childNodes)) {
      walk(child, 0, null);
    }

    return lines.join('').replace(/\u00a0/g, ' ').replace(/\n{3,}/g, '\n\n').replace(/^\n+|\n+$/g, '');
  }

  function insertHtmlAtSelection(container, html) {
    if (!container || !html) return false;
    try {
      container.focus();
      const sel = window.getSelection();
      let range = null;
      if (sel && sel.rangeCount > 0) {
        const candidate = sel.getRangeAt(0);
        if (container.contains(candidate.commonAncestorContainer)) {
          range = candidate;
        }
      }

      // Direct Range fragment insertion preserves 100% of sanitized tags/lists/styles
      // (avoids Chromium execCommand('insertHTML') stripping <ul>/<ol>/headings/styles)
      const tpl = document.createElement('template');
      tpl.innerHTML = html;
      const frag = tpl.content;
      const lastNode = frag.lastChild;

      if (!range) {
        container.appendChild(frag);
      } else {
        range.deleteContents();
        range.insertNode(frag);
      }

      if (sel && lastNode) {
        const nextRange = document.createRange();
        nextRange.setStartAfter(lastNode);
        nextRange.collapse(true);
        sel.removeAllRanges();
        sel.addRange(nextRange);
      }
      return true;
    } catch (e) {
      try {
        container.insertAdjacentHTML('beforeend', html);
        return true;
      } catch (fallbackErr) {
        return false;
      }
    }
  }

  const api = {
    escapeHtml,
    extractHtmlFragment,
    sanitizeColor,
    sanitizeInlineStyle,
    sanitizeRichHtml,
    plainTextToHtml,
    htmlToPlainText,
    insertHtmlAtSelection
  };

  if (globalScope) {
    globalScope.SunveilRichText = api;
  }
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
})(typeof window !== 'undefined' ? window : globalThis);
