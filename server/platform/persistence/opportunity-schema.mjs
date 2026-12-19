// 第三阶段：全量机会分析、榜单、研究任务/报告与独立预算账本。
export function migrateOpportunities(db) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const eventColumns = new Set(db.prepare('PRAGMA table_info(tracked_events)').all().map((column) => column.name));
    if (!eventColumns.has('event_key')) {
      db.exec("ALTER TABLE tracked_events ADD COLUMN event_key TEXT NOT NULL DEFAULT ''");
      db.exec("UPDATE tracked_events SET event_key=COALESCE(json_extract(normalized_json,'$.eventKey'),'') WHERE json_valid(normalized_json)");
    }
    db.exec(`
      CREATE INDEX IF NOT EXISTS tracked_events_event_key ON tracked_events(event_key);
      CREATE TABLE IF NOT EXISTS tracked_event_terms (
        event_id TEXT NOT NULL, term TEXT NOT NULL, kind TEXT NOT NULL,
        PRIMARY KEY(event_id, term, kind)
      );
      CREATE INDEX IF NOT EXISTS tracked_event_terms_term ON tracked_event_terms(term);

      CREATE TABLE IF NOT EXISTS opportunity_offsets (
        name TEXT PRIMARY KEY, cursor TEXT NOT NULL DEFAULT '', updated_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS opportunity_jobs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        account_id TEXT NOT NULL DEFAULT 'default', event_id TEXT NOT NULL, target_digest TEXT NOT NULL,
        state TEXT NOT NULL DEFAULT 'pending', due_at INTEGER NOT NULL DEFAULT 0, lease_token TEXT, lease_until INTEGER NOT NULL DEFAULT 0,
        attempts INTEGER NOT NULL DEFAULT 0, error_code TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
        UNIQUE(account_id, event_id, target_digest)
      );
      CREATE TABLE IF NOT EXISTS opportunity_features (
        event_id TEXT PRIMARY KEY, event_rev INTEGER NOT NULL, fact_rev INTEGER NOT NULL,
        rule_version TEXT NOT NULL, metrics_json TEXT NOT NULL DEFAULT '{}', missing_json TEXT NOT NULL DEFAULT '{}',
        reasons_json TEXT NOT NULL DEFAULT '{}', computed_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS account_opportunities (
        account_id TEXT NOT NULL, event_id TEXT NOT NULL, profile_signature TEXT NOT NULL,
        input_digest TEXT NOT NULL, event_rev INTEGER NOT NULL, fact_rev INTEGER NOT NULL,
        metrics_json TEXT NOT NULL DEFAULT '{}', missing_json TEXT NOT NULL DEFAULT '{}', reasons_json TEXT NOT NULL DEFAULT '{}',
        forms_json TEXT NOT NULL DEFAULT '[]', questions_json TEXT NOT NULL DEFAULT '[]', coverage_json TEXT NOT NULL DEFAULT '{}',
        computed_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, PRIMARY KEY(account_id, event_id)
      );
      CREATE TABLE IF NOT EXISTS opportunity_rankings (
        account_id TEXT NOT NULL, board TEXT NOT NULL, snapshot TEXT NOT NULL, event_id TEXT NOT NULL,
        rank INTEGER NOT NULL, score REAL, contributions_json TEXT NOT NULL DEFAULT '{}', created_at INTEGER NOT NULL,
        PRIMARY KEY(account_id, board, snapshot, event_id)
      );
      CREATE TABLE IF NOT EXISTS opportunity_settings (
        id INTEGER PRIMARY KEY, value_json TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS research_plans (
        id TEXT PRIMARY KEY, plan_date TEXT NOT NULL, strategy_version TEXT NOT NULL, budget_json TEXT NOT NULL DEFAULT '{}',
        preview_hash TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'simulated', created_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS research_plan_items (
        plan_id TEXT NOT NULL, event_id TEXT NOT NULL, board TEXT NOT NULL, rank INTEGER NOT NULL DEFAULT 0,
        group_name TEXT NOT NULL DEFAULT '', selected INTEGER NOT NULL DEFAULT 0, reason_code TEXT NOT NULL DEFAULT '', question_key TEXT NOT NULL DEFAULT '',
        PRIMARY KEY(plan_id, event_id, board)
      );
      CREATE TABLE IF NOT EXISTS event_research_tasks (
        id TEXT PRIMARY KEY, request_id TEXT NOT NULL UNIQUE, research_key TEXT NOT NULL, mode TEXT NOT NULL DEFAULT 'manual',
        account_id TEXT NOT NULL DEFAULT 'default', event_id TEXT NOT NULL, event_rev INTEGER NOT NULL, fact_rev INTEGER NOT NULL,
        question TEXT NOT NULL, question_norm TEXT NOT NULL, profile_signature TEXT NOT NULL DEFAULT '', config_signature TEXT NOT NULL DEFAULT '',
        template_version TEXT NOT NULL DEFAULT 'v1', evidence_ids_json TEXT NOT NULL DEFAULT '[]', frozen_input_json TEXT NOT NULL DEFAULT '{}',
        status TEXT NOT NULL DEFAULT 'queued', current_step TEXT NOT NULL DEFAULT '', lease_token TEXT, lease_until INTEGER NOT NULL DEFAULT 0,
        error_code TEXT, attempts INTEGER NOT NULL DEFAULT 0, usage_json TEXT NOT NULL DEFAULT '{}', preview_hash TEXT NOT NULL DEFAULT '',
        superseded_by TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
      );
      CREATE UNIQUE INDEX IF NOT EXISTS event_research_active_key ON event_research_tasks(research_key)
        WHERE status IN ('queued','running','waiting_budget','needs_evidence','retry_wait','reconciling');
      CREATE TABLE IF NOT EXISTS event_research_reports (
        id TEXT PRIMARY KEY, research_key TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 1, account_id TEXT NOT NULL DEFAULT 'default',
        event_id TEXT NOT NULL, event_rev INTEGER NOT NULL, fact_rev INTEGER NOT NULL, question TEXT NOT NULL,
        evidence_manifest_json TEXT NOT NULL DEFAULT '[]', content_json TEXT NOT NULL DEFAULT '{}', status TEXT NOT NULL DEFAULT 'completed',
        valid INTEGER NOT NULL DEFAULT 1, cost_json TEXT NOT NULL DEFAULT '{}', created_at INTEGER NOT NULL, superseded_by TEXT
      );
      CREATE TABLE IF NOT EXISTS research_usage_ledger (
        id INTEGER PRIMARY KEY AUTOINCREMENT, account_id TEXT NOT NULL DEFAULT 'default', day TEXT NOT NULL, pool TEXT NOT NULL,
        task_id TEXT, call_key TEXT NOT NULL UNIQUE, reserved_tokens INTEGER NOT NULL DEFAULT 0, reserved_calls INTEGER NOT NULL DEFAULT 0,
        settled_tokens INTEGER NOT NULL DEFAULT 0, settled_calls INTEGER NOT NULL DEFAULT 0, status TEXT NOT NULL DEFAULT 'reserved',
        external_request_id TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, settled_day TEXT
      );
      CREATE INDEX IF NOT EXISTS research_usage_day ON research_usage_ledger(account_id, day, pool);
      CREATE TABLE IF NOT EXISTS research_batch_refs (
        id INTEGER PRIMARY KEY AUTOINCREMENT, report_id TEXT NOT NULL, batch_id TEXT NOT NULL, hotspot_id INTEGER,
        created_at INTEGER NOT NULL, UNIQUE(report_id, batch_id, hotspot_id)
      );
      CREATE TABLE IF NOT EXISTS opportunity_feedback (
        id INTEGER PRIMARY KEY AUTOINCREMENT, account_id TEXT NOT NULL DEFAULT 'default', event_id TEXT NOT NULL,
        board TEXT NOT NULL DEFAULT '', snapshot TEXT NOT NULL DEFAULT '', action TEXT NOT NULL, reason TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL
      );
      INSERT OR IGNORE INTO schema_migrations(version,applied_at) VALUES(55,datetime('now'));
    `);
    // 回填事件检索词：已有事件按 normalized_json 的实体词、关键词、触发词建立召回索引。
    db.exec(`
      INSERT OR IGNORE INTO tracked_event_terms(event_id,term,kind)
        SELECT e.id, lower(CAST(j.value AS TEXT)), 'entity' FROM tracked_events e, json_each(e.normalized_json,'$.entityKeys') j
        WHERE json_valid(e.normalized_json) AND length(CAST(j.value AS TEXT))>0;
      INSERT OR IGNORE INTO tracked_event_terms(event_id,term,kind)
        SELECT e.id, lower(CAST(j.value AS TEXT)), 'keyword' FROM tracked_events e, json_each(e.normalized_json,'$.keywords') j
        WHERE json_valid(e.normalized_json) AND length(CAST(j.value AS TEXT))>0;
      INSERT OR IGNORE INTO tracked_event_terms(event_id,term,kind)
        SELECT e.id, lower(e.trigger_key), 'trigger' FROM (SELECT id, COALESCE(json_extract(normalized_json,'$.triggerKey'),'') AS trigger_key FROM tracked_events) e
        WHERE length(e.trigger_key)>0;
    `);
    const defaultSettings = {
      modelEnhancement: { enabled: false, provider: '', dailyCalls: 0, dailyTokens: 0 },
      autoResearch: { enabled: false, provider: '', dailyQuestions: 0, dailyCalls: 0, dailyTokens: 0, dailySearchCalls: 0 },
      manualResearch: { provider: '', dailyCalls: 0, dailyTokens: 0 },
      boards: { rankingSize: 10, activeWindowDays: 30 },
    };
    db.prepare('INSERT OR IGNORE INTO opportunity_settings(id,value_json) VALUES(1,?)').run(JSON.stringify(defaultSettings));
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}
