const fs = require('fs');
const path = require('path');

function merge(a, b) {
  if (Array.isArray(b) || typeof b !== 'object' || b === null) return b === undefined ? a : b;
  const out = { ...a };
  for (const k of Object.keys(b)) out[k] = merge(a ? a[k] : undefined, b[k]);
  return out;
}

const defaults = {
  name: 'AFK Bot',
  'bot-account': { username: 'AFKBot', password: '', type: 'offline' },
  server: { ip: 'localhost', port: 25565, version: false },
  owners: [],
  auth: { password: 'ChangeMe123' },
  ai: {
    enabled: true,
    // tried in this order; if one is rate-limited/down the next one answers
    providers: [
      { name: 'gemini', type: 'gemini', keyEnv: 'GEMINI_API_KEY', apiKey: '', models: ['gemini-3.5-flash-lite', 'gemini-2.5-flash-lite', 'gemini-2.5-flash'] },
      { name: 'groq', type: 'openai', base: 'https://api.groq.com/openai/v1', keyEnv: 'GROQ_API_KEY', apiKey: '', models: ['openai/gpt-oss-120b', 'llama-3.3-70b-versatile'] },
      { name: 'openrouter', type: 'openai', base: 'https://openrouter.ai/api/v1', keyEnv: 'OPENROUTER_API_KEY', apiKey: '', models: ['google/gemma-4-31b-it:free'] },
      { name: 'mistral', type: 'openai', base: 'https://api.mistral.ai/v1', keyEnv: 'MISTRAL_API_KEY', apiKey: '', models: ['mistral-small-latest'] }
    ],
    names: ['bot'],
    respondToOwnersAlways: true,
    temperature: 0.9,
    autoTalkGapSec: 60,
    idleThoughtMinSec: 240,
    idleThoughtMaxSec: 480
  },
  reconnect: { baseDelayMs: 3000, maxDelayMs: 60000, offlineDelayMs: 20000, watchdogMs: 90000 },
  alerts: { offlineAfterMin: 3, repeatMin: 30 },
  brain: { survivalGoals: true, buildBase: true, pvpMaxSeconds: 120 },
  discord: { enabled: false, webhookUrl: '', events: { connect: true, disconnect: true } }
};

let user = {};
try {
  user = JSON.parse(fs.readFileSync(path.join(__dirname, 'settings.json'), 'utf8'));
} catch (e) {
  console.log('[Config] settings.json read error, using defaults:', e.message);
}

const cfg = merge(defaults, user);

// Secrets / overrides come from environment variables (set them on Render)
if (process.env.DISCORD_WEBHOOK_URL) {
  cfg.discord.webhookUrl = process.env.DISCORD_WEBHOOK_URL;
  cfg.discord.enabled = true;
}
if (process.env.MC_HOST) cfg.server.ip = process.env.MC_HOST;
if (process.env.MC_PORT) cfg.server.port = parseInt(process.env.MC_PORT, 10);
if (process.env.MC_AUTH_PASSWORD) cfg.auth.password = process.env.MC_AUTH_PASSWORD;
if (process.env.OWNERS) cfg.owners = process.env.OWNERS.split(',').map((s) => s.trim()).filter(Boolean);

cfg.owners = (cfg.owners || []).map((s) => String(s).toLowerCase());

module.exports = cfg;
