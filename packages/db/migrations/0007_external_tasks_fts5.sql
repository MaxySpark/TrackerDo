CREATE VIRTUAL TABLE IF NOT EXISTS external_tasks_fts USING fts5(
  task_id UNINDEXED,
  user_id UNINDEXED,
  provider UNINDEXED,
  external_id,
  title,
  description,
  mcp_server_name,
  metadata_text
);
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS external_tasks_fts_ai AFTER INSERT ON external_tasks BEGIN
  INSERT INTO external_tasks_fts (
    task_id,
    user_id,
    provider,
    external_id,
    title,
    description,
    mcp_server_name,
    metadata_text
  )
  VALUES (
    new.id,
    new.user_id,
    new.provider,
    COALESCE(new.external_id, ''),
    COALESCE(new.title, ''),
    COALESCE(new.description, ''),
    COALESCE(new.mcp_server_name, ''),
    COALESCE(new.metadata_json, '')
  );
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS external_tasks_fts_ad AFTER DELETE ON external_tasks BEGIN
  DELETE FROM external_tasks_fts WHERE task_id = old.id;
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS external_tasks_fts_au AFTER UPDATE OF external_id, title, description, mcp_server_name, metadata_json ON external_tasks BEGIN
  DELETE FROM external_tasks_fts WHERE task_id = old.id;
  INSERT INTO external_tasks_fts (
    task_id,
    user_id,
    provider,
    external_id,
    title,
    description,
    mcp_server_name,
    metadata_text
  )
  VALUES (
    new.id,
    new.user_id,
    new.provider,
    COALESCE(new.external_id, ''),
    COALESCE(new.title, ''),
    COALESCE(new.description, ''),
    COALESCE(new.mcp_server_name, ''),
    COALESCE(new.metadata_json, '')
  );
END;
--> statement-breakpoint
INSERT INTO external_tasks_fts (
  task_id,
  user_id,
  provider,
  external_id,
  title,
  description,
  mcp_server_name,
  metadata_text
)
SELECT
  id,
  user_id,
  provider,
  COALESCE(external_id, ''),
  COALESCE(title, ''),
  COALESCE(description, ''),
  COALESCE(mcp_server_name, ''),
  COALESCE(metadata_json, '')
FROM external_tasks
WHERE id NOT IN (SELECT task_id FROM external_tasks_fts);
