-- All job and result state belongs to the vault. Credentials remain in the app config.
CREATE TABLE IF NOT EXISTS ai_versions (
    id INTEGER PRIMARY KEY CHECK(id=1), generation INTEGER NOT NULL DEFAULT 0
);
INSERT OR IGNORE INTO ai_versions(id) VALUES(1);
-- FTS5 UNINDEXED entry_id is not a lookup index. Keep a map to both physical rowids
-- so one changed asset does not cause two full scans of an existing large library.
CREATE TABLE IF NOT EXISTS ai_fts_links(entry_id TEXT PRIMARY KEY, plain INTEGER, ai INTEGER);
INSERT OR IGNORE INTO ai_fts_links(entry_id,plain) SELECT entry_id,rowid FROM entries_fts
    WHERE NOT EXISTS(SELECT 1 FROM vault_meta WHERE key='ai_fts_links_v1');
INSERT INTO ai_fts_links(entry_id,ai) SELECT entry_id,rowid FROM entries_ai_fts
    WHERE NOT EXISTS(SELECT 1 FROM vault_meta WHERE key='ai_fts_links_v1')
    ON CONFLICT(entry_id) DO UPDATE SET ai=excluded.ai;
INSERT OR IGNORE INTO vault_meta(key,value_json) VALUES('ai_fts_links_v1','1');
CREATE TABLE IF NOT EXISTS ai_stages (
    entry_id TEXT NOT NULL REFERENCES entries(id) ON DELETE CASCADE,
    stage TEXT NOT NULL, signature TEXT NOT NULL, status TEXT NOT NULL,
    error TEXT, updated_at TEXT NOT NULL, PRIMARY KEY(entry_id,stage)
);
INSERT OR IGNORE INTO ai_stages(entry_id,stage,signature,status,updated_at)
    SELECT entry_id,'l1','legacy','stale',updated_at FROM entry_ai_index WHERE l1_status IS NOT NULL
    AND NOT EXISTS(SELECT 1 FROM vault_meta WHERE key='ai_migrated_v2');
INSERT OR IGNORE INTO ai_stages(entry_id,stage,signature,status,updated_at)
    SELECT entry_id,'l2','legacy','stale',updated_at FROM entry_ai_index WHERE l2_status IS NOT NULL
    AND NOT EXISTS(SELECT 1 FROM vault_meta WHERE key='ai_migrated_v2');
INSERT OR IGNORE INTO vault_meta(key,value_json) VALUES('ai_migrated_v2','1');
CREATE INDEX IF NOT EXISTS ai_stage_state ON ai_stages(stage,status,signature);
CREATE TABLE IF NOT EXISTS ai_vectors (
    entry_id TEXT NOT NULL REFERENCES entries(id) ON DELETE CASCADE,
    kind TEXT NOT NULL, model_sig TEXT NOT NULL, dim INTEGER NOT NULL,
    vector_f16 BLOB NOT NULL, input_version TEXT NOT NULL, updated_at TEXT NOT NULL,
    PRIMARY KEY(entry_id,kind,model_sig), CHECK(dim>0 AND length(vector_f16)=2*dim)
);
CREATE INDEX IF NOT EXISTS ai_vectors_model ON ai_vectors(kind,model_sig,dim);
-- Preserve old vectors for explicit cleanup. Their input and model revisions cannot be verified.
INSERT OR IGNORE INTO ai_vectors
    SELECT entry_id, 'text', model_sig, dim, vector_f16, 'legacy', updated_at FROM entry_embeddings
    WHERE dim>0 AND length(vector_f16)=2*dim AND entry_id IN (SELECT id FROM entries);
DELETE FROM entry_embeddings WHERE EXISTS (SELECT 1 FROM ai_vectors WHERE entry_id=entry_embeddings.entry_id
    AND model_sig=entry_embeddings.model_sig AND kind='text');
CREATE TABLE IF NOT EXISTS ai_suggestions (
    id INTEGER PRIMARY KEY AUTOINCREMENT, entry_id TEXT NOT NULL REFERENCES entries(id) ON DELETE CASCADE,
    kind TEXT NOT NULL, value TEXT NOT NULL, label TEXT NOT NULL, confidence REAL NOT NULL,
    UNIQUE(entry_id,kind,value)
);
-- Historical or inferred thresholds are not evidence of a model-reported score.
CREATE TABLE IF NOT EXISTS ai_suggestion_scores (
    suggestion_id INTEGER PRIMARY KEY REFERENCES ai_suggestions(id) ON DELETE CASCADE,
    model_confidence REAL NOT NULL CHECK(model_confidence BETWEEN 0 AND 1)
);
CREATE TABLE IF NOT EXISTS ai_review_history (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    entry_id TEXT NOT NULL REFERENCES entries(id) ON DELETE CASCADE,
    kind TEXT NOT NULL, original TEXT NOT NULL, value TEXT NOT NULL,
    action TEXT NOT NULL, created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ai_history_by_entry ON ai_review_history(entry_id);
CREATE TABLE IF NOT EXISTS ai_review_edits (
    suggestion_id INTEGER PRIMARY KEY REFERENCES ai_suggestions(id) ON DELETE CASCADE,
    original_value TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ai_suggestions_by_kind ON ai_suggestions(kind,id);
-- A manual clear stays cleared until a user indexes the item again or the file changes.
CREATE TABLE IF NOT EXISTS ai_manual_clear (
    entry_id TEXT PRIMARY KEY REFERENCES entries(id) ON DELETE CASCADE,
    revision TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS ai_jobs (
    id TEXT PRIMARY KEY, mode TEXT NOT NULL, config TEXT NOT NULL, state TEXT NOT NULL,
    created_at TEXT NOT NULL, message TEXT, priority INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS ai_job_items (
    job_id TEXT NOT NULL REFERENCES ai_jobs(id) ON DELETE CASCADE,
    entry_id TEXT NOT NULL REFERENCES entries(id) ON DELETE CASCADE,
    stage TEXT NOT NULL, priority INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'pending',
    attempts INTEGER NOT NULL DEFAULT 0, error TEXT, PRIMARY KEY(job_id,entry_id,stage)
);
CREATE INDEX IF NOT EXISTS ai_job_pending ON ai_job_items(job_id,status,priority,stage);
CREATE INDEX IF NOT EXISTS ai_job_asset ON ai_job_items(entry_id);
CREATE TRIGGER IF NOT EXISTS ai_trashed AFTER UPDATE OF trashed_at ON entries
WHEN NEW.trashed_at IS NOT NULL BEGIN
    UPDATE ai_job_items SET status='skipped' WHERE entry_id=NEW.id AND status='pending';
END;
CREATE TRIGGER IF NOT EXISTS ai_vector_added AFTER INSERT ON ai_vectors BEGIN
    UPDATE ai_versions SET generation=generation+1;
END;
CREATE TRIGGER IF NOT EXISTS ai_vector_updated AFTER UPDATE ON ai_vectors BEGIN
    UPDATE ai_versions SET generation=generation+1;
END;
CREATE TRIGGER IF NOT EXISTS ai_vector_removed AFTER DELETE ON ai_vectors BEGIN
    UPDATE ai_versions SET generation=generation+1;
END;
CREATE TRIGGER IF NOT EXISTS ai_asset_changed AFTER UPDATE OF mtime_ms,size_bytes,file_id,thumb_provider_ver,ext,source_path ON entries
WHEN NEW.mtime_ms IS NOT OLD.mtime_ms OR NEW.size_bytes IS NOT OLD.size_bytes OR NEW.ext IS NOT OLD.ext
  OR NEW.file_id IS NOT OLD.file_id OR (NEW.thumb_provider_ver IS NOT OLD.thumb_provider_ver
     AND (OLD.thumb_provider_ver IS NOT NULL OR EXISTS(SELECT 1 FROM ai_stages WHERE entry_id=NEW.id AND status='skipped')))
  OR (NEW.source_path IS NOT OLD.source_path AND NEW.file_id IS NULL)
BEGIN
    UPDATE entries SET ai_revision=hex(randomblob(16)),phash=NULL WHERE id=NEW.id;
    DELETE FROM entry_tags WHERE entry_id=NEW.id AND tag IN (SELECT value FROM entry_ai_provenance WHERE entry_id=NEW.id AND kind='tag');
    DELETE FROM entry_folders WHERE entry_id=NEW.id AND folder_id IN (SELECT value FROM entry_ai_provenance WHERE entry_id=NEW.id AND kind='folder');
    UPDATE entries SET category='' WHERE id=NEW.id AND category IN (SELECT value FROM entry_ai_provenance WHERE entry_id=NEW.id AND kind='category');
    DELETE FROM entry_ai_provenance WHERE entry_id=NEW.id;
    DELETE FROM ai_suggestions WHERE entry_id=NEW.id;
    DELETE FROM ai_vectors WHERE entry_id=NEW.id;
    UPDATE ai_stages SET status='stale',error=NULL WHERE entry_id=NEW.id;
    UPDATE entry_ai_index SET l1_status='stale',l2_status='stale',caption=NULL,ocr_text=NULL,
        error_msg=NULL,structured_json=NULL,thumb_key=NULL WHERE entry_id=NEW.id;
    DELETE FROM entries_ai_fts WHERE rowid=(SELECT ai FROM ai_fts_links WHERE entry_id=NEW.id) AND entry_id=NEW.id;
END;
CREATE TRIGGER IF NOT EXISTS ai_text_changed AFTER UPDATE OF title,note,category ON entries
WHEN NEW.title IS NOT OLD.title OR NEW.note IS NOT OLD.note OR NEW.category IS NOT OLD.category BEGIN
    DELETE FROM ai_vectors WHERE entry_id=NEW.id AND kind='text';
    UPDATE ai_stages SET status='stale' WHERE entry_id=NEW.id AND stage='text';
END;
CREATE TRIGGER IF NOT EXISTS ai_tag_added AFTER INSERT ON entry_tags BEGIN
    DELETE FROM ai_vectors WHERE entry_id=NEW.entry_id AND kind='text';
    UPDATE ai_stages SET status='stale' WHERE entry_id=NEW.entry_id AND stage='text';
END;
CREATE TRIGGER IF NOT EXISTS ai_tag_removed AFTER DELETE ON entry_tags BEGIN
    DELETE FROM ai_vectors WHERE entry_id=OLD.entry_id AND kind='text';
    UPDATE ai_stages SET status='stale' WHERE entry_id=OLD.entry_id AND stage='text';
END;
CREATE TRIGGER IF NOT EXISTS ai_remove_fulltext AFTER DELETE ON entries BEGIN
    DELETE FROM entries_ai_fts WHERE rowid=(SELECT ai FROM ai_fts_links WHERE entry_id=OLD.id) AND entry_id=OLD.id;
    DELETE FROM entries_fts WHERE rowid=(SELECT plain FROM ai_fts_links WHERE entry_id=OLD.id) AND entry_id=OLD.id;
    DELETE FROM ai_fts_links WHERE entry_id=OLD.id;
END;
