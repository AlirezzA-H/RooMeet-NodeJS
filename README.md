<div align="center">

# SQuaD RooM

**Game rooms with text chat and voice, XP and ranks, friends, direct messages, and an admin panel.**

English · [فارسی](README.fa.md)

</div>

Node.js (>= 22.13) + Express + Socket.io + built-in SQLite (`node:sqlite`). Dark neon UI, Persian RTL, bundled Vazirmatn font. Installable as a PWA.

## Features

- **Rooms:** public or private (invite code), optional password, capacity, rank label, room owner tools (kick, ban, mute, tag, pin a message, voice volume).
- **Chat:** room chat and a global chat, replies, emoji reactions, "is typing…", message reporting.
- **Voice:** WebRTC mesh voice (~5-6 people) with an automatic WebSocket relay fallback when WebRTC cannot connect.
- **Social:** friends list (drawer on the right), friend requests by username, direct messages, invite a friend to a room with one click.
- **Progress:** XP, levels, ranks from likes/reviews, avatars, public profiles.
- **Accounts:** e-mail verification by link or 6-digit code, password reset, roles (member / supporter / admin / owner).
- **Support and moderation:** ticket system, user reports, admin panel, persistent announcements (update logs), activity and server logs, public status page.
- **Notifications:** in-app toasts, system notifications, Web Push (works when the site is closed), personalization (themes, per-notification switches).
- **PWA:** installable, offline fallback page, no `/api` caching.

## Quick start

```bash
npm install
npm start          # http://localhost:3000
```

`npm start` reads `.env` automatically. Copy `.env.example` to `.env` and edit it.

Main settings (all optional for local use):

| Variable | Meaning |
| --- | --- |
| `PORT`, `HOST` | Listening port/address |
| `BASE_URL` | Public address (used in e-mail links) |
| `NODE_ENV=production` | Production mode |
| `SESSION_SECRET` | Long random string for sessions |
| `OWNER_USERNAME` | This account becomes the site **owner** at start (the account must already exist) |
| `SMTP_HOST` `SMTP_PORT` `SMTP_USER` `SMTP_PASS` `MAIL_FROM` | Outgoing e-mail (see [E-mail](#e-mail)) |
| `ROOM_IDLE_MS` | Empty-room timeout, default 300000 (5 min), minimum 60000 |
| `ROOM_SWEEP_MS` | How often empty rooms are checked, default 15000 |
| `LOG_DIR` | Log folder, default `./logs` |
| `DB_FILE` | Database file, default `data.db` (must be on a persistent disk) |
| `TRUST_PROXY`, `ALLOWED_ORIGINS` | Reverse proxy / extra WebSocket origins |
| `CLOUDFLARE_TURN_*`, `STUN_URLS`, `TURN_*` | TURN relay for voice across networks |
| `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` | Web Push keys (generated automatically if missing) |
| `EMAIL_VERIFICATION=off` | Emergency switch: send e-mails but do not require verification |
| `REQUIRE_CO_PLAYED=0` | Allow reviews without having played together (for testing alone) |

Never commit `.env`. It is in `.gitignore`.

## Pages

```
/            landing page (live stats)
/login /register /forgot /reset?token=...
/app         lobby: rooms, join by code, global chat
/room/:id    room: chat, members with status dots, voice
/dashboard   my profile: avatar, level and XP bar, stats, bio
/u/:name     public profile: rank, stats, likes and comments
/messages    direct messages
/tickets     support tickets
/settings    personalization, notifications, push, install app
/admin       admin panel (admin and owner only)
/status      public status page
```

After login the whole site is **one page** (`views/shell.html`). Moving between lobby, room, dashboard and profile never reloads the document, so the socket and the voice call stay alive. Files: `public/js/shell.js` (router), `public/js/views/*.js` (one file per page).

## Rooms and status

- Each user can create only one room (`MAX_ROOMS_PER_USER` in `routes/rooms.js`).
- Private rooms are hidden from lists; joining needs the invite code. Only the owner of a private room can invite friends into it.
- Status dot: green = online, navy = AFK, red = offline ("offline" = no open connection).
- AFK is set by the AFK button, or automatically when the tab stays hidden for 1 minute or there is no activity for 5 minutes. With several tabs open, the user is AFK only when **all** tabs are idle (`HIDDEN_MS` / `IDLE_MS` in `public/js/common.js`).
- Room settings (owner): name, capacity, public/private, password, room-wide voice volume, voice transport (auto / WebRTC only / WebSocket only), delete room.
- Member menu (⋯): everyone can mute a person or set their volume just for themselves. The room owner can also mute for everyone, tag (max 16 characters), kick and ban (stored in `room_bans`).
- Chat history: only the newest 100 messages are kept per room and in the global chat.

### Automatic room deletion

A room is deleted when nobody has been inside it (room page open or in its voice chat) for 5 minutes. Deleting is permanent, so there are safety rules:

- The time of the last visit is stored in the database (`rooms.last_active`), so a restart, or another running copy of the app during a deploy, cannot delete a room that people are in.
- Nothing is deleted during the first `ROOM_IDLE_MS` after a (re)start (people are reconnecting).
- A room page sends a "still here" signal every 30 seconds and re-enters the room if its connection lost its place.
- If another copy of the app is running against the same database, nothing is deleted at all (see below).
- Every automatic deletion is logged with the reason in `logs/server.log` and `logs/activity.log`.

### Two copies of the app running at the same time

Symptoms: a room is deleted "for no reason" while you are inside, chat/voice is split between users, or two pids appear in the log. The app detects it: `logs/server.log` gets `ANOTHER COPY OF THE APP IS RUNNING: pid ...` (also shown in the admin "system" tab), and automatic deletion pauses. Fix on cPanel: **Setup Node.js App > Stop App**, wait a few seconds, run `ps -u $(whoami) -o pid,etime,args | grep [n]ode`, `kill <pid>` anything left, then **Start App**.

## Voice

Voice chat needs a **secure context** (browser rule): `http://localhost` or HTTPS. Testing from another device on plain `http://IP:3000` does not work unless you:

- use Chrome/Edge on the test device: `chrome://flags/#unsafely-treat-insecure-origin-as-secure`, add `http://YOUR_IP:3000`, enable, relaunch; or
- use local HTTPS with [mkcert](https://github.com/FiloSottile/mkcert):
  ```bash
  mkcert -install
  mkcert -key-file certs/key.pem -cert-file certs/cert.pem localhost 127.0.0.1 YOUR_LAN_IP
  ```
  The server switches to HTTPS when `certs/key.pem` and `certs/cert.pem` exist; or
- use any HTTPS tunnel (cloudflared, ngrok).

Behind strict NAT, voice across networks needs a **TURN** relay. On shared hosting use Cloudflare Realtime TURN (`CLOUDFLARE_TURN_KEY_ID` + `CLOUDFLARE_TURN_API_TOKEN`); on a small VPS run `deploy/coturn/install.sh` (it prints the `TURN_URLS` / `TURN_SECRET` lines for `.env`). Details in [DEPLOY.md](DEPLOY.md) (Persian).

**WebSocket fallback:** if WebRTC cannot connect to someone, audio with that person is relayed through the server over the existing Socket.io connection (Opus via WebCodecs when available, otherwise 16 kHz µ-law PCM). Other connections stay on WebRTC. To force it for testing: `localStorage.setItem('voiceTransport','ws')` in the browser console, then rejoin voice.

Voice details: Opus mono ~32 kbps, DTX (near-zero traffic while silent), in-band FEC. The mic icon next to people in voice: green = speaking, red = muted, grey = idle.

## Levels, ranks, avatars

- Level comes from XP. XP needed to reach level L = 50 × (L−1)² (L2 = 50, L5 = 800, L10 = 4050). Formula: `lib/level.js`.
- XP: +10 daily login, +1 per chat message (max once per 10 s), +2 per minute in a voice room with at least 2 different people.
- **Rank = reputation.** Rank comes from the likes other players give you (bronze 1, silver 5, gold 15, platinum 40, diamond 100, master 250). One review (like + optional 200-character comment) per pair of players, unlocked after the two were in the same room/voice at the same time. A room shows the rank of its owner. Online hours count only while you are active.
- The owner can force a player's rank (any tier or "no rank") or put it back to automatic (`users.rank_override`).
- Room rank label (any / bronze / … / master) is chosen by the room owner. It is a label, not verified.
- Avatar: cropped to a square and resized to 256×256 JPEG in the browser; the server checks the bytes (JPEG only, max 150 KB) and stores it in the database.
- Existing databases are upgraded automatically on start (columns are added, nothing is deleted). Back up `data.db` anyway.

## Friends, direct messages, reactions, replies

- **Friends:** the two-people button in the top bar opens a drawer on the right (Esc or click outside closes it). Add by username; if the other person already asked you, you become friends at once. Incoming/outgoing requests, online/AFK/offline status (refreshed every 20 s), and an "add friend / cancel / accept / remove" button on every profile.
- **Invite to a room:** the 🎮 button next to a friend invites them to the room you are in (or one of your rooms). They get a "join / later" dialog, or a push notification if they are away. Private rooms can only be invited by their owner (the invite code travels inside the invitation); password rooms ask the invited person for the password. Banned users cannot be invited; the same invitation can be sent at most every 30 seconds.
- **Direct messages** (`/messages`): conversation list with unread counts, read ticks, replies and reactions. In *Settings* everyone chooses who may message them (everyone / friends only). Muted users cannot send DMs. The last 500 messages of a conversation are kept.
- **Reactions and replies** work in room chat, global chat and DMs: ↩ reply, ☺ reaction (👍 ❤️ 😂 😮 😢 🔥); tapping the same emoji again removes it. The author of a message you reply to gets a notification.
- **"Is typing…"** in room chat, global chat and DMs. Nothing is stored. Everyone can switch off showing their own typing in *Settings*.
- **Pinned message:** the room owner can pin one message at the top of the room chat.

## Notifications, personalization, PWA, push

- **Toasts:** errors and messages appear at the bottom-right for 5 seconds (click to dismiss). Use `toast(text, 'error' | 'success' | 'info')` from `public/js/common.js`.
- **Room notifications:** if you are a member of a room but not on its page, you are notified of new messages and of anybody joining or leaving (click = go to the room). When the tab is hidden a system notification is sent too (if the browser allows). The 🔔 button turns it on/off.
- **XP notifications** (chat, voice time, daily login, level-up) appear only while you are active: not AFK and the tab visible.
- **Settings** (`/settings`): theme (purple default, green, blue, red, orange, grey, all with black), lite mode, every notification type on/off, XP notifications, "show my typing", DM policy. Stored in the browser (`localStorage`).
- **Top bar:** all buttons are icons only (🎫 tickets, ⚙ settings, 💤 AFK, 🍃 lite, 🛡 admin, 🚪 log out); the name shows on hover or long press.
- **Lite mode** (🍃): permanently disables blur and animations. Hidden tabs also skip animations and DOM updates.
- **PWA:** installable (Android/Chrome: "Install app"; iPhone: Share > Add to Home Screen). `sw.js` caches only static files and the offline page, never `/api`. Install and push are in *Settings*.
- **Web Push:** implemented with Node's `crypto` (no extra package). VAPID keys are generated on first start into `.vapid_keys.json` next to `server.js`. **Do not delete this file on updates**, or everybody has to enable push again (or set `VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY` in `.env`). Push is sent only when the user is not online, and needs HTTPS. If the host blocks outgoing connections to the push services (Google/Mozilla/Apple), the server log shows a "Web Push" warning. On iPhone push works only after Add to Home Screen (iOS 16.4+).

## E-mail

Set `SMTP_*` in `.env` (see `.env.example`) and run `npm install` (nodemailer). Then every account (old and new) must verify its e-mail before it can log in; password reset uses the same mailer. Without `SMTP_*`, verification is off and the reset link is printed in the server log.

At sign-up the user chooses **link** (a button in the e-mail) or **6-digit code** (typed on the page; the user is logged in automatically after it is accepted). Both are valid for 10 minutes, resending is possible once a minute, and the user can switch ("send a link instead of a code" and back). A code is cancelled after 5 wrong tries. Verifying with a code also requires the password, so nobody can guess codes for other people's accounts. The owner can tick "e-mail verified" by hand in the admin panel.

Troubleshooting:

- Admin panel > **System** tab > **Test e-mail** (owner) shows the exact error and the fix; the same error is in `logs/server.log` (look for `E-mail:` or `Could not send`).
- `EMAIL_VERIFICATION=off`: e-mails are sent but login without verification is allowed (a rescue switch until e-mail works; remove it afterwards).
- `SMTP_TLS_REJECT_UNAUTHORIZED=false` for certificate (altnames) errors; `SMTP_SECURE=true|false` and `SMTP_PORT` for 465/587. On many hosts port 465 or 25 is blocked; try 587 with `SMTP_SECURE=false`.
- The sender address must be on the same domain as the authenticated mailbox (`MAIL_FROM` and `SMTP_USER`).

## Roles and the admin panel

`users.role` = member (default) | supporter | admin | owner. The owner is set with `OWNER_USERNAME` in `.env` (the account must already exist) or by hand: `UPDATE users SET role='owner' WHERE username='...';`

**Admin panel (`/admin`)**

- **admin:** live numbers (users online, active rooms), search users, block/unblock, mute in the global chat (minutes, −1 = until removed), list all rooms (read only), delete single messages in the global chat, review reports and tickets.
- **owner:** everything above plus clear the whole global chat or the chat of one room, change roles, set XP, edit users, delete accounts and rooms, close a room's voice chat, lock a room's chat, full stats, read `activity.log` / `server.log`, send announcements, send a test e-mail.
- Admins can only act on members and supporters; nobody can act on themselves or on an owner. A blocked account is logged out at once and its sockets are closed.
- Every action is written to `logs/activity.log`. Permissions are checked on the server for every request (the page only hides buttons).

### Announcements (update logs)

Admin panel > announcement tab (owner): write a title and text and publish. It appears in a dialog in the middle of the screen: online users see it at once, offline users the next time they log in. Each person sees each announcement only once; people who sign up after publishing do not see old ones. You can delete announcements and see how many people saw them.

### Tickets

Users open a ticket (subject + text, at most 3 open at once) and chat with support inside it; messages arrive live and a counter on the 🎫 button shows tickets with new answers (even if the user was offline). Admins and the owner see all tickets (open/closed filter and search), answer, and **only they** can close or reopen a ticket. Nobody can write in a closed ticket; the user opens a new one.

### Reports and pins

Every message (rooms and global chat) has a ⚑ button, and every profile has "report this user". The user chooses a reason (and an optional note). The message text is copied at report time, even if it is deleted later. Admins and the owner see reports in the admin panel (message, reason, reporter, number of other reports against the same user, profile, mute/block, "handled" / "dismiss"); online admins get a notification for each new report.

### Status page (`/status`)

Public, no login: overall status (normal / slow / problem), users online, active rooms, people in voice, voice quality (latency, packet loss, WebRTC vs WebSocket count) and a one-hour chart, refreshed every 15 seconds. Voice quality comes from reports by users who are in voice (every 10 s), so there is no data when nobody is in voice. Admins also get a **System** tab with more detail (server delay, memory, connections, 500 errors in the last hour, database size, e-mail status); the owner sees the latest warnings/errors of `server.log` there too.

## Logs

English text, UTC timestamps. Two files in `logs/` next to `server.js` (change with `LOG_DIR`; each rotates to `.old` after 2 MB):

- `logs/server.log`: the server itself: start (pid, node, paths, build), shutdown **with the reason** (SIGTERM = host/Passenger restart, SIGINT, …), crashes with stack trace, "previous process did not shut down cleanly", warnings, socket connect/disconnect with a plain-English reason, memory every 5 minutes.
- `logs/activity.log`: what users do (joins, leaves, kicks, bans, XP, room changes, logins, voice joins, WebRTC→WebSocket switches, automatic room deletion, invitations, …).

## Security notes

- State-changing `/api` calls require the `X-Requested-With: fetch` header (CSRF guard) and `SameSite=Lax` cookies.
- Passwords are hashed with bcrypt; sessions are stored server-side; rate limits protect login, e-mail, invitations and friend requests.
- Chat and report text is rendered as text, never as HTML.
- Keep `.env`, `data.db`, `.vapid_keys.json` and `logs/` private. They are in `.gitignore`.

## Deployment

See [DEPLOY.md](DEPLOY.md) (Persian) and `deploy/` (nginx, Caddy, pm2, systemd, coturn), plus `.env.example`. On cPanel use **Setup Node.js App**, set the variables in `.env`, press **Run NPM Install**, then **Restart**. After changing `.env`, always restart. When updating, copy the new files over the old ones **without deleting** `data.db`, `.env`, `.vapid_keys.json`.

## Tab icon

`public/favicon.svg` (+ `favicon.ico`, `apple-touch-icon.png`), linked in the `<head>` of every page.
