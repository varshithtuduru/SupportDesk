ALTER TABLE tickets ADD COLUMN escalated INTEGER NOT NULL DEFAULT 0;
--> statement-breakpoint
CREATE TABLE notification_reads (
  workspace_id TEXT NOT NULL REFERENCES workspaces(id),
  actor_id TEXT NOT NULL,
  event_id TEXT NOT NULL REFERENCES events(id),
  read_at TEXT NOT NULL,
  PRIMARY KEY (workspace_id, actor_id, event_id)
);
--> statement-breakpoint
CREATE TABLE internal_notes (
  id TEXT PRIMARY KEY NOT NULL,
  ticket_id TEXT NOT NULL REFERENCES tickets(id),
  author_id TEXT NOT NULL,
  author_name TEXT NOT NULL,
  body TEXT NOT NULL,
  created_at TEXT NOT NULL
);
--> statement-breakpoint
CREATE INDEX internal_notes_ticket_idx ON internal_notes(ticket_id);
--> statement-breakpoint
CREATE TABLE ticket_ratings (
  ticket_id TEXT PRIMARY KEY NOT NULL REFERENCES tickets(id),
  author_id TEXT NOT NULL,
  score INTEGER NOT NULL CHECK (score BETWEEN 1 AND 5),
  comment TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL
);
--> statement-breakpoint
CREATE TABLE knowledge_articles (
  id TEXT PRIMARY KEY NOT NULL,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id),
  title TEXT NOT NULL,
  category TEXT NOT NULL,
  body TEXT NOT NULL,
  published INTEGER NOT NULL DEFAULT 0 CHECK (published IN (0, 1)),
  author_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
--> statement-breakpoint
CREATE INDEX knowledge_articles_workspace_idx ON knowledge_articles(workspace_id);
--> statement-breakpoint
CREATE TABLE escalation_log (
  id TEXT PRIMARY KEY NOT NULL,
  ticket_id TEXT NOT NULL REFERENCES tickets(id),
  due_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE(ticket_id, due_at)
);
