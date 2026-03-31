'use strict';

const express    = require('express');
const http       = require('http');
const { WebSocketServer } = require('ws');
const path       = require('path');
const { RoomManager, EVICT_DELAY } = require('./room-manager');

const PORT       = process.env.PORT || 3001;
const CLIENT_DIR = path.join(__dirname, '..', 'client');

const COLORS = [
  '#FF6B6B','#4ECDC4','#45B7D1','#A78BFA','#FBBF24',
  '#34D399','#F472B6','#60A5FA','#FB923C','#A3E635'
];

const app    = express();
const server = http.createServer(app);
const wss    = new WebSocketServer({ server });
const rooms  = new RoomManager();

app.use(express.static(CLIENT_DIR));
app.get('*', (_req, res) => res.sendFile(path.join(CLIENT_DIR, 'index.html')));

wss.on('connection', (ws) => {
  let userId      = null;
  let currentRoom = null;

  ws.on('message', (raw, isBinary) => {
    if (isBinary) return;
    let msg;
    try { msg = JSON.parse(raw.toString()); } catch { return; }

    switch (msg.type) {

      case 'join': {
        userId = msg.userId || `u_${Date.now()}_${Math.random().toString(36).slice(2,7)}`;
        const displayName = String(msg.displayName || 'Anonymous').slice(0, 32);
        const color       = msg.color || COLORS[Math.floor(Math.random() * COLORS.length)];
        const roomId      = String(msg.roomId || 'default').slice(0, 64);

        const room  = rooms.getOrCreate(roomId);
        currentRoom = room;
        room.addClient(userId, ws, { displayName, color });

        // Send full document state + current presence to the new client
        ws.send(JSON.stringify({
          type: 'init',
          userId,
          color,
          document: room.rga.serialize(),
          presence: room.getPresence()
        }));

        // Announce arrival to others
        room.broadcast({ type: 'join', user: { userId, displayName, color } }, userId);

        console.log(`[WS] "${displayName}" joined "${roomId}" (${room.clients.size} online)`);
        break;
      }

      case 'op': {
        if (!currentRoom || !msg.op?.type) return;
        const applied = currentRoom.rga.apply(msg.op);
        currentRoom.broadcast({ type: 'op', op: msg.op, userId }, userId);
        if (applied) currentRoom.scheduleSave((id) => rooms.save(id));
        break;
      }

      case 'cursor': {
        if (!currentRoom || !userId) return;
        const c = currentRoom.clients.get(userId);
        currentRoom.broadcast({
          type: 'cursor',
          userId,
          displayName : c?.displayName ?? 'Unknown',
          color       : c?.color       ?? '#ffffff',
          position    : msg.position   // { index }
        }, userId);
        break;
      }

      case 'ping':
        ws.send(JSON.stringify({ type: 'pong' }));
        break;
    }
  });

  ws.on('close', () => {
    if (!currentRoom || !userId) return;
    const name = currentRoom.clients.get(userId)?.displayName ?? userId;
    currentRoom.removeClient(userId);
    currentRoom.broadcast({ type: 'leave', userId });
    console.log(`[WS] "${name}" left (${currentRoom.clients.size} remaining)`);
    setTimeout(() => rooms.evictIfEmpty(currentRoom.roomId), EVICT_DELAY);
  });

  ws.on('error', (e) => console.error('[WS] Error:', e.message));
});

server.listen(PORT, () => {
  console.log(`\n🚀  Keyo is running → http://localhost:${PORT}`);
  console.log(`    Open multiple tabs and start collaborating!\n`);
});
