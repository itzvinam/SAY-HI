'use strict';
const $ = id => document.getElementById(id);
let token = localStorage.getItem('sayhi_token');
let me = null, currentChat = null, events = null;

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
  me = data.user; renderMe(data.idChangesLeft); show('home'); refreshFriends(); connectEvents();
}
function renderMe(left) {
  $('myAvatar').textContent = me.avatar || '🌙';
  $('myName').textContent = me.name;
  $('myId').textContent = me.id;
  if (left !== undefined) $('changesLeft').textContent = `ID changes left this month: ${left} / 5`;
}

$('instant').onclick = async () => {
  try {
    const data = await api('/api/instant', { method: 'POST', body: { name: $('name').value, pin: $('pin').value } });
    if (data.generatedPin) alert(`Your ID is ${data.user.id}\nYour PIN is ${data.generatedPin} — save it to log back in!`);
    else alert(`Welcome to SayHi! Your unique ID is ${data.user.id}\nShare it so friends can add you.`);
    setSession(data);
  } catch (e) { $('welcomeError').textContent = e.message; }
};
$('login').onclick = async () => {
  try { setSession(await api('/api/login', { method: 'POST', body: { id: $('loginId').value, pin: $('loginPin').value } })); }
  catch (e) { $('welcomeError').textContent = e.message; }
};
$('logout').onclick = () => { localStorage.removeItem('sayhi_token'); token = null; events?.close(); show('welcome'); };
$('copyId').onclick = () => navigator.clipboard?.writeText(me.id).then(() => $('copyId').textContent = 'Copied!');
$('editProfile').onclick = async () => {
  const name = prompt('Your name:', me.name); if (!name) return;
  const avatar = prompt('Pick an emoji avatar:', me.avatar) || me.avatar;
  const d = await api('/api/me', { method: 'PATCH', body: { name, avatar } });
  me = d.user; renderMe(d.idChangesLeft);
};
$('changeId').onclick = async () => {
  if (!confirm('Change your ID? Your old ID will never work again, and this uses 1 of your 5 monthly changes.')) return;
  try {
    const d = await api('/api/me/change-id', { method: 'POST' });
    me = d.user; renderMe(d.idChangesLeft);
    alert(`Your new ID is ${me.id}`);
  } catch (e) { alert(e.message); }
};
$('addFriend').onclick = async () => {
  try {
    await api('/api/friends/request', { method: 'POST', body: { id: $('friendId').value } });
    $('addMsg').textContent = 'Request sent 💌'; $('friendId').value = ''; refreshFriends();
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
    li.querySelector('.hint').textContent = u.id;
    const yes = document.createElement('button'); yes.className = 'small'; yes.textContent = 'Accept';
    const no = document.createElement('button'); no.className = 'small'; no.textContent = 'Decline';
    yes.onclick = async () => { await api('/api/friends/respond', { method: 'POST', body: { fromId: u.id, accept: true } }); refreshFriends(); };
    no.onclick = async () => { await api('/api/friends/respond', { method: 'POST', body: { fromId: u.id, accept: false } }); refreshFriends(); };
    li.append(yes, no); return li;
  }));
  $('noFriends').hidden = !!d.friends.length;
  $('friends').replaceChildren(...d.friends.map(u => {
    const li = document.createElement('li');
    li.innerHTML = `<span class="avatar"></span><span class="grow"><b></b> <span class="dot"></span><br><span class="hint"></span></span>`;
    li.querySelector('.avatar').textContent = u.avatar; li.querySelector('b').textContent = u.name;
    li.querySelector('.dot').classList.toggle('on', !!u.online);
    li.querySelector('.hint').textContent = u.online ? 'online' : u.id;
    if (u.unread) { const b = document.createElement('span'); b.className = 'badge'; b.textContent = u.unread; li.append(b); }
    li.onclick = () => openChat(u);
    return li;
  }));
}

async function openChat(u) {
  currentChat = u; show('chat');
  $('chatName').textContent = `${u.avatar} ${u.name}`;
  $('chatStatus').textContent = u.online ? 'online' : 'offline';
  await loadMessages(); refreshFriends();
}
async function loadMessages() {
  const d = await api('/api/messages/' + encodeURIComponent(currentChat.id));
  $('messages').replaceChildren(...d.messages.map(m => {
    const div = document.createElement('div');
    div.className = 'bubble ' + (m.from === me.id ? 'me' : 'them');
    div.textContent = m.text; // textContent = no HTML injection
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
  await api('/api/messages', { method: 'POST', body: { toId: currentChat.id, text } });
  loadMessages();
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
  events.addEventListener('friend-id-changed', refreshFriends);
}

(async () => {
  if (!token) return show('welcome');
  try {
    const d = await api('/api/me');
    me = d.user; renderMe(d.idChangesLeft); show('home'); refreshFriends(); connectEvents();
  } catch { localStorage.removeItem('sayhi_token'); show('welcome'); }
})();
