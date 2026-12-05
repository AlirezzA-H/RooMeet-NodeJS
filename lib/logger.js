// Two separate log files (also printed to the console). All messages are English.
//   logs/server.log   : the server itself - start, shutdown, crash (with reason), warnings, connections, resource stats
//   logs/activity.log : what users do - joined/left/kicked/banned, XP gained, voice, room settings, logins ...
// Location: LOG_DIR (default: logs/ next to server.js). Each file rotates to <name>.old after 2 MB.
// Timestamps are UTC (ISO 8601).
const fs = require('fs');
const path = require('path');

const DIR = process.env.LOG_DIR || path.join(__dirname, '..', 'logs');
const MAX_BYTES = 2 * 1024 * 1024;
let dirOk = false;

// One line per entry: strip line breaks / control characters so user-chosen text (names, tags) cannot forge log lines.
const clean = (v) => String(v).replace(/[\r\n\t\u0000-\u001f\u007f]+/g, ' ').slice(0, 2000);

const recent = []; // last warnings / errors of the server log (shown to the owner in the admin panel)
function writer(file, keepRecent) {
  const full = path.join(DIR, file);
  const write = (level, msg) => {
    const line = `${new Date().toISOString()} ${level.padEnd(5)} ${clean(msg)}`;
    if (keepRecent && level !== 'INFO') { recent.push({ t: Date.now(), level, msg: clean(msg).slice(0, 400) }); if (recent.length > 60) recent.shift(); }
    (level === 'ERROR' ? console.error : level === 'WARN' ? console.warn : console.log)(line);
    try {
      if (!dirOk) { fs.mkdirSync(DIR, { recursive: true }); dirOk = true; }
      try { if (fs.statSync(full).size > MAX_BYTES) fs.renameSync(full, full + '.old'); } catch { /* file does not exist yet */ }
      fs.appendFileSync(full, line + '\n');
    } catch { /* logging must never break the app */ }
  };
  return { file: full, info: (m) => write('INFO', m), warn: (m) => write('WARN', m), error: (m) => write('ERROR', m) };
}

const serverLog = writer('server.log', true);
const activityLog = writer('activity.log');
const activity = (msg) => activityLog.info(msg);

// Readable names for log lines (looked up lazily so this file does not depend on the database being open first)
function roomLabel(id) {
  try {
    const r = require('../db').prepare('SELECT name FROM rooms WHERE id=?').get(id);
    return r ? `"${clean(r.name)}" (#${id})` : `#${id}`;
  } catch { return `#${id}`; }
}
function userName(id) {
  try {
    const u = require('../db').prepare('SELECT username FROM users WHERE id=?').get(id);
    return u ? u.username : `#${id}`;
  } catch { return `#${id}`; }
}

module.exports = { recentProblems: () => recent.slice().reverse(), serverLog, slog: serverLog, activity, activityLog, roomLabel, userName, DIR };
