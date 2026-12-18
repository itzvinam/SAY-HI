# SayHi 🌙

**No number. No Gmail. Just your username.**

A chatting app where nobody needs a mobile number or email. You choose your
own **unique username** (like `@vinam`) and a secret PIN, share your username,
add friends by theirs, and talk. If a username is taken, nobody else can have
it — the app tells you as you type and suggests available alternatives.

## Usernames

- **You pick it**: 3–20 characters, lowercase letters / numbers / `_` `.` `-`,
  starting with a letter or number (typing `@Vinam` finds `vinam` — case and
  the `@` don't matter). Reserved words (`admin`, `sayhi`, `support`, …) can't
  be taken.
- **Live availability check** while you type, with clickable suggestions that
  are actually free (e.g. `vinam1`, `vinam_1`) when your pick is taken.
- **Display name is separate** from your username: it defaults to your
  username, and you can edit it anytime without touching your username.
- **Change your username** up to **5 times per month** (availability-checked,
  changes-left shown in the app). Friends, chats, mood and voice notes follow
  you automatically.
- **Old usernames are retired forever.** Every username ever used — including
  changed-away ones — stays reserved and can never be registered again by
  anyone (not even its old owner). That way nobody can grab your old username
  and pretend to be you.
- **Legacy accounts migrate automatically**: if you joined when SayHi handed
  out word IDs (like `witty-unicorn-34`), that ID is now simply your username.
  Log in with it + your existing PIN; your display name, friends, chats, mood
  and voice notes are all still there. You can claim a chosen username anytime
  with a normal username change.

## Features

- 👤 **Chosen unique username + PIN** — no phone number, no Gmail.
- 🔒 **Truly unique usernames** — every username ever used is remembered
  forever and never reused, even after someone changes theirs.
- 🔁 **Change your username** — up to **5 times per month**.
- 💌 **Friend requests** — add by username, accept/decline.
- 💬 **1:1 chat** — realtime delivery (Server-Sent Events), online status,
  unread badges, ✓ sent / ✓✓ seen ticks.
- 🎙️ **Voice notes** — record in chat (mic permission, friendly fallback if
  denied), preview before sending, play in the bubble. Max **60 seconds /
  ~1.2 MB**; stored as base64 audio in the JSON DB (fine for the prototype;
  move to object storage for a real launch).
- 🌙 **Mood status** — pick a preset mood (😊 Happy, 🌙 Overthinking,
  🥰 Romantic…) plus an optional short line; shown beside your username to
  friends, editable/clearable anytime, updates live.
- 🔑 **Log back in** with just your username + PIN.
- 🛡️ PINs hashed with scrypt, session tokens stored hashed, basic rate limiting,
  messages rendered safely (no HTML injection).

## API (identity)

| Endpoint | What |
|---|---|
| `GET /api/username/available?username=vinam` | `{valid, available, reason?, error?, suggestions[]}` — suggestions are checked and actually free |
| `POST /api/signup` `{username, pin, name?}` | Create account (409 + suggestions if taken, 400 if invalid/reserved) |
| `POST /api/login` `{username, pin}` | Log in (legacy word-ID usernames work) |
| `PATCH /api/me` `{displayName}` | Edit display name (username untouched) |
| `POST /api/me/change-username` `{username}` | Change username, max 5/month, old name retired forever |

Legacy aliases still accepted for old clients: `/api/instant` (= signup, but a
chosen username is now required), `/api/me/change-id`, and `id`/`toId`/`fromId`
fields alongside `username`/`toUsername`/`fromUsername`.

## Stack

Zero-dependency Node.js (≥18): built-in HTTP server + SSE + a JSON file database.
No `npm install` needed — nothing to break, deploys anywhere Node runs.

```
server.js        API + realtime + static hosting
public/          mobile-first frontend (vanilla HTML/CSS/JS)
data/db.json     database (created at runtime, gitignored)
test.js          smoke test (npm test)
render.yaml      one-click Render blueprint
```

## Run locally

```bash
node server.js
# open http://localhost:3000
```

Test it (boots a throwaway server + DB, checks the full flow):

```bash
npm test
```

## Deploy free on Render (recommended)

1. Push this repo to GitHub.
2. Go to [render.com](https://render.com) → sign up (free) → **New → Blueprint**
   (or **New → Web Service** and pick this repo).
3. Render reads `render.yaml`: build command *(none)*, start command `node server.js`.
4. Deploy → you get a public link like `https://sayhi.onrender.com` — anyone can
   open it, pick a username, and chat. 🎉

Free-tier notes: the service sleeps after ~15 min idle (first visit takes ~30–60s
to wake). **The disk is ephemeral** — `data/db.json` resets on redeploy/restart,
so accounts and chats are lost. That's fine for trying it with friends; for a
real launch, move the data layer to a persistent database (e.g. free Postgres on
Neon/Supabase, or Render's persistent disk on a paid plan). The DB code is
isolated in `server.js` (`loadDb`/`saveDb`) to make that swap easy.

## Deploy on Vercel?

Not recommended as-is: Vercel serverless functions don't keep a long-running
server, SSE connections, or a writable JSON file. Use Render/Railway/Fly.io for
this design, or rework the backend into serverless functions + hosted DB first.

## Environment variables

| Var | Default | Meaning |
|---|---|---|
| `PORT` | `3000` | Port to listen on (Render sets this automatically) |
| `DB_PATH` | `data/db.json` | Where the JSON database lives |

No secrets or API keys are needed.

## Security notes

- PINs are never stored in plain text (scrypt + per-user salt, timing-safe compare).
- Session tokens are random 32-byte values; only their SHA-256 hash is stored.
- Rate limits: login 20/min/IP, signup 30/min/IP, availability checks 120/min/IP, messages 120/min/IP, API 240/min/IP.
- A PIN is weaker than a real password — this is a friendly prototype. Before a
  public launch, add HTTPS-only cookies/HSTS (Render provides HTTPS), a
  persistent DB, and consider longer PINs or passkeys.
