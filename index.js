const mineflayer = require('mineflayer');
const { Movements, pathfinder } = require('mineflayer-pathfinder');
const express = require('express');
const http = require('http');
const https = require('https');
const path = require('path');
const readline = require('readline');

const cfg = require('./config');
const { log, recent } = require('./log');
const AI = require('./ai');
const Brain = require('./brain');

// ============================================================
// STATE
// ============================================================
const S = {
  bot: null,
  brain: null,
  connected: false,
  startTime: Date.now(),
  spawnedAt: 0,
  attempts: 0,
  totalReconnects: 0,
  lastError: '',
  lastKick: '',
  lastPacket: Date.now(),
  offlineSince: 0,
  lastAlert: 0,
  reconnectTimer: null,
  connectTimer: null,
  watchdog: null,
  ai: null,
  shuttingDown: false
};
const ON_RAILWAY = !!(process.env.RAILWAY_PROJECT_ID || process.env.RAILWAY_ENVIRONMENT_NAME || process.env.RAILWAY_ENVIRONMENT);

// ============================================================
// WEB SERVER (keeps Render awake + live dashboard)
// ============================================================
const app = express();
const PORT = process.env.PORT || 5000;

app.get('/', (req, res) => res.sendFile(path.join(__dirname, 'dashboard.html')));
app.get('/tutorial', (req, res) => res.sendFile(path.join(__dirname, 'tutorial.html')));
app.get('/ping', (req, res) => res.send('pong'));
app.get('/health', (req, res) => {
  const bot = S.bot;
  const snap = S.brain && S.connected ? S.brain.snapshot() : {};
  res.json({
    name: cfg.name,
    status: S.connected ? 'connected' : 'disconnected',
    uptime: Math.floor((Date.now() - S.startTime) / 1000),
    coords: bot && bot.entity && S.connected ? bot.entity.position : null,
    server: `${cfg.server.ip}:${cfg.server.port}`,
    reconnects: S.totalReconnects,
    attempts: S.attempts,
    lastKick: S.lastKick,
    lastError: S.lastError,
    memoryMB: Math.round(process.memoryUsage().heapUsed / 1024 / 1024),
    platform: ON_RAILWAY ? 'railway' : 'other',
    ai: S.ai ? S.ai.status() : [],
    brain: snap,
    log: recent(25)
  });
});
app.listen(PORT, '0.0.0.0', () => log('Server', `HTTP server on port ${PORT}`));

// Self ping so Render free tier does not sleep (also ping /health from UptimeRobot for safety)
if (!ON_RAILWAY) setInterval(() => {
  const url = process.env.RENDER_EXTERNAL_URL || `http://localhost:${PORT}`;
  const proto = url.startsWith('https') ? https : http;
  proto.get(`${url}/ping`, (r) => r.resume()).on('error', (e) => log('KeepAlive', `ping failed: ${e.message}`));
}, 10 * 60 * 1000);

setInterval(() => log('Memory', `Heap ${(process.memoryUsage().heapUsed / 1048576).toFixed(1)} MB`), 10 * 60 * 1000);

// ============================================================
// DISCORD (optional)
// ============================================================
function discord(content, color = 0x0099ff) {
  const d = cfg.discord;
  if (!d || !d.enabled || !d.webhookUrl) return;
  try {
    const u = new URL(d.webhookUrl);
    const payload = JSON.stringify({ username: cfg.name, embeds: [{ description: content, color, timestamp: new Date().toISOString() }] });
    const req = https.request({
      hostname: u.hostname, port: 443, path: u.pathname + u.search, method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) }
    }, (r) => r.resume());
    req.on('error', () => {});
    req.write(payload);
    req.end();
  } catch { /* ignore bad URL */ }
}

// ============================================================
// RECONNECT ENGINE - never gives up
// ============================================================
function classify() {
  const t = `${S.lastKick} ${S.lastError}`.toLowerCase();
  if (/banned|ban /.test(t)) return 'banned';
  if (/throttl/.test(t)) return 'throttled';
  if (/already (online|connected)|duplicate|logged in from another/.test(t)) return 'duplicate';
  if (/whitelist/.test(t)) return 'whitelist';
  if (/econnrefused|enotfound|etimedout|ehostunreach|offline|starting|queue|preparing|saving|stopping|closed/.test(t)) return 'offline';
  return 'other';
}

function nextDelay(kind) {
  const r = cfg.reconnect;
  let d = Math.min(r.baseDelayMs * Math.pow(1.6, Math.min(S.attempts - 1, 8)), r.maxDelayMs);
  if (kind === 'offline') d = r.offlineDelayMs; // Aternos still starting / offline: poll steadily
  if (kind === 'throttled') d = Math.max(d, 35000);
  if (kind === 'duplicate') d = Math.max(d, 20000);
  if (kind === 'whitelist') d = 120000;
  if (kind === 'banned') d = 5 * 60000;
  return Math.round(d + Math.random() * 1500);
}

function scheduleReconnect(reason) {
  if (S.shuttingDown || S.reconnectTimer) return; // already scheduled
  S.attempts++;
  S.totalReconnects++;
  const kind = classify();
  const delay = nextDelay(kind);
  if (!S.offlineSince) S.offlineSince = Date.now();
  const A = cfg.alerts;
  const downMin = (Date.now() - S.offlineSince) / 60000;
  if (downMin >= A.offlineAfterMin && Date.now() - S.lastAlert >= A.repeatMin * 60000) {
    S.lastAlert = Date.now();
    discord(`[!] **Server offline hai** (${Math.round(downMin)} min se). Aternos app/website se Start dabao, bot khud join ho jayega. (${kind})`, 0xfacc15);
  }
  log('Reconnect', `in ${(delay / 1000).toFixed(1)}s (attempt ${S.attempts}, reason: ${reason}, kind: ${kind})`);
  S.reconnectTimer = setTimeout(() => {
    S.reconnectTimer = null;
    launch();
  }, delay);
}

function teardown() {
  clearTimeout(S.connectTimer);
  clearInterval(S.watchdog);
  S.connectTimer = null;
  S.watchdog = null;
  if (S.brain) {
    try { S.brain.stop(); } catch { /* ignore */ }
    S.brain = null;
  }
  if (S.bot) {
    const old = S.bot;
    S.bot = null;
    try { old.removeAllListeners(); } catch { /* ignore */ }
    old.on('error', () => {}); // swallow late socket errors
    try { old.end('teardown'); } catch { /* ignore */ }
  }
  S.connected = false;
}

function launch() {
  if (S.shuttingDown) return;
  teardown();
  S.lastKick = '';
  S.lastError = '';
  log('Bot', `Connecting to ${cfg.server.ip}:${cfg.server.port} as ${cfg['bot-account'].username}`);

  let bot;
  try {
    bot = mineflayer.createBot({
      username: cfg['bot-account'].username,
      password: cfg['bot-account'].password || undefined,
      auth: cfg['bot-account'].type,
      host: cfg.server.ip,
      port: cfg.server.port,
      version: cfg.server.version || false,
      hideErrors: false,
      checkTimeoutInterval: 60000
    });
  } catch (e) {
    S.lastError = e.message;
    log('Bot', `createBot failed: ${e.message}`);
    scheduleReconnect('create-failed');
    return;
  }
  S.bot = bot;
  S.lastPacket = Date.now();
  bot.loadPlugin(pathfinder);

  try { bot._client.on('packet', () => { S.lastPacket = Date.now(); }); } catch { /* ignore */ }

  // no spawn within 60s -> retry
  S.connectTimer = setTimeout(() => {
    if (S.bot === bot && !S.connected) {
      log('Bot', 'No spawn within 60s, restarting connection');
      S.lastError = 'connect timeout';
      try { bot.end('connect-timeout'); } catch { /* ignore */ }
    }
  }, 60000);

  // ---- auth plugins (AuthMe etc.): ONE handler, with cooldowns
  let lastAuth = 0;
  bot.on('messagestr', (msg) => {
    const m = String(msg).toLowerCase();
    if (Date.now() - lastAuth < 6000) return;
    const pw = cfg.auth.password;
    if (m.includes('/register') || m.includes('register ')) {
      lastAuth = Date.now();
      bot.chat(`/register ${pw} ${pw}`);
      log('Auth', 'register sent');
    } else if (m.includes('/login') || m.includes('login ')) {
      lastAuth = Date.now();
      bot.chat(`/login ${pw}`);
      log('Auth', 'login sent');
    }
  });

  bot.once('spawn', () => {
    if (S.bot !== bot) return;
    clearTimeout(S.connectTimer);
    S.connected = true;
    S.spawnedAt = Date.now();
    log('Bot', 'Spawned on server!');
    if (S.lastAlert) discord('[+] **Server wapas online hai**, bot join ho gaya.', 0x4ade80);
    S.offlineSince = 0;
    S.lastAlert = 0;
    if (cfg.discord.events.connect) discord(`[+] **Connected** to \`${cfg.server.ip}\``, 0x4ade80);

    const mcData = require('minecraft-data')(bot.version);
    const move = new Movements(bot, mcData);
    move.allowSprinting = true;
    move.canDig = true;
    bot.pathfinder.setMovements(move);

    S.ai = new AI(cfg, cfg['bot-account'].username);
    log('AI', S.ai.enabled ? 'Gemini AI enabled' : 'Gemini AI disabled (no GEMINI_API_KEY) - using simple commands');
    S.brain = new Brain(bot, mcData, move, cfg, S.ai);
    S.brain.start();

    // creative if we are OP (harmless otherwise)
    setTimeout(() => { if (S.bot === bot) bot.chat('/gamerule sendCommandFeedback false'); }, 3000);

    // watchdog: connection silently dead -> force reconnect
    S.watchdog = setInterval(() => {
      if (S.bot !== bot || !S.connected) return;
      if (Date.now() - S.lastPacket > cfg.reconnect.watchdogMs) {
        log('Watchdog', `No packets for ${Math.round((Date.now() - S.lastPacket) / 1000)}s, forcing reconnect`);
        S.lastError = 'watchdog';
        try { bot.end('watchdog'); } catch { /* ignore */ }
      }
    }, 15000);
  });

  bot.on('kicked', (reason) => {
    S.lastKick = typeof reason === 'string' ? reason : JSON.stringify(reason);
    log('Kick', S.lastKick.slice(0, 300));
  });

  bot.on('error', (err) => {
    S.lastError = err.code || err.message;
    log('Bot', `Error: ${err.code || err.message}`);
  });

  bot.on('end', (reason) => {
    if (S.bot !== bot) return; // stale bot
    const lived = S.spawnedAt ? Date.now() - S.spawnedAt : 0;
    log('Bot', `Disconnected: ${reason || 'unknown'} (was online ${Math.round(lived / 1000)}s)`);
    if (cfg.discord.events.disconnect && S.connected) discord(`[-] **Disconnected**: ${S.lastKick || reason || 'unknown'}`, 0xf87171);
    if (lived > 45000) S.attempts = 0; // a healthy session resets the backoff
    S.spawnedAt = 0;
    teardown();
    scheduleReconnect(reason || 'end');
  });
}

// ============================================================
// NEVER DIE
// ============================================================
let crashes = [];
process.on('uncaughtException', (err) => {
  log('FATAL', `Uncaught: ${err.message}`);
  const now = Date.now();
  crashes = crashes.filter((t) => now - t < 60000);
  crashes.push(now);
  if (crashes.length >= 5 && S.bot) {
    log('FATAL', 'Too many errors, restarting bot connection');
    crashes = [];
    S.lastError = 'crash-loop';
    try { S.bot.end('crash-loop'); } catch { teardown(); scheduleReconnect('crash-loop'); }
  }
});
process.on('unhandledRejection', (reason) => log('FATAL', `Unhandled rejection: ${reason && reason.message ? reason.message : reason}`));
function shutdown(sig) {
  if (S.shuttingDown) return;
  S.shuttingDown = true;
  log('System', `${sig} received: leaving the server cleanly`);
  clearTimeout(S.reconnectTimer);
  try { if (S.brain) S.brain.stop(); } catch { /* ignore */ }
  try { if (S.bot && S.connected) S.bot.quit('shutdown'); } catch { /* ignore */ }
  setTimeout(() => process.exit(0), 1000);
}
process.on('SIGTERM', () => shutdown('SIGTERM')); // Railway sends this on every redeploy/restart
process.on('SIGINT', () => shutdown('SIGINT'));

// ============================================================
// CONSOLE (local use): say <msg> | cmd <command> | status | reconnect
// ============================================================
if (process.stdin.isTTY) {
  const rl = readline.createInterface({ input: process.stdin, terminal: false });
  rl.on('line', (line) => {
    const t = line.trim();
    if (!S.bot || !S.connected) return log('Console', 'bot not connected');
    if (t.startsWith('say ')) S.bot.chat(t.slice(4));
    else if (t.startsWith('cmd ')) S.bot.chat('/' + t.slice(4));
    else if (t === 'status') log('Console', S.brain ? JSON.stringify(S.brain.snapshot()) : 'no brain');
    else if (t === 'reconnect') S.bot.end('manual');
  });
}

// ============================================================
// GO
// ============================================================
console.log('='.repeat(54));
console.log(`  Minecraft AI Survival Bot v3.2${ON_RAILWAY ? ' (Railway)' : ''}`);
console.log('='.repeat(54));
console.log(`Server: ${cfg.server.ip}:${cfg.server.port}  Version: ${cfg.server.version || 'auto'}`);
launch();
