# SayHi 🌙

**No number. No Gmail. Just your ID.**

A chatting app where nobody needs a mobile number or email. Enter the app,
instantly get your own unique, memorable ID (like `silent-wolf-42` or
`cosmic-moon-7`), share it, add friends by their ID, and talk. IDs are easy
to say and type, and work in any case (`Silent-Wolf-42` finds the same person).

## Features

- ⚡ **Instant memorable ID** — one tap, no phone number, no Gmail. You get a
  word ID like `silent-wolf-42` (adjective + noun + number), not a random
  string. Optional name; choose a secret PIN (or one is generated and shown once).
- 🔒 **Truly unique IDs** — every ID ever issued is remembered forever and never
  reused, even after someone changes theirs. No two people can ever collide.
- 🔁 **Change your ID** — up to **5 times per month**; the app shows how many
  changes you have left and blocks you after the limit. Friends and chats follow
  you to the new ID automatically.
- 💌 **Friend requests** — add by ID, accept/decline.
- 💬 **1:1 chat** — realtime delivery (Server-Sent Events), online status,
  unread badges, ✓ sent / ✓✓ seen ticks.
- 🎙️ **Voice notes** — record in chat (mic permission, friendly fallback if
  denied), preview before sending, play in the bubble. Max **60 seconds /
  ~1.2 MB**; stored as base64 audio in the JSON DB (fine for the prototype;
  move to object storage for a real launch).
- 🌙 **Mood status** — pick a preset mood (😊 Happy, 🌙 Overthinking,
  🥰 Romantic…) plus an optional short line; shown beside your ID to friends,
  editable/clearable anytime, updates live.
- 🔑 **Log back in** with just your ID + PIN.
- 🛡️ PINs hashed with scrypt, session tokens stored hashed, basic rate limiting,
  messages rendered safely (no HTML injection).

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
   open it, get an ID, and chat. 🎉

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
- Rate limits: auth endpoints 20/min/IP, messages 120/min/IP, API 240/min/IP.
- A PIN is weaker than a real password — this is a friendly prototype. Before a
  public launch, add HTTPS-only cookies/HSTS (Render provides HTTPS), a
  persistent DB, and consider longer PINs or passkeys.
