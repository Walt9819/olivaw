# Olivaw HQ: where the data lives and how it is shaped

HQ's data lives in two places, both SQL databases:

| | Where | What it is | Who writes it |
|---|---|---|---|
| **Source** | Cloudflare D1 `olivaw-hq` | SQLite at Cloudflare's edge, behind the Worker `olivaw-hq` | Customers' Olivaw (signed calls), you (admin token) |
| **Mirror** | `Documents\Olivaw HQ\datos\olivaw_hq.sqlite` on your PC | SQLite (WAL), an exact copy minus secrets | `tools/hq_store.py` only |

You read the mirror through the panel (`tools/hq_panel.py`), or with any SQL tool
(DB Browser for SQLite, DBeaver, `sqlite3`, Python, Excel via ODBC). Writes always go to
HQ (the panel, `hq_admin.py`, the support agent). The mirror then catches up within 2
minutes, or right away after anything the panel does.

## Schema (source = mirror)

Times are Unix seconds (UTC). JSON columns are TEXT holding JSON; SQLite's `json_extract`
reads them.

| Table | Key | One row per | Notes |
|---|---|---|---|
| `installs` | `id` (`ins_` + 20 hex) | customer computer, or a team contact | `kind`: `cliente`, or `equipo` for someone on the Olivaw team linked by Telegram before having an Olivaw (`hq_admin.py telegram-contact`). `customer` is the label you wrote on the code: the only link to a person. `consent` is JSON `{reports, support_read, support_fix, preapproved[]}`. `revoked_at` is set when they leave. `ring`: `team` gets a new version first (`hq_admin.py ring`). HQ also stores `secret` (the install's HMAC key); it is **never exported**. |
| `codes` | `code` (10 chars, no dash) | enrolment code | `used_at` and `install_id` are set when it is used. |
| `reports` | (`install_id`, `period`) | install × ISO week (`2026-W51`) | `body` is the weekly report as JSON; shape below. Re-sending a week replaces it. |
| `recommendations` | `id` (`rec_…`) | recommendation you sent | `delivered_at` (picked up by their Olivaw), `answer` (`interesa`, `hecha` or `no`), `comment`. |
| `tickets` | `id` (`tk_…`) | support question | `status`: `abierto`, `respondido`, `necesita_persona` or `cerrado`. `channel`: `consola` or `telegram`. `first_answer_at` (response time), `rating` (1 helped / 0 did not, from «¿Te ayudó?»), `rated_at`. |
| `ticket_messages` | `id` (`msg_…`) | message in a ticket | `who`: `cliente` or `hq`. `delivered_at` is when it reached the customer. |
| `support_calls` | mirror: `rid` | request over the support line | the audit trail: `route`, `ok`, `error`. |
| `fix_events` | mirror: `rid` | repair decision | `decision`: `aprobada`, `rechazada` or `deshecha`. |
| `erasures` | mirror: `rid` | customer who left with "erase" | Tells the mirror to delete their rows too. |
| `alerts` | mirror: `rid` | fleet problem | `kind`: `silent`, `no_report`, `old_version`, `failures`, `limits`. Opened once by the quarter-hourly check (and told to you on Telegram); `cleared_at` when it goes away by itself. |
| `kb` | `id` (`kb_…`) | support answer that helped | Written GENERICALLY (no names, no customer data) by the support agent from tickets rated 👍. `uses`: how often it was handed to the agent. |

Only in HQ, never exported: `rollout` (one row: `version`, `stage` = `team`/`10`/`50`/`all`,
`stable`) and `rollout_log` — see `hq_admin.py release`; `settings` (`support_mode`
= `direct`/`drafts`, `target_minutes`); the ticket columns `draft`, `rating_asked_at`,
`kb_done`, `late_told_at`.

Only in HQ, never exported: `tg_links` and `tg_link_codes` (Telegram chat IDs of the
support bot), `tg_relay`.

The mirror also has two bookkeeping tables. `_sync` holds the per-table cursor. `_meta`
holds `schema_version`, `last_sync` and `last_error`.

### Views (mirror)

| View | Use |
|---|---|
| `v_reports` | One row per report, with its numbers pulled out of the JSON: messages, sessions, tool_calls, tokens, active days and agents, routine runs/failures, 5-hour limit hits, errors, industry, summary. |
| `v_installs` | One row per install: consent flags, last report week, report count, open tickets, tickets needing a person, unanswered recommendations. |
| `v_weekly` | All customers added up, per week. |

```sql
-- Who grew the most between the last two weeks?
SELECT customer, period, messages FROM v_reports ORDER BY customer, period;
-- Customers who hit the 5-hour limit this month
SELECT customer, SUM(limit_hits_5h) FROM v_reports WHERE period >= '2026-W49' GROUP BY customer;
-- What industries are we serving?
SELECT industry, COUNT(DISTINCT install_id) FROM v_reports GROUP BY industry;
```

### The weekly report (`reports.body`, schema 1)

```
period, from, to                  ISO week and its dates
olivaw {version, os}
totals {sessions, messages, tool_calls, tokens_in, tokens_out, agents, active_agents, active_days}
by_channel {telegram|whatsapp|cron|subagent|api_server|cli|desktop: {sessions, messages}}
by_engine {claude|codex: {sessions, messages, tool_calls, tokens_in, tokens_out}}
by_daypart {madrugada, mañana, tarde, noche}          conversations started
routines {runs, ok, failed}        limits {"5h": n}    trouble {errors, warnings}
features {github_backup_agents, phones_paired, ...}
agents [{ref, main, engine, sessions, messages, tool_calls, active_days, channels[],
         routines{}, limits{}, errors, warnings}]      ref = sha256(install:agent)[:8], no names
insights {industry, work[{category, share%}], topics[], agent_roles[], skills_used[{name|category, uses}],
          skills_created[{category, description}], friction[], opportunities[], summary}
          written by the customer's own agent on their machine, scrubbed of names, contacts,
          figures and paths before sending
```

## How the mirror stays exact

`GET /admin/export?table=T&since=S&rid=R` returns T's rows whose change time is after the
cursor `(S, R)`, ordered by `(change time, rowid)`. Pages hold 1000 rows (reports: 200).
The change time is the newest of the row's timestamps, e.g. a recommendation changes when
it is created, delivered or answered. The mirror:

1. upserts each page by primary key, in one transaction per page, and advances its cursor
   in the same transaction, so a crash mid-sync loses nothing and duplicates nothing;
2. re-reads the last 2 minutes on every sync, so rows that changed in the same second as
   the cursor are never missed (upserts make it harmless);
3. applies `erasures` by deleting that install's reports, recommendations, tickets,
   messages, support calls and repairs.

`python tools/hq_store.py sync --full` (or *Datos → Reconstruir* in the panel) rebuilds the
mirror from zero. HQ itself is not touched. If HQ is unreachable, the sync fails softly,
the mirror keeps what it had, and the panel says so in its top bar.

Schema changes: add a migration in `hq/worker/migrations/` (applied with
`npx wrangler d1 migrations apply olivaw-hq --remote`), mirror it in `hq_store.SCHEMA` and
`TABLES`, add the table to `EXPORT` in `worker.js`, and bump `SCHEMA_VERSION`.

## Backups

- **Cloudflare D1 Time Travel:** any minute of the last 30 days can be restored.
  `npx wrangler d1 time-travel info olivaw-hq` shows it, and
  `npx wrangler d1 time-travel restore olivaw-hq --timestamp=<unix>` restores it.
- **Full SQL dump:** `npx wrangler d1 export olivaw-hq --remote --output olivaw-hq.sql`.
- **The mirror** is itself a backup on your PC. Copy `olivaw_hq.sqlite` anywhere. It holds
  customers' pseudonymous reports and ticket text, so keep it where you keep business data.

Tests: `node tools/test_hq_worker.mjs` (export), `python tools/test_hq_store.py`
(mirror), `python tools/test_hq_panel.py` (panel).
