/**
 * app.js — Keyo collaborative editor orchestrator
 *
 * Flow:
 *  1. Join screen → user enters name + room → URL hash updated
 *  2. WSClient connects → receives 'init' with full CRDT + presence
 *  3. beforeinput on <textarea> → generates CRDT ops → sends to server
 *  4. Remote ops → applied to local CRDT → textarea re-rendered
 *  5. cursor events throttled to 30 fps → CursorOverlay updated
 */

// ── Constants ────────────────────────────────────────────────────────────────
const WS_URL        = `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}`;
const CURSOR_THROTTLE = 33; // ms (~30 fps)

// ── State ────────────────────────────────────────────────────────────────────
let rga        = null;
let ws         = null;
let overlay    = null;
let mySiteId   = null;
let myColor    = null;
let myClock    = 0;
let roomId     = null;

// Throttle cursor broadcasts
let cursorTimer   = null;
let pendingCursor = null;

// ── DOM refs (populated after join) ─────────────────────────────────────────
let editorEl    = null;
let overlayEl   = null;
let presenceEl  = null;
let statusDot   = null;
let statusText  = null;
let charCountEl = null;
let userCountEl = null;

// ── Helpers ──────────────────────────────────────────────────────────────────
function genId() {
  return 'u_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 7);
}

function nextClock() { return ++myClock; }

// ── CRDT ↔ Editor sync ───────────────────────────────────────────────────────
function renderEditor() {
  const text   = rga.getText();
  const sel    = { s: editorEl.selectionStart, e: editorEl.selectionEnd };
  editorEl.value = text;
  editorEl.setSelectionRange(sel.s, sel.e);
  if (charCountEl) charCountEl.textContent = `${text.length} chars`;
}

/**
 * Apply a remote op and re-render.
 * Adjusts cursor position to avoid jumping when ops land before caret.
 */
function applyRemoteOp(op) {
  const prevLen = editorEl.value.length;
  const sel     = { s: editorEl.selectionStart, e: editorEl.selectionEnd };

  rga.apply(op);
  const text    = rga.getText();
  const delta   = text.length - prevLen; // +1 insert, -1 delete

  // Determine logical index of the affected character
  let affectedIdx = null;
  if (op.type === 'insert') {
    // Where in the visible sequence did it land?
    const chars = rga.getChars();
    const found = chars.findIndex(c => c.id.clock === op.id.clock && c.id.siteId === op.id.siteId);
    affectedIdx = found;
  } else if (op.type === 'delete') {
    // We can't find it after deletion — use heuristic: check chars before deletion
    affectedIdx = null;
  }

  // Shift selections that are after the affected index
  let ns = sel.s, ne = sel.e;
  if (affectedIdx !== null && delta !== 0) {
    if (sel.s > affectedIdx) ns = Math.max(0, sel.s + delta);
    if (sel.e > affectedIdx) ne = Math.max(0, sel.e + delta);
  }

  editorEl.value = text;
  editorEl.setSelectionRange(ns, ne);
  if (charCountEl) charCountEl.textContent = `${text.length} chars`;
}

// ── beforeinput handler: convert user gestures → CRDT ops ───────────────────
function handleBeforeInput(e) {
  e.preventDefault();
  const type = e.inputType;
  let ss = editorEl.selectionStart;
  let se = editorEl.selectionEnd;

  const ops = [];

  // Helper: delete a range [from, to)
  function deleteRange(from, to) {
    const chars = rga.getChars();
    for (let i = to - 1; i >= from; i--) {
      if (chars[i]) {
        const op = { type: 'delete', id: chars[i].id };
        rga.apply(op);
        ops.push(op);
      }
    }
  }

  // Helper: insert chars at logical position pos
  function insertAt(pos, text) {
    for (const ch of text) {
      const id      = { clock: nextClock(), siteId: mySiteId };
      const afterId = rga.idBeforePos(pos);
      const op      = { type: 'insert', id, afterId, char: ch };
      rga.apply(op);
      ops.push(op);
      pos++;
    }
  }

  if (type === 'insertText' || type === 'insertCompositionText') {
    if (ss !== se) deleteRange(ss, se);
    insertAt(Math.min(ss, se), e.data ?? '');
    const newPos = Math.min(ss, se) + (e.data?.length ?? 0);
    editorEl.value = rga.getText();
    editorEl.setSelectionRange(newPos, newPos);

  } else if (type === 'insertLineBreak' || type === 'insertParagraph') {
    if (ss !== se) deleteRange(ss, se);
    insertAt(Math.min(ss, se), '\n');
    const newPos = Math.min(ss, se) + 1;
    editorEl.value = rga.getText();
    editorEl.setSelectionRange(newPos, newPos);

  } else if (type === 'deleteContentBackward') {
    if (ss !== se) { deleteRange(ss, se); editorEl.value = rga.getText(); editorEl.setSelectionRange(Math.min(ss,se), Math.min(ss,se)); }
    else if (ss > 0) { deleteRange(ss - 1, ss); editorEl.value = rga.getText(); editorEl.setSelectionRange(ss - 1, ss - 1); }

  } else if (type === 'deleteContentForward') {
    const len = rga.getText().length;
    if (ss !== se) { deleteRange(ss, se); editorEl.value = rga.getText(); editorEl.setSelectionRange(Math.min(ss,se), Math.min(ss,se)); }
    else if (ss < len) { deleteRange(ss, ss + 1); editorEl.value = rga.getText(); editorEl.setSelectionRange(ss, ss); }

  } else if (type === 'deleteWordBackward') {
    if (ss !== se) { deleteRange(ss, se); editorEl.value = rga.getText(); editorEl.setSelectionRange(Math.min(ss,se), Math.min(ss,se)); }
    else {
      // find word boundary before ss
      const text = rga.getText();
      let i = ss - 1;
      while (i > 0 && /\s/.test(text[i - 1])) i--;
      while (i > 0 && !/\s/.test(text[i - 1])) i--;
      deleteRange(i, ss);
      editorEl.value = rga.getText();
      editorEl.setSelectionRange(i, i);
    }

  } else if (type === 'deleteWordForward') {
    if (ss !== se) { deleteRange(ss, se); editorEl.value = rga.getText(); editorEl.setSelectionRange(Math.min(ss,se), Math.min(ss,se)); }
    else {
      const text = rga.getText();
      let i = se;
      while (i < text.length && /\s/.test(text[i])) i++;
      while (i < text.length && !/\s/.test(text[i])) i++;
      deleteRange(ss, i);
      editorEl.value = rga.getText();
      editorEl.setSelectionRange(ss, ss);
    }

  } else if (type === 'insertFromPaste') {
    const pasteData = e.dataTransfer?.getData('text/plain') ?? '';
    if (ss !== se) deleteRange(ss, se);
    insertAt(Math.min(ss, se), pasteData);
    const newPos = Math.min(ss, se) + pasteData.length;
    editorEl.value = rga.getText();
    editorEl.setSelectionRange(newPos, newPos);

  } else if (type === 'deleteByCut') {
    if (ss !== se) {
      navigator.clipboard?.writeText(rga.getText().slice(ss, se)).catch(() => {});
      deleteRange(ss, se);
      editorEl.value = rga.getText();
      editorEl.setSelectionRange(ss, ss);
    }

  } else {
    // Unhandled inputType — re-render from CRDT to stay consistent
    editorEl.value = rga.getText();
    return;
  }

  if (charCountEl) charCountEl.textContent = `${rga.getText().length} chars`;

  // Broadcast all generated ops
  for (const op of ops) ws.send({ type: 'op', op });
  scheduleCursorBroadcast();
}

// ── Cursor broadcast (throttled) ─────────────────────────────────────────────
function scheduleCursorBroadcast() {
  pendingCursor = { index: editorEl.selectionStart };
  if (cursorTimer) return;
  cursorTimer = setTimeout(() => {
    cursorTimer = null;
    if (pendingCursor) ws.send({ type: 'cursor', position: pendingCursor });
  }, CURSOR_THROTTLE);
}

// ── Presence list ─────────────────────────────────────────────────────────────
function buildUserAvatar(userId, displayName, color) {
  const initials = displayName.split(/\s+/).map(w => w[0]).join('').toUpperCase().slice(0, 2);
  const li = document.createElement('li');
  li.id = `user-${userId}`;
  li.className = 'presence-user';
  li.innerHTML = `
    <div class="avatar" style="background:${color}">${initials}</div>
    <span class="presence-name">${displayName}</span>
    <span class="presence-dot" style="background:${color}"></span>
  `;
  return li;
}

function addUser(userId, displayName, color) {
  if (document.getElementById(`user-${userId}`)) return;
  presenceEl.appendChild(buildUserAvatar(userId, displayName, color));
  updateUserCount();
}

function removeUser(userId) {
  document.getElementById(`user-${userId}`)?.remove();
  overlay?.remove(userId);
  updateUserCount();
}

function updateUserCount() {
  const n = presenceEl.querySelectorAll('.presence-user').length;
  if (userCountEl) userCountEl.textContent = `${n} online`;
}

// ── Status badge ──────────────────────────────────────────────────────────────
function setStatus(state) {
  if (!statusDot) return;
  statusDot.className = 'status-dot ' + state;
  statusText.textContent = state === 'connected' ? 'Connected' : state === 'reconnecting' ? 'Reconnecting…' : 'Disconnected';
}

// ── WebSocket message handler ─────────────────────────────────────────────────
function handleMessage(msg) {
  switch (msg.type) {

    case 'init': {
      mySiteId = msg.userId;
      myColor  = msg.color;
      rga      = RGA.fromSerialized(msg.document);
      editorEl.value = rga.getText();
      if (charCountEl) charCountEl.textContent = `${rga.getText().length} chars`;

      // Self in presence
      const myName = new URLSearchParams(location.search).get('name') ||
                     sessionStorage.getItem('keyo_name') || 'Me';
      addUser(mySiteId, myName + ' (you)', myColor);

      // Remote users already in room
      for (const u of msg.presence) {
        if (u.userId !== mySiteId) addUser(u.userId, u.displayName, u.color);
      }
      break;
    }

    case 'op':
      applyRemoteOp(msg.op);
      break;

    case 'cursor':
      if (overlay && msg.userId !== mySiteId) {
        overlay.update(msg.userId, msg.position.index, msg.displayName, msg.color, editorEl.value.length);
      }
      break;

    case 'join':
      addUser(msg.user.userId, msg.user.displayName, msg.user.color);
      showToast(`${msg.user.displayName} joined`, msg.user.color);
      break;

    case 'leave':
      removeUser(msg.userId);
      break;

    case 'pong':
      break;
  }
}

// ── Toast notifications ───────────────────────────────────────────────────────
function showToast(text, color = '#6366f1') {
  const t = document.createElement('div');
  t.className = 'toast';
  t.style.borderLeftColor = color;
  t.textContent = text;
  document.getElementById('toast-container').appendChild(t);
  requestAnimationFrame(() => t.classList.add('show'));
  setTimeout(() => { t.classList.remove('show'); setTimeout(() => t.remove(), 400); }, 3000);
}

// ── Join flow ─────────────────────────────────────────────────────────────────
function enterEditor(name, room) {
  roomId = room;
  sessionStorage.setItem('keyo_name', name);

  // Stop knob rotation tracking
  document.removeEventListener('mousemove', rotateKnob);

  // Update hash without reloading
  history.replaceState(null, '', `#${room}`);

  document.getElementById('join-screen').style.display  = 'none';
  document.getElementById('editor-screen').style.display = '';

  // DOM refs
  editorEl   = document.getElementById('editor');
  overlayEl  = document.getElementById('cursor-overlay');
  presenceEl = document.getElementById('presence-list');
  statusDot  = document.getElementById('status-dot');
  statusText = document.getElementById('status-text');
  charCountEl = document.getElementById('char-count');
  userCountEl = document.getElementById('user-count');

  document.getElementById('room-id-display').textContent = room;
  document.getElementById('room-id-display-bar').textContent = room;

  // Set up cursor overlay
  overlay = new CursorOverlay(editorEl, overlayEl);

  // Connect WebSocket
  ws = new WSClient(WS_URL, handleMessage, setStatus);

  // After WS opens, send join (WSClient flushes on open)
  ws.send({ type: 'join', roomId: room, userId: genId(), displayName: name });

  // Editor event listeners
  editorEl.addEventListener('beforeinput', handleBeforeInput);
  editorEl.addEventListener('keyup',   scheduleCursorBroadcast);
  editorEl.addEventListener('click',   scheduleCursorBroadcast);
  editorEl.addEventListener('select',  scheduleCursorBroadcast);

  // Share button
  document.getElementById('share-btn').addEventListener('click', () => {
    const url = location.href;
    navigator.clipboard.writeText(url).then(() => showToast('Room link copied!')).catch(() => {
      prompt('Share this link:', url);
    });
  });
}

// ── Boot ──────────────────────────────────────────────────────────────────────
window.addEventListener('DOMContentLoaded', () => {
  const hash = location.hash.slice(1);
  const savedName = sessionStorage.getItem('keyo_name');

  if (hash && savedName) {
    enterEditor(savedName, hash);
    return;
  }

  // Pre-fill room if hash present
  if (hash) document.getElementById('room-input').value = hash;

  // Random room suggestion
  if (!hash) {
    const words = ['aurora','nebula','comet','quasar','photon','zenith','atlas','nova'];
    const rand  = words[Math.floor(Math.random() * words.length)] + '-' + Math.floor(Math.random() * 900 + 100);
    document.getElementById('room-input').value = rand;
  }

  document.getElementById('join-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const name = document.getElementById('name-input').value.trim() || 'Anonymous';
    const room = document.getElementById('room-input').value.trim().replace(/\s+/g, '-') || 'default';
    enterEditor(name, room);
  });

  // ── Knob interactivity ───────────────────────────────────────────────────
  const knob = document.getElementById('knob');
  if (knob) {
    document.addEventListener('mousemove', rotateKnob);
  }
});

function rotateKnob(e) {
  const knob = document.getElementById('knob');
  if (!knob) return;
  const rect = knob.getBoundingClientRect();
  const kx = rect.left + rect.width / 2;
  const ky = rect.top + rect.height / 2;
  const angle = Math.atan2(e.clientY - ky, e.clientX - kx);
  const deg = (angle * 180 / Math.PI) + 90; // Offset by 90 to point at the needle
  knob.style.transform = `rotate(${deg}deg)`;
}
