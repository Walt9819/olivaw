# Olivaw HQ

The service behind Olivaw: a weekly usage report so HQ can recommend improvements to
each customer, and a 24/7 support agent that can see and fix their Olivaw. Every piece
is **off until the customer enrols with a code and turns it on**, switch by switch.

## Where it runs, and why

A Cloudflare Worker (`worker/`) with a D1 database, beside the phone relay already
running on the same account (`olivaw.workers.dev`).

- **The support channel needs a socket that stays open** to every customer's Olivaw,
  because Olivaw dials *out* (no customer opens a port). Durable Objects hold such sockets
  and sleep between messages, so the cost stays low. Vercel's functions cannot hold a
  WebSocket.
- **Not on a computer at HQ.** Every customer would depend on one machine and one home
  connection, and that machine would have to be open to the internet.
- **Same platform as the relay**: one account, one deploy tool, a free tier that covers
  the first customers. The Workers paid plan ($5/month) once there are enough of them.

## Phases

| # | What | State |
|---|---|---|
| 0 | Enrolment with a code, signed requests, consent on record, leaving with erase, console section, admin tool | **built** |
| 1 | Weekly report: numbers counted on the machine | next |
| 2 | Report: the agent's own summary + categories + skills used/created; recommendations back as proposals | |
| 3 | Support channel (Durable Object per install) and the HQ support agent, read-only | |
| 4 | Fixes: pre-approved list runs without asking (and notifies); everything else asks on Telegram; undo | |

## Phase 0 design

- **Enrolment.** `python tools/hq_admin.py code "Customer"` makes a one-time code
  (10 characters, 14 days). The customer types it in *Olivaw HQ* in the console. Their
  Olivaw receives an install id and a secret. The only link between an install and a person
  is the `customer` label on the code, and it lives in HQ's database. Nothing personal
  travels from the machine.
- **Signed requests.** HMAC-SHA256 over method, path, timestamp and body hash, with a
  5-minute window. HMAC rather than key pairs, because Olivaw is standard-library Python.
  The secret is sealed with DPAPI on the machine; HQ stores it to verify.
- **Consent on record.** Every switch change (and a daily hello) tells HQ the state of
  the switches. HQ refuses reports from an install whose switch is off, even if the
  machine sent one.
- **Ledger.** Everything sent is appended to `hq_sent.jsonl` on the machine and shown
  in the console.
- **Leaving.** One button. With "erase", HQ deletes every report the install sent and
  revokes it.

## Deploy (once)

```bash
cd hq/worker
npx wrangler d1 create olivaw-hq              # paste the id into wrangler.toml
npx wrangler d1 migrations apply olivaw-hq --remote
npx wrangler secret put ADMIN_TOKEN           # a long random string, kept by you
npx wrangler deploy                           # -> https://olivaw-hq.olivaw.workers.dev
```

## Test locally

```bash
node tools/test_hq_worker.mjs                 # the worker's rules, on SQLite
python tools/test_hq.py                       # Olivaw's side against the local worker
ADMIN_TOKEN=... node tools/hq_dev_server.mjs 8787   # a local HQ to point a console at
```

## Before the first customer

`AVISO_DE_PRIVACIDAD.md` is a draft to adapt with a lawyer. Under the LFPDPPP a
pseudonymous report is still personal data, because HQ can tie it to the customer.
