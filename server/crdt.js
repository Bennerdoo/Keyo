'use strict';

/**
 * RGA (Replicated Growable Array) CRDT for collaborative text editing.
 *
 * Each character carries a unique ID: { clock: number, siteId: string }
 * Operations are commutative, associative, and idempotent → guaranteed convergence.
 *
 * Ordering rule for concurrent inserts at the same position:
 *   Higher clock wins (appears first). Ties broken by siteId lexicographic order (desc).
 */
class RGA {
  constructor() {
    this.HEAD_ID = { clock: -1, siteId: '__head__' };
    this.nodes = new Map(); // "clock:siteId" -> node
    this._put(this.HEAD_ID, { id: this.HEAD_ID, char: null, deleted: false, nextId: null });
  }

  _key(id) { return `${id.clock}:${id.siteId}`; }
  _put(id, node) { this.nodes.set(this._key(id), node); }
  _get(id) { return id ? this.nodes.get(this._key(id)) ?? null : null; }

  /** >0 means id1 should appear BEFORE id2 */
  _cmp(a, b) {
    if (a.clock !== b.clock) return a.clock - b.clock;
    return a.siteId > b.siteId ? 1 : a.siteId < b.siteId ? -1 : 0;
  }

  /** Walk forward from afterId to find the insertion point, respecting concurrent priority. */
  _findSlot(afterId, newId) {
    let cur = this._get(afterId);
    if (!cur) throw new Error(`RGA: unknown node ${this._key(afterId)}`);
    while (cur.nextId) {
      const nxt = this._get(cur.nextId);
      if (!nxt || this._cmp(nxt.id, newId) <= 0) break;
      cur = nxt;
    }
    return cur;
  }

  applyInsert(op) {
    const { id, afterId, char } = op;
    if (this.nodes.has(this._key(id))) return false; // idempotent
    const slot = this._findSlot(afterId, id);
    this._put(id, { id, char, deleted: false, nextId: slot.nextId });
    slot.nextId = id;
    return true;
  }

  applyDelete(op) {
    const node = this._get(op.id);
    if (!node || node.deleted) return false; // idempotent
    node.deleted = true;
    return true;
  }

  apply(op) {
    if (op.type === 'insert') return this.applyInsert(op);
    if (op.type === 'delete') return this.applyDelete(op);
    return false;
  }

  getText() {
    let text = '', cur = this._get(this.HEAD_ID);
    while (cur?.nextId) { cur = this._get(cur.nextId); if (cur && !cur.deleted) text += cur.char; }
    return text;
  }

  /** Returns visible characters as [{ id, char, index }] */
  getChars() {
    const out = []; let cur = this._get(this.HEAD_ID), i = 0;
    while (cur?.nextId) {
      cur = this._get(cur.nextId);
      if (cur && !cur.deleted) out.push({ id: cur.id, char: cur.char, index: i++ });
    }
    return out;
  }

  /** CRDT ID that precedes logical position pos (0 = before all text → HEAD). */
  idBeforePos(pos) {
    if (pos <= 0) return this.HEAD_ID;
    const chars = this.getChars();
    return pos <= chars.length ? chars[pos - 1].id : (chars.at(-1)?.id ?? this.HEAD_ID);
  }

  serialize() {
    const list = [];
    let cur = this._get(this.HEAD_ID);
    while (cur) {
      list.push({ id: cur.id, char: cur.char, deleted: cur.deleted, nextId: cur.nextId });
      if (!cur.nextId) break;
      cur = this._get(cur.nextId);
    }
    return { nodes: list };
  }

  static fromSerialized(data) {
    const rga = new RGA();
    if (!data?.nodes?.length) return rga;
    for (const n of data.nodes) {
      rga.nodes.set(rga._key(n.id), { id: n.id, char: n.char, deleted: n.deleted, nextId: n.nextId });
    }
    return rga;
  }
}

module.exports = { RGA };
