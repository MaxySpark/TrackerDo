CREATE VIRTUAL TABLE IF NOT EXISTS worklogs_fts USING fts5(
  worklog_id UNINDEXED,
  user_id UNINDEXED,
  date UNINDEXED,
  content_text,
  content_markdown
);
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS worklogs_fts_ai AFTER INSERT ON worklogs BEGIN
  INSERT INTO worklogs_fts (worklog_id, user_id, date, content_text, content_markdown)
  VALUES (new.id, new.user_id, new.date, new.content_text, new.content_markdown);
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS worklogs_fts_ad AFTER DELETE ON worklogs BEGIN
  DELETE FROM worklogs_fts WHERE worklog_id = old.id;
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS worklogs_fts_au AFTER UPDATE OF content_text, content_markdown, date ON worklogs BEGIN
  DELETE FROM worklogs_fts WHERE worklog_id = old.id;
  INSERT INTO worklogs_fts (worklog_id, user_id, date, content_text, content_markdown)
  VALUES (new.id, new.user_id, new.date, new.content_text, new.content_markdown);
END;
