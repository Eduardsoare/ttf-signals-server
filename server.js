require('dotenv').config();

const express = require('express');
const http = require('http');
const cors = require('cors');
const path = require('path');
const { WebSocketServer } = require('ws');

const db = require('./db');
const discordReader = require('./discord/signalReader');
const licenseRoutes = require('./routes/license');
const adminRoutes = require('./routes/admin');

const PORT = process.env.PORT || 3000;
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'admin123';

const app = express();
const server = http.createServer(app);

// ── Middleware ──────────────────────────────────────────────────
app.use(cors());
app.use(express.json());

// ── Routes ──────────────────────────────────────────────────────
app.use('/api/license', licenseRoutes);
app.use('/api/admin', adminRoutes);

// Serve admin dashboard
app.use(express.static(path.join(__dirname, 'frontend')));

// Catch-all → admin dashboard
app.get('*', (req, res) => {
  res.sendFile(path.join(__dirname, 'frontend', 'index.html'));
});

// ── WebSocket Server ─────────────────────────────────────────────
// MT5 EA connects here to receive real-time signals
const wss = new WebSocketServer({ server, path: '/ws' });

/** @type {Map<string, WebSocket>} Map<licenseKey, WebSocket> */
const connectedEAs = new Map();

wss.on('connection', (ws, req) => {
  let licenseKey = null;
  let pingInterval = null;

  console.log(`[WS] New connection from ${req.socket.remoteAddress}`);

  ws.on('message', (data) => {
    try {
      const msg = JSON.parse(data.toString());

      // First message must be a handshake with the license key
      if (msg.type === 'handshake' && msg.licenseKey) {
        const result = db.validateLicense(msg.licenseKey.toUpperCase());
        if (!result.valid) {
          ws.send(JSON.stringify({ type: 'error', code: 'INVALID_KEY' }));
          ws.close();
          return;
        }

        licenseKey = msg.licenseKey.toUpperCase();
        connectedEAs.set(licenseKey, ws);

        ws.send(JSON.stringify({
          type: 'handshake_ok',
          state: result.state,
          connectedAt: new Date().toISOString(),
        }));

        console.log(`[WS] EA connected: ${licenseKey} (${Object.keys(connectedEAs).length} total)`);

        // Start ping to keep connection alive
        pingInterval = setInterval(() => {
          if (ws.readyState === ws.OPEN) {
            ws.ping();
          }
        }, 30_000);

        return;
      }

      // Pong response
      if (msg.type === 'pong') return;

      // EA → server messages (future use: position updates, etc.)
      if (msg.type === 'position_update') {
        console.log(`[WS] Position update from ${licenseKey}:`, msg.data);
      }

    } catch (err) {
      console.error('[WS] Bad message:', err.message);
    }
  });

  ws.on('close', () => {
    if (licenseKey) {
      connectedEAs.delete(licenseKey);
      console.log(`[WS] EA disconnected: ${licenseKey} (${Object.keys(connectedEAs).length} remaining)`);
    }
    if (pingInterval) clearInterval(pingInterval);
  });

  ws.on('error', (err) => {
    console.error(`[WS] Error for ${licenseKey}: ${err.message}`);
  });

  ws.on('pong', () => {}); // responder to server pings
});

// ── Signal Broadcasting ──────────────────────────────────────────
// Push a parsed signal to all connected EAs with AUTOMATIC state
function broadcastSignal(signal) {
  let sent = 0;
  for (const [key, ws] of connectedEAs) {
    const result = db.validateLicense(key);
    if (result.valid && result.state === 'AUTOMATIC') {
      if (ws.readyState === ws.OPEN) {
        ws.send(JSON.stringify({ type: 'signal', ...signal }));
        sent++;
      }
    }
  }
  console.log(`[Signal] Broadcast to ${sent} AUTOMATIC EA(s)`);
  return sent;
}

// Broadcast a "CLOSE ALL" command
function broadcastCloseAll(reason) {
  let sent = 0;
  for (const [key, ws] of connectedEAs) {
    const result = db.validateLicense(key);
    if (result.valid && result.state !== 'CLOSED') {
      if (ws.readyState === ws.OPEN) {
        ws.send(JSON.stringify({ type: 'close_all', reason: reason || 'admin' }));
        sent++;
      }
    }
  }
  console.log(`[Signal] Close-all broadcast to ${sent} EA(s)`);
  return sent;
}

// ── Discord Signal Handler ──────────────────────────────────────
function handleDiscordSignal(signal, message) {
  // Log it
  db.logSignal({
    direction: signal.direction,
    entry: signal.entryMin && signal.entryMax
      ? `${signal.entryMin}-${signal.entryMax}`
      : null,
    sl: signal.sl,
    tp1: signal.tp1,
    tp2: signal.tp2,
    tp3: signal.tp3,
    tp4: signal.tp4,
    raw_message: signal.raw,
  });

  if (signal.isClose) {
    broadcastCloseAll('discord_signal');
    return;
  }

  broadcastSignal(signal);
}

// ── Init ────────────────────────────────────────────────────────
async function start() {
  // Init database
  db.initDb();
  console.log('[DB] Initialised');

  // Start HTTP server
  server.listen(PORT, () => {
    console.log(`[Server] Listening on port ${PORT}`);
  });

  // Start Discord reader if configured
  if (process.env.DISCORD_BOT_TOKEN && process.env.DISCORD_SIGNAL_CHANNEL_ID) {
    discordReader.init({
      token: process.env.DISCORD_BOT_TOKEN,
      channelId: process.env.DISCORD_SIGNAL_CHANNEL_ID,
      guildId: process.env.DISCORD_GUILD_ID || '',
      onSignal: handleDiscordSignal,
      onConnectionChange: (connected) => {
        console.log(`[Discord] Connection status: ${connected}`);
      },
    });
  } else {
    console.log('[Discord] No DISCORD_BOT_TOKEN or DISCORD_SIGNAL_CHANNEL_ID — Discord reader disabled');
  }

  // Graceful shutdown
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

function shutdown() {
  console.log('[Server] Shutting down...');
  discordReader.destroy();
  wss.close();
  server.close(() => {
    console.log('[Server] Bye');
    process.exit(0);
  });
}

start();
