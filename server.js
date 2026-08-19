/**
 * MOVECOIN — Serveur WebSocket public
 * Babillard + classement + Salle détente multijoueur
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const { WebSocketServer } = require('ws');

const PORT = process.env.PORT || 8765;
const DATA_FILE = path.join(__dirname, 'movecoin_data.json');

let data = { leaderboard: {}, babillard: [] };

// Lounge: id -> { name, x, y, facing, color, bubble, bubbleUntil }
const lounge = new Map();
let nextId = 1;

function load() {
  try {
    if (fs.existsSync(DATA_FILE)) data = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
  } catch (e) {
    console.warn('Load:', e.message);
  }
}
function save() {
  try {
    fs.writeFileSync(DATA_FILE, JSON.stringify(data));
  } catch (e) {
    console.warn('Save:', e.message);
  }
}
load();

const COLORS = ['#00ffb4', '#7b6cff', '#fbbf24', '#ff6b9d', '#67e8f9', '#a78bfa', '#34d399', '#fb923c'];

function loungeSnapshot() {
  const players = [];
  for (const [id, p] of lounge) {
    players.push({
      id,
      name: p.name,
      x: p.x,
      y: p.y,
      facing: p.facing,
      color: p.color,
      bubble: p.bubbleUntil > Date.now() ? p.bubble : '',
    });
  }
  return players;
}

const server = http.createServer((req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return;
  }
  if (req.url === '/ping' || req.url === '/health') {
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    res.end('ok');
    return;
  }
  if (req.url === '/api/leaderboard') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(data.leaderboard));
    return;
  }
  if (req.url === '/api/babillard') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(data.babillard.slice(0, 40)));
    return;
  }
  if (req.url === '/api/lounge') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ count: lounge.size, players: loungeSnapshot() }));
    return;
  }
  if (req.url === '/' || req.url === '/movecoin.html' || req.url === '/index.html') {
    const f = path.join(__dirname, 'movecoin.html');
    if (fs.existsSync(f)) {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(fs.readFileSync(f));
      return;
    }
  }
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  res.end(`<!DOCTYPE html><html><body style="font-family:sans-serif;background:#07070f;color:#e2e8f0;padding:40px">
    <h1 style="color:#00ffb4">⚡ MOVECOIN Server</h1>
    <p>WebSocket actif · Salle détente: ${lounge.size} joueur(s)</p>
    <p><a href="/api/lounge" style="color:#7b6cff">/api/lounge</a> ·
       <a href="/api/babillard" style="color:#7b6cff">/api/babillard</a> ·
       <a href="/ping" style="color:#7b6cff">/ping</a></p>
  </body></html>`);
});

const wss = new WebSocketServer({ server });

function broadcast(obj, except) {
  const msg = JSON.stringify(obj);
  wss.clients.forEach((c) => {
    if (c !== except && c.readyState === 1) c.send(msg);
  });
}

function broadcastLounge() {
  broadcast({ type: 'lounge_state', players: loungeSnapshot() });
}

wss.on('connection', (ws) => {
  ws.playerId = null;
  ws.isAlive = true;
  ws.on('pong', () => {
    ws.isAlive = true;
  });

  ws.send(
    JSON.stringify({
      type: 'init',
      leaderboard: data.leaderboard,
      babillard: data.babillard.slice(0, 40),
      loungeCount: lounge.size,
    })
  );

  ws.on('message', (raw) => {
    let msg;
    try {
      msg = JSON.parse(raw);
    } catch {
      return;
    }

    if (msg.type === 'score') {
      const lvl = String(msg.level ?? 0);
      const entry = {
        name: String(msg.name || 'Anonyme').slice(0, 16),
        score: Number(msg.score) || 0,
        time: Number(msg.time) || 9999,
        date: Date.now(),
      };
      if (!data.leaderboard[lvl]) data.leaderboard[lvl] = [];
      data.leaderboard[lvl].push(entry);
      data.leaderboard[lvl].sort((a, b) => b.score - a.score || a.time - b.time);
      data.leaderboard[lvl] = data.leaderboard[lvl].slice(0, 20);
      save();
      broadcast({ type: 'leaderboard', level: lvl, entries: data.leaderboard[lvl] });
    }

    if (msg.type === 'bab') {
      const entry = {
        author: String(msg.author || 'Anonyme').slice(0, 16),
        text: String(msg.text || '').slice(0, 120),
        time: Date.now(),
      };
      if (!entry.text) return;
      data.babillard.unshift(entry);
      data.babillard = data.babillard.slice(0, 50);
      save();
      broadcast({ type: 'bab', entry });
    }

    if (msg.type === 'get_lb') {
      const lvl = String(msg.level ?? 0);
      ws.send(
        JSON.stringify({
          type: 'leaderboard',
          level: lvl,
          entries: data.leaderboard[lvl] || [],
        })
      );
    }

    // ── Lounge multiplayer ──
    if (msg.type === 'lounge_join') {
      const id = String(nextId++);
      ws.playerId = id;
      const name = String(msg.name || 'Joueur').slice(0, 16);
      const color = COLORS[Math.floor(Math.random() * COLORS.length)];
      lounge.set(id, {
        name,
        x: 200 + Math.random() * 400,
        y: 400,
        facing: 1,
        color,
        bubble: '',
        bubbleUntil: 0,
        ws,
      });
      ws.send(JSON.stringify({ type: 'lounge_you', id, color, name }));
      broadcastLounge();
      broadcast({ type: 'lounge_count', count: lounge.size });
    }

    if (msg.type === 'lounge_leave') {
      if (ws.playerId && lounge.has(ws.playerId)) {
        lounge.delete(ws.playerId);
        ws.playerId = null;
        broadcastLounge();
        broadcast({ type: 'lounge_count', count: lounge.size });
      }
    }

    if (msg.type === 'lounge_move' && ws.playerId && lounge.has(ws.playerId)) {
      const p = lounge.get(ws.playerId);
      if (typeof msg.x === 'number') p.x = Math.max(0, Math.min(2000, msg.x));
      if (typeof msg.y === 'number') p.y = Math.max(0, Math.min(600, msg.y));
      if (msg.facing === 1 || msg.facing === -1) p.facing = msg.facing;
      // throttle broadcast via marking dirty — simple: broadcast every move (ok for small rooms)
      broadcast({
        type: 'lounge_move',
        id: ws.playerId,
        x: p.x,
        y: p.y,
        facing: p.facing,
      }, ws);
    }

    if (msg.type === 'lounge_chat' && ws.playerId && lounge.has(ws.playerId)) {
      const text = String(msg.text || '').slice(0, 80);
      if (!text) return;
      const p = lounge.get(ws.playerId);
      p.bubble = text;
      p.bubbleUntil = Date.now() + 6000;
      broadcast({
        type: 'lounge_chat',
        id: ws.playerId,
        name: p.name,
        text,
        color: p.color,
      });
    }

    if (msg.type === 'lounge_sync') {
      ws.send(JSON.stringify({ type: 'lounge_state', players: loungeSnapshot() }));
    }

    if (msg.type === 'ping') {
      ws.send(JSON.stringify({ type: 'pong' }));
    }
  });

  ws.on('close', () => {
    if (ws.playerId && lounge.has(ws.playerId)) {
      lounge.delete(ws.playerId);
      broadcastLounge();
      broadcast({ type: 'lounge_count', count: lounge.size });
    }
  });
});

setInterval(() => {
  wss.clients.forEach((ws) => {
    if (!ws.isAlive) return ws.terminate();
    ws.isAlive = false;
    try {
      ws.ping();
    } catch {}
  });
}, 30000);

// clear expired bubbles periodically in snapshot is enough

server.listen(PORT, '0.0.0.0', () => {
  console.log(`⚡ MOVECOIN server on port ${PORT}`);
});
