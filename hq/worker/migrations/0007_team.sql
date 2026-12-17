-- People on the Olivaw team (testers, developers) who write to the support bot before they
-- have an Olivaw of their own connected. Each gets an install row of kind 'equipo' linked to
-- their Telegram chat, so what they write is a ticket the support agent answers - openly, as
-- to a colleague. Its secret is random and never handed out, so nothing can sign as it.
ALTER TABLE installs ADD COLUMN kind TEXT NOT NULL DEFAULT 'cliente';
