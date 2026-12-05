const express = require('express');
const db = require('../db');
const router = express.Router();

// Announcements this user has not seen yet (only ones written after the account was created), oldest first
router.get('/unseen', (req, res) => {
  const rows = db.prepare(`SELECT a.id, a.title, a.body, a.created_at FROM announcements a
    WHERE a.created_at >= (SELECT created_at FROM users WHERE id = ?)
      AND NOT EXISTS (SELECT 1 FROM announcement_seen s WHERE s.announcement_id = a.id AND s.user_id = ?)
    ORDER BY a.id LIMIT 5`).all(req.session.userId, req.session.userId);
  res.json({ items: rows });
});

router.post('/:id/seen', (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || !db.prepare('SELECT 1 FROM announcements WHERE id = ?').get(id)) return res.status(404).json({ error: 'پیدا نشد' });
  db.prepare('INSERT OR IGNORE INTO announcement_seen(user_id, announcement_id) VALUES (?,?)').run(req.session.userId, id);
  res.json({ ok: true });
});

module.exports = router;
