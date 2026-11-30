const express = require('express');
const multer = require('multer');
const Database = require('better-sqlite3');
const fs = require('fs');
const path = require('path');

const DATA = process.env.DATA_DIR || path.join(__dirname, 'data');
const UP = path.join(DATA, 'uploads');
const KEEP_DAYS = parseFloat(process.env.UPLOAD_DAYS || '7'); // الصور تُحذف بعد هذه المدة
fs.mkdirSync(UP, { recursive: true });

const db = new Database(path.join(DATA, 'pplus.db'));
db.pragma('journal_mode = WAL');
db.exec(`
CREATE TABLE IF NOT EXISTS users(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT,
  handle TEXT UNIQUE,
  city TEXT DEFAULT '',
  bio TEXT DEFAULT '',
  avatar TEXT DEFAULT '',
  cover TEXT DEFAULT '',
  ts INTEGER,
  verified INTEGER DEFAULT 0,
  vreq TEXT DEFAULT '',
  vstatus TEXT DEFAULT '',
  vreason TEXT DEFAULT '',
  isAdmin INTEGER DEFAULT 0
);
CREATE TABLE IF NOT EXISTS posts(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  uid INTEGER,
  text TEXT,
  media TEXT DEFAULT '',
  mtype TEXT DEFAULT '',
  ts INTEGER,
  deleted INTEGER DEFAULT 0
);
CREATE TABLE IF NOT EXISTS likes(pid INTEGER, uid INTEGER, PRIMARY KEY(pid,uid));
CREATE TABLE IF NOT EXISTS saves(pid INTEGER, uid INTEGER, PRIMARY KEY(pid,uid));
CREATE TABLE IF NOT EXISTS comments(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  pid INTEGER,
  uid INTEGER,
  text TEXT,
  parent INTEGER DEFAULT 0,
  ts INTEGER
);
CREATE TABLE IF NOT EXISTS follows(a INTEGER, b INTEGER, PRIMARY KEY(a,b));
CREATE TABLE IF NOT EXISTS blocks(a INTEGER, b INTEGER, PRIMARY KEY(a,b));
CREATE TABLE IF NOT EXISTS notifs(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  to_ INTEGER,
  from_ INTEGER,
  type TEXT,
  pid INTEGER DEFAULT 0,
  ts INTEGER,
  seen INTEGER DEFAULT 0
);
CREATE TABLE IF NOT EXISTS reports(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT,
  target INTEGER,
  by_ INTEGER,
  reason TEXT,
  ts INTEGER
);
`);

// ترقية آمنة في حال وجود قاعدة بيانات قديمة
try { db.exec("ALTER TABLE users ADD COLUMN cover TEXT DEFAULT ''"); } catch (_) {}
try { db.exec("ALTER TABLE posts ADD COLUMN mtype TEXT DEFAULT ''"); } catch (_) {}

class HE extends Error { constructor(c, m) { super(m); this.c = c; } }
const now = () => Date.now();
const all = (s, p = {}) => db.prepare(s).all(p);
const get = (s, p = {}) => db.prepare(s).get(p);
const run = (s, p = {}) => db.prepare(s).run(p);

const app = express();
app.use((req, res, next) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, x-uid');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  req.me = parseInt(req.headers['x-uid']) || 0;
  next();
});
app.use(express.json({ limit: '1mb' }));
app.use('/uploads', express.static(UP, { maxAge: '1h' }));

const h = (fn) => (req, res) => {
  try {
    const r = fn(req);
    res.json(r === undefined ? { ok: true } : r);
  } catch (e) {
    if (!(e instanceof HE)) console.error(e);
    res.status(e.c || 500).json({ error: e.message || 'error' });
  }
};

function notify(to, type, pid, from) {
  if (!to || to === from) return;
  run('INSERT INTO notifs(to_,from_,type,pid,ts) VALUES(@to,@from,@type,@pid,@ts)',
    { to, from, type, pid: pid || 0, ts: now() });
}

const POSTSQL = (extra) => `
SELECT p.*, u.name, u.handle, u.avatar, u.verified,
 (SELECT COUNT(*) FROM likes WHERE pid=p.id) lc,
 (SELECT COUNT(*) FROM comments WHERE pid=p.id) cc,
 EXISTS(SELECT 1 FROM likes WHERE pid=p.id AND uid=@me) liked,
 EXISTS(SELECT 1 FROM saves WHERE pid=p.id AND uid=@me) saved
FROM posts p JOIN users u ON u.id=p.uid
WHERE p.deleted=0 AND p.uid NOT IN (SELECT b FROM blocks WHERE a=@me) ${extra}
ORDER BY p.ts DESC LIMIT 100`;
const posts = (me, extra = '', params = {}) => all(POSTSQL(extra), { me, ...params });

app.get('/', (req, res) => res.json({ ok: true, app: 'Palestine Plus server OK' }));
app.get('/health', (req, res) => res.json({ ok: true }));

// ── حسابات
app.post('/signup', h((req) => {
  const { name, handle, city } = req.body || {};
  const cleanHandle = String(handle || '').trim().toLowerCase();
  if (!name || !/^[a-z0-9_]{3,20}$/.test(cleanHandle)) throw new HE(400, 'بيانات غير صحيحة');
  const first = get('SELECT COUNT(*) n FROM users').n === 0;
  try {
    const r = run('INSERT INTO users(name,handle,city,ts,isAdmin) VALUES(@name,@handle,@city,@ts,@a)',
      { name: String(name).trim().slice(0, 40), handle: cleanHandle, city: String(city || '').trim().slice(0, 40), ts: now(), a: first ? 1 : 0 });
    return get('SELECT * FROM users WHERE id=@id', { id: r.lastInsertRowid });
  } catch (e) { throw new HE(409, 'اسم المستخدم مأخوذ'); }
}));

app.post('/login', h((req) => {
  const u = get('SELECT * FROM users WHERE handle=@h', { h: String(req.body.handle || '').trim().toLowerCase() });
  if (!u) throw new HE(404, 'لا يوجد حساب بهذا الاسم');
  return u;
}));

app.get('/user/:id', h((req) => {
  const u = get('SELECT * FROM users WHERE id=@id', { id: +req.params.id });
  if (!u) throw new HE(404, 'غير موجود');
  return u;
}));

app.post('/user/:id/update', h((req) => {
  const id = +req.params.id, b = req.body || {}, sets = [], p = { id };
  for (const k of ['name', 'bio', 'city', 'avatar', 'cover']) {
    if (typeof b[k] === 'string') {
      sets.push(`${k}=@${k}`);
      p[k] = b[k].slice(0, (k === 'avatar' || k === 'cover') ? 300 : 200);
    }
  }
  if (sets.length) run(`UPDATE users SET ${sets.join(',')} WHERE id=@id`, p);
  return get('SELECT * FROM users WHERE id=@id', { id });
}));

app.get('/users/search', h((req) => all(
  'SELECT * FROM users WHERE (name LIKE @s OR handle LIKE @s) AND id NOT IN (SELECT b FROM blocks WHERE a=@me) LIMIT 30',
  { s: `%${req.query.s || ''}%`, me: req.me })));

app.get('/profile/:id', h((req) => {
  const id = +req.params.id, me = req.me;
  const u = get('SELECT * FROM users WHERE id=@id', { id });
  if (!u) throw new HE(404, 'غير موجود');
  return {
    u,
    fo: get('SELECT COUNT(*) n FROM follows WHERE b=@id', { id }).n,
    fg: get('SELECT COUNT(*) n FROM follows WHERE a=@id', { id }).n,
    isF: !!get('SELECT 1 x FROM follows WHERE a=@me AND b=@id', { me, id }),
    list: posts(me, 'AND p.uid=@uid', { uid: id }),
  };
}));

// ── منشورات
app.get('/posts', h((req) => {
  const me = req.me, { mode, id, s } = req.query;
  if (mode === 'follow') return posts(me, 'AND (p.uid=@me OR p.uid IN (SELECT b FROM follows WHERE a=@me))');
  if (mode === 'saved') return posts(me, 'AND p.id IN (SELECT pid FROM saves WHERE uid=@me)');
  if (mode === 'one') return posts(me, 'AND p.id=@id', { id: +id });
  if (mode === 'search') return posts(me, 'AND p.text LIKE @s', { s: `%${s || ''}%` });
  return posts(me);
}));

app.post('/posts', h((req) => {
  const { text, media, mtype } = req.body || {};
  if (!req.me) throw new HE(401, 'سجّل الدخول');
  if (!String(text || '').trim() && !media) throw new HE(400, 'فارغ');
  const r = run('INSERT INTO posts(uid,text,media,mtype,ts) VALUES(@uid,@text,@media,@mtype,@ts)',
    { uid: req.me, text: String(text || '').slice(0, 2000), media: String(media || ''), mtype: String(mtype || ''), ts: now() });
  return { id: Number(r.lastInsertRowid) };
}));

app.post('/posts/:id/edit', h((req) => {
  run('UPDATE posts SET text=@t WHERE id=@id AND uid=@me',
    { t: String(req.body.text || '').slice(0, 2000), id: +req.params.id, me: req.me });
}));

app.post('/posts/:id/delete', h((req) => {
  run('UPDATE posts SET deleted=1 WHERE id=@id AND uid=@me', { id: +req.params.id, me: req.me });
}));

app.post('/posts/:id/like', h((req) => {
  const pid = +req.params.id, me = req.me;
  if (get('SELECT 1 x FROM likes WHERE pid=@pid AND uid=@me', { pid, me })) {
    run('DELETE FROM likes WHERE pid=@pid AND uid=@me', { pid, me });
    return { liked: false };
  } else {
    run('INSERT INTO likes(pid,uid) VALUES(@pid,@me)', { pid, me });
    const p = get('SELECT uid FROM posts WHERE id=@pid', { pid });
    if (p) notify(p.uid, 'like', pid, me);
    return { liked: true };
  }
}));

app.post('/posts/:id/save', h((req) => {
  const pid = +req.params.id, me = req.me;
  if (get('SELECT 1 x FROM saves WHERE pid=@pid AND uid=@me', { pid, me })) {
    run('DELETE FROM saves WHERE pid=@pid AND uid=@me', { pid, me });
    return { saved: false };
  } else {
    run('INSERT INTO saves(pid,uid) VALUES(@pid,@me)', { pid, me });
    return { saved: true };
  }
}));

// ── تعليقات
app.get('/posts/:id/comments', h((req) => all(
  `SELECT c.*, u.name, u.handle, u.avatar, u.verified FROM comments c JOIN users u ON u.id=c.uid
   WHERE c.pid=@pid AND c.uid NOT IN (SELECT b FROM blocks WHERE a=@me) ORDER BY c.ts`,
  { pid: +req.params.id, me: req.me })));

app.post('/posts/:id/comments', h((req) => {
  const pid = +req.params.id, me = req.me, text = String(req.body.text || '').trim().slice(0, 500);
  const parent = +req.body.parent || 0;
  if (!me || !text) throw new HE(400, 'فارغ');
  run('INSERT INTO comments(pid,uid,text,parent,ts) VALUES(@pid,@me,@text,@parent,@ts)',
    { pid, me, text, parent, ts: now() });
  if (parent) {
    const pc = get('SELECT uid FROM comments WHERE id=@id', { id: parent });
    if (pc) notify(pc.uid, 'reply', pid, me);
  } else {
    const p = get('SELECT uid FROM posts WHERE id=@pid', { pid });
    if (p) notify(p.uid, 'comment', pid, me);
  }
}));

app.post('/comments/:id/delete', h((req) => {
  run('DELETE FROM comments WHERE (id=@id OR parent=@id) AND uid=@me', { id: +req.params.id, me: req.me });
}));

// ── متابعة وحظر
app.post('/follow/:uid', h((req) => {
  const b = +req.params.uid, a = req.me;
  if (get('SELECT 1 x FROM follows WHERE a=@a AND b=@b', { a, b })) {
    run('DELETE FROM follows WHERE a=@a AND b=@b', { a, b });
    return { following: false };
  } else {
    run('INSERT OR IGNORE INTO follows(a,b) VALUES(@a,@b)', { a, b });
    notify(b, 'follow', 0, a);
    return { following: true };
  }
}));

app.post('/block/:uid', h((req) => {
  run('INSERT OR IGNORE INTO blocks(a,b) VALUES(@a,@b)', { a: req.me, b: +req.params.uid });
}));

// ── إشعارات
app.get('/notifs', h((req) => all(
  `SELECT n.*, u.name, u.handle, u.avatar FROM notifs n JOIN users u ON u.id=n.from_
   WHERE n.to_=@me AND n.from_ NOT IN (SELECT b FROM blocks WHERE a=@me) ORDER BY n.ts DESC LIMIT 50`,
  { me: req.me })));

app.get('/notifs/count', h((req) => ({ n: get('SELECT COUNT(*) n FROM notifs WHERE to_=@me AND seen=0', { me: req.me }).n })));
app.post('/notifs/read', h((req) => { run('UPDATE notifs SET seen=1 WHERE to_=@me', { me: req.me }); }));

// ── بلاغات وتوثيق وإدارة
app.post('/reports', h((req) => {
  run('INSERT INTO reports(kind,target,by_,reason,ts) VALUES(@kind,@target,@me,@reason,@ts)',
    { kind: String(req.body.kind), target: +req.body.target, me: req.me, reason: String(req.body.reason || '').slice(0, 300), ts: now() });
}));

app.post('/verify-request', h((req) => {
  run("UPDATE users SET vreq=@t, vstatus='pending' WHERE id=@me",
    { t: String(req.body.text || '').slice(0, 600), me: req.me });
}));

app.get('/admin', h((req) => ({
  pend: all("SELECT * FROM users WHERE vstatus='pending'"),
  reps: all('SELECT * FROM reports ORDER BY ts DESC'),
})));

app.post('/admin/verify/:id', h((req) => {
  const id = +req.params.id, me = req.me;
  if (req.body.ok) {
    run("UPDATE users SET verified=1, vstatus='ok' WHERE id=@id", { id });
    notify(id, 'vok', 0, me);
  } else {
    run("UPDATE users SET vstatus='no', vreason=@r WHERE id=@id", { id, r: String(req.body.reason || '') });
    notify(id, 'vno', 0, me);
  }
}));

app.post('/admin/report/:id', h((req) => {
  const id = +req.params.id, r = get('SELECT * FROM reports WHERE id=@id', { id });
  if (r && req.body.action === 'hide') {
    if (r.kind === 'post') run('UPDATE posts SET deleted=1 WHERE id=@t', { t: r.target });
    else if (r.kind === 'comment') run('DELETE FROM comments WHERE id=@t', { t: r.target });
  }
  run('DELETE FROM reports WHERE id=@id', { id });
}));

// ── رفع الملفات (تخزين مؤقت)
const upload = multer({
  storage: multer.diskStorage({
    destination: UP,
    filename: (req, file, cb) => {
      const ext = (path.extname(file.originalname || '') || '.jpg').toLowerCase().replace(/[^.a-z0-9]/g, '');
      cb(null, `${Date.now()}_${Math.random().toString(36).slice(2, 8)}${ext}`);
    },
  }),
  limits: { fileSize: 25 * 1024 * 1024 },
});
app.post('/upload', upload.single('file'), (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'لا يوجد ملف' });
  res.json({ url: '/uploads/' + req.file.filename });
});

// حذف الملفات القديمة كل ساعة
function cleanup() {
  const limit = now() - KEEP_DAYS * 86400000;
  for (const f of fs.readdirSync(UP)) {
    try { const fp = path.join(UP, f); if (fs.statSync(fp).mtimeMs < limit) fs.unlinkSync(fp); } catch (_) {}
  }
}
cleanup();
setInterval(cleanup, 3600 * 1000);

const PORT = process.env.PORT || 3000;
app.listen(PORT, '0.0.0.0', () => console.log(`Palestine Plus server running on port ${PORT}`));
