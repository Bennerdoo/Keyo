'use strict';

const fs   = require('fs');
const path = require('path');
const { RGA } = require('./crdt');

const DATA_DIR        = path.join(__dirname, '..', 'data', 'rooms');
const SAVE_DEBOUNCE   = 2000;   // ms — debounce writes to disk
const EVICT_DELAY     = 10000;  // ms — evict empty room from memory

// ──────────────────────────────────────────────
// Room — per-document state + connected clients
// ──────────────────────────────────────────────
class Room {
  constructor(roomId, rga) {
    this.roomId  = roomId;
    this.rga     = rga ?? new RGA();
    this.clients = new Map(); // userId → { ws, displayName, color }
    this._saveTimer = null;
  }

  addClient(userId, ws, info) { this.clients.set(userId, { ws, ...info }); }
  removeClient(userId)        { this.clients.delete(userId); }

  getPresence() {
    return [...this.clients.entries()].map(([userId, c]) => ({
      userId, displayName: c.displayName, color: c.color
    }));
  }

  broadcast(msg, excludeId = null) {
    const raw = JSON.stringify(msg);
    for (const [uid, c] of this.clients) {
      if (uid === excludeId) continue;
      try { if (c.ws.readyState === 1) c.ws.send(raw); } catch (_) {}
    }
  }

  scheduleSave(saveFn) {
    clearTimeout(this._saveTimer);
    this._saveTimer = setTimeout(() => saveFn(this.roomId), SAVE_DEBOUNCE);
  }
}

// ──────────────────────────────────────────────
// RoomManager — lifecycle + disk persistence
// ──────────────────────────────────────────────
class RoomManager {
  constructor() {
    this.rooms = new Map();
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }

  _filePath(roomId) {
    const safe = roomId.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64);
    return path.join(DATA_DIR, `${safe}.json`);
  }

  getOrCreate(roomId) {
    if (this.rooms.has(roomId)) return this.rooms.get(roomId);

    let rga;
    const fp = this._filePath(roomId);
    if (fs.existsSync(fp)) {
      try {
        const saved = JSON.parse(fs.readFileSync(fp, 'utf8'));
        rga = RGA.fromSerialized(saved.crdt);
        console.log(`[Room] Loaded "${roomId}" (${rga.getText().length} chars)`);
      } catch (e) {
        console.error(`[Room] Failed to load "${roomId}":`, e.message);
        rga = new RGA();
      }
    } else {
      rga = new RGA();
      console.log(`[Room] Created "${roomId}"`);
    }

    const room = new Room(roomId, rga);
    this.rooms.set(roomId, room);
    return room;
  }

  save(roomId) {
    const room = this.rooms.get(roomId);
    if (!room) return;
    try {
      fs.writeFileSync(
        this._filePath(roomId),
        JSON.stringify({ roomId, updatedAt: new Date().toISOString(), crdt: room.rga.serialize() }, null, 2),
        'utf8'
      );
    } catch (e) { console.error(`[Room] Save failed "${roomId}":`, e.message); }
  }

  evictIfEmpty(roomId) {
    const room = this.rooms.get(roomId);
    if (!room || room.clients.size > 0) return;
    this.save(roomId);
    this.rooms.delete(roomId);
    console.log(`[Room] Evicted empty room "${roomId}"`);
  }
}

module.exports = { RoomManager, EVICT_DELAY };
