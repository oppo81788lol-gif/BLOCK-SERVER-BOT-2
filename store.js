const fs = require('fs');
const path = require('path');

// Railway: attach a Volume and its mount path is exposed as RAILWAY_VOLUME_MOUNT_PATH.
// Without a volume the state simply resets on every redeploy (bot still works).
const DIR = process.env.DATA_DIR || process.env.RAILWAY_VOLUME_MOUNT_PATH || path.join(__dirname, 'data');
const FILE = path.join(DIR, 'state.json');

function load() {
  try {
    return JSON.parse(fs.readFileSync(FILE, 'utf8'));
  } catch {
    return {};
  }
}

function save(state) {
  try {
    fs.mkdirSync(DIR, { recursive: true });
    fs.writeFileSync(FILE, JSON.stringify(state, null, 2));
  } catch {
    /* read-only FS is fine, state just won't persist */
  }
}

module.exports = { load, save, DIR };
