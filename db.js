// Uses Node's built-in SQLite (Node >= 22.13). No native modules to compile.
const { DatabaseSync } = require('node:sqlite');
const raw = new DatabaseSync(process.env.DB_FILE || 'data.db');
raw.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');

const db = {
  exec: (sql) => raw.exec(sql),
  prepare: (sql) => raw.prepare(sql),
  transaction: (fn) => (...args) => {
    raw.exec('BEGIN');
    try { const r = fn(...args); raw.exec('COMMIT'); return r; }
    catch (e) { raw.exec('ROLLBACK'); throw e; }
  },
};

db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY,
  username TEXT NOT NULL UNIQUE COLLATE NOCASE,
  email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  password_hash TEXT NOT NULL,
  created_at INTEGER NOT NULL DEFAULT (strftime('%s','now'))
);
CREATE TABLE IF NOT EXISTS games (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE
);
CREATE TABLE IF NOT EXISTS rooms (
  id INTEGER PRIMARY KEY,
  owner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  game_id INTEGER NOT NULL REFERENCES games(id),
  name TEXT NOT NULL,
  is_private INTEGER NOT NULL DEFAULT 0,
  invite_code TEXT UNIQUE,
  max_players INTEGER NOT NULL DEFAULT 5,
  created_at INTEGER NOT NULL DEFAULT (strftime('%s','now'))
);
CREATE TABLE IF NOT EXISTS room_members (
  room_id INTEGER NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  joined_at INTEGER NOT NULL DEFAULT (strftime('%s','now')),
  PRIMARY KEY (room_id, user_id)
);
CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY,
  room_id INTEGER NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  body TEXT NOT NULL,
  created_at INTEGER NOT NULL DEFAULT (strftime('%s','now'))
);
CREATE INDEX IF NOT EXISTS idx_messages_room ON messages(room_id, id);
CREATE TABLE IF NOT EXISTS global_messages (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  body TEXT NOT NULL,
  created_at INTEGER NOT NULL DEFAULT (strftime('%s','now'))
);
CREATE TABLE IF NOT EXISTS reset_tokens (
  token_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
  sid TEXT PRIMARY KEY,
  data TEXT NOT NULL,
  expires INTEGER NOT NULL
);
`);

// ---- Migrations: add new columns to databases created by earlier versions
function addColumn(table, col, ddl) {
  const cols = raw.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);
  if (!cols.includes(col)) raw.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${ddl}`);
}
addColumn('users', 'xp', 'INTEGER NOT NULL DEFAULT 0');
addColumn('users', 'bio', "TEXT NOT NULL DEFAULT ''");
addColumn('users', 'avatar_v', 'INTEGER NOT NULL DEFAULT 0');   // 0 = no avatar, otherwise a cache-busting version
addColumn('users', 'msg_count', 'INTEGER NOT NULL DEFAULT 0');
addColumn('users', 'voice_minutes', 'INTEGER NOT NULL DEFAULT 0');
addColumn('users', 'last_bonus_day', 'TEXT');
addColumn('rooms', 'rank_tier', "TEXT NOT NULL DEFAULT 'any'");
raw.exec(`CREATE TABLE IF NOT EXISTS avatars (
  user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  data BLOB NOT NULL
);`);

raw.exec(`
CREATE TABLE IF NOT EXISTS co_played (
  a INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  b INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  since INTEGER NOT NULL DEFAULT (strftime('%s','now')),
  PRIMARY KEY (a, b),
  CHECK (a < b)
);
CREATE TABLE IF NOT EXISTS reviews (
  from_user INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  to_user INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  liked INTEGER NOT NULL DEFAULT 0,
  body TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL DEFAULT (strftime('%s','now')),
  updated_at INTEGER NOT NULL DEFAULT (strftime('%s','now')),
  PRIMARY KEY (from_user, to_user),
  CHECK (from_user <> to_user)
);
CREATE INDEX IF NOT EXISTS idx_reviews_to ON reviews(to_user);
`);

addColumn('room_members', 'tag', "TEXT NOT NULL DEFAULT ''"); // label the room owner gives a member
raw.exec(`CREATE TABLE IF NOT EXISTS room_bans (
  room_id INTEGER NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL DEFAULT (strftime('%s','now')),
  PRIMARY KEY (room_id, user_id)
);`);

// Site-wide role of a user. A guest is simply someone who is not logged in: no account, no role.
// Friends: a request goes requester -> addressee and becomes 'accepted' when the other side agrees. One row per pair (the index below enforces it).
db.exec(`CREATE TABLE IF NOT EXISTS friendships (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  requester_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  addressee_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','accepted')),
  created_at INTEGER NOT NULL DEFAULT (strftime('%s','now')),
  accepted_at INTEGER,
  CHECK (requester_id <> addressee_id));
CREATE UNIQUE INDEX IF NOT EXISTS idx_friend_pair ON friendships(MIN(requester_id, addressee_id), MAX(requester_id, addressee_id));
CREATE INDEX IF NOT EXISTS idx_friend_addressee ON friendships(addressee_id, status);`);
// Reports: a user reports another user's message (room chat / global chat) or profile. The message text is copied into the report
// (messages get pruned and deleted), staff see it in the admin panel and close it as handled / dismissed.
const REPORTS_DDL = (name) => `CREATE TABLE IF NOT EXISTS ${name} (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  reporter_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  target_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('room','global','dm','profile')),
  room_id INTEGER, room_name TEXT, message_id INTEGER, message_body TEXT,
  reason TEXT NOT NULL, details TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','resolved','dismissed')),
  handled_by INTEGER, handled_at INTEGER, note TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL DEFAULT (strftime('%s','now')))`;
{ // older databases: the CHECK on `kind` did not allow direct-message reports -> rebuild the table once (SQLite cannot alter a CHECK)
  const old = raw.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='reports'").get();
  if (old && !old.sql.includes("'dm'")) {
    raw.exec('BEGIN');
    try {
      raw.exec('ALTER TABLE reports RENAME TO reports_old');
      raw.exec(REPORTS_DDL('reports'));
      raw.exec('INSERT INTO reports SELECT * FROM reports_old; DROP TABLE reports_old; DROP INDEX IF EXISTS idx_reports_status');
      raw.exec('COMMIT');
    } catch (e) { raw.exec('ROLLBACK'); throw e; }
  }
}
db.exec(REPORTS_DDL('reports') + ';\nCREATE INDEX IF NOT EXISTS idx_reports_status ON reports(status, id);');
// A room owner can pin one message at the top of the room chat (text is copied, so it survives pruning)
addColumn('rooms', 'pinned_body', 'TEXT');
addColumn('rooms', 'pinned_author', 'TEXT');
addColumn('rooms', 'pinned_at', 'INTEGER');
// Support tickets: a user opens one (subject + text), staff (admin/owner) answer in a chat-like thread and ONLY staff can close it.
db.exec(`CREATE TABLE IF NOT EXISTS tickets (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  subject TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','closed')),
  user_unread INTEGER NOT NULL DEFAULT 0,   -- staff wrote something the user has not read yet
  staff_unread INTEGER NOT NULL DEFAULT 1,  -- the user wrote something staff has not read yet
  closed_by INTEGER, closed_at INTEGER,
  created_at INTEGER NOT NULL DEFAULT (strftime('%s','now')),
  updated_at INTEGER NOT NULL DEFAULT (strftime('%s','now')));
CREATE TABLE IF NOT EXISTS ticket_messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ticket_id INTEGER NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  is_staff INTEGER NOT NULL DEFAULT 0,
  body TEXT NOT NULL,
  created_at INTEGER NOT NULL DEFAULT (strftime('%s','now')));
CREATE INDEX IF NOT EXISTS idx_tickets_user ON tickets(user_id, status);
CREATE INDEX IF NOT EXISTS idx_ticket_messages ON ticket_messages(ticket_id, id);`);
// Announcements the owner writes (e.g. update notes): every user sees each one ONCE, the next time they are on the site (online now or later).
db.exec(`CREATE TABLE IF NOT EXISTS announcements (
  id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL, body TEXT NOT NULL,
  created_by INTEGER, created_at INTEGER NOT NULL DEFAULT (strftime('%s','now')));
CREATE TABLE IF NOT EXISTS announcement_seen (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  announcement_id INTEGER NOT NULL REFERENCES announcements(id) ON DELETE CASCADE,
  PRIMARY KEY (user_id, announcement_id))`);
addColumn('users', 'email_verified', 'INTEGER NOT NULL DEFAULT 0'); // existing accounts start unverified too: everybody must confirm the address
db.exec(`CREATE TABLE IF NOT EXISTS email_verify (
  user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL, expires_at INTEGER NOT NULL, sent_at INTEGER NOT NULL)`);
addColumn('email_verify', 'code_hash', 'TEXT');                       // 6-digit code instead of a link (the person chooses)
addColumn('email_verify', 'attempts', 'INTEGER NOT NULL DEFAULT 0');  // wrong codes so far
addColumn('email_verify', 'method', "TEXT NOT NULL DEFAULT 'link'");  // 'link' | 'code'
addColumn('users', 'role', "TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('member','supporter','admin','owner'))");
// Moderation: a blocked account cannot log in / use the site; muted_until (epoch seconds) silences the user in the global chat
// rank_override: NULL = automatic (from likes); 'any' = forced "no rank"; or a tier name set by the site owner
addColumn('users', 'rank_override', 'TEXT');
addColumn('users', 'blocked', 'INTEGER NOT NULL DEFAULT 0');
addColumn('users', 'blocked_reason', "TEXT NOT NULL DEFAULT ''");
addColumn('users', 'muted_until', 'INTEGER NOT NULL DEFAULT 0');
addColumn('rooms', 'last_active', 'INTEGER NOT NULL DEFAULT 0');       // epoch ms: last time somebody was inside (kept in the database so a restart or a second running copy of the app cannot delete a room people are in)
addColumn('rooms', 'chat_locked', 'INTEGER NOT NULL DEFAULT 0');       // the site owner locked the chat of this room
addColumn('rooms', 'password_hash', 'TEXT');                                   // NULL = no password
addColumn('rooms', 'voice_volume', 'INTEGER NOT NULL DEFAULT 100');           // room-wide voice volume, 0-100 (set by the owner)
addColumn('rooms', 'voice_transport', "TEXT NOT NULL DEFAULT 'auto'");        // 'auto' (WebRTC + WebSocket fallback) | 'webrtc' | 'websocket'
// Indexes for the queries that run on every page load / tick
raw.exec(`
CREATE INDEX IF NOT EXISTS idx_members_user ON room_members(user_id);
CREATE INDEX IF NOT EXISTS idx_rooms_owner ON rooms(owner_id);
CREATE INDEX IF NOT EXISTS idx_rooms_game ON rooms(game_id);
CREATE INDEX IF NOT EXISTS idx_global_messages_id ON global_messages(id);
CREATE INDEX IF NOT EXISTS idx_sessions_expires ON sessions(expires);
`);

addColumn('users', 'online_seconds', 'INTEGER NOT NULL DEFAULT 0'); // time spent actually active (not AFK)

// ---- replies, reactions, direct messages, web push
// A reply keeps a small copy of the quoted message (reply_user / reply_body) so it still reads fine after the original is pruned.
for (const t of ['messages', 'global_messages']) {
  addColumn(t, 'reply_to', 'INTEGER');
  addColumn(t, 'reply_user', 'TEXT');
  addColumn(t, 'reply_body', 'TEXT');
}
addColumn('users', 'dm_policy', "TEXT NOT NULL DEFAULT 'everyone'"); // 'everyone' | 'friends' : who may send me direct messages
db.exec(`
CREATE TABLE IF NOT EXISTS reactions (
  scope TEXT NOT NULL CHECK (scope IN ('room','global','dm')),
  message_id INTEGER NOT NULL,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  emoji TEXT NOT NULL,
  created_at INTEGER NOT NULL DEFAULT (strftime('%s','now')),
  PRIMARY KEY (scope, message_id, user_id, emoji)
);
CREATE TABLE IF NOT EXISTS dm_messages (
  id INTEGER PRIMARY KEY,
  from_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  to_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  body TEXT NOT NULL,
  created_at INTEGER NOT NULL DEFAULT (strftime('%s','now')),
  read_at INTEGER,
  reply_to INTEGER, reply_user TEXT, reply_body TEXT,
  CHECK (from_id <> to_id)
);
CREATE INDEX IF NOT EXISTS idx_dm_pair ON dm_messages(from_id, to_id, id);
CREATE INDEX IF NOT EXISTS idx_dm_to ON dm_messages(to_id, read_at);
CREATE TABLE IF NOT EXISTS push_subs (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  endpoint TEXT NOT NULL UNIQUE,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  prefs TEXT NOT NULL DEFAULT '{}',
  ua TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL DEFAULT (strftime('%s','now'))
);
CREATE INDEX IF NOT EXISTS idx_push_user ON push_subs(user_id);
`);

const games = ['Valorant', 'Counter-Strike 2', 'Dota 2', 'League of Legends', 'Fortnite', 'Call of Duty', 'Minecraft', 'R.E.P.O', 'FC 25', 'Apex Legends', 'سایر'];
const ins = db.prepare('INSERT OR IGNORE INTO games(name) VALUES (?)');
for (const g of games) ins.run(g);

module.exports = db;
