/**
 * Client-side RGA CRDT (browser — no build step required).
 * Identical algorithm to server/crdt.js, exposed as a global class.
 */
class RGA {
  constructor() {
    this.HEAD_ID = { clock: -1, siteId: '__head__' };
    this.nodes   = new Map();
    this._put(this.HEAD_ID, { id: this.HEAD_ID, char: null, deleted: false, nextId: null });
  }

  _key(id)      { return `${id.clock}:${id.siteId}`; }
  _put(id, n)   { this.nodes.set(this._key(id), n); }
  _get(id)      { return id ? (this.nodes.get(this._key(id)) ?? null) : null; }

  _cmp(a, b) {
    if (a.clock !== b.clock) return a.clock - b.clock;
    return a.siteId > b.siteId ? 1 : a.siteId < b.siteId ? -1 : 0;
  }

  _findSlot(afterId, newId) {
    let cur = this._get(afterId);
    if (!cur) throw new Error(`Unknown node: ${this._key(afterId)}`);
    while (cur.nextId) {
      const nxt = this._get(cur.nextId);
      if (!nxt || this._cmp(nxt.id, newId) <= 0) break;
      cur = nxt;
    }
    return cur;
  }

  applyInsert(op) {
    const { id, afterId, char } = op;
    if (this.nodes.has(this._key(id))) return false;
    const slot = this._findSlot(afterId, id);
    this._put(id, { id, char, deleted: false, nextId: slot.nextId });
    slot.nextId = id;
    return true;
  }

  applyDelete(op) {
    const node = this._get(op.id);
    if (!node || node.deleted) return false;
    node.deleted = true;
    return true;
  }

  apply(op) {
    if (op.type === 'insert') return this.applyInsert(op);
    if (op.type === 'delete') return this.applyDelete(op);
    return false;
  }

  getText() {
    let t = '', cur = this._get(this.HEAD_ID);
    while (cur?.nextId) { cur = this._get(cur.nextId); if (cur && !cur.deleted) t += cur.char; }
    return t;
  }

  getChars() {
    const out = []; let cur = this._get(this.HEAD_ID), i = 0;
    while (cur?.nextId) {
      cur = this._get(cur.nextId);
      if (cur && !cur.deleted) out.push({ id: cur.id, char: cur.char, index: i++ });
    }
    return out;
  }

  idBeforePos(pos) {
    if (pos <= 0) return this.HEAD_ID;
    const chars = this.getChars();
    return pos <= chars.length ? chars[pos - 1].id : (chars.at(-1)?.id ?? this.HEAD_ID);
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
