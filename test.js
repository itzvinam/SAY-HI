'use strict';
/* Smoke test: boots server on temp DBs, exercises the full flow.
   Covers chosen-username signup, uniqueness, availability + suggestions,
   login, display-name edit, username change limits, old usernames never
   being reused, legacy word-ID migration, friends/messages/mood/voice.
   Run: npm test */
const { spawn } = require('child_process');
const crypto = require('crypto');
const fs = require('fs'); const os = require('os'); const path = require('path');
let failures = 0, total = 0;
const check = (name, cond) => { total++; console.log((cond ? 'PASS' : 'FAIL') + ' ' + name); if (!cond) failures++; };
const hashPin = pin => {
  const salt = crypto.randomBytes(16).toString('hex');
  return { salt, hash: crypto.scryptSync(String(pin), salt, 64).toString('hex') };
};
function client(port) {
  const base = `http://localhost:${port}`;
  return async (method, p, token, body) => {
    const r = await fetch(base + p, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) }, body: body ? JSON.stringify(body) : undefined });
    return { status: r.status, data: await r.json().catch(() => ({})) };
  };
}
async function boot(port, dbPath) {
  const srv = spawn('node', ['server.js'], { cwd: __dirname, env: { ...process.env, PORT: port, DB_PATH: dbPath }, stdio: 'ignore' });
  for (let i = 0; i < 50; i++) { try { await fetch(`http://localhost:${port}`); break; } catch { await new Promise(r => setTimeout(r, 100)); } }
  return srv;
}

(async () => {
  // ================= main flow: chosen usernames =================
  const dbPath = path.join(os.tmpdir(), 'sayhi-test-' + Date.now() + '.json');
  const srv = await boot(3456, dbPath);
  const call = client(3456);
  try {
    // availability endpoint: free name
    const free = await call('GET', '/api/username/available?username=vinam');
    check('availability: free username available', free.status === 200 && free.data.available === true && free.data.valid === true);

    // create account with chosen username + PIN, display name given
    const a = await call('POST', '/api/signup', null, { username: 'Vinam', name: 'Vinam', pin: '1234' });
    check('create with chosen username (normalised lowercase)', a.status === 201 && a.data.user.username === 'vinam' && !!a.data.token);
    // display name defaults to username when not given
    const b = await call('POST', '/api/signup', null, { username: 'moon.friend', pin: '5678' });
    check('create B, display name defaults to username', b.status === 201 && b.data.user.username === 'moon.friend' && b.data.user.name === 'moon.friend');

    // duplicate username rejected (exact, different case, with @)
    const dup = await call('POST', '/api/signup', null, { username: 'vinam', pin: '9999', name: 'Copycat' });
    check('duplicate username rejected 409 with suggestions', dup.status === 409 && Array.isArray(dup.data.suggestions) && dup.data.suggestions.length > 0);
    check('duplicate username (case/@ variant) rejected', (await call('POST', '/api/signup', null, { username: '@VINAM', pin: '9999' })).status === 409);

    // invalid formats rejected
    for (const bad of ['ab', '-vinam', '.vinam', 'vi nam', 'vinam!', 'a'.repeat(21), 'vinam.', 'vi..nam', '']) {
      const r = await call('POST', '/api/signup', null, { username: bad, pin: '1234' });
      check(`invalid username rejected: ${JSON.stringify(bad)}`, r.status === 400);
    }
    // reserved words rejected
    for (const reserved of ['admin', 'sayhi', 'support']) {
      const r = await call('POST', '/api/signup', null, { username: reserved, pin: '1234' });
      check(`reserved username rejected: ${reserved}`, r.status === 400);
    }
    check('bad PIN rejected', (await call('POST', '/api/signup', null, { username: 'pinless', pin: '12' })).status === 400);
    check('no username rejected (no random IDs handed out)', (await call('POST', '/api/instant', null, { pin: '1234' })).status === 400);

    // availability: taken name + suggestions that are actually available
    const taken = await call('GET', '/api/username/available?username=vinam');
    check('availability: taken username unavailable', taken.data.available === false && taken.data.reason === 'taken');
    check('availability: suggestions offered', taken.data.suggestions.length >= 3);
    let suggestionsAllFree = true;
    for (const s of taken.data.suggestions) {
      const r = await call('GET', '/api/username/available?username=' + encodeURIComponent(s));
      if (!r.data.available) suggestionsAllFree = false;
    }
    check('availability: every suggestion is actually available', suggestionsAllFree);
    const c = await call('POST', '/api/signup', null, { username: taken.data.suggestions[0], pin: '1111' });
    check('suggested username can be registered', c.status === 201 && c.data.user.username === taken.data.suggestions[0]);
    const invalidAvail = await call('GET', '/api/username/available?username=' + encodeURIComponent('-bad name!'));
    check('availability: invalid format reported', invalidAvail.data.valid === false && invalidAvail.data.available === false);

    // login username + PIN
    const login = await call('POST', '/api/login', null, { username: 'vinam', pin: '1234' });
    check('login with username+PIN', login.status === 200 && !!login.data.token && login.data.user.username === 'vinam');
    check('login username case/@ insensitive', (await call('POST', '/api/login', null, { username: '@VINAM', pin: '1234' })).status === 200);
    check('wrong PIN rejected', (await call('POST', '/api/login', null, { username: 'vinam', pin: '9999' })).status === 401);
    check('wrong username rejected', (await call('POST', '/api/login', null, { username: 'nobody-here', pin: '1234' })).status === 401);

    // display name editable separately from username
    const renamed = await call('PATCH', '/api/me', a.data.token, { displayName: 'Vinam 🌙' });
    check('display name edit keeps username', renamed.status === 200 && renamed.data.user.name === 'Vinam 🌙' && renamed.data.user.username === 'vinam');
    const renamedBack = await call('PATCH', '/api/me', a.data.token, { name: 'Vinam' });
    check('display name edit via name field too', renamedBack.data.user.name === 'Vinam');

    // friends by username
    check('lookup by username case-insensitive', (await call('GET', '/api/users/MOON.FRIEND', a.data.token)).status === 200);
    check('friend request by username', (await call('POST', '/api/friends/request', a.data.token, { username: '@Moon.Friend' })).status === 201);
    check('friend request to self rejected', (await call('POST', '/api/friends/request', a.data.token, { username: 'vinam' })).status === 400);
    const bFriends = await call('GET', '/api/friends', b.data.token);
    check('B sees incoming request from @vinam', bFriends.data.incoming.length === 1 && bFriends.data.incoming[0].username === 'vinam');
    check('accept request', (await call('POST', '/api/friends/respond', b.data.token, { fromUsername: 'vinam', accept: true })).status === 200);

    // messages + seen ticks still work
    const msg = await call('POST', '/api/messages', a.data.token, { toUsername: 'moon.friend', text: 'hi from test <script>alert(1)</script>' });
    check('send message', msg.status === 201);
    const thread = await call('GET', '/api/messages/vinam', b.data.token);
    check('B fetches message', thread.data.messages.length === 1 && thread.data.messages[0].text.includes('hi from test'));
    const threadA = await call('GET', '/api/messages/moon.friend', a.data.token);
    check('seen tick set after B opened', !!threadA.data.messages[0].seenAt);

    // mood status still works
    const mood = await call('PATCH', '/api/me', a.data.token, { mood: { key: 'overthinking', text: '2am thoughts' } });
    check('set mood status', mood.status === 200 && mood.data.user.mood.emoji === '🌙');
    const bFriends2 = await call('GET', '/api/friends', b.data.token);
    check('friend sees mood beside username', bFriends2.data.friends[0].mood?.key === 'overthinking' && bFriends2.data.friends[0].username === 'vinam');
    check('invalid mood rejected', (await call('PATCH', '/api/me', a.data.token, { mood: { key: 'nope' } })).status === 400);
    check('clear mood', (await call('PATCH', '/api/me', a.data.token, { mood: null })).data.user.mood === null);

    // voice notes still work
    const fakeAudio = Buffer.alloc(4000, 7).toString('base64');
    const voice = await call('POST', '/api/messages', a.data.token, { toUsername: 'moon.friend', type: 'voice', audio: { mime: 'audio/webm;codecs=opus', data: fakeAudio, duration: 5 } });
    check('send voice note', voice.status === 201 && voice.data.message.type === 'voice');
    const thread2 = await call('GET', '/api/messages/vinam', b.data.token);
    const vmsg = thread2.data.messages.find(m => m.type === 'voice');
    check('B fetches voice note audio', !!vmsg && vmsg.audio.data === fakeAudio && vmsg.audio.duration === 5);
    check('bad audio format rejected', (await call('POST', '/api/messages', a.data.token, { toUsername: 'moon.friend', type: 'voice', audio: { mime: 'text/html', data: fakeAudio, duration: 5 } })).status === 400);
    check('over-60s voice rejected', (await call('POST', '/api/messages', a.data.token, { toUsername: 'moon.friend', type: 'voice', audio: { mime: 'audio/webm', data: fakeAudio, duration: 61 } })).status === 400);

    // username change: availability-checked, within limit, old name retired forever
    check('change to taken username rejected', (await call('POST', '/api/me/change-username', a.data.token, { username: 'moon.friend' })).status === 409);
    check('change to invalid username rejected', (await call('POST', '/api/me/change-username', a.data.token, { username: '-nope!' })).status === 400);
    check('change to own current username rejected', (await call('POST', '/api/me/change-username', a.data.token, { username: 'vinam' })).status === 409);
    const availOwn = await call('GET', '/api/username/available?username=vinam', a.data.token);
    check('availability: own username reports yours', availOwn.data.available === false && availOwn.data.reason === 'yours');

    const changed = await call('POST', '/api/me/change-username', a.data.token, { username: 'vinam.2am' });
    check('username change ok, 4 left', changed.status === 200 && changed.data.user.username === 'vinam.2am' && changed.data.usernameChangesLeft === 4 && changed.data.oldUsername === 'vinam');
    check('display name preserved after username change', changed.data.user.name === 'Vinam');
    check('old username lookup 404 (retired)', (await call('GET', '/api/users/vinam', b.data.token)).status === 404);
    check('old username cannot be re-registered by another', (await call('POST', '/api/signup', null, { username: 'vinam', pin: '2222' })).status === 409);
    const oldAvail = await call('GET', '/api/username/available?username=vinam');
    check('availability: retired username stays taken forever', oldAvail.data.available === false);
    check('login with new username+PIN', (await call('POST', '/api/login', null, { username: 'vinam.2am', pin: '1234' })).status === 200);
    check('login with old username fails', (await call('POST', '/api/login', null, { username: 'vinam', pin: '1234' })).status === 401);
    const bFriends3 = await call('GET', '/api/friends', b.data.token);
    check('friendship followed username change', bFriends3.data.friends.length === 1 && bFriends3.data.friends[0].username === 'vinam.2am');
    const thread3 = await call('GET', '/api/messages/vinam.2am', b.data.token);
    check('chat + voice note followed username change', thread3.data.messages.length === 2 && thread3.data.messages.some(m => m.type === 'voice'));

    // remaining changes: total 5/month, 6th blocked; every retired name kept
    const retired = ['vinam', 'vinam.2am'];
    for (let i = 0; i < 4; i++) {
      const next = 'vinam_v' + (i + 3);
      const ch = await call('POST', '/api/me/change-username', a.data.token, { username: next });
      check(`username change #${i + 2} ok, left=${3 - i}`, ch.status === 200 && ch.data.usernameChangesLeft === 3 - i);
      retired.push(next);
    }
    check('6th username change blocked', (await call('POST', '/api/me/change-username', a.data.token, { username: 'vinam_v9' })).status === 403);
    check('a retired username still cannot be re-registered', (await call('POST', '/api/signup', null, { username: 'vinam.2am', pin: '2222' })).status === 409);
    const db = JSON.parse(fs.readFileSync(dbPath, 'utf8'));
    check('usedUsernames keeps every retired username', retired.every(u => db.usedUsernames.includes(u)));
    check('usedIds kept in sync for legacy rollback', retired.every(u => db.usedIds.includes(u)));
  } finally {
    srv.kill(); try { fs.unlinkSync(dbPath); } catch {}
  }

  // ================= migration: legacy word-ID users =================
  const legacyPath = path.join(os.tmpdir(), 'sayhi-legacy-' + Date.now() + '.json');
  const fakeAudio = Buffer.alloc(4000, 7).toString('base64');
  fs.writeFileSync(legacyPath, JSON.stringify({
    users: {
      'witty-unicorn-34': { id: 'witty-unicorn-34', name: 'Vinam', avatar: '🌙', pin: hashPin('1234'), mood: { key: 'overthinking', emoji: '🌙', label: 'Overthinking', text: '2am thoughts' }, createdAt: 1, lastSeen: 1, idChanges: {} },
      'groovy-sunrise-88': { id: 'groovy-sunrise-88', name: 'Friend', avatar: '😊', pin: hashPin('5678'), mood: null, createdAt: 1, lastSeen: 1, idChanges: {} },
      'MOON-ABCD-1234': { id: 'MOON-ABCD-1234', name: 'Old Timer', avatar: '🌙', pin: hashPin('4321'), mood: null, createdAt: 1, lastSeen: 1, idChanges: {} },
    },
    usedIds: ['witty-unicorn-34', 'groovy-sunrise-88', 'MOON-ABCD-1234', 'silent-wolf-42'],
    friendships: [{ a: 'witty-unicorn-34', b: 'groovy-sunrise-88', status: 'accepted', createdAt: 1 }],
    messages: [
      { id: 'm1', from: 'witty-unicorn-34', to: 'groovy-sunrise-88', type: 'text', text: 'old hello', createdAt: 1, seenAt: 2 },
      { id: 'm2', from: 'groovy-sunrise-88', to: 'witty-unicorn-34', type: 'voice', text: '', audio: { mime: 'audio/webm', data: fakeAudio, duration: 3 }, createdAt: 2, seenAt: null },
    ],
    sessions: {},
  }));
  const srv2 = await boot(3458, legacyPath);
  const call2 = client(3458);
  try {
    const legacy = await call2('POST', '/api/login', null, { username: 'witty-unicorn-34', pin: '1234' });
    check('migration: legacy word-ID logs in as username', legacy.status === 200 && legacy.data.user.username === 'witty-unicorn-34');
    check('migration: display name + mood preserved', legacy.data.user.name === 'Vinam' && legacy.data.user.mood?.text === '2am thoughts');
    check('migration: legacy login via old id field too', (await call2('POST', '/api/login', null, { id: 'Witty-Unicorn-34', pin: '1234' })).status === 200);
    const oldMoon = await call2('POST', '/api/login', null, { username: 'MOON-ABCD-1234', pin: '4321' });
    check('migration: old MOON-XXXX ID becomes lowercase username', oldMoon.status === 200 && oldMoon.data.user.username === 'moon-abcd-1234');

    const friends = await call2('GET', '/api/friends', legacy.data.token);
    check('migration: friendship intact', friends.data.friends.length === 1 && friends.data.friends[0].username === 'groovy-sunrise-88');
    const thread = await call2('GET', '/api/messages/groovy-sunrise-88', legacy.data.token);
    check('migration: chat + voice note intact', thread.data.messages.length === 2 && thread.data.messages.some(m => m.type === 'voice' && m.audio.data === fakeAudio));
    check('migration: add-by-username accepts old word-ID format', (await call2('GET', '/api/users/groovy-sunrise-88', legacy.data.token)).status === 200);
    check('migration: migrated username cannot be taken by a new signup', (await call2('POST', '/api/signup', null, { username: 'witty-unicorn-34', pin: '2222' })).status === 409);
    check('migration: long-retired legacy ID cannot be re-registered', (await call2('POST', '/api/signup', null, { username: 'silent-wolf-42', pin: '2222' })).status === 409);

    const edited = await call2('PATCH', '/api/me', legacy.data.token, { displayName: 'Vinam the Thinker' });
    check('migration: display name editable after migration', edited.data.user.name === 'Vinam the Thinker' && edited.data.user.username === 'witty-unicorn-34');
    const moved = await call2('POST', '/api/me/change-username', legacy.data.token, { username: 'vinam' });
    check('migration: legacy user can claim a chosen username', moved.status === 200 && moved.data.user.username === 'vinam' && moved.data.usernameChangesLeft === 4);
    check('migration: old word-ID username retired forever', (await call2('POST', '/api/signup', null, { username: 'witty-unicorn-34', pin: '2222' })).status === 409);
    const friends2 = await call2('GET', '/api/friends', moved.data.token || legacy.data.token);
    check('migration: friendship followed post-migration change', friends2.data.friends.length === 1);
  } finally {
    srv2.kill(); try { fs.unlinkSync(legacyPath); } catch {}
  }

  console.log(failures ? `\n${failures}/${total} FAILURES` : `\nALL ${total} TESTS PASSED`);
  process.exit(failures ? 1 : 0);
})();
