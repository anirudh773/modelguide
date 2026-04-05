/**
 * Local logging and interaction history for ModelGuide.
 * Logs are stored as newline-delimited JSON at ~/.config/modelguide/history.jsonl
 * (one JSON object per line for easy streaming/appending).
 */

const fs = require('fs');
const path = require('path');
const configModule = require('./config');

// Computed lazily so tests can override configModule.CONFIG_DIR before the first call
function historyFile() { return module.exports.HISTORY_FILE; }

let HISTORY_FILE = path.join(configModule.CONFIG_DIR, 'history.jsonl');
const MAX_ENTRIES = 1000; // hard cap to prevent unbounded growth

/**
 * Append a log entry.
 * @param {object} entry - Any serialisable object
 */
function log(entry) {
  ensureDir();
  const line = JSON.stringify({ ts: new Date().toISOString(), ...entry }) + '\n';
  fs.appendFileSync(historyFile(), line);
}

/**
 * Read the last `n` log entries (most recent last).
 * @param {number} n
 * @returns {object[]}
 */
function readHistory(n = 20) {
  if (!fs.existsSync(historyFile())) return [];
  const lines = fs
    .readFileSync(historyFile(), 'utf8')
    .split('\n')
    .filter(Boolean);
  return lines
    .slice(-n)
    .map(line => {
      try { return JSON.parse(line); }
      catch { return null; }
    })
    .filter(Boolean);
}

/**
 * Trim history file to MAX_ENTRIES lines.
 * Call this occasionally to prevent unbounded growth.
 */
function trimHistory() {
  if (!fs.existsSync(historyFile())) return;
  const lines = fs.readFileSync(historyFile(), 'utf8').split('\n').filter(Boolean);
  if (lines.length > MAX_ENTRIES) {
    fs.writeFileSync(historyFile(), lines.slice(-MAX_ENTRIES).join('\n') + '\n');
  }
}

/**
 * Clear all history.
 */
function clearHistory() {
  if (fs.existsSync(historyFile())) fs.unlinkSync(historyFile());
}

function ensureDir() {
  const dir = path.dirname(historyFile());
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

module.exports = { log, readHistory, trimHistory, clearHistory, HISTORY_FILE };
