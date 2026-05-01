/**
 * TTF Signals — Discord Signal Reader
 *
 * Connects to Discord via a bot token, joins the VIP signals channel,
 * parses incoming signal messages, and pushes them to the main server.
 *
 * Expected message format:
 *   🔒 VIP SIGNAL
 *   🟢 GOLD SELL          ← or 🔴 GOLD BUY
 *   Entry: 4616 - 4621
 *   SL: 4626
 *   TP1: 4611
 *   TP2: 4606
 *   TP3: 4601
 *   TP4: Hold
 */

const { Client, GatewayIntentBits, TextBasedChannel } = require('discord.js');

let client = null;
let signalChannel = null;
let onSignalCallback = null;
let onConnectionChangeCallback = null;
let reconnectTimeout = null;
let isConnected = false;

const SIGNAL_SIGNATURES = ['VIP SIGNAL', 'GOLD BUY', 'GOLD SELL'];

/**
 * Initialise the Discord client.
 * @param {object} cfg
 * @param {string} cfg.token         — bot token
 * @param {string} cfg.channelId     — VIP signals channel ID
 * @param {string} cfg.guildId       — guild (server) ID
 * @param {function} onSignal        — called with parsed signal object
 * @param {function} onStatusChange  — called with (connected: boolean)
 */
function init({ token, channelId, guildId, onSignal, onConnectionChange }) {
  if (client) {
    client.destroy();
  }

  onSignalCallback = onSignal || (() => {});
  onConnectionChangeCallback = onConnectionChange || (() => {});

  client = new Client({
    intents: [
      GatewayIntentBits.Guilds,
      GatewayIntentBits.GuildMessages,
      GatewayIntentBits.MessageContent,
    ],
  });

  client.once('ready', async () => {
    console.log(`[Discord] Logged in as ${client.user.tag}`);

    // Find the guild and channel
    const guild = await client.guilds.fetch(guildId).catch(() => null);
    if (!guild) {
      console.error(`[Discord] Guild ${guildId} not found. Make sure the bot is in the server.`);
      onConnectionChangeCallback(false);
      return;
    }

    signalChannel = await guild.channels.fetch(channelId).catch(() => null);
    if (!signalChannel) {
      console.error(`[Discord] Channel ${channelId} not found.`);
      onConnectionChangeCallback(false);
      return;
    }

    console.log(`[Discord] Connected to channel: ${signalChannel.name}`);
    isConnected = true;
    onConnectionChangeCallback(true);

    // Purge messages older than 5 minutes so we don't process stale signals on restart
    await purgeStaleMessages(signalChannel);
  });

  client.on('messageCreate', async (message) => {
    // Ignore bots (including ourselves to prevent loops)
    if (message.author.bot) return;

    // Only process the target channel
    if (message.channel.id !== channelId) return;

    const signal = parseSignalMessage(message.content, message.id);
    if (signal) {
      console.log(`[Discord] Signal received: ${signal.direction} XAUUSD SL:${signal.sl} TP1:${signal.tp1}`);
      onSignalCallback(signal, message);
    }
  });

  client.on('messageUpdate', (oldMessage, newMessage) => {
    // Handle signal edits (e.g. "CLOSE" or updated levels)
    if (newMessage.author?.bot) return;
    if (newMessage.channel.id !== channelId) return;

    const signal = parseSignalMessage(newMessage.content, newMessage.id);
    if (signal && signal.isClose) {
      console.log(`[Discord] Signal update (CLOSE): ${newMessage.id}`);
      onSignalCallback(signal, newMessage);
    }
  });

  client.on('disconnect', (event) => {
    console.warn(`[Discord] Disconnected: ${event.code} — reconnecting in 10s`);
    isConnected = false;
    onConnectionChangeCallback(false);
    scheduleReconnect({ token, channelId, guildId });
  });

  client.on('error', (err) => {
    console.error(`[Discord] Error: ${err.message}`);
  });

  client.login(token).catch((err) => {
    console.error(`[Discord] Login failed: ${err.message}`);
    onConnectionChangeCallback(false);
  });
}

function scheduleReconnect(cfg) {
  if (reconnectTimeout) clearTimeout(reconnectTimeout);
  reconnectTimeout = setTimeout(() => {
    console.log('[Discord] Attempting reconnect...');
    init(cfg);
  }, 10_000);
}

/**
 * Parse a Discord message body into a signal object.
 * Returns null if the message doesn't match the expected format.
 *
 * @param {string} content
 * @param {string} messageId
 * @returns {object|null}
 */
function parseSignalMessage(content, messageId) {
  if (!content || typeof content !== 'string') return null;

  // Quick pre-check — must contain at least one signal signature
  const upper = content.toUpperCase();
  const hasSignature = SIGNAL_SIGNATURES.some(s => upper.includes(s));
  if (!hasSignature) return null;

  const lines = content.trim().split('\n').map(l => l.trim()).filter(Boolean);

  let direction = null;
  let entryMin = null;
  let entryMax = null;
  let sl = null;
  let tp1 = null;
  let tp2 = null;
  let tp3 = null;
  let tp4 = null;
  let isClose = false;

  for (const line of lines) {
    const lu = line.toUpperCase();

    // Direction
    if (lu.includes('BUY') && !lu.includes('BUYY')) {
      direction = 'BUY';
    } else if (lu.includes('SELL')) {
      direction = 'SELL';
    }

    // Close signal
    if (lu.includes('CLOSE ALL') || lu === 'CLOSE') {
      isClose = true;
    }

    // Entry range: "Entry: 4616 - 4621" or "Entry: 4616-4621"
    const entryMatch = line.match(/[Ee][Nn][Tt][Rr][Yy]:\s*([0-9.]+)\s*[-–]\s*([0-9.]+)/);
    if (entryMatch) {
      entryMin = parseFloat(entryMatch[1]);
      entryMax = parseFloat(entryMatch[2]);
    }

    // SL: 4626
    const slMatch = line.match(/[Ss][Ll]:\s*([0-9.]+)/);
    if (slMatch) sl = parseFloat(slMatch[1]);

    // TP1–TP3
    for (let i = 1; i <= 3; i++) {
      const tpMatch = line.match(new RegExp(`[Tt][Pp]${i}:\\s*([0-9.]+)`));
      if (tpMatch) {
        if (i === 1) tp1 = parseFloat(tpMatch[1]);
        if (i === 2) tp2 = parseFloat(tpMatch[1]);
        if (i === 3) tp3 = parseFloat(tpMatch[1]);
      }
    }

    // TP4: Hold (or a price)
    const tp4Match = line.match(/[Tt][Pp]4:\s*([0-9.]+|HOLD)/i);
    if (tp4Match) {
      tp4 = tp4Match[1].toUpperCase() === 'HOLD' ? 'HOLD' : parseFloat(tp4Match[1]);
    }
  }

  // Require at least direction + SL + at least one TP
  if (!direction || !sl) return null;

  return {
    messageId,
    direction,
    symbol: 'XAUUSD',
    entryMin: entryMin || null,
    entryMax: entryMax || null,
    sl,
    tp1: tp1 || null,
    tp2: tp2 || null,
    tp3: tp3 || null,
    tp4: tp4 || null,
    isClose,
    raw: content,
    receivedAt: new Date().toISOString(),
  };
}

/**
 * Delete messages older than 5 minutes in the signal channel.
 * Prevents re-processing signals on bot restart.
 */
async function purgeStaleMessages(channel, maxAgeMs = 5 * 60 * 1000) {
  try {
    const fiveMinutesAgo = Date.now() - maxAgeMs;
    const messages = await channel.messages.fetch({ limit: 100 });
    const stale = messages.filter(m => m.createdTimestamp < fiveMinutesAgo && !m.pinned);
    if (stale.size > 0) {
      await channel.bulkDelete(stale);
      console.log(`[Discord] Purged ${stale.size} stale messages`);
    }
  } catch (err) {
    console.warn(`[Discord] Failed to purge stale messages: ${err.message}`);
  }
}

function destroy() {
  if (reconnectTimeout) clearTimeout(reconnectTimeout);
  if (client) {
    client.destroy();
    client = null;
  }
  isConnected = false;
}

function getConnectionStatus() {
  return isConnected && client?.isReady();
}

module.exports = {
  init,
  destroy,
  getConnectionStatus,
  parseSignalMessage,
};
