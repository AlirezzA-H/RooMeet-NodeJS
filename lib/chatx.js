// Shared by room chat, global chat and direct messages: reply quotes + emoji reactions.
const db = require('../db');

const EMOJIS = ['👍', '❤️', '😂', '😮', '😢', '🔥'];
const SCOPES = ['room', 'global', 'dm'];
const quote = (body) => String(body || '').replace(/\s+/g, ' ').trim().slice(0, 120);

// rows from SQL with reply_to / reply_user / reply_body -> rows with a `reply` object (and a `reactions` map)
function shape(scope, rows) {
  const ids = rows.map((r) => r.id);
  const map = reactionsFor(scope, ids);
  return rows.map(({ reply_to, reply_user, reply_body, ...m }) => ({
    ...m,
    reply: reply_to || reply_user ? { id: reply_to, username: reply_user, body: reply_body } : null,
    reactions: map[m.id] || {},
  }));
}

// { messageId: { '👍': [userId, ...] } }
function reactionsFor(scope, ids) {
  const out = {};
  if (!ids.length) return out;
  const rows = db.prepare(`SELECT message_id, emoji, user_id FROM reactions WHERE scope = ? AND message_id IN (${ids.map(() => '?').join(',')}) ORDER BY created_at`).all(scope, ...ids);
  for (const r of rows) ((out[r.message_id] = out[r.message_id] || {})[r.emoji] = (out[r.message_id] || {})[r.emoji] || []).push(r.user_id);
  return out;
}

// Add the reaction, or take it away when this user already used the same emoji on that message. Returns the new map for it.
function toggle(scope, messageId, userId, emoji) {
  const has = db.prepare('SELECT 1 FROM reactions WHERE scope=? AND message_id=? AND user_id=? AND emoji=?').get(scope, messageId, userId, emoji);
  if (has) db.prepare('DELETE FROM reactions WHERE scope=? AND message_id=? AND user_id=? AND emoji=?').run(scope, messageId, userId, emoji);
  else db.prepare('INSERT INTO reactions(scope, message_id, user_id, emoji) VALUES (?,?,?,?)').run(scope, messageId, userId, emoji);
  return reactionsFor(scope, [messageId])[messageId] || {};
}

// Messages get pruned / deleted; their reactions go with them.
function cleanup() {
  return db.prepare(`DELETE FROM reactions WHERE
    (scope='room' AND message_id NOT IN (SELECT id FROM messages)) OR
    (scope='global' AND message_id NOT IN (SELECT id FROM global_messages)) OR
    (scope='dm' AND message_id NOT IN (SELECT id FROM dm_messages))`).run().changes;
}

module.exports = { EMOJIS, SCOPES, quote, shape, reactionsFor, toggle, cleanup };
