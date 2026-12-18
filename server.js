'use strict';
/* SayHi — No number. No Gmail. Just your username.
   Zero-dependency Node.js app: HTTP API + Server-Sent Events + JSON file DB.
   Deploy anywhere Node runs (Render free tier etc.). See README for persistence warning.
   Identity model: you choose your own unique username + PIN. Internally the
   username is still stored as user.id (and friendships/messages reference it),
   so legacy word-ID accounts (e.g. witty-unicorn-34) migrate in place: their
   old ID simply becomes their username, same PIN, friends/chats intact.
   Every username ever used is reserved forever and never reused by anyone. */
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = process.env.PORT || 3000;
const DB_PATH = process.env.DB_PATH || path.join(__dirname, 'data', 'db.json');
const PUBLIC_DIR = path.join(__dirname, 'public');
const MAX_USERNAME_CHANGES_PER_MONTH = 5;
const MAX_ID_CHANGES_PER_MONTH = MAX_USERNAME_CHANGES_PER_MONTH; // legacy alias
// Username rules: 3-20 chars, lowercase letters/numbers/underscore/dot/hyphen,
// must start with a letter or number. Input is normalised to lowercase and a
// leading "@" is accepted (people type @name). Reserved words can never be taken.
const USERNAME_RE = /^[a-z0-9][a-z0-9_.-]{2,19}$/;
const RESERVED_USERNAMES = new Set([
  'admin', 'administrator', 'sayhi', 'sayhiapp', 'support', 'help', 'official',
  'root', 'system', 'moderator', 'mod', 'staff', 'team', 'api', 'login',
  'signup', 'register', 'me', 'users', 'user', 'friends', 'messages', 'events',
  'instant', 'null', 'undefined', 'everyone', 'all', 'anonymous', 'deleted',
]);
// Mood status presets: shown beside your username to friends. Optional short text too.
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
// ---------- DB ----------
// usedUsernames = every username EVER used (current, changed-away, and legacy
// word-IDs). A name in there can never be registered again by anyone, so nobody
// can impersonate you by grabbing your old username. usedIds is the legacy name
// for the same list; both are kept in sync so old DBs/rollbacks still work.
let db = { users: {}, usedIds: [], usedUsernames: [], friendships: [], messages: [], sessions: {} };
let saveTimer = null;
function saveDb() {
  fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
  const tmp = DB_PATH + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(db));
  fs.renameSync(tmp, DB_PATH); // atomic-ish
}
function saveSoon() { clearTimeout(saveTimer); saveTimer = setTimeout(saveDb, 100); }

const normalizeUsername = raw => String(raw ?? '').trim().replace(/^@+/, '').toLowerCase().slice(0, 40);
function reserveUsername(name) {
  const n = normalizeUsername(name);
  if (!n) return;
  if (!db.usedUsernames.includes(n)) db.usedUsernames.push(n);
  if (!db.usedIds.includes(n)) db.usedIds.push(n);
}
// Migrate legacy accounts in place: word-ID (or old MOON-XXXX-XXXX) becomes the
// username, display name/PIN/friends/chats/mood/voice notes all stay as they are.
function migrateDb() {
  db.users ||= {}; db.usedIds ||= []; db.usedUsernames ||= [];
  db.friendships ||= []; db.messages ||= []; db.sessions ||= {};
  // Union of both ever-used lists, normalised.
  const everUsed = new Set([...db.usedIds, ...db.usedUsernames].map(normalizeUsername).filter(Boolean));
  db.usedUsernames = [...everUsed]; db.usedIds = [...everUsed];
  let changed = false;
  for (const [key, user] of Object.entries(db.users)) {
    const username = normalizeUsername(user.username || user.id || key);
    if (username && username !== key && !db.users[username]) {
      // e.g. legacy uppercase MOON-XXXX-XXXX -> lowercase username; rewire refs.
      delete db.users[key];
      for (const fr of db.friendships) { if (fr.a === key) fr.a = username; if (fr.b === key) fr.b = username; }
      for (const m of db.messages) { if (m.from === key) m.from = username; if (m.to === key) m.to = username; }
      for (const sess of Object.values(db.sessions)) if (sess.userId === key) sess.userId = username;
      db.users[username] = user; changed = true;
    }
    user.id = db.users[username] === user ? username : key;
    user.username = user.id;
    if (!user.name) { user.name = user.username; changed = true; } // display name defaults to username
    user.idChanges ||= {};
    reserveUsername(user.username); // current names are reserved forever too
  }
  if (changed) saveDb();
}
function loadDb() {
  try { db = JSON.parse(fs.readFileSync(DB_PATH, 'utf8')); }
  catch { saveDb(); }
  migrateDb();
}
loadDb();

// ---------- helpers ----------
const usedUsernameSet = () => new Set(db.usedUsernames.map(normalizeUsername));
// Returns { ok, username, error? } — format only, not availability.
function validateUsername(raw) {
  const username = normalizeUsername(raw);
  if (!username) return { ok: false, username, error: 'Choose a username.' };
  if (username.length < 3 || username.length > 20)
    return { ok: false, username, error: 'Username must be 3-20 characters.' };
  if (!USERNAME_RE.test(username) || username.includes('..') || /[._-]$/.test(username))
    return { ok: false, username, error: 'Use lowercase letters, numbers, _ . or - , starting with a letter or number.' };
  if (RESERVED_USERNAMES.has(username))
    return { ok: false, username, error: 'That username is reserved. Pick another one.' };
  return { ok: true, username };
}
// Available = valid format AND never used by anyone (current or in the past).
function usernameStatus(raw, currentUser = null) {
  const v = validateUsername(raw);
  if (!v.ok) return { username: v.username, valid: false, available: false, reason: 'invalid', error: v.error, suggestions: suggestUsernames(v.username) };
  if (currentUser && v.username === currentUser.username)
    return { username: v.username, valid: true, available: false, reason: 'yours', error: 'That is already your username.', suggestions: [] };
  if (db.users[v.username] || usedUsernameSet().has(v.username))
    return { username: v.username, valid: true, available: false, reason: 'taken', error: 'That username is taken. Nobody else can have it — try one of these:', suggestions: suggestUsernames(v.username) };
  return { username: v.username, valid: true, available: true, suggestions: [] };
}
// Suggestions that are actually available right now (checked, not just guessed).
function suggestUsernames(base) {
  const cleanBase = normalizeUsername(base).replace(/[^a-z0-9_.-]/g, '').replace(/^[._-]+/, '').replace(/[._-]+$/, '') || 'sayhi-friend';
  const fit = suffix => (cleanBase.slice(0, 20 - suffix.length) + suffix).replace(/[._-]+$/, '');
  const candidates = [];
  for (let n = 1; n <= 99; n++) candidates.push(fit(String(n)), fit('_' + n), fit('.' + n));
  candidates.push(fit('_hi'), fit('-hi'), fit('_2am'), fit('2am'), fit('_official'));
  const out = [];
  const used = usedUsernameSet();
  for (const c of candidates) {
    if (out.length >= 5) break;
    if (c === cleanBase || out.includes(c)) continue;
    if (validateUsername(c).ok && !db.users[c] && !used.has(c)) out.push(c);
  }
  return out;
}
// Usernames are case-insensitive to type: "@Witty-Unicorn-34" finds
// witty-unicorn-34. Returns the canonical stored username when the user
// exists, otherwise the normalised input (for clean 404s).
function canonicalId(raw) {
  const input = normalizeUsername(raw);
  if (db.users[input]) return input;
  const original = String(raw ?? '').trim().slice(0, 40);
  if (db.users[original]) return original; // pre-migration safety net
  return input;
}
const canonicalUsername = canonicalId;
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
// Username changes: max 5/month (same counter legacy ID changes used).
function usernameChangesLeft(user) {
  const used = (user.idChanges && user.idChanges[monthKey()]) || 0;
  return Math.max(0, MAX_USERNAME_CHANGES_PER_MONTH - used);
}
const idChangesLeft = usernameChangesLeft; // legacy alias
const clean = (s, max) => String(s ?? '').trim().slice(0, max);
// id === username internally; both are exposed so old clients keep working.
// name is the editable display name, separate from the unique username.
const publicUser = u => u && ({
  id: u.id, username: u.username || u.id,
  name: u.name, displayName: u.name,
  avatar: u.avatar, mood: u.mood || null, online: isOnline(u.id), lastSeen: u.lastSeen,
});
const sessionPayload = user => ({
  user: publicUser(user),
  usernameChangesLeft: usernameChangesLeft(user),
  idChangesLeft: usernameChangesLeft(user), // legacy alias
});

// presence via SSE connections
const sseClients = new Map(); // userId -> Set<res>
const isOnline = id => sseClients.has(id) && sseClients.get(id).size > 0;
function pushEvent(userId, event, data) {
  const set = sseClients.get(userId);
  if (!set) return;
  for (const res of set) res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}
function broadcastPresence(user) {
  for (const f of friendsOf(user.id)) pushEvent(f, 'presence', { id: user.id, username: user.username, online: isOnline(user.id), lastSeen: user.lastSeen });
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

    // --- live username availability (as you type; also used before a change) ---
    // GET /api/username/available?username=vinam
    // -> { username, valid, available, reason?, error?, suggestions[] }
    // Suggestions are checked and actually available. Auth is optional; when
    // logged in, your own current username reports reason:"yours".
    if ((p === '/api/username/available' || p === '/api/usernames/available') && req.method === 'GET') {
      if (rateLimited(ip, 'avail', 120)) return send(res, 429, { error: 'Too many checks, slow down a little.' });
      const status = usernameStatus(url.searchParams.get('username') || '', authUser(req));
      return send(res, 200, status);
    }

    // --- create account: choose your own unique username + PIN ---
    // (/api/instant kept as a legacy path, but it now also requires a chosen
    // username — SayHi no longer hands out random IDs.)
    if ((p === '/api/signup' || p === '/api/register' || p === '/api/instant') && req.method === 'POST') {
      if (rateLimited(ip, 'signup', 30)) return send(res, 429, { error: 'Too many signups, try again in a minute.' });
      const body = await readBody(req);
      const status = usernameStatus(body.username ?? body.id);
      if (!status.valid) return send(res, 400, { error: status.error, username: status.username, suggestions: status.suggestions });
      if (!status.available)
        return send(res, 409, { error: status.error, username: status.username, suggestions: status.suggestions });
      const pin = clean(body.pin, 8);
      if (!/^\d{4,8}$/.test(pin)) return send(res, 400, { error: 'PIN must be 4-8 digits.' });
      const username = status.username;
      const user = {
        id: username, username,
        // Display name is separate from the username and editable anytime;
        // it defaults to the username when not given.
        name: clean(body.name ?? body.displayName, 30) || username,
        avatar: clean(body.avatar, 8) || '🌙',
        pin: hashPin(pin), mood: null, createdAt: Date.now(), lastSeen: Date.now(), idChanges: {},
      };
      db.users[username] = user;
      reserveUsername(username); // unique forever, never reused by anyone
      saveDb();
      return send(res, 201, { ...sessionPayload(user), token: createSession(username) });
    }

    // --- login with username + PIN (legacy word-ID usernames work too) ---
    if (p === '/api/login' && req.method === 'POST') {
      if (rateLimited(ip, 'login', 20)) return send(res, 429, { error: 'Too many tries, wait a minute.' });
      const body = await readBody(req);
      const user = db.users[canonicalId(body.username ?? body.id)];
      if (!user || !verifyPin(clean(body.pin, 8), user.pin)) return send(res, 401, { error: 'Wrong username or PIN.' });
      user.lastSeen = Date.now(); saveSoon();
      return send(res, 200, { ...sessionPayload(user), token: createSession(user.id) });
    }

    const me = authUser(req);
    if (!me) return send(res, 401, { error: 'Please log in.' });

    if (p === '/api/me' && req.method === 'GET')
      return send(res, 200, sessionPayload(me));

    if (p === '/api/me' && req.method === 'PATCH') {
      const body = await readBody(req);
      // Display name only — changing the username is its own endpoint below.
      if (body.name !== undefined || body.displayName !== undefined)
        me.name = clean(body.name ?? body.displayName, 30) || me.username;
      if (body.avatar !== undefined) me.avatar = clean(body.avatar, 8) || me.avatar;
      if (body.mood !== undefined) {
        if (body.mood === null) me.mood = null;
        else {
          const preset = MOODS.find(m => m.key === clean(body.mood?.key, 20));
          if (!preset) return send(res, 400, { error: 'Pick a mood from the list.' });
          me.mood = { ...preset, text: clean(body.mood.text, 60), updatedAt: Date.now() };
        }
        for (const f of friendsOf(me.id)) pushEvent(f, 'mood', { id: me.id, username: me.username, mood: me.mood });
      }
      saveSoon();
      return send(res, 200, sessionPayload(me));
    }

    // --- change username: max 5/month, availability-checked, old name retired forever ---
    // The old username stays reserved forever (nobody, including you, can take
    // it again) so nobody can impersonate your old identity. Friends, chats,
    // mood and voice notes follow you to the new username automatically.
    if ((p === '/api/me/change-username' || p === '/api/me/change-id') && req.method === 'POST') {
      const body = await readBody(req);
      const status = usernameStatus(body.username ?? body.newUsername ?? body.id, me);
      if (!status.valid) return send(res, 400, { error: status.error, username: status.username, suggestions: status.suggestions });
      if (!status.available)
        return send(res, 409, { error: status.error, username: status.username, suggestions: status.suggestions });
      if (usernameChangesLeft(me) <= 0)
        return send(res, 403, { error: `Username change limit reached (${MAX_USERNAME_CHANGES_PER_MONTH}/month). Try next month.`, usernameChangesLeft: 0, idChangesLeft: 0 });
      const oldUsername = me.username;
      const newUsername = status.username;
      me.idChanges[monthKey()] = (me.idChanges[monthKey()] || 0) + 1;
      delete db.users[oldUsername];
      me.id = newUsername; me.username = newUsername;
      db.users[newUsername] = me;
      reserveUsername(newUsername); // oldUsername stays reserved -> never reused
      for (const fr of db.friendships) { if (fr.a === oldUsername) fr.a = newUsername; if (fr.b === oldUsername) fr.b = newUsername; }
      for (const m of db.messages) { if (m.from === oldUsername) m.from = newUsername; if (m.to === oldUsername) m.to = newUsername; }
      for (const sess of Object.values(db.sessions)) if (sess.userId === oldUsername) sess.userId = newUsername;
      if (sseClients.has(oldUsername)) { sseClients.set(newUsername, sseClients.get(oldUsername)); sseClients.delete(oldUsername); }
      saveDb();
      for (const f of friendsOf(newUsername)) {
        pushEvent(f, 'friend-username-changed', { oldUsername, newUsername, oldId: oldUsername, newId: newUsername });
        pushEvent(f, 'friend-id-changed', { oldId: oldUsername, newId: newUsername }); // legacy listeners
      }
      return send(res, 200, { ...sessionPayload(me), oldUsername, oldId: oldUsername });
    }

    // --- lookup by username (legacy word-ID usernames included) ---
    const lookup = /^\/api\/users\/(.+)$/.exec(p);
    if (lookup && req.method === 'GET') {
      const u = db.users[canonicalId(decodeURIComponent(lookup[1]))];
      if (!u) return send(res, 404, { error: 'No one with that username.' });
      const fr = findFriendship(me.id, u.id);
      return send(res, 200, { user: publicUser(u), relation: !fr ? 'none' : fr.status === 'accepted' ? 'friends' : fr.a === me.id ? 'requested' : 'incoming' });
    }

    // --- friend request ---
    if (p === '/api/friends/request' && req.method === 'POST') {
      const body = await readBody(req);
      const targetId = canonicalId(body.username ?? body.id);
      if (targetId === me.id) return send(res, 400, { error: "That's your own username 🙂" });
      if (!db.users[targetId]) return send(res, 404, { error: 'No one with that username.' });
      const existing = findFriendship(me.id, targetId);
      if (existing) return send(res, 409, { error: existing.status === 'accepted' ? 'Already friends.' : 'Request already pending.' });
      db.friendships.push({ a: me.id, b: targetId, status: 'pending', createdAt: Date.now() });
      saveDb();
      pushEvent(targetId, 'friend-request', { from: publicUser(me) });
      return send(res, 201, { ok: true });
    }

    if (p === '/api/friends/respond' && req.method === 'POST') {
      const body = await readBody(req);
      const fromId = canonicalId(body.fromUsername ?? body.fromId);
      const fr = db.friendships.find(f => f.a === fromId && f.b === me.id && f.status === 'pending');
      if (!fr) return send(res, 404, { error: 'No pending request from that username.' });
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
      const toId = canonicalId(body.toUsername ?? body.toId);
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
module.exports = { server, validateUsername, usernameStatus, suggestUsernames, normalizeUsername, canonicalId, canonicalUsername, MAX_USERNAME_CHANGES_PER_MONTH, MAX_ID_CHANGES_PER_MONTH, MOODS, MAX_VOICE_SECONDS, MAX_VOICE_BYTES };
