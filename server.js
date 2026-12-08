// Little Reel — tiny local server. No dependencies; needs Node 18+.
// Run:  node server.js   (or double-click start.bat)
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');
const { spread, highlights } = require('./highlights');

const ROOT = __dirname;
const config = Object.assign(
  { childName: 'Our little one', parentName: '', videoDir: '', photoDir: '', libraryDir: '', birthDate: null, port: 8787, host: '127.0.0.1' },
  safeJson(path.join(ROOT, 'config.json'))
);
if (!config.videoDir || !fs.existsSync(config.videoDir)) {
  console.error('\n  No video folder set up yet. Run the install script first (see README.md).\n');
  process.exit(1);
}
const PYTHON = config.python || (process.platform === 'win32' ? 'python' : 'python3');
const escapeHtml = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const CACHE_DIR = path.join(ROOT, 'cache');
const THUMB_DIR = path.join(CACHE_DIR, 'thumbs');
const META_FILE = path.join(CACHE_DIR, 'meta.json');
fs.mkdirSync(THUMB_DIR, { recursive: true });
const DATA_DIR = path.join(ROOT, 'data'); // favourites: kept apart from the deletable cache
const FAV_FILE = path.join(DATA_DIR, 'favourites.json');
const MUSIC_DIR = path.join(ROOT, 'music');
const REEL_DIR = path.join(ROOT, 'reels');
for (const d of [DATA_DIR, MUSIC_DIR, REEL_DIR]) fs.mkdirSync(d, { recursive: true });
const favs = new Set(Array.isArray(safeJson(FAV_FILE)) ? safeJson(FAV_FILE) : []);
let job = { running: false, progress: 0, error: null };

const VIDEO_EXT = new Map([
  ['.mp4', 'video/mp4'], ['.m4v', 'video/mp4'], ['.mov', 'video/quicktime'],
  ['.webm', 'video/webm'], ['.mkv', 'video/x-matroska'],
]);

function safeJson(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return {}; }
}

// ---------- MP4 / MOV metadata (capture date + duration) ----------
function readMeta(file, stat) {
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const head = Buffer.alloc(16);
    let pos = 0;
    while (pos < stat.size) {
      if (fs.readSync(fd, head, 0, 16, pos) < 8) break;
      let size = head.readUInt32BE(0);
      const type = head.toString('latin1', 4, 8);
      if (size === 1) size = Number(head.readBigUInt64BE(8));
      else if (size === 0) size = stat.size - pos;
      if (size < 8) break;
      if (type === 'moov' && size < 128 * 1024 * 1024) {
        const buf = Buffer.alloc(size);
        fs.readSync(fd, buf, 0, size, pos);
        return parseMoov(buf);
      }
      pos += size;
    }
  } catch { /* fall through */ } finally {
    if (fd !== undefined) try { fs.closeSync(fd); } catch {}
  }
  return {};
}

function parseMoov(buf) {
  const out = {};
  // iPhone local capture time, e.g. 2023-07-06T19:29:30+0100
  const m = buf.toString('latin1').match(/(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})([+-]\d{4}|Z)?/);
  if (m) {
    const t = Date.parse(m[1] + (m[2] ? (m[2] === 'Z' ? 'Z' : m[2].slice(0, 3) + ':' + m[2].slice(3)) : 'Z'));
    if (!Number.isNaN(t)) out.date = t;
  }
  const i = buf.indexOf('mvhd');
  if (i > 0) {
    const v = buf[i + 4];
    let created, timescale, duration;
    if (v === 1) {
      created = Number(buf.readBigUInt64BE(i + 8));
      timescale = buf.readUInt32BE(i + 24);
      duration = Number(buf.readBigUInt64BE(i + 28));
    } else {
      created = buf.readUInt32BE(i + 8);
      timescale = buf.readUInt32BE(i + 16);
      duration = buf.readUInt32BE(i + 20);
    }
    if (timescale) out.duration = duration / timescale;
    const ms = (created - 2082844800) * 1000; // 1904 -> 1970 epoch
    if (!out.date && created > 0 && ms > Date.UTC(1995, 0, 1)) out.date = ms;
  }
  return out;
}

// ---------- library scan ----------
let cache = safeJson(META_FILE); // key -> {size, mtime, date, duration}
let library = [];
const byId = new Map();

function idFor(name, size) {
  return crypto.createHash('sha1').update(name + '|' + size).digest('hex').slice(0, 12);
}

function scan() {
  const t0 = Date.now();
  const files = [];
  for (const ent of fs.readdirSync(config.videoDir, { withFileTypes: true })) {
    if (!ent.isFile()) continue;
    const ext = path.extname(ent.name).toLowerCase();
    if (!VIDEO_EXT.has(ext)) continue;
    const full = path.join(config.videoDir, ent.name);
    const st = fs.statSync(full);
    const key = ent.name;
    let c = cache[key];
    if (!c || c.size !== st.size || c.mtime !== st.mtimeMs) {
      c = { size: st.size, mtime: st.mtimeMs, ...readMeta(full, st) };
      cache[key] = c;
    }
    // no capture date inside the file: the older timestamp survives copying, the newer is the download
    const date = c.date || Math.min(st.birthtimeMs || st.mtimeMs, st.mtimeMs);
    files.push({
      id: idFor(ent.name, st.size),
      name: ent.name,
      size: st.size,
      date,
      dated: Boolean(c.date), // false = no capture date in the file, so `date` is a guess
      duration: c.duration || null,
      mime: VIDEO_EXT.get(ext),
      hasThumb: fs.existsSync(path.join(THUMB_DIR, idFor(ent.name, st.size) + '.jpg')),
      _path: full,
    });
  }
  files.sort((a, b) => a.date - b.date || a.name.localeCompare(b.name));
  library = files;
  byId.clear();
  for (const f of files) byId.set(f.id, f);
  fs.writeFileSync(META_FILE, JSON.stringify(cache));
  console.log(`Scanned ${files.length} videos in ${Date.now() - t0}ms`);
}

// ---------- photos (indexed by find_child.py) ----------
const PHOTO_DIR = config.photoDir || path.join(require('os').homedir(), 'Pictures', 'Little Reel Photos');
const PHOTO_INDEX = path.join(DATA_DIR, 'photos.json');
const REJECT_FILE = path.join(DATA_DIR, 'rejected.json');
const photoId = (name) => idFor('photo:' + name, 0);

function photos() {
  const list = Object.entries(safeJson(PHOTO_INDEX))
    .filter(([name]) => fs.existsSync(path.join(PHOTO_DIR, name)))
    .map(([name, p]) => ({ id: photoId(name), name, date: p.date, dated: p.dated, score: p.quality, fav: favs.has('photo:' + name) }))
    .sort((a, b) => a.date - b.date);
  const best = new Set(spread(list.filter((p) => p.dated && p.score >= 55), Infinity, 12).map((p) => p.id));
  return list.map((p) => ({ ...p, highlight: best.has(p.id) }));
}

// "Not them": move the copy aside (never delete) and remember it, so a rescan does not bring it back
function rejectPhoto(name) {
  const index = safeJson(PHOTO_INDEX);
  const aside = path.join(PHOTO_DIR, 'Not them');
  fs.mkdirSync(aside, { recursive: true });
  fs.renameSync(path.join(PHOTO_DIR, name), path.join(aside, name));
  const old = safeJson(REJECT_FILE);
  fs.writeFileSync(REJECT_FILE, JSON.stringify([...(Array.isArray(old) ? old : []), index[name].source, name]));
  delete index[name];
  fs.writeFileSync(PHOTO_INDEX, JSON.stringify(index));
}

// ---------- scores, favourites, reels ----------
function scored() {
  const analysis = safeJson(path.join(CACHE_DIR, 'analysis.json'));
  const list = library.map((v) => {
    const a = analysis[v.name];
    return { ...v, score: a ? a.score : null, start: a ? a.start : 0, duration: v.duration || (a && a.duration) || null, fav: favs.has(v.name) };
  });
  const top = new Set(highlights(list).map((v) => v.id));
  return list.map((v) => ({ ...v, highlight: top.has(v.id) }));
}

const listFiles = (dir, re) => fs.readdirSync(dir).filter((f) => re.test(f));

function ageText(date) {
  if (!config.birthDate) return '';
  const a = new Date(config.birthDate), b = new Date(date);
  const m = (b.getFullYear() - a.getFullYear()) * 12 + b.getMonth() - a.getMonth() - (b.getDate() < a.getDate() ? 1 : 0);
  if (m < 0) return '';
  return m < 24 ? `${m} month${m === 1 ? '' : 's'}` : `${Math.floor(m / 12)} years${m % 12 ? ` ${m % 12} months` : ''}`;
}

function startReel({ source, minutes, music, title }) {
  if (job.running) throw new Error('A reel is already being made.');
  const all = scored();
  const pool = source === 'favourites' ? all.filter((v) => v.fav) : all.filter((v) => v.dated && v.score !== null && v.duration >= 5);
  if (!pool.length) throw new Error(source === 'favourites' ? 'No favourites yet. Tap the heart on some videos first.' : 'Videos have not been analysed yet.');
  const mins = Math.min(20, Math.max(1, Number(minutes) || 3));
  const picked = spread(pool, Math.round((mins * 60) / 5.2));
  const track = listFiles(MUSIC_DIR, /\.(mp3|m4a|wav|ogg|flac)$/i).find((f) => f === music);
  const credit = track ? safeJson(path.join(MUSIC_DIR, 'credits.json'))[track] : null;
  let lastMonth = '';
  const clips = picked.map((v, i) => {
    const month = new Date(v.date).toLocaleDateString('en-GB', { month: 'long', year: 'numeric' });
    const caption = !v.dated || month === lastMonth ? '' : [month, ageText(v.date)].filter(Boolean).join('  ·  ');
    if (v.dated) lastMonth = month;
    return {
      path: v._path, start: v.start || 0, month, caption: i === 0 ? '' : caption,
      title: i === 0 ? String(title || config.childName).slice(0, 60) : '',
      credit: i === picked.length - 1 && credit ? credit : '',
    };
  });
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
  const jobFile = path.join(CACHE_DIR, 'reel-job.json');
  fs.writeFileSync(jobFile, JSON.stringify({ clips, music: track ? path.join(MUSIC_DIR, track) : null, out: path.join(REEL_DIR, `reel-${stamp}.mp4`) }));
  job = { running: true, progress: 0, error: null };
  const child = spawn(PYTHON, [path.join(ROOT, 'montage.py'), jobFile]);
  let errors = '';
  child.stdout.on('data', (d) => { const m = String(d).match(/PROGRESS (\d+)(?![\s\S]*PROGRESS)/); if (m) job.progress = Number(m[1]); });
  child.stderr.on('data', (d) => { errors = (errors + d).slice(-1500); process.stderr.write(d); });
  child.on('error', (e) => { job = { running: false, progress: 0, error: e.message }; });
  child.on('close', (code) => { job = { running: false, progress: code ? 0 : 100, error: code ? errors || 'Render failed' : null }; });
}

function readJson(req, cb) {
  let body = '';
  req.on('data', (c) => { body += c; if (body.length > 1e4) req.destroy(); });
  req.on('end', () => { try { cb(JSON.parse(body) || {}); } catch { cb({}); } });
}

// ---------- HTTP ----------
const STATIC = new Map([
  ['.html', 'text/html; charset=utf-8'], ['.css', 'text/css; charset=utf-8'],
  ['.js', 'text/javascript; charset=utf-8'], ['.svg', 'image/svg+xml'],
  ['.png', 'image/png'], ['.ico', 'image/x-icon'],
]);

function send(res, code, body, type = 'text/plain; charset=utf-8', extra = {}) {
  res.writeHead(code, { 'Content-Type': type, ...extra });
  res.end(body);
}

function streamVideo(req, res, f) {
  const size = f.size;
  const range = req.headers.range;
  const base = { 'Content-Type': f.mime, 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-cache' };
  let start = 0, end = size - 1, code = 200;
  if (range) {
    const m = /bytes=(\d*)-(\d*)/.exec(range);
    if (m) {
      if (m[1] === '' && m[2] !== '') { start = Math.max(0, size - Number(m[2])); }
      else {
        start = m[1] === '' ? 0 : Number(m[1]);
        if (m[2] !== '') end = Math.min(Number(m[2]), size - 1);
      }
      if (start > end || start >= size) {
        return send(res, 416, '', 'text/plain', { 'Content-Range': `bytes */${size}` });
      }
      code = 206;
    }
  }
  const headers = { ...base, 'Content-Length': end - start + 1 };
  if (code === 206) headers['Content-Range'] = `bytes ${start}-${end}/${size}`;
  res.writeHead(code, headers);
  const stream = fs.createReadStream(f._path, { start, end, highWaterMark: 1024 * 1024 });
  stream.on('error', () => res.destroy());
  res.on('close', () => stream.destroy());
  stream.pipe(res);
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  // Only answer to addresses that mean "this computer". Stops a website from pointing its own
  // domain at us (DNS rebinding) to read the videos. IP addresses and Tailscale names are safe.
  const name = (req.headers.host || '').replace(/:\d+$/, '').replace(/^\[|\]$/g, '');
  if (!(name === 'localhost' || require('net').isIP(name) || name.endsWith('.ts.net'))) return send(res, 403, 'Forbidden');
  // nothing in the page may load from, or send to, anywhere else
  res.setHeader('Content-Security-Policy', "default-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'");
  res.setHeader('Referrer-Policy', 'no-referrer');
  const p = decodeURIComponent(url.pathname);

  // stop other websites open in the browser from changing anything
  const from = req.headers.origin && URL.canParse(req.headers.origin) ? new URL(req.headers.origin).host : req.headers.origin;
  // x-forwarded-host is set by "tailscale serve", used for phone access
  if (req.method === 'POST' && from && from !== req.headers.host && from !== req.headers['x-forwarded-host']) {
    return send(res, 403, 'Forbidden');
  }
  const json = (code, data) => send(res, code, JSON.stringify(data), 'application/json', { 'Cache-Control': 'no-cache' });
  let f;
  if (req.method === 'POST' && (f = p.match(/^\/api\/fav\/([0-9a-f]{12})$/))) {
    const v = byId.get(f[1]);
    if (!v) return send(res, 404, 'Not found');
    return readJson(req, ({ on }) => {
      if (on) favs.add(v.name); else favs.delete(v.name);
      fs.writeFileSync(FAV_FILE, JSON.stringify([...favs]));
      json(200, { fav: favs.has(v.name) });
    });
  }
  if (p === '/api/photos') return json(200, { photos: photos() });
  if ((f = p.match(/^\/(photo|photo-thumb|api\/photo-fav|api\/photo-reject)\/([0-9a-f]{12})$/))) {
    const photo = photos().find((x) => x.id === f[2]);
    if (!photo) return send(res, 404, 'Not found');
    if (f[1] === 'api/photo-reject' && req.method === 'POST') { rejectPhoto(photo.name); return json(200, {}); }
    if (f[1] === 'api/photo-fav' && req.method === 'POST') {
      return readJson(req, ({ on }) => {
        if (on) favs.add('photo:' + photo.name); else favs.delete('photo:' + photo.name);
        fs.writeFileSync(FAV_FILE, JSON.stringify([...favs]));
        json(200, {});
      });
    }
    const view = path.join(CACHE_DIR, 'photo_view', photo.name + '.jpg'); // JPEG stand-in for HEIC
    const file = f[1] === 'photo' ? (fs.existsSync(view) ? view : path.join(PHOTO_DIR, photo.name)) : path.join(CACHE_DIR, 'photo_thumbs', photo.name + '.jpg');
    return fs.readFile(file, (err, data) => (err ? send(res, 404, 'Not found') : send(res, 200, data, 'image/jpeg', { 'Cache-Control': 'max-age=86400' })));
  }
  if (p === '/api/reel' && req.method === 'POST') {
    return readJson(req, (body) => {
      try { startReel(body); json(202, job); } catch (e) { json(400, { error: e.message }); }
    });
  }
  if (p === '/api/reel') {
    return json(200, { ...job, music: listFiles(MUSIC_DIR, /\.(mp3|m4a|wav|ogg|flac)$/i), reels: listFiles(REEL_DIR, /\.mp4$/).sort().reverse() });
  }
  if ((f = p.match(/^\/reel\/(reel-[\d-]+\.mp4)$/))) {
    const file = path.join(REEL_DIR, f[1]);
    return fs.existsSync(file)
      ? streamVideo(req, res, { _path: file, size: fs.statSync(file).size, mime: 'video/mp4' })
      : send(res, 404, 'Not found');
  }

  if (p === '/api/videos') {
    return send(res, 200, JSON.stringify({
      birthDate: config.birthDate,
      videos: scored().map(({ _path, ...v }) => v),
    }), 'application/json', { 'Cache-Control': 'no-cache' });
  }
  if (p === '/api/rescan' && req.method === 'POST') {
    scan();
    return send(res, 200, JSON.stringify({ count: library.length }), 'application/json');
  }
  let m;
  if ((m = p.match(/^\/video\/([0-9a-f]{12})$/))) {
    const f = byId.get(m[1]);
    return f ? streamVideo(req, res, f) : send(res, 404, 'Not found');
  }
  if ((m = p.match(/^\/thumb\/([0-9a-f]{12})$/))) {
    const file = path.join(THUMB_DIR, m[1] + '.jpg');
    if (req.method === 'POST') {
      if (!byId.has(m[1])) return send(res, 404, 'Not found');
      const chunks = []; let n = 0;
      req.on('data', (c) => { n += c.length; if (n < 2e6) chunks.push(c); });
      req.on('end', () => {
        if (n >= 2e6) return send(res, 413, 'Too large');
        fs.writeFile(file, Buffer.concat(chunks), () => { byId.get(m[1]).hasThumb = true; send(res, 204, ''); });
      });
      return;
    }
    return fs.readFile(file, (err, data) =>
      err ? send(res, 404, 'No thumb') : send(res, 200, data, 'image/jpeg', { 'Cache-Control': 'max-age=31536000, immutable' }));
  }

  // static files
  const rel = p === '/' ? 'index.html' : p.replace(/^\/+/, '');
  const file = path.join(ROOT, 'public', rel);
  if (!file.startsWith(path.join(ROOT, 'public'))) return send(res, 403, 'Forbidden');
  fs.readFile(file, (err, data) => {
    if (err) return send(res, 404, 'Not found');
    if (rel === 'index.html') {
      data = String(data).replace(/\{\{child\}\}/g, () => escapeHtml(config.childName))
        .replace(/\{\{parent\}\}/g, () => escapeHtml(config.parentName));
    }
    send(res, 200, data, STATIC.get(path.extname(file)) || 'application/octet-stream', { 'Cache-Control': 'no-cache' });
  });
});

scan();
server.listen(config.port, config.host, () => {
  console.log(`\n  Little Reel is running at  http://${config.host === '0.0.0.0' ? 'localhost' : config.host}:${config.port}\n  (Ctrl+C to stop)\n`);
});
