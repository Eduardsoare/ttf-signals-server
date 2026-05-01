# TTF Signals — License Server

Node.js license server + Discord signal reader for the TTF Signals MT5 add-on.

## Features

- License key management (MANUAL / AUTOMATIC / CLOSED states)
- Discord bot reading VIP signals from a private channel
- WebSocket server pushing signals to connected MT5 EAs
- Admin dashboard
- SQLite database (file-based, no external DB needed)

## Setup

### 1. Clone / copy to Railway

Copy the entire `LICENSE_SERVER/` folder to your Railway project root.

### 2. Set environment variables

| Variable | Description |
|----------|-------------|
| `PORT` | Server port (default: 3000) |
| `ADMIN_PASSWORD` | Password for the admin dashboard |
| `DISCORD_BOT_TOKEN` | Bot token for the signal reader |
| `DISCORD_GUILD_ID` | Discord server ID |
| `DISCORD_SIGNAL_CHANNEL_ID` | Channel ID where signals are posted |

### 3. Deploy

```bash
npm install
npm start
```

Or connect your GitHub repo to Railway — it auto-detects Node.js.

### 4. Open admin dashboard

Visit `https://your-railway-app.railway.app/` and enter your `ADMIN_PASSWORD`.

## Creating Licenses

1. Open the admin dashboard
2. Select a state (MANUAL / AUTOMATIC / CLOSED)
3. Optionally set an expiry date
4. Click **Create License**
5. Copy the generated key and send it to your user

## API Endpoints

### Public (MT5 EA calls these)
```
POST /api/license/validate
Body: { key: "TTF-XXXXXX-XXXXXX-XXXXXX" }
Response: { valid: true/false, state: "MANUAL"|"AUTOMATIC"|"CLOSED", reason?: string }
```

### Admin (dashboard)
```
GET  /api/admin/licenses         — list all licenses
POST /api/admin/license          — create new license
PATCH /api/admin/license/:key/state — change state
DELETE /api/admin/license/:key   — delete license
GET  /api/admin/stats            — dashboard stats
GET  /api/admin/validations      — validation history
GET  /api/admin/signals          — signal history
```

All admin endpoints require header: `X-Admin-Password: yourpassword`

## WebSocket (EA connects here)

URL: `wss://your-railway-app.railway.app/ws`

**Handshake (first message from EA):**
```json
{ "type": "handshake", "licenseKey": "TTF-XXXXXX-XXXXXX-XXXXXX" }
```

**Server → EA (signal):**
```json
{
  "type": "signal",
  "direction": "SELL",
  "symbol": "XAUUSD",
  "entryMin": 4616,
  "entryMax": 4621,
  "sl": 4626,
  "tp1": 4611,
  "tp2": 4606,
  "tp3": 4601,
  "tp4": "HOLD",
  "receivedAt": "2026-04-30T..."
}
```

**Server → EA (close all):**
```json
{ "type": "close_all", "reason": "discord_signal" }
```

## Discord Signal Format

The bot expects messages in this format:

```
🔒 VIP SIGNAL
🟢 GOLD SELL
Entry: 4616 - 4621
SL: 4626
TP1: 4611
TP2: 4606
TP3: 4601
TP4: Hold
```

Supports: `BUY` / `SELL`, `CLOSE` / `CLOSE ALL`, TP4 `HOLD` or a price.
