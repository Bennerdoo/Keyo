/**
 * CursorOverlay — renders remote user cursors as floating carets + name labels
 * over a <textarea> using the "mirror-div" pixel-measurement technique.
 */
class CursorOverlay {
  constructor(textarea, overlayEl) {
    this.ta      = textarea;
    this.overlay = overlayEl;
    this.cursors = new Map(); // userId → { wrap, caret, label }
    this._mirror = this._buildMirror();
  }

  _buildMirror() {
    const m = document.createElement('div');
    m.className = 'cursor-mirror';
    document.body.appendChild(m);
    return m;
  }

  /** Return {x, y} pixel offsets of character `idx` inside the textarea. */
  _coords(idx) {
    const ta  = this.ta;
    const cs  = getComputedStyle(ta);
    const m   = this._mirror;

    // Mirror must share all text-affecting styles
    for (const p of [
      'font','fontSize','fontFamily','fontStyle','fontWeight','fontVariant',
      'letterSpacing','wordSpacing','lineHeight','tabSize',
      'paddingTop','paddingRight','paddingBottom','paddingLeft',
      'borderTopWidth','borderRightWidth','borderBottomWidth','borderLeftWidth',
      'boxSizing','wordWrap','overflowWrap','whiteSpace'
    ]) m.style[p] = cs[p];

    const taRect = ta.getBoundingClientRect();
    m.style.width = taRect.width + 'px';

    const text   = ta.value;
    const before = text.slice(0, idx).replace(/</g, '&lt;');
    const after  = text.slice(idx);
    m.innerHTML  = before + '<span id="_cm">&#8203;</span>' + after.replace(/</g, '&lt;');

    const span = m.querySelector('#_cm');
    const sr   = span.getBoundingClientRect();

    return {
      x: sr.left - taRect.left + ta.scrollLeft,
      y: sr.top  - taRect.top  + ta.scrollTop
    };
  }

  update(userId, index, displayName, color, textLength) {
    const safeIdx = Math.max(0, Math.min(index, textLength));
    const pos     = this._coords(safeIdx);

    if (!this.cursors.has(userId)) this._create(userId, displayName, color);
    const { wrap, caret, label } = this.cursors.get(userId);

    caret.style.borderLeftColor = color;
    label.style.background      = color;
    label.textContent           = displayName;
    wrap.style.transform        = `translate(${pos.x}px, ${pos.y}px)`;
    wrap.style.display          = 'block';
  }

  remove(userId) {
    const c = this.cursors.get(userId);
    if (c) { c.wrap.remove(); this.cursors.delete(userId); }
  }

  _create(userId, displayName, color) {
    const wrap  = document.createElement('div');
    wrap.className = 'cursor-wrap';

    const label = document.createElement('div');
    label.className = 'cursor-label';
    label.style.background = color;
    label.textContent = displayName;

    const caret = document.createElement('div');
    caret.className = 'cursor-caret';
    caret.style.borderLeftColor = color;

    wrap.appendChild(label);
    wrap.appendChild(caret);
    this.overlay.appendChild(wrap);
    this.cursors.set(userId, { wrap, caret, label });
  }
}
