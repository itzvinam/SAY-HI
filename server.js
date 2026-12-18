'use strict';
/* SayHi — No number. No Gmail. Just your ID.
   Zero-dependency Node.js app: HTTP API + Server-Sent Events + JSON file DB.
   Deploy anywhere Node runs (Render free tier etc.). See README for persistence warning. */
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = process.env.PORT || 3000;
const DB_PATH = process.env.DB_PATH || path.join(__dirname, 'data', 'db.json');
const PUBLIC_DIR = path.join(__dirname, 'public');
const MAX_ID_CHANGES_PER_MONTH = 5;
// Mood status presets: shown beside your ID to friends. Optional short text too.
const MOODS = [
  { key: 'happy', emoji: '😊', label: 'Happy' },
  { key: 'chill', emoji: '😌', label: 'Chill' },
  { key: 'romantic', emoji: '🥰', label: 'Romantic' },
  { key: 'overthinking', emoji: '🌙', label: 'Overthinking' },
  { key: 'sad', emoji: '🥺', label: 'Sad' },
  { key: 'tired', emoji: '😴', label: 'Tired' },
  { key: 'focused', emoji: '🎯', label: 'Focused' },
  { key: 'angry', emoji: '😤', label: 'Angry' },
  { key: 'hopeful', emoji: '🌱', label: 'Hopeful' },
  { key: 'busy', emoji: '⏳', label: 'Busy' },
];
// Voice notes: max 60 seconds, max ~1.2 MB decoded audio (opus voice is ~250 KB/min).
const MAX_VOICE_SECONDS = 60;
const MAX_VOICE_BYTES = 1_200_000;
const VOICE_MIME = /^audio\/(webm|ogg|mp4|mpeg|wav|x-m4a|aac)(;.*)?$/;
// Memorable word IDs like "silent-wolf-42" — easy to say, type and remember,
// instead of random strings like MOON-AHH6-XM3M.
const ID_ADJECTIVES = [
  'silent', 'cosmic', 'gentle', 'brave', 'happy', 'lucky', 'velvet', 'golden',
  'silver', 'midnight', 'sleepy', 'dreamy', 'mellow', 'sunny', 'misty', 'quiet',
  'wild', 'calm', 'bright', 'swift', 'cozy', 'royal', 'magic', 'neon',
  'amber', 'coral', 'jade', 'ivory', 'ruby', 'pearl', 'crimson', 'violet',
  'azure', 'scarlet', 'emerald', 'saffron', 'honey', 'maple', 'willow', 'cedar',
  'frosty', 'breezy', 'starry', 'lunar', 'solar', 'ocean', 'river', 'forest',
  'desert', 'cloudy', 'rainy', 'snowy', 'windy', 'electric', 'opal', 'crystal',
  'hidden', 'secret', 'little', 'mighty', 'tiny', 'grand', 'noble', 'rapid',
];
const ID_NOUNS = [
  'wolf', 'moon', 'star', 'river', 'tiger', 'panda', 'falcon', 'otter',
  'fox', 'bear', 'lion', 'eagle', 'whale', 'dolphin', 'rabbit', 'turtle',
  'phoenix', 'dragon', 'comet', 'planet', 'nebula', 'galaxy', 'aurora', 'eclipse',
  'harbor', 'island', 'meadow', 'valley', 'canyon', 'summit', 'lagoon', 'oasis',
  'willow', 'lotus', 'jasmine', 'tulip', 'orchid', 'bamboo', 'maple', 'cedar',
  'violin', 'guitar', 'piano', 'melody', 'rhythm', 'poem', 'story', 'letter',
  'lantern', 'candle', 'mirror', 'compass', 'anchor', 'voyager', 'wanderer', 'dreamer',
  'knight', 'wizard', 'pirate', 'hunter', 'keeper', 'seeker', 'rider', 'sailor',
];

// ---------- DB ----------
let db = { users: {}, usedIds: [], friendships: [], messages: [], sessions: {} };
function loadDb() {
  try { db = JSON.parse(fs.readFileSync(DB_PATH, 'utf8')); }
  catch { saveDb(); }
  db.users ||= {}; db.usedIds ||= []; db.friendships ||= []; db.messages ||= []; db.sessions ||= {};
}
let saveTimer = null;
function saveDb() {
  fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
  const tmp = DB_PATH + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(db));
  fs.renameSync(tmp, DB_PATH); // atomic-ish
}
function saveSoon() { clearTimeout(saveTimer); saveTimer = setTimeout(saveDb, 100); }
loadDb();

// ---------- helpers ----------
const usedIdSet = () => new Set(db.usedIds.map(id => String(id).toLowerCase()));
const pick = arr => arr[crypto.randomInt(arr.length)];
function generateId() {
  const used = usedIdSet();
  for (let attempt = 0; attempt < 10000; attempt++) {
    // Short, friendly numbers first (silent-wolf-42); widen only if the
    // friendly space ever gets crowded, so IDs stay unique forever.
    const num = attempt < 2000 ? crypto.randomInt(2, 100) : crypto.randomInt(100, 1000);
    const id = `${pick(ID_ADJECTIVES)}-${pick(ID_NOUNS)}-${num}`;
    if (!used.has(id) && !db.users[id]) return id; // uniqueness enforced; never reused (usedIds keeps every ID ever issued)
  }
  throw new Error('Could not generate unique ID');
}
// IDs are case-insensitive to type: "Silent-Wolf-42", "SILENT-WOLF-42" and
// "silent-wolf-42" all find the same person. Old MOON-XXXX-XXXX IDs issued
// before this change keep working too. Returns the canonical stored ID when
// the user exists, otherwise the normalised input (for clean 404s).
function canonicalId(raw) {
  const input = String(raw ?? '').trim().slice(0, 40);
  if (db.users[input]) return input;
  const lower = input.toLowerCase();
  if (db.users[lower]) return lower;
  const upper = input.toUpperCase();
  if (db.users[upper]) return upper;
  return lower;
}
function hashPin(pin, salt = crypto.randomBytes(16).toString('hex')) {
  const hash = crypto.scryptSync(String(pin), salt, 64).toString('hex');
  return { salt, hash };
}
function verifyPin(pin, stored) {
  const { hash } = hashPin(pin, stored.salt);
  return crypto.timingSafeEqual(Buffer.from(hash, 'hex'), Buffer.from(stored.hash, 'hex'));
}
const tokenHash = t => crypto.createHash('sha256').update(t).digest('hex');
function createSession(userId) {
  const token = crypto.randomBytes(32).toString('hex');
  db.sessions[tokenHash(token)] = { userId, createdAt: Date.now() };
  saveSoon();
  return token;
}
function authUser(req) {
  const m = /^Bearer\s+(.+)$/.exec(req.headers.authorization || '');
  const token = m ? m[1] : new URL(req.url, 'http://x').searchParams.get('token');
  if (!token) return null;
  const s = db.sessions[tokenHash(token)];
  return s ? db.users[s.userId] || null : null;
}
const monthKey = () => new Date().toISOString().slice(0, 7); // YYYY-MM (UTC)
function idChangesLeft(user) {
  const used = (user.idChanges && user.idChanges[monthKey()]) || 0;
  return Math.max(0, MAX_ID_CHANGES_PER_MONTH - used);
}
const clean = (s, max) => String(s ?? '').trim().slice(0, max);
const publicUser = u => u && ({ id: u.id, name: u.name, avatar: u.avatar, mood: u.mood || null, online: isOnline(u.id), lastSeen: u.lastSeen });

// presence via SSE connections
const sseClients = new Map(); // userId -> Set<res>
const isOnline = id => sseClients.has(id) && sseClients.get(id).size > 0;
function pushEvent(userId, event, data) {
  const set = sseClients.get(userId);
  if (!set) return;
  for (const res of set) res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}
function broadcastPresence(user) {
  for (const f of friendsOf(user.id)) pushEvent(f, 'presence', { id: user.id, online: isOnline(user.id), lastSeen: user.lastSeen });
}
function friendsOf(id) {
  const out = [];
  for (const fr of db.friendships) {
    if (fr.status !== 'accepted') continue;
    if (fr.a === id) out.push(fr.b); else if (fr.b === id) out.push(fr.a);
  }
  return out;
}
const findFriendship = (a, b) => db.friendships.find(fr => (fr.a === a && fr.b === b) || (fr.a === b && fr.b === a));

// basic rate limit: 120 req/min/IP, stricter for auth
const rate = new Map();
function rateLimited(ip, bucket, limit) {
  const now = Date.now(), key = bucket + ':' + ip;
  const arr = (rate.get(key) || []).filter(t => now - t < 60000);
  arr.push(now); rate.set(key, arr);
  return arr.length > limit;
}

// ---------- HTTP ----------
function send(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(body);
}
function readBody(req, maxBytes = 20000) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', c => { data += c; if (data.length > maxBytes) req.destroy(); });
    req.on('end', () => { try { resolve(data ? JSON.parse(data) : {}); } catch { reject(new Error('bad json')); } });
    req.on('error', reject);
  });
}
const MIME = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.svg': 'image/svg+xml', '.png': 'image/png' };
function serveStatic(req, res, pathname) {
  const file = pathname === '/' ? 'index.html' : pathname.slice(1);
  const full = path.normalize(path.join(PUBLIC_DIR, file));
  if (!full.startsWith(PUBLIC_DIR) || !fs.existsSync(full) || fs.statSync(full).isDirectory()) {
    res.writeHead(404); return res.end('Not found');
  }
  res.writeHead(200, { 'Content-Type': MIME[path.extname(full)] || 'application/octet-stream' });
  fs.createReadStream(full).pipe(res);
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const p = url.pathname;
  const ip = req.headers['x-forwarded-for']?.split(',')[0] || req.socket.remoteAddress || 'unknown';
  try {
    if (!p.startsWith('/api/')) return serveStatic(req, res, p);
    if (rateLimited(ip, 'api', 240)) return send(res, 429, { error: 'Too many requests, slow down.' });

    // --- instant signup: enter app -> unique ID immediately ---
    if (p === '/api/instant' && req.method === 'POST') {
      if (rateLimited(ip, 'auth', 20)) return send(res, 429, { error: 'Too many signups, try again in a minute.' });
      const body = await readBody(req);
      let pin = clean(body.pin, 8);
      let generatedPin = null;
      if (!pin) { generatedPin = String(crypto.randomInt(100000, 1000000)); pin = generatedPin; }
      if (!/^\d{4,8}$/.test(pin)) return send(res, 400, { error: 'PIN must be 4-8 digits.' });
      const id = generateId();
      const user = {
        id, name: clean(body.name, 30) || 'SayHi friend',
        avatar: clean(body.avatar, 8) || '🌙',
        pin: hashPin(pin), mood: null, createdAt: Date.now(), lastSeen: Date.now(), idChanges: {},
      };
      db.users[id] = user;
      db.usedIds.push(id); // never reused, even after change/delete
      saveDb();
      return send(res, 201, { user: publicUser(user), token: createSession(id), idChangesLeft: idChangesLeft(user), ...(generatedPin ? { generatedPin } : {}) });
    }

    // --- login back with ID + PIN ---
    if (p === '/api/login' && req.method === 'POST') {
      if (rateLimited(ip, 'auth', 20)) return send(res, 429, { error: 'Too many tries, wait a minute.' });
      const body = await readBody(req);
      const user = db.users[canonicalId(body.id)];
      if (!user || !verifyPin(clean(body.pin, 8), user.pin)) return send(res, 401, { error: 'Wrong ID or PIN.' });
      user.lastSeen = Date.now(); saveSoon();
      return send(res, 200, { user: publicUser(user), token: createSession(user.id), idChangesLeft: idChangesLeft(user) });
    }

    const me = authUser(req);
    if (!me) return send(res, 401, { error: 'Please log in.' });

    if (p === '/api/me' && req.method === 'GET')
      return send(res, 200, { user: publicUser(me), idChangesLeft: idChangesLeft(me) });

    if (p === '/api/me' && req.method === 'PATCH') {
      const body = await readBody(req);
      if (body.name !== undefined) me.name = clean(body.name, 30) || me.name;
      if (body.avatar !== undefined) me.avatar = clean(body.avatar, 8) || me.avatar;
      if (body.mood !== undefined) {
        if (body.mood === null) me.mood = null;
        else {
          const preset = MOODS.find(m => m.key === clean(body.mood?.key, 20));
          if (!preset) return send(res, 400, { error: 'Pick a mood from the list.' });
          me.mood = { ...preset, text: clean(body.mood.text, 60), updatedAt: Date.now() };
        }
        for (const f of friendsOf(me.id)) pushEvent(f, 'mood', { id: me.id, mood: me.mood });
      }
      saveSoon();
      return send(res, 200, { user: publicUser(me), idChangesLeft: idChangesLeft(me) });
    }

    // --- change ID: max 5/month, old ID retired forever ---
    if (p === '/api/me/change-id' && req.method === 'POST') {
      if (idChangesLeft(me) <= 0)
        return send(res, 403, { error: `ID change limit reached (${MAX_ID_CHANGES_PER_MONTH}/month). Try next month.`, idChangesLeft: 0 });
      const oldId = me.id;
      const newId = generateId();
      me.idChanges[monthKey()] = (me.idChanges[monthKey()] || 0) + 1;
      delete db.users[oldId];
      me.id = newId;
      db.users[newId] = me;
      db.usedIds.push(newId); // oldId stays in usedIds -> never reused
      for (const fr of db.friendships) { if (fr.a === oldId) fr.a = newId; if (fr.b === oldId) fr.b = newId; }
      for (const m of db.messages) { if (m.from === oldId) m.from = newId; if (m.to === oldId) m.to = newId; }
      for (const s of Object.values(db.sessions)) if (s.userId === oldId) s.userId = newId;
      saveDb();
      for (const f of friendsOf(newId)) pushEvent(f, 'friend-id-changed', { oldId, newId });
      return send(res, 200, { user: publicUser(me), idChangesLeft: idChangesLeft(me), oldId });
    }

    // --- lookup by ID ---
    const lookup = /^\/api\/users\/(.+)$/.exec(p);
    if (lookup && req.method === 'GET') {
      const u = db.users[canonicalId(decodeURIComponent(lookup[1]))];
      if (!u) return send(res, 404, { error: 'No one with that ID.' });
      const fr = findFriendship(me.id, u.id);
      return send(res, 200, { user: publicUser(u), relation: !fr ? 'none' : fr.status === 'accepted' ? 'friends' : fr.a === me.id ? 'requested' : 'incoming' });
    }

    // --- friend request ---
    if (p === '/api/friends/request' && req.method === 'POST') {
      const body = await readBody(req);
      const targetId = canonicalId(body.id);
      if (targetId === me.id) return send(res, 400, { error: "That's your own ID 🙂" });
      if (!db.users[targetId]) return send(res, 404, { error: 'No one with that ID.' });
      const existing = findFriendship(me.id, targetId);
      if (existing) return send(res, 409, { error: existing.status === 'accepted' ? 'Already friends.' : 'Request already pending.' });
      db.friendships.push({ a: me.id, b: targetId, status: 'pending', createdAt: Date.now() });
      saveDb();
      pushEvent(targetId, 'friend-request', { from: publicUser(me) });
      return send(res, 201, { ok: true });
    }

    if (p === '/api/friends/respond' && req.method === 'POST') {
      const body = await readBody(req);
      const fromId = canonicalId(body.fromId);
      const fr = db.friendships.find(f => f.a === fromId && f.b === me.id && f.status === 'pending');
      if (!fr) return send(res, 404, { error: 'No pending request from that ID.' });
      if (body.accept) { fr.status = 'accepted'; pushEvent(fromId, 'friend-accepted', { from: publicUser(me) }); }
      else db.friendships = db.friendships.filter(f => f !== fr);
      saveDb();
      return send(res, 200, { ok: true });
    }

    if (p === '/api/friends' && req.method === 'GET') {
      const unread = {};
      for (const m of db.messages) if (m.to === me.id && !m.seenAt) unread[m.from] = (unread[m.from] || 0) + 1;
      return send(res, 200, {
        friends: friendsOf(me.id).map(id => ({ ...publicUser(db.users[id]), unread: unread[id] || 0 })),
        incoming: db.friendships.filter(f => f.b === me.id && f.status === 'pending').map(f => publicUser(db.users[f.a])),
        outgoing: db.friendships.filter(f => f.a === me.id && f.status === 'pending').map(f => publicUser(db.users[f.b])),
      });
    }

    // --- messages ---
    const thread = /^\/api\/messages\/(.+)$/.exec(p);
    if (thread && req.method === 'GET') {
      const otherId = canonicalId(decodeURIComponent(thread[1]));
      const fr = findFriendship(me.id, otherId);
      if (!fr || fr.status !== 'accepted') return send(res, 403, { error: 'You are not friends yet.' });
      let changed = false;
      const msgs = db.messages.filter(m => (m.from === me.id && m.to === otherId) || (m.from === otherId && m.to === me.id));
      for (const m of msgs) if (m.to === me.id && !m.seenAt) { m.seenAt = Date.now(); changed = true; }
      if (changed) { saveSoon(); pushEvent(otherId, 'seen', { by: me.id }); }
      return send(res, 200, { messages: msgs.slice(-200) });
    }
    if (p === '/api/messages' && req.method === 'POST') {
      if (rateLimited(ip, 'msg', 120)) return send(res, 429, { error: 'Sending too fast.' });
      // Voice notes arrive as base64, so this route allows a bigger body.
      const body = await readBody(req, MAX_VOICE_BYTES * 1.4 + 20000);
      const toId = canonicalId(body.toId);
      const fr = findFriendship(me.id, toId);
      if (!fr || fr.status !== 'accepted') return send(res, 403, { error: 'You are not friends yet.' });
      let msg;
      if (body.type === 'voice') {
        const mime = clean(body.audio?.mime, 60);
        const data = typeof body.audio?.data === 'string' ? body.audio.data : '';
        const duration = Math.round(Number(body.audio?.duration) || 0);
        if (!VOICE_MIME.test(mime)) return send(res, 400, { error: 'That audio format is not supported.' });
        if (!/^[A-Za-z0-9+/=]+$/.test(data) || data.length < 100) return send(res, 400, { error: 'Voice note was empty.' });
        if (data.length * 0.75 > MAX_VOICE_BYTES) return send(res, 413, { error: 'Voice note too big (max 60 seconds).' });
        if (duration < 1 || duration > MAX_VOICE_SECONDS) return send(res, 400, { error: `Voice notes can be 1-${MAX_VOICE_SECONDS} seconds.` });
        msg = { id: crypto.randomUUID(), from: me.id, to: toId, type: 'voice', text: '', audio: { mime, data, duration }, createdAt: Date.now(), seenAt: null };
      } else {
        const text = clean(body.text, 2000);
        if (!text) return send(res, 400, { error: 'Empty message.' });
        msg = { id: crypto.randomUUID(), from: me.id, to: toId, type: 'text', text, createdAt: Date.now(), seenAt: null };
      }
      db.messages.push(msg); saveSoon();
      // Don't push the audio blob over SSE; the client refetches the thread.
      const { audio, ...light } = msg;
      pushEvent(toId, 'message', audio ? { ...light, audio: { mime: audio.mime, duration: audio.duration } } : msg);
      return send(res, 201, { message: light });
    }

    // --- realtime events (SSE): presence, messages, requests, seen ---
    if (p === '/api/events' && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
      res.write('event: hello\ndata: {}\n\n');
      if (!sseClients.has(me.id)) sseClients.set(me.id, new Set());
      sseClients.get(me.id).add(res);
      me.lastSeen = Date.now(); broadcastPresence(me);
      const ping = setInterval(() => res.write(': ping\n\n'), 25000);
      req.on('close', () => {
        clearInterval(ping);
        sseClients.get(me.id)?.delete(res);
        me.lastSeen = Date.now(); saveSoon(); broadcastPresence(me);
      });
      return;
    }

    return send(res, 404, { error: 'Not found.' });
  } catch (e) {
    console.error(e);
    if (!res.headersSent) send(res, 500, { error: 'Something went wrong.' });
  }
});

if (require.main === module) server.listen(PORT, () => console.log(`SayHi running on http://localhost:${PORT}`));
module.exports = { server, generateId, canonicalId, MAX_ID_CHANGES_PER_MONTH, MOODS, MAX_VOICE_SECONDS, MAX_VOICE_BYTES };
