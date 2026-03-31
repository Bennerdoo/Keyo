/**
 * WSClient — WebSocket wrapper with exponential-backoff reconnection
 * and an outbound message queue that flushes on reconnect.
 */
class WSClient {
  constructor(url, onMessage, onStatus) {
    this.url       = url;
    this.onMessage = onMessage;
    this.onStatus  = onStatus ?? (() => {});
    this._queue    = [];
    this._delay    = 1000;
    this._ws       = null;
    this._alive    = true;
    this._pingTimer = null;
    this._connect();
  }

  _connect() {
    if (!this._alive) return;
    const ws = new WebSocket(this.url);
    this._ws = ws;

    ws.onopen = () => {
      this._delay = 1000;
      this.onStatus('connected');
      for (const m of this._queue.splice(0)) ws.send(JSON.stringify(m));
      this._startPing();
    };

    ws.onmessage = ({ data }) => {
      try { this.onMessage(JSON.parse(data)); } catch (_) {}
    };

    ws.onclose = () => {
      this._stopPing();
      if (!this._alive) return;
      this.onStatus('reconnecting');
      setTimeout(() => this._connect(), this._delay);
      this._delay = Math.min(this._delay * 2, 30000);
    };

    ws.onerror = () => { /* onclose fires after this */ };
  }

  send(msg) {
    if (this._ws?.readyState === WebSocket.OPEN) {
      this._ws.send(JSON.stringify(msg));
    } else {
      this._queue.push(msg);
    }
  }

  _startPing() {
    this._pingTimer = setInterval(() => this.send({ type: 'ping' }), 20000);
  }
  _stopPing() {
    clearInterval(this._pingTimer);
  }

  destroy() {
    this._alive = false;
    this._stopPing();
    this._ws?.close();
  }
}
