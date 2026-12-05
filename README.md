# SQuaD RooM

Node.js (>= 22.13) + Express + Socket.io + built-in SQLite. Dark neon UI, Persian RTL, bundled Vazirmatn font.

## Run
    npm install
    npm start          # http://localhost:3000

Env (optional): PORT, SESSION_SECRET, BASE_URL, NODE_ENV=production,
ROOM_IDLE_MS (default 300000 = 5 min), ROOM_SWEEP_MS (default 15000), LOG_DIR (default ./logs).

## Pages
    /            landing (live stats)
    /login /register /forgot /reset?token=...
    /app         lobby: rooms, join by code, global chat dock (bottom-left)
    /room/:id    room: chat, members with status dots, voice
    /dashboard   my profile: avatar, level + XP bar, stats, bio
    /u/:username public profile: rank, stats, likes and comments from other players

## Rules implemented
- Each user can create only ONE room (MAX_ROOMS_PER_USER in routes/rooms.js; admins will be exempt later).
- A room is deleted when nobody has been inside it (room page open or in its voice chat) for 5 minutes (ROOM_IDLE_MS).
- Status dot: green = online, navy = AFK, red = offline. "Offline" = no open connection to the site.
- AFK is set by the AFK button, or automatically when the tab stays hidden for 1 minute or there is no mouse/keyboard/touch activity for 5 minutes. With several tabs open, the user is AFK only when ALL tabs are idle. Times are HIDDEN_MS / IDLE_MS in public/js/common.js.
- Voice: mic icon next to people in voice. Green = speaking, red = muted, grey = idle.

## Voice chat needs a "secure context" (browser rule, cannot be bypassed in code)
The microphone works on:
1. http://localhost (same computer), or
2. HTTPS.

Testing from another device on plain http://IP:3000 does NOT work unless you do one of these:
- Chrome/Edge on the TEST device: open  chrome://flags/#unsafely-treat-insecure-origin-as-secure ,
  add  http://YOUR_IP:3000 , set Enabled, relaunch.
- Local HTTPS: install mkcert, then
      mkcert -install
      mkcert -key-file certs/key.pem -cert-file certs/cert.pem localhost 127.0.0.1 YOUR_LAN_IP
  Restart the server: it switches to HTTPS automatically when certs/key.pem and certs/cert.pem exist.
- Or use any HTTPS tunnel (cloudflared, ngrok) to your localhost.

Behind strict NAT, voice needs a TURN server (coturn). Add it in public/js/voice.js (ICE list).
Mesh voice is fine for ~5-6 people.

WebSocket fallback: if WebRTC cannot connect to someone (strict NAT/firewall, no TURN), audio with that person is automatically relayed through the server over the existing Socket.io WebSocket (Opus via WebCodecs when available, otherwise 16 kHz mu-law PCM). Other connections stay on WebRTC. Force it for testing: `localStorage.setItem('voiceTransport','ws')` in the browser console, then rejoin voice.

## Notes
- E-mail: set SMTP_* in .env (see .env.example) and run NPM Install (nodemailer). Then every account must confirm its e-mail (link valid 10 minutes, resend once a minute) before it can log in; forgot-password uses the same mailer. Without SMTP_* verification is off and the reset link is printed in the server log.
- Private rooms are hidden from lists; joining needs the invite code.
- State-changing /api calls require the X-Requested-With: fetch header (CSRF guard) and SameSite=Lax cookies.

## Resource usage
- Hidden tab: no blur/animations, no DOM updates (they are applied when you come back), voice "speaking" analysis paused.
- "سبک" (lite) button in the top bar: permanently disables blur and animations (saved in the browser).
- Chats keep at most 200 messages in the page. Socket.io uses WebSocket only (no polling).
- Voice: Opus mono, ~32 kbps, DTX (near-zero traffic while silent), in-band FEC.

## Levels, ranks, avatars
- User level comes from XP. XP needed to reach level L = 50 x (L-1)^2 (L2 = 50, L5 = 800, L10 = 4050). Formula: lib/level.js.
- XP: +10 daily login bonus, +1 per chat message (max once per 10 s), +2 per minute in a voice room with at least 2 different people.
- Room rank (any / bronze / silver / gold / platinum / diamond / master) is chosen by the room owner and can be changed later. It is a label, not verified.
- Avatar: the browser crops to a square and resizes to 256x256 JPEG, the server checks the bytes (JPEG only, max 150 KB) and stores it in the database. No picture = coloured initial.
- Existing databases are upgraded automatically on start (new columns are added, nothing is deleted). Back up data.db anyway.

## Notifications
Errors and messages appear as small notifications at the bottom-right, stay 5 seconds and fade out (click to dismiss).
Use `toast(text, 'error' | 'success' | 'info')` from public/js/common.js. The same text shown again only restarts its timer.

## Deployment
See DEPLOY.md (Persian) + deploy/ (nginx, Caddy, pm2, systemd, coturn) + .env.example.
Voice between different networks needs a TURN relay. On shared hosting use Cloudflare Realtime TURN (CLOUDFLARE_TURN_KEY_ID + CLOUDFLARE_TURN_API_TOKEN); on a small VPS run deploy/coturn/install.sh (prints the TURN_URLS / TURN_SECRET lines for .env). Details in DEPLOY.md.

## Single-page app (why voice no longer drops)
After login the whole site is ONE page (views/shell.html). Moving between lobby / room / dashboard / profile never reloads
the document, so the socket and the voice call (public/js/voice.js) stay alive. While you are in voice, a green bar under the
top bar shows the room, with mute / back-to-room / leave buttons. Reloading (F5) or closing the tab still ends the call.
Files: public/js/shell.js (router), public/js/views/*.js (one file per page).

## Rank = reputation
Rank comes from "likes" other players give you (bronze 1, silver 5, gold 15, platinum 40, diamond 100, master 250).
One review (like + optional 200-char comment) per pair of players. It is only unlocked after the two players were in the same
room/voice at the same time (recorded by the minute tick). Set REQUIRE_CO_PLAYED=0 to turn that check off while testing alone.
A room shows the rank of its owner. Online hours count only while you are active (not AFK, not offline).

## Moving from the old "gamehub" folder
Copy data.db (and .session_secret if you want to stay logged in) into the new folder. Old databases upgrade automatically.

## Logs (English, UTC timestamps)
Two files in `logs/` next to server.js (change the folder with `LOG_DIR`; each rotates to `.old` after 2 MB):
- `logs/server.log`: the server itself. Start (pid, node, paths, build), shutdown WITH the reason (SIGTERM = host/Passenger restart, SIGINT, ...), crashes with stack trace, "previous process did not shut down cleanly" (killed by the host), warnings, socket connect/disconnect with a plain-English reason, memory every 5 minutes.
- `logs/activity.log`: what users do. Examples: `User ali left room "Squad" (#3)`, `User bob was kicked from room "Squad" (#3) by ali`, `User bob was banned ...`, `User ali gained 1 XP (chat message)`, `User ali deleted room ...`, `User ali joined the voice chat of room ...`, logins, room settings changes, WebRTC->WebSocket switches, automatic room deletion.

## Room settings (owner)
"تنظیمات" in the room: name, capacity, public/private, room password (also asked when creating a room), room-wide voice volume, voice transport (auto = WebRTC with WebSocket fallback / WebRTC only / WebSocket only), delete room.

## XP notifications
Every XP source (chat, time in voice, daily login) sends a notification, but only while the user is active: not AFK (manual or automatic) and the tab/window visible.

## Member menu (⋯) in a room
- Everyone: click a person's mic icon to mute them just for yourself; in "⋯" set their volume (0-100%) for yourself. Remembered in your browser.
- Room owner also gets: mute for everyone (enforced by the server for relayed audio, obeyed by the client for WebRTC), tag (max 16 chars), kick, ban. Bans are stored in `room_bans` (no unban screen yet).

## User roles
`users.role` = member (default) | supporter | admin | owner. Guests are visitors without an account, so they have no role. The owner is set with `OWNER_USERNAME` in `.env` (the account must already exist) or by hand: `UPDATE users SET role='owner' WHERE username='...';`

## Admin page (/admin) - admin and owner only
- admin: the two live numbers (users online, active rooms), search users, block/unblock, mute in the global chat (minutes, -1 = until removed), list ALL rooms (read only), delete single messages in the global chat (buttons on each message in the lobby).
- owner: all of that + clear the WHOLE global chat or the whole chat of one room at once, change roles (member/supporter/admin; owner only via OWNER_USERNAME), set XP, delete accounts, delete rooms, close a room's voice chat, lock a room's chat, full stats, read activity.log / server.log, send an announcement.
- Admins can only act on members/supporters; nobody can act on themselves or on an owner. A blocked account is logged out at once, cannot log in, and its sockets are closed.
- Every action is written to logs/activity.log. Permissions are checked on the server for every request (the page only hides buttons).

## Chat history
Only the newest 100 messages are kept per room and in the global chat; older ones are deleted automatically.

## Rank by hand (owner)
Admin page > users: the owner can force a player's rank (any tier, or "no rank") or put it back to automatic (from likes). A room's rank follows its owner's rank. Stored in `users.rank_override` (NULL = automatic).

## Tab icon
`public/favicon.svg` (+ `favicon.ico`, `apple-touch-icon.png`): the logo mark, linked in every page's <head>.

## نوتیفیکیشن روم‌ها
اگه عضو رومی باشی و داخل صفحه‌ی همون روم نباشی، با پیام جدید یا ورود و خروج هر نفر از روم نوتیف می‌گیری (کلیک = رفتن به روم). وقتی تب پنهانه نوتیف سیستم هم میاد (اگه مرورگر اجازه داده باشه). دکمه‌ی 🔔 بالای صفحه روشن/خاموشش می‌کنه.

## تنظیمات شخصی‌سازی
دکمه‌ی «⚙ تنظیمات» بالای صفحه (`/settings`): انتخاب تم (بنفش، سبز، آبی، قرمز، نارنجی، خاکستری — همه با مشکی)، حالت سبک، و روشن/خاموش کردن تک‌تک اعلان‌ها (پیام، ورود، خروج، اعلان سیستم، صدا) و اعلان‌های XP (چت، ویس، ورود روزانه، لول‌آپ). روی همان مرورگر ذخیره می‌شود (localStorage).

## تأیید ایمیل
با تنظیم `SMTP_*` در `.env` همه‌ی حساب‌ها (قدیمی و جدید) باید ایمیلشان را تایید کنند؛ تا آن موقع ورود ممکن نیست. لینک ۱۰ دقیقه اعتبار دارد و ارسال دوباره هر ۱ دقیقه ممکن است. اونر از پنل مدیریت (ویرایش کاربر) می‌تواند «ایمیل تایید شده» را دستی تیک بزند.

## اطلاعیه‌ی ماندگار (لاگ آپدیت)
پنل مدیریت > تب «اعلان» (فقط اونر): عنوان + متن بنویس و «ثبت و نمایش به همه» بزن. وسط صفحه نمایش داده می‌شود؛ کاربر آنلاین همان لحظه می‌بیند و کاربر آفلاین بار بعد که وارد شد. هر نفر هر اطلاعیه را فقط یک بار می‌بیند (همان لحظه‌ی نمایش ثبت می‌شود). کسی که بعد از انتشار ثبت‌نام کرده اطلاعیه‌های قدیمی را نمی‌بیند. در همان تب می‌توانی اطلاعیه را حذف کنی و ببینی چند نفر دیده‌اند.

## تیکت (پشتیبانی)
دکمه‌ی «🎫 تیکت‌ها» بالای صفحه (`/tickets`). کاربر موضوع و متن می‌نویسد (حداکثر ۳ تیکت باز همزمان) و داخل همان تیکت با پشتیبانی چت می‌کند؛ پیام‌ها زنده می‌رسند و نشانگر عددی روی دکمه نشان می‌دهد چند تیکت جواب/پیام جدید دارد (حتی اگر آفلاین بوده). ادمین و اونر همه‌ی تیکت‌ها را می‌بینند (فیلتر باز/بسته و جست‌وجو)، جواب می‌دهند و **فقط آن‌ها** می‌توانند تیکت را ببندند یا دوباره باز کنند؛ کاربر در تیکت بسته نمی‌تواند پیام بدهد و باید تیکت جدید بسازد. همه‌ی کارها در activity.log ثبت می‌شود.

## گزارش کاربر و پین پیام
- هر پیام (روم و چت عمومی) دکمه‌ی ⚑ دارد و پروفایل هر کاربر دکمه‌ی «گزارش این کاربر». کاربر دلیل را انتخاب می‌کند (و توضیح اختیاری). متن پیام در لحظه‌ی گزارش کپی می‌شود (حتی اگر بعداً پاک شود).
- ادمین و اونر: پنل مدیریت > تب «گزارش‌ها»: متن پیام، دلیل، گزارش‌دهنده، تعداد گزارش‌های دیگر علیه همان کاربر، پروفایل، بی‌صدا/مسدود، «رسیدگی شد» / «رد گزارش». ادمین‌های آنلاین با گزارش جدید نوتیف می‌گیرند.
- سازنده‌ی روم با دکمه‌ی 📌 کنار هر پیام، آن را بالای چت روم پین می‌کند (یکی در هر لحظه) و با «برداشتن پین» برمی‌دارد.

## صفحه‌ی وضعیت (`/status`)
عمومی و بدون ورود: وضعیت کلی (عادی / کند / مشکل)، کاربر آنلاین، روم فعال، نفر در ویس، کیفیت ویس (تأخیر، افت بسته، تعداد WebRTC در برابر WebSocket) و نمودار یک ساعت اخیر؛ هر ۱۵ ثانیه خودکار به‌روز می‌شود. کیفیت ویس از گزارش‌های خود کاربران داخل ویس (هر ۱۰ ثانیه) محاسبه می‌شود، پس وقتی کسی در ویس نباشد داده‌ای نیست.
ادمین و اونر: پنل مدیریت > تب «سیستم»: جزئیات بیشتر (تأخیر پردازش سرور، رم، اتصال‌ها، خطای ۵۰۰ ساعت اخیر، حجم دیتابیس، وضعیت ایمیل). اونر آخرین هشدارها/خطاهای `server.log` را هم همان‌جا می‌بیند.

## عیب‌یابی ایمیل
- در `.env` اگر `SMTP_*` پر باشد ولی ایمیل نرود: پنل مدیریت > تب «سیستم» > «تست ایمیل» (اونر) خطای دقیق + راه‌حل را نشان می‌دهد؛ همان خطا در `logs/server.log` هم هست (دنبال `E-mail:` یا `Could not send`).
- `EMAIL_VERIFICATION=off` در `.env`: ایمیل ارسال می‌شود ولی ورود بدون تایید هم آزاد است (کلید نجات تا وقتی ایمیل درست شود؛ بعد خط را بردار).
- `SMTP_TLS_REJECT_UNAUTHORIZED=false`: اگر خطای گواهی SSL (altnames) داد. `SMTP_SECURE=true|false` و `SMTP_PORT` برای 465/587.

## سیستم دوستان
- دکمه‌ی دو نفره در نوار بالا → کشوی دوستان از سمت راست (Esc یا کلیک بیرون = بستن).
- افزودن با نام کاربری؛ اگر طرف قبلاً درخواست داده باشد، خودکار دوست می‌شوید.
- داخل پروفایل هر کاربر دکمه‌ی «افزودن به دوستان / لغو / قبول / حذف» هست.
- درخواست جدید و پذیرش، با نوتیف و عدد روی دکمه نمایش داده می‌شود. وضعیت آنلاین/AFK/آفلاین هر ۲۰ ثانیه تازه می‌شود.
- جدول `friendships` خودکار ساخته می‌شود؛ نیازی به مهاجرت دستی نیست.

## پیام شخصی، ری‌اکشن، ریپلای، PWA و پوش
- **پیام شخصی:** دکمه‌ی ✉ بالای صفحه (`/messages`). لیست گفتگوها با عدد پیام‌های نخوانده، تیک خوانده‌شدن، ریپلای و ری‌اکشن. هر نفر در «تنظیمات > پیام شخصی» انتخاب می‌کند چه کسی بتواند برایش پیام بفرستد (همه / فقط دوستان). کاربر بی‌صدا‌شده نمی‌تواند پیام شخصی بفرستد. از هر گفتگو حداکثر ۵۰۰ پیام آخر نگه داشته می‌شود.
- **ری‌اکشن و ریپلای:** در چت روم، چت عمومی و پیام شخصی. روی پیام: ↩ پاسخ، ☺ ری‌اکشن (👍 ❤️ 😂 😮 😢 🔥)، دوباره زدن همان ایموجی آن را برمی‌دارد. پاسخ داده‌شده‌ها به صاحب پیام نوتیف می‌دهد.
- **PWA:** سایت قابل نصب است (Android/Chrome: «نصب برنامه»؛ iPhone: Share > Add to Home Screen). `sw.js` فقط فایل‌های ثابت و صفحه‌ی آفلاین را کش می‌کند و هیچ‌وقت `/api` را کش نمی‌کند. نصب و روشن‌کردن پوش از «تنظیمات > برنامه و اعلان پوش».
- **Push:** بدون نصب پکیج جدید (با crypto خود Node). کلیدهای VAPID بار اول خودکار در فایل `.vapid_keys.json` کنار `server.js` ساخته می‌شوند. **این فایل را موقع آپدیت پاک نکن**؛ با از دست رفتنش همه باید پوش را دوباره روشن کنند. (یا `VAPID_PUBLIC_KEY` و `VAPID_PRIVATE_KEY` را در `.env` بگذار.) پوش فقط وقتی فرستاده می‌شود که کاربر آنلاین نباشد؛ نیاز به HTTPS دارد. اگر هاست اتصال خروجی به سرویس‌های پوش (Google/Mozilla/Apple) را ببندد، لاگ سرور هشدار «Web Push» می‌نویسد.

## دعوت دوست به روم، «در حال نوشتن» و دکمه‌های آیکونی
- **دعوت به روم:** توی کشوی دوستان کنار هر دوست دکمه‌ی 🎮. داخل یه روم باشی همان روم، وگرنه از بین روم‌هایت انتخاب می‌کنی. دوستت یه پنجره‌ی «ورود به روم / بعداً» می‌بیند (اگر آفلاین یا AFK باشد پوش می‌گیرد و با زدنش همین پنجره باز می‌شود). روم خصوصی را فقط سازنده‌اش می‌تواند دعوت کند (کد دعوت داخل دعوت می‌رود). روم رمزدار: دعوت‌شده رمز را وارد می‌کند. بن‌شده‌ها دعوت نمی‌شوند و برای هر دعوت ۳۰ ثانیه فاصله لازم است.
- **در حال نوشتن:** توی چت روم، چت عمومی و پیام شخصی. هیچ‌چیز ذخیره نمی‌شود. هر نفر می‌تواند از «تنظیمات» نمایش نوشتن خودش را خاموش کند.
- **نوار بالا:** همه‌ی دکمه‌ها فقط آیکون دارند (🎫 تیکت، ⚙ تنظیمات، 💤 AFK، 🍃 سبک، 🛡 مدیریت، 🚪 خروج)؛ با نگه داشتن موس/لمس طولانی اسمشان دیده می‌شود.

## تایید ایمیل: لینک یا کد ۶ رقمی
موقع ثبت‌نام کاربر انتخاب می‌کند: **لینک** (یک دکمه در ایمیل) یا **کد ۶ رقمی** (همان‌جا روی صفحه وارد می‌کند و بعد از تایید خودکار وارد می‌شود). هر دو ۱۰ دقیقه اعتبار دارند، ارسال دوباره هر ۱ دقیقه یک بار، و هر لحظه می‌شود «به‌جای کد، لینک بفرست» (و برعکس) را زد. کد با ۵ بار اشتباه باطل می‌شود. کاربری که با ورود به حساب تایید‌نشده‌اش برمی‌خورد، به همان روشی که قبلاً انتخاب کرده ایمیل می‌گیرد. تایید با کد رمز عبور را هم لازم دارد (همان فرم ثبت‌نام/ورود)، پس کسی نمی‌تواند برای حساب دیگران کد حدس بزند.

## حذف خودکار روم (قوانین ایمنی)
- روم وقتی پاک می‌شود که ۵ دقیقه هیچ‌کس داخلش (صفحه‌ی روم یا ویس) نباشد. حداقل `ROOM_IDLE_MS` یک دقیقه است (مقدار خیلی کوچک نادیده گرفته می‌شود).
- «آخرین زمانی که کسی داخل بود» در دیتابیس (`rooms.last_active`) نگه داشته می‌شود، پس Restart یا یک نسخه‌ی دیگر از برنامه (مثلاً هنگام آپدیت) که هنوز آدم‌ها را نگه داشته، روم را زنده نگه می‌دارد.
- ۵ دقیقه‌ی اول بعد از هر Restart هیچ رومی حذف نمی‌شود (آدم‌ها در حال وصل شدن دوباره‌اند).
- صفحه‌ی روم هر ۳۰ ثانیه «من هنوز اینجا هستم» می‌فرستد؛ اگر اتصالش جایش را در روم گم کرده باشد برمی‌گردد.
- اگر رومی خودکار پاک شود، در لاگ سرور (`WARN Room ... was deleted automatically: ...`) و لاگ فعالیت دلیلش با جزئیات (چند دقیقه خالی بود، چند عضو، چند نفر آنلاین، برنامه چند دقیقه است بالاست) نوشته می‌شود.

## اگر دو نسخه از برنامه هم‌زمان روشن باشند
نشانه‌اش: رومی که توش هستی «بدون دلیل» حذف می‌شود، چت/ویس بین کاربرها تقسیم می‌شود، یا در لاگ هم‌زمان ردپای دو pid دیده می‌شود. نسخه‌ی جدید خودش این را تشخیص می‌دهد: در `logs/server.log` خط `ANOTHER COPY OF THE APP IS RUNNING: pid ...` می‌نویسد (و در تب «سیستم» مدیریت هم در بخش مشکلات می‌آید) و تا وقتی نسخه‌ی دوم هست هیچ رومی را خودکار حذف نمی‌کند. رفع: cPanel > Setup Node.js App > **Stop App**، چند ثانیه صبر، در Terminal بزن `ps -u $(whoami) -o pid,etime,args | grep [n]ode`؛ اگر هنوز پردازشی هست `kill <pid>`، بعد **Start App**.
