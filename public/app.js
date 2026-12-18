'use strict';
const $ = id => document.getElementById(id);
let token = localStorage.getItem('sayhi_token');
let me = null, currentChat = null, events = null;
const MOODS = [
  { key: 'happy', emoji: '😊', label: 'Happy' }, { key: 'chill', emoji: '😌', label: 'Chill' },
  { key: 'romantic', emoji: '🥰', label: 'Romantic' }, { key: 'overthinking', emoji: '🌙', label: 'Overthinking' },
  { key: 'sad', emoji: '🥺', label: 'Sad' }, { key: 'tired', emoji: '😴', label: 'Tired' },
  { key: 'focused', emoji: '🎯', label: 'Focused' }, { key: 'angry', emoji: '😤', label: 'Angry' },
  { key: 'hopeful', emoji: '🌱', label: 'Hopeful' }, { key: 'busy', emoji: '⏳', label: 'Busy' },
];
let selectedMood = null;
const moodLine = u => u?.mood ? `${u.mood.emoji} ${u.mood.label}${u.mood.text ? ' · ' + u.mood.text : ''}` : '';

async function api(path, opts = {}) {
  const r = await fetch(path, {
    method: opts.method || 'GET',
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.error || 'Something went wrong');
  return data;
}
function show(section) {
  for (const s of ['welcome', 'home', 'chat']) $(s).hidden = s !== section;
}
function setSession(data) {
  token = data.token; localStorage.setItem('sayhi_token', token);
  me = data.user; renderMe(data.usernameChangesLeft); show('home'); refreshFriends(); connectEvents();
}
const myUsername = () => me.username || me.id;

// --- live username availability: debounced check as you type ---
// Wires an input + message + suggestions row + submit button together.
// The button stays disabled until the server says the name is available.
function wireAvailability(inputId, msgId, suggId, buttonId) {
  const input = $(inputId), msg = $(msgId), sugg = $(suggId), btn = $(buttonId);
  let timer = null, seq = 0;
  const check = async () => {
    const value = input.value.trim();
    const mySeq = ++seq;
    if (!value) { msg.textContent = ''; msg.className = 'avail'; sugg.replaceChildren(); btn.disabled = true; return; }
    msg.textContent = 'Checking…'; msg.className = 'avail'; btn.disabled = true;
    try {
      const d = await api('/api/username/available?username=' + encodeURIComponent(value));
      if (mySeq !== seq) return; // a newer keystroke already asked again
      if (d.available) {
        msg.textContent = `✓ @${d.username} is available — it's yours if you take it!`;
        msg.className = 'avail ok'; sugg.replaceChildren(); btn.disabled = false;
      } else {
        msg.textContent = '✗ ' + (d.error || 'That username is not available.');
        msg.className = 'avail bad'; btn.disabled = true;
        sugg.replaceChildren(...(d.suggestions || []).map(name => {
          const b = document.createElement('button');
          b.type = 'button'; b.className = 'chip'; b.textContent = '@' + name;
          b.onclick = () => { input.value = name; check(); };
          return b;
        }));
      }
    } catch (e) {
      if (mySeq !== seq) return;
      msg.textContent = e.message; msg.className = 'avail bad'; btn.disabled = true;
    }
  };
  input.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(check, 300); });
  return check;
}
function renderMe(left) {
  $('myAvatar').textContent = me.avatar || '🌙';
  $('myName').textContent = me.name;
  $('myUsername').textContent = '@' + myUsername();
  $('myMood').textContent = moodLine(me);
  selectedMood = me.mood?.key || null;
  $('moodText').value = me.mood?.text || '';
  renderMoodChips();
  if (left !== undefined) $('changesLeft').textContent = `Username changes left this month: ${left} / 5`;
}
function renderMoodChips() {
  $('moodChips').replaceChildren(...MOODS.map(m => {
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'chip' + (selectedMood === m.key ? ' on' : '');
    b.textContent = `${m.emoji} ${m.label}`;
    b.onclick = () => { selectedMood = m.key; renderMoodChips(); };
    return b;
  }));
}
$('saveMood').onclick = async () => {
  if (!selectedMood) { $('moodMsg').textContent = 'Pick a mood first 🙂'; return; }
  try {
    const d = await api('/api/me', { method: 'PATCH', body: { mood: { key: selectedMood, text: $('moodText').value } } });
    me = d.user; renderMe(d.usernameChangesLeft); $('moodMsg').textContent = 'Mood set ✨ friends can see it.';
  } catch (e) { $('moodMsg').textContent = e.message; }
};
$('clearMood').onclick = async () => {
  const d = await api('/api/me', { method: 'PATCH', body: { mood: null } });
  me = d.user; renderMe(d.usernameChangesLeft); $('moodMsg').textContent = 'Mood cleared.';
};

wireAvailability('username', 'usernameMsg', 'usernameSuggestions', 'signup');
wireAvailability('newUsername', 'newUsernameMsg', 'newUsernameSuggestions', 'changeUsername');
$('signup').onclick = async () => {
  try {
    const data = await api('/api/signup', { method: 'POST', body: { username: $('username').value, name: $('name').value, pin: $('pin').value } });
    alert(`Welcome to SayHi, @${data.user.username}!\nShare your username so friends can add you. Remember your PIN to log back in.`);
    setSession(data);
  } catch (e) { $('welcomeError').textContent = e.message; }
};
$('login').onclick = async () => {
  try { setSession(await api('/api/login', { method: 'POST', body: { username: $('loginUsername').value, pin: $('loginPin').value } })); }
  catch (e) { $('welcomeError').textContent = e.message; }
};
$('logout').onclick = () => { localStorage.removeItem('sayhi_token'); token = null; events?.close(); show('welcome'); };
$('copyUsername').onclick = () => navigator.clipboard?.writeText('@' + myUsername()).then(() => $('copyUsername').textContent = 'Copied!');
$('editProfile').onclick = async () => {
  // Display name is separate from your unique username and can change anytime.
  const name = prompt('Your display name (your @username stays the same):', me.name); if (!name) return;
  const avatar = prompt('Pick an emoji avatar:', me.avatar) || me.avatar;
  const d = await api('/api/me', { method: 'PATCH', body: { name, avatar } });
  me = d.user; renderMe(d.usernameChangesLeft);
};
$('toggleChangeUsername').onclick = () => { $('changeUsernameCard').hidden = !$('changeUsernameCard').hidden; };
$('changeUsername').onclick = async () => {
  const wanted = $('newUsername').value.trim();
  if (!confirm(`Change your username to @${wanted.replace(/^@/, '').toLowerCase()}?\nYour old username @${myUsername()} will be retired forever — nobody can take it again. This uses 1 of your 5 monthly changes.`)) return;
  try {
    const d = await api('/api/me/change-username', { method: 'POST', body: { username: wanted } });
    me = d.user; renderMe(d.usernameChangesLeft);
    $('changeUsernameCard').hidden = true; $('newUsername').value = '';
    $('newUsernameMsg').textContent = ''; $('changeUsername').disabled = true;
    alert(`Your new username is @${myUsername()}`);
    refreshFriends();
  } catch (e) { $('changeUsernameMsg').textContent = e.message; }
};
$('addFriend').onclick = async () => {
  try {
    await api('/api/friends/request', { method: 'POST', body: { username: $('friendUsername').value } });
    $('addMsg').textContent = 'Request sent 💌'; $('friendUsername').value = ''; refreshFriends();
  } catch (e) { $('addMsg').textContent = e.message; }
};

async function refreshFriends() {
  if (!me) return;
  const d = await api('/api/friends');
  $('requestsWrap').hidden = !d.incoming.length;
  $('requests').replaceChildren(...d.incoming.map(u => {
    const li = document.createElement('li');
    li.innerHTML = `<span class="avatar"></span><span class="grow"><b></b><br><span class="hint"></span></span>`;
    li.querySelector('.avatar').textContent = u.avatar; li.querySelector('b').textContent = u.name;
    li.querySelector('.hint').textContent = '@' + (u.username || u.id) + (moodLine(u) ? ' · ' + moodLine(u) : '');
    const yes = document.createElement('button'); yes.className = 'small'; yes.textContent = 'Accept';
    const no = document.createElement('button'); no.className = 'small'; no.textContent = 'Decline';
    yes.onclick = async () => { await api('/api/friends/respond', { method: 'POST', body: { fromUsername: u.username || u.id, accept: true } }); refreshFriends(); };
    no.onclick = async () => { await api('/api/friends/respond', { method: 'POST', body: { fromUsername: u.username || u.id, accept: false } }); refreshFriends(); };
    li.append(yes, no); return li;
  }));
  $('noFriends').hidden = !!d.friends.length;
  $('friends').replaceChildren(...d.friends.map(u => {
    const li = document.createElement('li');
    li.innerHTML = `<span class="avatar"></span><span class="grow"><b></b> <span class="dot"></span><br><span class="hint"></span></span>`;
    li.querySelector('.avatar').textContent = u.avatar; li.querySelector('b').textContent = u.name;
    li.querySelector('.dot').classList.toggle('on', !!u.online);
    li.querySelector('.hint').textContent = (u.online ? 'online · @' + (u.username || u.id) : '@' + (u.username || u.id)) + (moodLine(u) ? ' · ' + moodLine(u) : '');
    if (u.unread) { const b = document.createElement('span'); b.className = 'badge'; b.textContent = u.unread; li.append(b); }
    li.onclick = () => openChat(u);
    return li;
  }));
}

async function openChat(u) {
  currentChat = u; show('chat');
  $('chatName').textContent = `${u.avatar} ${u.name}`;
  $('chatStatus').textContent = (u.online ? 'online' : 'offline') + (moodLine(u) ? ' · ' + moodLine(u) : '');
  await loadMessages(); refreshFriends();
}
async function loadMessages() {
  const d = await api('/api/messages/' + encodeURIComponent(currentChat.id));
  $('messages').replaceChildren(...d.messages.map(m => {
    const div = document.createElement('div');
    div.className = 'bubble ' + (m.from === me.id ? 'me' : 'them');
    if (m.type === 'voice' && m.audio?.data) {
      const label = document.createElement('div');
      label.textContent = `🎙️ Voice note · ${m.audio.duration || ''}s`;
      const audio = document.createElement('audio');
      audio.controls = true;
      audio.src = `data:${m.audio.mime};base64,${m.audio.data}`;
      div.append(label, audio);
    } else div.textContent = m.text; // textContent = no HTML injection
    if (m.from === me.id) {
      const tick = document.createElement('div'); tick.className = 'tick';
      tick.textContent = m.seenAt ? '✓✓ seen' : '✓ sent'; div.append(tick);
    }
    return div;
  }));
  window.scrollTo(0, document.body.scrollHeight);
}
$('back').onclick = () => { currentChat = null; show('home'); refreshFriends(); };
$('sendForm').onsubmit = async e => {
  e.preventDefault();
  const text = $('msgText').value.trim(); if (!text) return;
  $('msgText').value = '';
  await api('/api/messages', { method: 'POST', body: { toUsername: currentChat.username || currentChat.id, text } });
  loadMessages();
};

// --- voice notes: record (max 60s) -> preview -> send ---
let recorder = null, recChunks = [], recStarted = 0, recTimer = null, pendingVoice = null;
$('micBtn').onclick = async () => {
  if (recorder && recorder.state === 'recording') { recorder.stop(); return; }
  if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
    $('chatMsg').textContent = 'Voice notes are not supported in this browser.';
    return;
  }
  let stream;
  try { stream = await navigator.mediaDevices.getUserMedia({ audio: true }); }
  catch { $('chatMsg').textContent = 'Mic permission denied 🎙️ Allow microphone access in your browser to send voice notes.'; return; }
  recChunks = []; recStarted = Date.now();
  recorder = new MediaRecorder(stream);
  recorder.ondataavailable = e => e.data.size && recChunks.push(e.data);
  recorder.onstop = () => {
    stream.getTracks().forEach(t => t.stop());
    clearInterval(recTimer); $('micBtn').textContent = '🎙️';
    const duration = Math.max(1, Math.round((Date.now() - recStarted) / 1000));
    const blob = new Blob(recChunks, { type: recorder.mimeType || 'audio/webm' });
    if (blob.size > 1_200_000) { $('chatMsg').textContent = 'Voice note too big — keep it under 60 seconds.'; return; }
    pendingVoice = { blob, mime: blob.type, duration };
    $('voiceAudio').src = URL.createObjectURL(blob);
    $('voiceLabel').textContent = `🎙️ Voice note · ${duration}s`;
    $('voicePreview').hidden = false;
  };
  recorder.start();
  $('chatMsg').textContent = '';
  const tick = () => {
    const s = Math.floor((Date.now() - recStarted) / 1000);
    $('micBtn').textContent = `⏹ ${s}s`;
    if (s >= 60 && recorder.state === 'recording') recorder.stop();
  };
  tick(); recTimer = setInterval(tick, 500);
};
$('voiceCancel').onclick = () => { pendingVoice = null; $('voicePreview').hidden = true; };
$('voiceSend').onclick = async () => {
  if (!pendingVoice || !currentChat) return;
  const buf = new Uint8Array(await pendingVoice.blob.arrayBuffer());
  let bin = ''; for (let i = 0; i < buf.length; i += 8192) bin += String.fromCharCode(...buf.subarray(i, i + 8192));
  try {
    await api('/api/messages', { method: 'POST', body: { toUsername: currentChat.username || currentChat.id, type: 'voice', audio: { mime: pendingVoice.mime, data: btoa(bin), duration: pendingVoice.duration } } });
    pendingVoice = null; $('voicePreview').hidden = true; loadMessages();
  } catch (e) { $('chatMsg').textContent = e.message; }
};

function connectEvents() {
  events?.close();
  events = new EventSource('/api/events?token=' + encodeURIComponent(token));
  events.addEventListener('message', e => {
    const m = JSON.parse(e.data);
    if (currentChat && m.from === currentChat.id) loadMessages(); else refreshFriends();
  });
  events.addEventListener('seen', () => currentChat && loadMessages());
  events.addEventListener('friend-request', refreshFriends);
  events.addEventListener('friend-accepted', refreshFriends);
  events.addEventListener('presence', refreshFriends);
  events.addEventListener('mood', refreshFriends);
  events.addEventListener('friend-username-changed', refreshFriends);
  events.addEventListener('friend-id-changed', refreshFriends);
}

(async () => {
  if (!token) return show('welcome');
  try {
    const d = await api('/api/me');
    me = d.user; renderMe(d.usernameChangesLeft); show('home'); refreshFriends(); connectEvents();
  } catch { localStorage.removeItem('sayhi_token'); show('welcome'); }
})();
