'use strict';
/* Smoke test: boots server on a temp DB, exercises the full flow. Run: npm test */
const { spawn } = require('child_process');
const fs = require('fs'); const os = require('os'); const path = require('path');
const PORT = 3456, BASE = `http://localhost:${PORT}`;
const dbPath = path.join(os.tmpdir(), 'sayhi-test-' + Date.now() + '.json');
let failures = 0;
const check = (name, cond) => { console.log((cond ? 'PASS' : 'FAIL') + ' ' + name); if (!cond) failures++; };
async function call(method, p, token, body) {
  const r = await fetch(BASE + p, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, data: await r.json().catch(() => ({})) };
}
(async () => {
  const srv = spawn('node', ['server.js'], { cwd: __dirname, env: { ...process.env, PORT, DB_PATH: dbPath }, stdio: 'ignore' });
  try {
    for (let i = 0; i < 50; i++) { try { await fetch(BASE); break; } catch { await new Promise(r => setTimeout(r, 100)); } }

    const a = await call('POST', '/api/instant', null, { name: 'Vinam', pin: '1234' });
    check('instant memorable word ID for A', a.status === 201 && /^[a-z]+-[a-z]+-\d{1,3}$/.test(a.data.user.id));
    console.log('  example IDs:', a.data.user.id);
    const b = await call('POST', '/api/instant', null, { name: 'Friend', pin: '5678' });
    check('instant ID for B, unique', b.status === 201 && /^[a-z]+-[a-z]+-\d{1,3}$/.test(b.data.user.id) && b.data.user.id !== a.data.user.id);
    console.log('  example IDs:', b.data.user.id);
    const ids = new Set();
    for (let i = 0; i < 10; i++) ids.add((await call('POST', '/api/instant', null, { pin: '1111' })).data.user.id);
    check('10 more IDs all unique', ids.size === 10 && !ids.has(a.data.user.id));

    const login = await call('POST', '/api/login', null, { id: a.data.user.id, pin: '1234' });
    check('login with ID+PIN', login.status === 200 && !!login.data.token);
    check('login ID is case-insensitive', (await call('POST', '/api/login', null, { id: a.data.user.id.toUpperCase(), pin: '1234' })).status === 200);
    check('lookup ID is case-insensitive', (await call('GET', '/api/users/' + b.data.user.id.toUpperCase(), a.data.token)).status === 200);
    check('wrong PIN rejected', (await call('POST', '/api/login', null, { id: a.data.user.id, pin: '9999' })).status === 401);

    check('friend request (typed in any case)', (await call('POST', '/api/friends/request', a.data.token, { id: b.data.user.id.toUpperCase() })).status === 201);
    const bFriends = await call('GET', '/api/friends', b.data.token);
    check('B sees incoming request', bFriends.data.incoming.length === 1);
    check('accept request', (await call('POST', '/api/friends/respond', b.data.token, { fromId: a.data.user.id, accept: true })).status === 200);

    const msg = await call('POST', '/api/messages', a.data.token, { toId: b.data.user.id, text: 'hi from test <script>alert(1)</script>' });
    check('send message', msg.status === 201);
    const thread = await call('GET', '/api/messages/' + a.data.user.id, b.data.token);
    check('B fetches message', thread.data.messages.length === 1 && thread.data.messages[0].text.includes('hi from test'));
    const threadA = await call('GET', '/api/messages/' + b.data.user.id, a.data.token);
    check('seen tick set after B opened', !!threadA.data.messages[0].seenAt);

    // mood status: set, visible to friend, invalid rejected, clear
    const mood = await call('PATCH', '/api/me', a.data.token, { mood: { key: 'overthinking', text: '2am thoughts' } });
    check('set mood status', mood.status === 200 && mood.data.user.mood.emoji === '🌙' && mood.data.user.mood.text === '2am thoughts');
    const bFriends2 = await call('GET', '/api/friends', b.data.token);
    check('friend sees mood beside ID', bFriends2.data.friends[0].mood?.key === 'overthinking');
    check('invalid mood rejected', (await call('PATCH', '/api/me', a.data.token, { mood: { key: 'nope' } })).status === 400);
    check('clear mood', (await call('PATCH', '/api/me', a.data.token, { mood: null })).data.user.mood === null);

    // voice note: send, fetch with audio, bad format/duration rejected
    const fakeAudio = Buffer.alloc(4000, 7).toString('base64');
    const voice = await call('POST', '/api/messages', a.data.token, { toId: b.data.user.id, type: 'voice', audio: { mime: 'audio/webm;codecs=opus', data: fakeAudio, duration: 5 } });
    check('send voice note', voice.status === 201 && voice.data.message.type === 'voice');
    const thread2 = await call('GET', '/api/messages/' + a.data.user.id, b.data.token);
    const vmsg = thread2.data.messages.find(m => m.type === 'voice');
    check('B fetches voice note audio', !!vmsg && vmsg.audio.data === fakeAudio && vmsg.audio.duration === 5);
    check('bad audio format rejected', (await call('POST', '/api/messages', a.data.token, { toId: b.data.user.id, type: 'voice', audio: { mime: 'text/html', data: fakeAudio, duration: 5 } })).status === 400);
    check('over-60s voice rejected', (await call('POST', '/api/messages', a.data.token, { toId: b.data.user.id, type: 'voice', audio: { mime: 'audio/webm', data: fakeAudio, duration: 61 } })).status === 400);

    // change ID limit: 5 ok, 6th blocked; old IDs never reused
    let lastId = a.data.user.id; const retired = [lastId];
    for (let i = 0; i < 5; i++) {
      const c = await call('POST', '/api/me/change-id', a.data.token);
      check(`change ID #${i + 1} ok, left=${4 - i}`, c.status === 200 && c.data.idChangesLeft === 4 - i && !retired.includes(c.data.user.id));
      retired.push(c.data.user.id); lastId = c.data.user.id;
    }
    check('6th change blocked', (await call('POST', '/api/me/change-id', a.data.token)).status === 403);
    check('old ID lookup 404 (retired)', (await call('GET', '/api/users/' + retired[0], b.data.token)).status === 404);
    const db = JSON.parse(fs.readFileSync(dbPath, 'utf8'));
    check('usedIds keeps every retired ID', retired.every(id => db.usedIds.includes(id)));
    check('friendship followed ID change', db.friendships.some(f => f.status === 'accepted' && (f.a === lastId || f.b === lastId)));
  } finally {
    srv.kill(); try { fs.unlinkSync(dbPath); } catch {}
  }
  console.log(failures ? `\n${failures} FAILURES` : '\nALL TESTS PASSED');
  process.exit(failures ? 1 : 0);
})();
