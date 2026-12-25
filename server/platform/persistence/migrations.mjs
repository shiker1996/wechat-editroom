import { applyWorkbenchSchema } from './workbench-schema.mjs';
import { applyAgentHarnessSchema } from './agent-harness-schema.mjs';
export { applyWorkbenchSchema };

export const WORKBENCH_SCHEMA_VERSION = 62;

export function runDatabaseMigrations(db, migrateSchema) {
  if (!db || typeof db.exec !== 'function') throw new TypeError('数据库连接无效');
  if (arguments.length >= 2) {
    if (typeof migrateSchema !== 'function') throw new TypeError('迁移定义无效');
    migrateSchema();
  } else {
    db.exec('CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)');
    const recordedVersions = new Set(db.prepare('SELECT version FROM schema_migrations ORDER BY version').all().map((row) => Number(row.version)));
    let applied = 0;
    while (recordedVersions.has(applied + 1)) applied += 1;
    // 兼容测试/历史库中间版本被删除的情况：高版本记录不能掩盖缺失的迁移，
    // 后续版本记录会在事务中重新写入，迁移始终按连续版本推进。
    const recordedMax = Number(db.prepare('SELECT COALESCE(MAX(version),0) AS version FROM schema_migrations').get().version || 0);
    if (recordedMax > applied) db.prepare('DELETE FROM schema_migrations WHERE version > ?').run(applied);
    if(applied>WORKBENCH_SCHEMA_VERSION)throw new Error(`数据库版本 ${applied} 高于当前支持版本 ${WORKBENCH_SCHEMA_VERSION}`);
    if(applied<1){
      db.exec('BEGIN IMMEDIATE');
      try{applyWorkbenchSchema(db);db.prepare('INSERT INTO schema_migrations(version,applied_at) VALUES(1,?)').run(new Date().toISOString());db.exec('COMMIT');applied=1;}
      catch(error){db.exec('ROLLBACK');throw error;}
    }
    if(applied<2){db.exec('BEGIN IMMEDIATE');try{const columns=new Set(db.prepare('PRAGMA table_info(model_calls)').all().map((column)=>column.name));if(!columns.has('output_budget_json'))db.exec('ALTER TABLE model_calls ADD COLUMN output_budget_json TEXT');db.prepare('INSERT INTO schema_migrations(version,applied_at) VALUES(2,?)').run(new Date().toISOString());db.exec('COMMIT');}catch(error){db.exec('ROLLBACK');throw error;}}
    // v3：applyWorkbenchSchema 全程幂等（CREATE IF NOT EXISTS + 列存在性守卫），重放一次补齐
    // v1/v2 期间陆续加入的存量库补丁（如 agent_runs.allowed_capabilities_json、conversation_fact_attachments 等）
    if(applied<3){db.exec('BEGIN IMMEDIATE');try{applyWorkbenchSchema(db);db.prepare('INSERT INTO schema_migrations(version,applied_at) VALUES(3,?)').run(new Date().toISOString());db.exec('COMMIT');}catch(error){db.exec('ROLLBACK');throw error;}}
    // v4：model_calls 增加 output_text（模型原始输出留档，排查编辑室等业务决策更新问题）
    if(applied<4){db.exec('BEGIN IMMEDIATE');try{const columns=new Set(db.prepare('PRAGMA table_info(model_calls)').all().map((column)=>column.name));if(!columns.has('output_text'))db.exec('ALTER TABLE model_calls ADD COLUMN output_text TEXT');db.prepare('INSERT INTO schema_migrations(version,applied_at) VALUES(4,?)').run(new Date().toISOString());db.exec('COMMIT');}catch(error){db.exec('ROLLBACK');throw error;}}
    // v5：model_calls 增加 reasoning_text（thinking 内容落库，排查重复提问等对话决策问题）
    if(applied<5){db.exec('BEGIN IMMEDIATE');try{const columns=new Set(db.prepare('PRAGMA table_info(model_calls)').all().map((column)=>column.name));if(!columns.has('reasoning_text'))db.exec('ALTER TABLE model_calls ADD COLUMN reasoning_text TEXT');db.prepare('INSERT INTO schema_migrations(version,applied_at) VALUES(5,?)').run(new Date().toISOString());db.exec('COMMIT');}catch(error){db.exec('ROLLBACK');throw error;}}
    // v6：collection_sources 增加 dismissed 软删除标记（用户在采集源页删除的配置来源不被同步重建）
    if(applied<6){db.exec('BEGIN IMMEDIATE');try{const columns=new Set(db.prepare('PRAGMA table_info(collection_sources)').all().map((column)=>column.name));if(!columns.has('dismissed'))db.exec('ALTER TABLE collection_sources ADD COLUMN dismissed INTEGER NOT NULL DEFAULT 0');db.prepare('INSERT INTO schema_migrations(version,applied_at) VALUES(6,?)').run(new Date().toISOString());db.exec('COMMIT');}catch(error){db.exec('ROLLBACK');throw error;}}
    if(applied<7){db.exec('BEGIN IMMEDIATE');try{applyWorkbenchSchema(db);db.prepare('INSERT INTO schema_migrations(version,applied_at) VALUES(7,?)').run(new Date().toISOString());db.exec('COMMIT');}catch(error){db.exec('ROLLBACK');throw error;}}
    if(applied<8){db.exec('BEGIN IMMEDIATE');try{db.prepare('INSERT INTO schema_migrations(version,applied_at) VALUES(8,?)').run(new Date().toISOString());db.exec('COMMIT');}catch(error){db.exec('ROLLBACK');throw error;}}
    // v9：Social 模板运行指标增加主题、页面角色和结构重排校准字段。
    if(applied<9){db.exec('BEGIN IMMEDIATE');try{const columns=new Set(db.prepare('PRAGMA table_info(social_template_metrics)').all().map((column)=>column.name));
      if(!columns.has('page_roles_json'))db.exec("ALTER TABLE social_template_metrics ADD COLUMN page_roles_json TEXT NOT NULL DEFAULT '{}'");
      if(!columns.has('structural_reflow_attempted'))db.exec('ALTER TABLE social_template_metrics ADD COLUMN structural_reflow_attempted INTEGER NOT NULL DEFAULT 0');
      if(!columns.has('structural_reflow_success'))db.exec('ALTER TABLE social_template_metrics ADD COLUMN structural_reflow_success INTEGER NOT NULL DEFAULT 0');
      if(!columns.has('structure_repair_count'))db.exec('ALTER TABLE social_template_metrics ADD COLUMN structure_repair_count INTEGER NOT NULL DEFAULT 0');
      if(!columns.has('text_repair_count'))db.exec('ALTER TABLE social_template_metrics ADD COLUMN text_repair_count INTEGER NOT NULL DEFAULT 0');
      if(!columns.has('content_plan_adjustment_count'))db.exec('ALTER TABLE social_template_metrics ADD COLUMN content_plan_adjustment_count INTEGER NOT NULL DEFAULT 0');
      if(!columns.has('pages_added'))db.exec('ALTER TABLE social_template_metrics ADD COLUMN pages_added INTEGER NOT NULL DEFAULT 0');
      if(!columns.has('pages_split'))db.exec('ALTER TABLE social_template_metrics ADD COLUMN pages_split INTEGER NOT NULL DEFAULT 0');
      if(!columns.has('pages_merged'))db.exec('ALTER TABLE social_template_metrics ADD COLUMN pages_merged INTEGER NOT NULL DEFAULT 0');
      if(!columns.has('blocks_moved'))db.exec('ALTER TABLE social_template_metrics ADD COLUMN blocks_moved INTEGER NOT NULL DEFAULT 0');
      if(!columns.has('fact_blocks_added'))db.exec('ALTER TABLE social_template_metrics ADD COLUMN fact_blocks_added INTEGER NOT NULL DEFAULT 0');
      if(!columns.has('plan_operation_counts_json'))db.exec("ALTER TABLE social_template_metrics ADD COLUMN plan_operation_counts_json TEXT NOT NULL DEFAULT '{}'");
      if(!columns.has('source_atom_loss_count'))db.exec('ALTER TABLE social_template_metrics ADD COLUMN source_atom_loss_count INTEGER NOT NULL DEFAULT 0');
      if(!columns.has('avg_utilization'))db.exec('ALTER TABLE social_template_metrics ADD COLUMN avg_utilization REAL');
      if(!columns.has('rollout_profile_json'))db.exec("ALTER TABLE social_template_metrics ADD COLUMN rollout_profile_json TEXT NOT NULL DEFAULT '{}'");
      if(!columns.has('no_op_repair'))db.exec('ALTER TABLE social_template_metrics ADD COLUMN no_op_repair INTEGER NOT NULL DEFAULT 0');
      if(!columns.has('hard_gate_failure'))db.exec('ALTER TABLE social_template_metrics ADD COLUMN hard_gate_failure INTEGER NOT NULL DEFAULT 0');
      db.prepare('INSERT INTO schema_migrations(version,applied_at) VALUES(9,?)').run(new Date().toISOString());db.exec('COMMIT');
    }catch(error){db.exec('ROLLBACK');throw error;}}
    // v10：Social 内容计划灰度指标统一落库。
    if(applied<10){db.exec('BEGIN IMMEDIATE');try{const columns=new Set(db.prepare('PRAGMA table_info(social_template_metrics)').all().map((column)=>column.name));
      if(!columns.has('content_plan_adjustment_count'))db.exec('ALTER TABLE social_template_metrics ADD COLUMN content_plan_adjustment_count INTEGER NOT NULL DEFAULT 0');
      if(!columns.has('pages_split'))db.exec('ALTER TABLE social_template_metrics ADD COLUMN pages_split INTEGER NOT NULL DEFAULT 0');
      if(!columns.has('pages_merged'))db.exec('ALTER TABLE social_template_metrics ADD COLUMN pages_merged INTEGER NOT NULL DEFAULT 0');
      if(!columns.has('blocks_moved'))db.exec('ALTER TABLE social_template_metrics ADD COLUMN blocks_moved INTEGER NOT NULL DEFAULT 0');
      if(!columns.has('fact_blocks_added'))db.exec('ALTER TABLE social_template_metrics ADD COLUMN fact_blocks_added INTEGER NOT NULL DEFAULT 0');
      if(!columns.has('plan_operation_counts_json'))db.exec("ALTER TABLE social_template_metrics ADD COLUMN plan_operation_counts_json TEXT NOT NULL DEFAULT '{}'");
      if(!columns.has('source_atom_loss_count'))db.exec('ALTER TABLE social_template_metrics ADD COLUMN source_atom_loss_count INTEGER NOT NULL DEFAULT 0');
      if(!columns.has('avg_utilization'))db.exec('ALTER TABLE social_template_metrics ADD COLUMN avg_utilization REAL');
      if(!columns.has('rollout_profile_json'))db.exec("ALTER TABLE social_template_metrics ADD COLUMN rollout_profile_json TEXT NOT NULL DEFAULT '{}'");
      db.prepare('INSERT INTO schema_migrations(version,applied_at) VALUES(10,?)').run(new Date().toISOString());db.exec('COMMIT');
    }catch(error){db.exec('ROLLBACK');throw error;}}
    // v11：Social 补充装箱增加静态预估与浏览器审计对照指标。
    if(applied<11){db.exec('BEGIN IMMEDIATE');try{const columns=new Set(db.prepare('PRAGMA table_info(social_template_metrics)').all().map((column)=>column.name));
      if(!columns.has('joint_packing_audit_attempts'))db.exec('ALTER TABLE social_template_metrics ADD COLUMN joint_packing_audit_attempts INTEGER NOT NULL DEFAULT 0');
      if(!columns.has('joint_packing_mismatch_count'))db.exec('ALTER TABLE social_template_metrics ADD COLUMN joint_packing_mismatch_count INTEGER NOT NULL DEFAULT 0');
      if(!columns.has('joint_packing_browser_only_overflow'))db.exec('ALTER TABLE social_template_metrics ADD COLUMN joint_packing_browser_only_overflow INTEGER NOT NULL DEFAULT 0');
      if(!columns.has('joint_packing_static_only_overflow'))db.exec('ALTER TABLE social_template_metrics ADD COLUMN joint_packing_static_only_overflow INTEGER NOT NULL DEFAULT 0');
      if(!columns.has('joint_packing_mean_delta'))db.exec('ALTER TABLE social_template_metrics ADD COLUMN joint_packing_mean_delta REAL');
      db.prepare('INSERT INTO schema_migrations(version,applied_at) VALUES(11,?)').run(new Date().toISOString());db.exec('COMMIT');
    }catch(error){db.exec('ROLLBACK');throw error;}}
    // v12：事件归并基座，补齐跨批次事件记录与报道归属表；DDL 本身保持幂等。
    if(applied<12){db.exec('BEGIN IMMEDIATE');try{applyWorkbenchSchema(db);db.prepare('INSERT INTO schema_migrations(version,applied_at) VALUES(12,?)').run(new Date().toISOString());db.exec('COMMIT');}catch(error){db.exec('ROLLBACK');throw error;}}
    // v13：人工校正审计层。只记录编辑决策，不直接改写自动归并结果。
    if(applied<13){db.exec('BEGIN IMMEDIATE');try{db.exec(`CREATE TABLE IF NOT EXISTS event_resolution_decisions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      batch_id TEXT NOT NULL,
      event_id TEXT NOT NULL DEFAULT '',
      decision_type TEXT NOT NULL CHECK(decision_type IN ('merge','split','misreport')),
      target_event_id TEXT NOT NULL DEFAULT '',
      hotspot_ids_json TEXT NOT NULL DEFAULT '[]',
      reason TEXT NOT NULL DEFAULT '',
      actor TEXT NOT NULL DEFAULT 'editor',
      metadata_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL,
      reverted_at TEXT,
      FOREIGN KEY(batch_id) REFERENCES batches(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_event_resolution_decisions_batch ON event_resolution_decisions(batch_id,created_at);
    CREATE INDEX IF NOT EXISTS idx_event_resolution_decisions_event ON event_resolution_decisions(event_id,created_at);`);db.prepare('INSERT INTO schema_migrations(version,applied_at) VALUES(13,?)').run(new Date().toISOString());db.exec('COMMIT');}catch(error){db.exec('ROLLBACK');throw error;}}
    // v14：选题价值评分落库，兼容已存在的旧版 candidates 表。
    if(applied<14){db.exec('BEGIN IMMEDIATE');try{
      const columns=new Set(db.prepare('PRAGMA table_info(candidates)').all().map((column)=>column.name));
      if(!columns.has('topic_value'))db.exec('ALTER TABLE candidates ADD COLUMN topic_value REAL');
      db.prepare('INSERT INTO schema_migrations(version,applied_at) VALUES(14,?)').run(new Date().toISOString());
      db.exec('COMMIT');
    }catch(error){db.exec('ROLLBACK');throw error;}}
    // v15：文章选题评分拆出事件价值 T、文章化质量 A，保留 topic_value 作为旧字段兼容。
    if(applied<15){db.exec('BEGIN IMMEDIATE');try{
      const columns=new Set(db.prepare('PRAGMA table_info(candidates)').all().map((column)=>column.name));
      if(!columns.has('event_value'))db.exec('ALTER TABLE candidates ADD COLUMN event_value REAL');
      if(!columns.has('article_value'))db.exec('ALTER TABLE candidates ADD COLUMN article_value REAL');
      db.prepare('INSERT INTO schema_migrations(version,applied_at) VALUES(15,?)').run(new Date().toISOString());
      db.exec('COMMIT');
    }catch(error){db.exec('ROLLBACK');throw error;}}
    // v16：补齐旧版 candidates 表缺失的读者利益与选题评分列。
    // 部分存量库已记录到 v15，但从未经过包含 reader_stake_score 的完整建表迁移。
    if(applied<16){db.exec('BEGIN IMMEDIATE');try{
      const columns=new Set(db.prepare('PRAGMA table_info(candidates)').all().map((column)=>column.name));
      if(!columns.has('distribution_lane'))db.exec("ALTER TABLE candidates ADD COLUMN distribution_lane TEXT NOT NULL DEFAULT '推荐池'");
      if(!columns.has('reader_stake'))db.exec("ALTER TABLE candidates ADD COLUMN reader_stake TEXT NOT NULL DEFAULT ''");
      if(!columns.has('reader_stake_score'))db.exec('ALTER TABLE candidates ADD COLUMN reader_stake_score REAL');
      if(!columns.has('topic_value'))db.exec('ALTER TABLE candidates ADD COLUMN topic_value REAL');
      if(!columns.has('event_value'))db.exec('ALTER TABLE candidates ADD COLUMN event_value REAL');
      if(!columns.has('article_value'))db.exec('ALTER TABLE candidates ADD COLUMN article_value REAL');
      db.prepare('INSERT INTO schema_migrations(version,applied_at) VALUES(16,?)').run(new Date().toISOString());
      db.exec('COMMIT');
    }catch(error){db.exec('ROLLBACK');throw error;}}
    // v17：将系统默认的 GitHub Search 旧 30 天窗口收敛到 7 天。
    // 只迁移 legacy-config 创建的默认来源，不覆盖用户通过 API 显式保存的自定义窗口。
    if(applied<17){db.exec('BEGIN IMMEDIATE');try{
      const rows=db.prepare("SELECT id,label,origin,config_json FROM collection_sources WHERE source_key='github:search'").all();
      for(const row of rows){
        let config={};try{config=JSON.parse(row.config_json||'{}');}catch{}
        const legacyDefault=Number(config.createdWithinDays)===30 && (row.origin==='legacy-config' || String(row.label||'').includes('最近 30 天'));
        if(!legacyDefault)continue;
        config.createdWithinDays=7;
        const label=String(row.label||'').replace('最近 30 天','最近 7 天');
        db.prepare('UPDATE collection_sources SET label=?,config_json=?,updated_at=? WHERE id=?').run(label,JSON.stringify(config),new Date().toISOString(),row.id);
      }
      db.prepare('INSERT INTO schema_migrations(version,applied_at) VALUES(17,?)').run(new Date().toISOString());
      db.exec('COMMIT');
    }catch(error){db.exec('ROLLBACK');throw error;}}
    // v18：保存内容路线与评分资料状态，避免综合选题缺少 T/事实时伪造 0 分。
    if(applied<18){db.exec('BEGIN IMMEDIATE');try{
      const columns=new Set(db.prepare('PRAGMA table_info(candidates)').all().map((column)=>column.name));
      if(!columns.has('content_route'))db.exec("ALTER TABLE candidates ADD COLUMN content_route TEXT NOT NULL DEFAULT 'article'");
      if(!columns.has('score_status'))db.exec("ALTER TABLE candidates ADD COLUMN score_status TEXT NOT NULL DEFAULT 'ready'");
      if(!columns.has('score_warning'))db.exec("ALTER TABLE candidates ADD COLUMN score_warning TEXT NOT NULL DEFAULT ''");
      if(!columns.has('format'))db.exec("ALTER TABLE candidates ADD COLUMN format TEXT NOT NULL DEFAULT ''");
      if(!columns.has('material_type'))db.exec("ALTER TABLE candidates ADD COLUMN material_type TEXT NOT NULL DEFAULT ''");
      if(!columns.has('historical_type'))db.exec("ALTER TABLE candidates ADD COLUMN historical_type TEXT NOT NULL DEFAULT ''");
      db.prepare('INSERT INTO schema_migrations(version,applied_at) VALUES(18,?)').run(new Date().toISOString());
      db.exec('COMMIT');
    }catch(error){db.exec('ROLLBACK');throw error;}}
    // v19：稳定事件保存内容分类、分类证据和文章/图文资格，供事件热榜与热点全景读取。
    if(applied<19){db.exec('BEGIN IMMEDIATE');try{
      const columns=new Set(db.prepare('PRAGMA table_info(event_records)').all().map((column)=>column.name));
      if(!columns.has('content_class'))db.exec("ALTER TABLE event_records ADD COLUMN content_class TEXT NOT NULL DEFAULT 'news_event'");
      if(!columns.has('classification_confidence'))db.exec('ALTER TABLE event_records ADD COLUMN classification_confidence REAL');
      if(!columns.has('classification_reason'))db.exec("ALTER TABLE event_records ADD COLUMN classification_reason TEXT NOT NULL DEFAULT ''");
      if(!columns.has('classification_evidence_json'))db.exec("ALTER TABLE event_records ADD COLUMN classification_evidence_json TEXT NOT NULL DEFAULT '[]'");
      if(!columns.has('classification_features_json'))db.exec("ALTER TABLE event_records ADD COLUMN classification_features_json TEXT NOT NULL DEFAULT '{}'");
      if(!columns.has('classification_missing_evidence_json'))db.exec("ALTER TABLE event_records ADD COLUMN classification_missing_evidence_json TEXT NOT NULL DEFAULT '[]'");
      if(!columns.has('article_eligible'))db.exec('ALTER TABLE event_records ADD COLUMN article_eligible INTEGER NOT NULL DEFAULT 1');
      if(!columns.has('social_eligible'))db.exec('ALTER TABLE event_records ADD COLUMN social_eligible INTEGER NOT NULL DEFAULT 1');
      if(!columns.has('default_route'))db.exec("ALTER TABLE event_records ADD COLUMN default_route TEXT NOT NULL DEFAULT 'editorial_review'");
      if(!columns.has('classification_status'))db.exec("ALTER TABLE event_records ADD COLUMN classification_status TEXT NOT NULL DEFAULT 'needs_review'");
      db.prepare('INSERT INTO schema_migrations(version,applied_at) VALUES(19,?)').run(new Date().toISOString());
      db.exec('COMMIT');
    }catch(error){db.exec('ROLLBACK');throw error;}}
    // v20：候选保存内容分类快照和文章事实门禁结果，避免锁定后依赖事件重新分类。
    if(applied<20){db.exec('BEGIN IMMEDIATE');try{
      const columns=new Set(db.prepare('PRAGMA table_info(candidates)').all().map((column)=>column.name));
      if(!columns.has('content_class'))db.exec("ALTER TABLE candidates ADD COLUMN content_class TEXT NOT NULL DEFAULT 'news_event'");
      if(!columns.has('classification_status'))db.exec("ALTER TABLE candidates ADD COLUMN classification_status TEXT NOT NULL DEFAULT 'needs_review'");
      if(!columns.has('classification_confidence'))db.exec('ALTER TABLE candidates ADD COLUMN classification_confidence REAL');
      if(!columns.has('classification_reason'))db.exec("ALTER TABLE candidates ADD COLUMN classification_reason TEXT NOT NULL DEFAULT ''");
      if(!columns.has('classification_evidence_json'))db.exec("ALTER TABLE candidates ADD COLUMN classification_evidence_json TEXT NOT NULL DEFAULT '[]'");
      if(!columns.has('classification_features_json'))db.exec("ALTER TABLE candidates ADD COLUMN classification_features_json TEXT NOT NULL DEFAULT '{}'");
      if(!columns.has('article_eligible'))db.exec('ALTER TABLE candidates ADD COLUMN article_eligible INTEGER NOT NULL DEFAULT 1');
      if(!columns.has('article_eligibility_reason'))db.exec("ALTER TABLE candidates ADD COLUMN article_eligibility_reason TEXT NOT NULL DEFAULT ''");
      db.prepare('INSERT INTO schema_migrations(version,applied_at) VALUES(20,?)').run(new Date().toISOString());
      db.exec('COMMIT');
    }catch(error){db.exec('ROLLBACK');throw error;}}
    // v21：旧版主题路由已退役；保留迁移编号以兼容升级历史。
    if(applied<21){db.exec('BEGIN IMMEDIATE');try{
      // Retired theme-routing migration: version marker retained for upgrade history.
      db.prepare('INSERT INTO schema_migrations(version,applied_at) VALUES(21,?)').run(new Date().toISOString());
      db.exec('COMMIT');
    }catch(error){db.exec('ROLLBACK');throw error;}}
    // v22：旧版主题元数据已退役；保留迁移编号以兼容升级历史。
    if(applied<22){db.exec('BEGIN IMMEDIATE');try{
      // Retired theme-metadata migration: version marker retained for upgrade history.
      db.prepare('INSERT INTO schema_migrations(version,applied_at) VALUES(22,?)').run(new Date().toISOString());
      db.exec('COMMIT');
    }catch(error){db.exec('ROLLBACK');throw error;}}
    // v23：自主写作素材池、栏目配置、内容计划与公众号导出复盘数据。
    if(applied<23){db.exec('BEGIN IMMEDIATE');try{
      db.exec(`CREATE TABLE IF NOT EXISTS content_columns (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL UNIQUE,
        description TEXT NOT NULL DEFAULT '',
        writing_modes_json TEXT NOT NULL DEFAULT '["experience"]',
        active INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS writing_materials (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        source_type TEXT NOT NULL DEFAULT 'text' CHECK(source_type IN ('conversation','reading','life','project','text')),
        title TEXT NOT NULL DEFAULT '',
        raw_text TEXT NOT NULL,
        captured_at TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'inbox' CHECK(status IN ('inbox','developing','planned','archived')),
        tags_json TEXT NOT NULL DEFAULT '[]',
        evidence_json TEXT NOT NULL DEFAULT '[]',
        iteration_json TEXT NOT NULL DEFAULT '{}',
        assessment_json TEXT NOT NULL DEFAULT '{}',
        recommended_column_id INTEGER,
        next_teaser TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        FOREIGN KEY(recommended_column_id) REFERENCES content_columns(id) ON DELETE SET NULL
      );
      CREATE INDEX IF NOT EXISTS idx_writing_materials_status_updated ON writing_materials(status,updated_at DESC);
      CREATE TABLE IF NOT EXISTS material_content_plans (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        material_id INTEGER NOT NULL,
        column_id INTEGER,
        title_direction TEXT NOT NULL DEFAULT '',
        title_intent TEXT NOT NULL DEFAULT '',
        plan_type TEXT NOT NULL DEFAULT 'draft',
        planned_date TEXT,
        status TEXT NOT NULL DEFAULT 'idea' CHECK(status IN ('idea','planned','writing','done','cancelled')),
        teaser TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        FOREIGN KEY(material_id) REFERENCES writing_materials(id) ON DELETE CASCADE,
        FOREIGN KEY(column_id) REFERENCES content_columns(id) ON DELETE SET NULL
      );
      CREATE INDEX IF NOT EXISTS idx_material_plans_date ON material_content_plans(planned_date,status);
      CREATE TABLE IF NOT EXISTS article_publications (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        plan_id INTEGER,
        document_id INTEGER,
        content_url TEXT NOT NULL DEFAULT '',
        published_at TEXT NOT NULL DEFAULT '',
        title_at_publish TEXT NOT NULL DEFAULT '',
        column_id INTEGER,
        content_pillar TEXT NOT NULL DEFAULT '',
        content_role TEXT NOT NULL DEFAULT '',
        distribution_lane TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','registered','awaiting_metrics','reviewed')),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        CHECK(plan_id IS NOT NULL OR document_id IS NOT NULL),
        FOREIGN KEY(plan_id) REFERENCES material_content_plans(id) ON DELETE CASCADE,
        FOREIGN KEY(document_id) REFERENCES documents(id) ON DELETE CASCADE,
        FOREIGN KEY(column_id) REFERENCES content_columns(id) ON DELETE SET NULL
      );
      CREATE UNIQUE INDEX IF NOT EXISTS idx_article_publications_plan ON article_publications(plan_id) WHERE plan_id IS NOT NULL;
      CREATE UNIQUE INDEX IF NOT EXISTS idx_article_publications_document ON article_publications(document_id) WHERE document_id IS NOT NULL;
      CREATE TABLE IF NOT EXISTS wechat_import_batches (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        file_name TEXT NOT NULL,
        import_type TEXT NOT NULL,
        format TEXT NOT NULL,
        row_count INTEGER NOT NULL DEFAULT 0,
        imported_at TEXT NOT NULL,
        error TEXT NOT NULL DEFAULT ''
      );
      CREATE TABLE IF NOT EXISTS wechat_user_growth_daily (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        import_batch_id INTEGER NOT NULL,
        stat_date TEXT NOT NULL,
        new_followers INTEGER,
        unfollowers INTEGER,
        net_followers INTEGER,
        total_followers INTEGER,
        UNIQUE(stat_date),
        FOREIGN KEY(import_batch_id) REFERENCES wechat_import_batches(id) ON DELETE CASCADE
      );
      CREATE TABLE IF NOT EXISTS wechat_article_metrics (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        import_batch_id INTEGER NOT NULL,
        notified INTEGER NOT NULL DEFAULT 0,
        title TEXT NOT NULL,
        published_date TEXT NOT NULL,
        reads INTEGER NOT NULL DEFAULT 0,
        shares INTEGER NOT NULL DEFAULT 0,
        follows_after_read INTEGER NOT NULL DEFAULT 0,
        delivery INTEGER,
        delivery_rate REAL,
        completion_rate REAL,
        content_url TEXT NOT NULL DEFAULT '',
        UNIQUE(notified,title,published_date),
        FOREIGN KEY(import_batch_id) REFERENCES wechat_import_batches(id) ON DELETE CASCADE
      );
      CREATE TABLE IF NOT EXISTS wechat_content_trends (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        import_batch_id INTEGER NOT NULL,
        stat_date TEXT NOT NULL,
        channel TEXT NOT NULL DEFAULT '',
        reads INTEGER,
        shares INTEGER,
        original_reads INTEGER,
        favorites INTEGER,
        published_count INTEGER,
        article_channel TEXT NOT NULL DEFAULT '',
        article_title TEXT NOT NULL DEFAULT '',
        article_date TEXT NOT NULL DEFAULT '',
        article_reads INTEGER,
        article_read_share REAL,
        UNIQUE(stat_date,channel,article_channel,article_title),
        FOREIGN KEY(import_batch_id) REFERENCES wechat_import_batches(id) ON DELETE CASCADE
      );
      CREATE TABLE IF NOT EXISTS wechat_regular_reader_trends (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        import_batch_id INTEGER NOT NULL,
        period TEXT NOT NULL UNIQUE,
        regular_readers INTEGER,
        regular_reader_rate REAL,
        FOREIGN KEY(import_batch_id) REFERENCES wechat_import_batches(id) ON DELETE CASCADE
      );
      CREATE INDEX IF NOT EXISTS idx_wechat_article_date ON wechat_article_metrics(published_date,notified);
      CREATE INDEX IF NOT EXISTS idx_wechat_trend_date ON wechat_content_trends(stat_date);
      CREATE INDEX IF NOT EXISTS idx_wechat_import_type ON wechat_import_batches(import_type,imported_at DESC);`);
      db.prepare(`INSERT OR IGNORE INTO content_columns(name,description,writing_modes_json,created_at,updated_at)
        VALUES ('真实复盘','从项目、生活和工作经历中提炼可复用判断。','["experience"]',?,?)`).run(new Date().toISOString(), new Date().toISOString());
      db.prepare(`INSERT OR IGNORE INTO content_columns(name,description,writing_modes_json,created_at,updated_at)
        VALUES ('工具与实践','记录工具使用、工程过程和可复现的方法。','["experience","tutorial"]',?,?)`).run(new Date().toISOString(), new Date().toISOString());
      db.prepare(`INSERT OR IGNORE INTO content_columns(name,description,writing_modes_json,created_at,updated_at)
        VALUES ('读书与观察','把阅读和日常观察转成带有个人判断的内容。','["experience"]',?,?)`).run(new Date().toISOString(), new Date().toISOString());
      db.prepare('INSERT INTO schema_migrations(version,applied_at) VALUES(23,?)').run(new Date().toISOString());
      db.exec('COMMIT');
    }catch(error){db.exec('ROLLBACK');throw error;}}
    // v24：文章发布元数据，统一承接内容计划和文章编辑器的公众号发布关联。
    if(applied<24){db.exec('BEGIN IMMEDIATE');try{
      db.exec(`CREATE TABLE IF NOT EXISTS article_publications (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        plan_id INTEGER,
        document_id INTEGER,
        content_url TEXT NOT NULL DEFAULT '',
        published_at TEXT NOT NULL DEFAULT '',
        title_at_publish TEXT NOT NULL DEFAULT '',
        column_id INTEGER,
        content_pillar TEXT NOT NULL DEFAULT '',
        content_role TEXT NOT NULL DEFAULT '',
        distribution_lane TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','registered','awaiting_metrics','reviewed')),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        CHECK(plan_id IS NOT NULL OR document_id IS NOT NULL),
        FOREIGN KEY(plan_id) REFERENCES material_content_plans(id) ON DELETE CASCADE,
        FOREIGN KEY(document_id) REFERENCES documents(id) ON DELETE CASCADE,
        FOREIGN KEY(column_id) REFERENCES content_columns(id) ON DELETE SET NULL
      );
      CREATE UNIQUE INDEX IF NOT EXISTS idx_article_publications_plan ON article_publications(plan_id) WHERE plan_id IS NOT NULL;
      CREATE UNIQUE INDEX IF NOT EXISTS idx_article_publications_document ON article_publications(document_id) WHERE document_id IS NOT NULL;`);
      db.prepare('INSERT INTO schema_migrations(version,applied_at) VALUES(24,?)').run(new Date().toISOString());
      db.exec('COMMIT');
    }catch(error){db.exec('ROLLBACK');throw error;}}
    // v25：本地文章产物索引与扫描记录，供公众号数据匹配正文和证据资产。
    if(applied<25){db.exec('BEGIN IMMEDIATE');try{
      db.exec(`CREATE TABLE IF NOT EXISTS article_artifact_index (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        artifact_id INTEGER,
        file_path TEXT NOT NULL UNIQUE,
        root_path TEXT NOT NULL,
        artifact_type TEXT NOT NULL,
        title TEXT NOT NULL DEFAULT '',
        normalized_title TEXT NOT NULL DEFAULT '',
        article_date TEXT NOT NULL DEFAULT '',
        version_label TEXT NOT NULL DEFAULT '',
        content_url TEXT NOT NULL DEFAULT '',
        batch_id TEXT,
        document_id INTEGER,
        plan_id INTEGER,
        material_id INTEGER,
        column_id INTEGER,
        evidence_paths_json TEXT NOT NULL DEFAULT '[]',
        relation_method TEXT NOT NULL DEFAULT '',
        relation_confidence TEXT NOT NULL DEFAULT 'none',
        status TEXT NOT NULL DEFAULT 'indexed' CHECK(status IN ('indexed','ambiguous','unreadable')),
        scan_error TEXT NOT NULL DEFAULT '',
        file_size INTEGER NOT NULL DEFAULT 0,
        modified_at TEXT NOT NULL,
        indexed_at TEXT NOT NULL,
        FOREIGN KEY(artifact_id) REFERENCES artifacts(id) ON DELETE SET NULL,
        FOREIGN KEY(batch_id) REFERENCES batches(id) ON DELETE SET NULL,
        FOREIGN KEY(document_id) REFERENCES documents(id) ON DELETE SET NULL,
        FOREIGN KEY(plan_id) REFERENCES material_content_plans(id) ON DELETE SET NULL,
        FOREIGN KEY(material_id) REFERENCES writing_materials(id) ON DELETE SET NULL,
        FOREIGN KEY(column_id) REFERENCES content_columns(id) ON DELETE SET NULL
      );
      CREATE INDEX IF NOT EXISTS idx_article_artifact_title ON article_artifact_index(normalized_title);
      CREATE INDEX IF NOT EXISTS idx_article_artifact_date ON article_artifact_index(article_date);
      CREATE INDEX IF NOT EXISTS idx_article_artifact_plan ON article_artifact_index(plan_id);
      CREATE TABLE IF NOT EXISTS article_artifact_index_runs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        roots_json TEXT NOT NULL DEFAULT '[]',
        status TEXT NOT NULL DEFAULT 'completed' CHECK(status IN ('running','completed','partial','failed')),
        files_seen INTEGER NOT NULL DEFAULT 0,
        indexed_count INTEGER NOT NULL DEFAULT 0,
        skipped_count INTEGER NOT NULL DEFAULT 0,
        error_json TEXT NOT NULL DEFAULT '[]',
        started_at TEXT NOT NULL,
        finished_at TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_article_artifact_runs_started ON article_artifact_index_runs(started_at DESC);`);
      db.prepare('INSERT INTO schema_migrations(version,applied_at) VALUES(25,?)').run(new Date().toISOString());
      db.exec('COMMIT');
    }catch(error){db.exec('ROLLBACK');throw error;}}
    // v26：公众号文章指标与本地文章产物的匹配、确认和重匹配日志。
    if(applied<26){db.exec('BEGIN IMMEDIATE');try{
      db.exec(`CREATE TABLE IF NOT EXISTS wechat_article_metric_matches (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        metric_id INTEGER NOT NULL UNIQUE,
        article_artifact_id INTEGER,
        match_method TEXT NOT NULL DEFAULT 'unmatched',
        confidence TEXT NOT NULL DEFAULT 'none' CHECK(confidence IN ('high','medium','low','none')),
        status TEXT NOT NULL DEFAULT 'unmatched' CHECK(status IN ('pending','confirmed','auto_confirmed','rejected','unmatched')),
        candidate_ids_json TEXT NOT NULL DEFAULT '[]',
        candidate_snapshot_json TEXT NOT NULL DEFAULT '[]',
        matched_title TEXT NOT NULL DEFAULT '',
        note TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        confirmed_at TEXT,
        FOREIGN KEY(metric_id) REFERENCES wechat_article_metrics(id) ON DELETE CASCADE,
        FOREIGN KEY(article_artifact_id) REFERENCES article_artifact_index(id) ON DELETE SET NULL
      );
      CREATE INDEX IF NOT EXISTS idx_wechat_metric_matches_status ON wechat_article_metric_matches(status,updated_at DESC);
      CREATE INDEX IF NOT EXISTS idx_wechat_metric_matches_artifact ON wechat_article_metric_matches(article_artifact_id);
      CREATE TABLE IF NOT EXISTS wechat_article_match_logs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        match_id INTEGER NOT NULL,
        action TEXT NOT NULL CHECK(action IN ('auto_match','rematch','confirm','reject','reset')),
        from_artifact_id INTEGER,
        to_artifact_id INTEGER,
        match_method TEXT NOT NULL DEFAULT '',
        confidence TEXT NOT NULL DEFAULT 'none',
        note TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL,
        FOREIGN KEY(match_id) REFERENCES wechat_article_metric_matches(id) ON DELETE CASCADE,
        FOREIGN KEY(from_artifact_id) REFERENCES article_artifact_index(id) ON DELETE SET NULL,
        FOREIGN KEY(to_artifact_id) REFERENCES article_artifact_index(id) ON DELETE SET NULL
      );
      CREATE INDEX IF NOT EXISTS idx_wechat_match_logs_match ON wechat_article_match_logs(match_id,id DESC);`);
      db.prepare('INSERT INTO schema_migrations(version,applied_at) VALUES(26,?)').run(new Date().toISOString());
      db.exec('COMMIT');
    }catch(error){db.exec('ROLLBACK');throw error;}}
    // v27：已匹配公众号文章的正文快照与证据资产关联。
    if(applied<27){db.exec('BEGIN IMMEDIATE');try{
      db.exec(`CREATE TABLE IF NOT EXISTS article_content_snapshots (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        metric_id INTEGER NOT NULL,
        article_artifact_id INTEGER,
        source_kind TEXT NOT NULL CHECK(source_kind IN ('local_final','local_reviewed','local_humanized','local_draft','local_html','external_url')),
        source_path TEXT NOT NULL DEFAULT '',
        source_url TEXT NOT NULL DEFAULT '',
        final_url TEXT NOT NULL DEFAULT '',
        title TEXT NOT NULL DEFAULT '',
        content TEXT NOT NULL DEFAULT '',
        content_chars INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL DEFAULT 'ok' CHECK(status IN ('ok','error')),
        error TEXT NOT NULL DEFAULT '',
        fetched_at TEXT NOT NULL,
        is_current INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL,
        FOREIGN KEY(metric_id) REFERENCES wechat_article_metrics(id) ON DELETE CASCADE,
        FOREIGN KEY(article_artifact_id) REFERENCES article_artifact_index(id) ON DELETE SET NULL
      );
      CREATE INDEX IF NOT EXISTS idx_article_content_current ON article_content_snapshots(metric_id,is_current,id DESC);
      CREATE INDEX IF NOT EXISTS idx_article_content_artifact ON article_content_snapshots(article_artifact_id,id DESC);
      CREATE TABLE IF NOT EXISTS article_evidence_assets (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        article_artifact_id INTEGER NOT NULL,
        content_snapshot_id INTEGER,
        asset_path TEXT NOT NULL,
        asset_type TEXT NOT NULL CHECK(asset_type IN ('screenshot','log','code_diff','chart','failure','result','other')),
        label TEXT NOT NULL DEFAULT '',
        detected_method TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL,
        UNIQUE(article_artifact_id,asset_path),
        FOREIGN KEY(article_artifact_id) REFERENCES article_artifact_index(id) ON DELETE CASCADE,
        FOREIGN KEY(content_snapshot_id) REFERENCES article_content_snapshots(id) ON DELETE SET NULL
      );
      CREATE INDEX IF NOT EXISTS idx_article_evidence_artifact ON article_evidence_assets(article_artifact_id,id DESC);
      CREATE INDEX IF NOT EXISTS idx_article_evidence_type ON article_evidence_assets(asset_type);`);
      db.prepare('INSERT INTO schema_migrations(version,applied_at) VALUES(27,?)').run(new Date().toISOString());
      db.exec('COMMIT');
    }catch(error){db.exec('ROLLBACK');throw error;}}
    // v28：正文确定性特征与公众号创作反馈快照。
    if(applied<28){db.exec('BEGIN IMMEDIATE');try{
      db.exec(`CREATE TABLE IF NOT EXISTS article_content_features (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        content_snapshot_id INTEGER NOT NULL UNIQUE,
        metric_id INTEGER NOT NULL,
        extraction_version TEXT NOT NULL DEFAULT 'v1',
        features_json TEXT NOT NULL DEFAULT '{}',
        extracted_at TEXT NOT NULL,
        FOREIGN KEY(content_snapshot_id) REFERENCES article_content_snapshots(id) ON DELETE CASCADE,
        FOREIGN KEY(metric_id) REFERENCES wechat_article_metrics(id) ON DELETE CASCADE
      );
      CREATE INDEX IF NOT EXISTS idx_article_content_features_metric ON article_content_features(metric_id,extracted_at DESC);
      CREATE TABLE IF NOT EXISTS content_feedback_snapshots (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        generated_at TEXT NOT NULL,
        metric_window_start TEXT NOT NULL DEFAULT '',
        metric_window_end TEXT NOT NULL DEFAULT '',
        source_metric_ids_json TEXT NOT NULL DEFAULT '[]',
        source_batch_ids_json TEXT NOT NULL DEFAULT '[]',
        linked_article_count INTEGER NOT NULL DEFAULT 0,
        feature_count INTEGER NOT NULL DEFAULT 0,
        confidence TEXT NOT NULL DEFAULT 'low' CHECK(confidence IN ('low','medium','high')),
        topic_signals_json TEXT NOT NULL DEFAULT '[]',
        title_signals_json TEXT NOT NULL DEFAULT '[]',
        body_signals_json TEXT NOT NULL DEFAULT '[]',
        channel_signals_json TEXT NOT NULL DEFAULT '[]',
        recommendations_json TEXT NOT NULL DEFAULT '[]',
        unresolved_questions_json TEXT NOT NULL DEFAULT '[]'
      );
      CREATE INDEX IF NOT EXISTS idx_content_feedback_generated ON content_feedback_snapshots(generated_at DESC);`);
      db.prepare('INSERT INTO schema_migrations(version,applied_at) VALUES(28,?)').run(new Date().toISOString());
      db.exec('COMMIT');
    }catch(error){db.exec('ROLLBACK');throw error;}}
    // v29：公众号指标允许独立保存内容类型；未匹配记录保持待判定，不再默认归入文章。
    if(applied<29){db.exec('BEGIN IMMEDIATE');try{
      const columns = new Set(db.prepare('PRAGMA table_info(wechat_article_metric_matches)').all().map((column) => column.name));
      if (!columns.has('content_type')) db.exec("ALTER TABLE wechat_article_metric_matches ADD COLUMN content_type TEXT NOT NULL DEFAULT 'unknown' CHECK(content_type IN ('unknown','article','social'))");
      db.exec("UPDATE wechat_article_metric_matches SET content_type=CASE WHEN content_type='unknown' AND article_artifact_id IS NOT NULL AND EXISTS (SELECT 1 FROM article_artifact_index aa WHERE aa.id=wechat_article_metric_matches.article_artifact_id AND aa.artifact_type='图文发布文案') THEN 'social' WHEN content_type='unknown' AND article_artifact_id IS NOT NULL THEN 'article' ELSE content_type END WHERE content_type='unknown'");
      db.prepare('INSERT INTO schema_migrations(version,applied_at) VALUES(29,?)').run(new Date().toISOString());
      db.exec('COMMIT');
    }catch(error){db.exec('ROLLBACK');throw error;}}
    // v30：公众号复盘反馈的 AI 调整草案，确认前只保存在数据库，不改变运行中的配置和技能。
    if(applied<30){db.exec('BEGIN IMMEDIATE');try{
      db.exec(`CREATE TABLE IF NOT EXISTS content_feedback_adjustment_drafts (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        feedback_snapshot_id INTEGER,
        generated_at TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','confirmed','rejected')),
        provider TEXT NOT NULL DEFAULT '',
        model TEXT NOT NULL DEFAULT '',
        summary TEXT NOT NULL DEFAULT '',
        source_json TEXT NOT NULL DEFAULT '{}',
        changes_json TEXT NOT NULL DEFAULT '[]',
        warnings_json TEXT NOT NULL DEFAULT '[]',
        confirmed_at TEXT,
        FOREIGN KEY(feedback_snapshot_id) REFERENCES content_feedback_snapshots(id) ON DELETE SET NULL
      );
      CREATE INDEX IF NOT EXISTS idx_content_feedback_adjustment_status ON content_feedback_adjustment_drafts(status,id DESC);`);
      db.prepare('INSERT INTO schema_migrations(version,applied_at) VALUES(30,?)').run(new Date().toISOString());
      db.exec('COMMIT');
    }catch(error){db.exec('ROLLBACK');throw error;}}
    // v31：正文反馈按实际写作技能保留映射；没有映射时禁止反推技能配置。
    if(applied<31){db.exec('BEGIN IMMEDIATE');try{
      const columns = new Set(db.prepare('PRAGMA table_info(content_feedback_snapshots)').all().map((column) => column.name));
      if (!columns.has('writer_skill_evidence_json')) db.exec("ALTER TABLE content_feedback_snapshots ADD COLUMN writer_skill_evidence_json TEXT NOT NULL DEFAULT '[]'");
      db.prepare('INSERT INTO schema_migrations(version,applied_at) VALUES(31,?)').run(new Date().toISOString());
      db.exec('COMMIT');
    }catch(error){db.exec('ROLLBACK');throw error;}}
    // v32：model_calls 增加原生工具调用留档，避免成功的工具轮次被误显示为无输出
    if(applied<32){db.exec('BEGIN IMMEDIATE');try{const columns=new Set(db.prepare('PRAGMA table_info(model_calls)').all().map((column)=>column.name));if(!columns.has('tool_calls_json'))db.exec('ALTER TABLE model_calls ADD COLUMN tool_calls_json TEXT');db.prepare('INSERT INTO schema_migrations(version,applied_at) VALUES(32,?)').run(new Date().toISOString());db.exec('COMMIT');}catch(error){db.exec('ROLLBACK');throw error;}}
    // v33：保存精简后的常规文章评分：研判价值 J 与竞争扣分 C。
    if(applied<33){db.exec('BEGIN IMMEDIATE');try{
      const columns=new Set(db.prepare('PRAGMA table_info(candidates)').all().map((column)=>column.name));
      if(!columns.has('research_value'))db.exec('ALTER TABLE candidates ADD COLUMN research_value REAL');
      if(!columns.has('competition_penalty'))db.exec('ALTER TABLE candidates ADD COLUMN competition_penalty REAL');
      db.prepare('INSERT INTO schema_migrations(version,applied_at) VALUES(33,?)').run(new Date().toISOString());
      db.exec('COMMIT');
    }catch(error){db.exec('ROLLBACK');throw error;}}
    // v34：编辑会锁定时必须记录作者采用的研判主线，保证研判一路传入成稿。
    if(applied<34){db.exec('BEGIN IMMEDIATE');try{
      const columns=new Set(db.prepare('PRAGMA table_info(editorial_sessions)').all().map((column)=>column.name));
      if(!columns.has('research_basis'))db.exec("ALTER TABLE editorial_sessions ADD COLUMN research_basis TEXT NOT NULL DEFAULT ''");
      db.prepare('INSERT INTO schema_migrations(version,applied_at) VALUES(34,?)').run(new Date().toISOString());
      db.exec('COMMIT');
    }catch(error){db.exec('ROLLBACK');throw error;}}
    // v35：保存作者在编辑室明确采用的事件内/事件间研判拓展点。
    if(applied<35){db.exec('BEGIN IMMEDIATE');try{
      const columns=new Set(db.prepare('PRAGMA table_info(editorial_sessions)').all().map((column)=>column.name));
      if(!columns.has('adopted_research_points_json'))db.exec("ALTER TABLE editorial_sessions ADD COLUMN adopted_research_points_json TEXT NOT NULL DEFAULT '[]'");
      db.prepare('INSERT INTO schema_migrations(version,applied_at) VALUES(35,?)').run(new Date().toISOString());
      db.exec('COMMIT');
    }catch(error){db.exec('ROLLBACK');throw error;}}
    // v36：存量库的 extension_settings 约束增加供应商连接资源类型。
    // v35 之后的数据库不会再次执行 applyWorkbenchSchema，因此这里必须显式重建旧表约束。
    if(applied<36){db.exec('BEGIN IMMEDIATE');try{
      const extensionSettingsSql=String(db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='extension_settings'").get()?.sql||'');
      if(extensionSettingsSql && !/model-connection/i.test(extensionSettingsSql)){
        db.exec(`
          CREATE TABLE extension_settings_next (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            extension_type TEXT NOT NULL CHECK(extension_type IN ('skill','tool','collector','model-provider','model-connection','system')),
            extension_id TEXT NOT NULL, scope TEXT NOT NULL DEFAULT 'workspace', schema_version INTEGER NOT NULL DEFAULT 1,
            value_json TEXT NOT NULL DEFAULT '{}', configured INTEGER NOT NULL DEFAULT 0,
            status TEXT NOT NULL DEFAULT 'needs_configuration', config_hash TEXT NOT NULL DEFAULT '',
            created_at TEXT NOT NULL, updated_at TEXT NOT NULL, UNIQUE(extension_type,extension_id,scope)
          );
          INSERT INTO extension_settings_next SELECT * FROM extension_settings;
          DROP TABLE extension_settings;
          ALTER TABLE extension_settings_next RENAME TO extension_settings;
          CREATE INDEX idx_extension_settings_type ON extension_settings(extension_type,extension_id);
        `);
      }
      db.prepare('INSERT INTO schema_migrations(version,applied_at) VALUES(36,?)').run(new Date().toISOString());
      db.exec('COMMIT');
    }catch(error){db.exec('ROLLBACK');throw error;}}
    // v37：素材简报实体。保存“素材可以从什么角度写”的提炼结果，与素材评估（系统推荐）分开，
    // 不与评估覆盖；一条素材可对应多份简报，作者确认后锁定为主题进入文章/图文生产。
    if(applied<37){db.exec('BEGIN IMMEDIATE');try{
      db.exec(`CREATE TABLE IF NOT EXISTS writing_material_briefs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        material_ids_json TEXT NOT NULL DEFAULT '[]',
        status TEXT NOT NULL DEFAULT 'draft' CHECK(status IN ('draft','confirmed','superseded')),
        fact_summary_json TEXT NOT NULL DEFAULT '[]',
        context TEXT NOT NULL DEFAULT '',
        tension TEXT NOT NULL DEFAULT '',
        why_it_matters TEXT NOT NULL DEFAULT '',
        mainline_candidates_json TEXT NOT NULL DEFAULT '[]',
        selected_mainline_id TEXT NOT NULL DEFAULT '',
        confirmed_topic TEXT NOT NULL DEFAULT '',
        confirmed_thesis TEXT NOT NULL DEFAULT '',
        discussion_question TEXT NOT NULL DEFAULT '',
        audience TEXT NOT NULL DEFAULT '',
        evidence_refs_json TEXT NOT NULL DEFAULT '[]',
        missing_evidence_json TEXT NOT NULL DEFAULT '[]',
        recommended_formats_json TEXT NOT NULL DEFAULT '[]',
        author_experience_confirmed INTEGER NOT NULL DEFAULT 0,
        readiness_flags_json TEXT NOT NULL DEFAULT '[]',
        confirmed_by TEXT NOT NULL DEFAULT '',
        confirmed_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_material_briefs_status ON writing_material_briefs(material_ids_json,status,updated_at DESC);
      CREATE TABLE IF NOT EXISTS writing_material_brief_materials (
        brief_id INTEGER NOT NULL,
        material_id INTEGER NOT NULL,
        PRIMARY KEY(brief_id, material_id),
        FOREIGN KEY(brief_id) REFERENCES writing_material_briefs(id) ON DELETE CASCADE,
        FOREIGN KEY(material_id) REFERENCES writing_materials(id) ON DELETE CASCADE
      );
      CREATE INDEX IF NOT EXISTS idx_material_brief_materials_material ON writing_material_brief_materials(material_id,brief_id);`);
      db.prepare('INSERT INTO schema_migrations(version,applied_at) VALUES(37,?)').run(new Date().toISOString());
      db.exec('COMMIT');
    }catch(error){db.exec('ROLLBACK');throw error;}}
  }
  if (arguments.length < 2 && !db.prepare('SELECT 1 FROM schema_migrations WHERE version=38').get()) {
    db.exec('BEGIN IMMEDIATE');
    try {
      applyAgentHarnessSchema(db);
      db.prepare('INSERT INTO schema_migrations(version,applied_at) VALUES(38,?)').run(new Date().toISOString());
      db.exec('COMMIT');
    } catch (error) { db.exec('ROLLBACK'); throw error; }
  }
  if (arguments.length < 2 && !db.prepare('SELECT 1 FROM schema_migrations WHERE version=39').get()) {
    db.exec('BEGIN IMMEDIATE');
    try {
      db.exec('CREATE TABLE IF NOT EXISTS agent_resume_claims (agent_run_id TEXT PRIMARY KEY, claim_token TEXT NOT NULL, claimed_at TEXT NOT NULL, lease_until TEXT NOT NULL, FOREIGN KEY(agent_run_id) REFERENCES agent_runs(id) ON DELETE CASCADE)');
      db.prepare('INSERT INTO schema_migrations(version,applied_at) VALUES(39,?)').run(new Date().toISOString());
      db.exec('COMMIT');
    } catch (error) { db.exec('ROLLBACK'); throw error; }
  }
  if (arguments.length < 2 && !db.prepare('SELECT 1 FROM schema_migrations WHERE version=40').get()) {
    db.exec('BEGIN IMMEDIATE');
    try {
      db.exec('CREATE TABLE IF NOT EXISTS agent_tool_idempotency (idempotency_key TEXT PRIMARY KEY, capability TEXT NOT NULL, plugin TEXT, version TEXT, result_json TEXT NOT NULL, created_at TEXT NOT NULL, expires_at TEXT); CREATE INDEX IF NOT EXISTS idx_agent_tool_idempotency_capability ON agent_tool_idempotency(capability,created_at)');
      db.prepare('INSERT INTO schema_migrations(version,applied_at) VALUES(40,?)').run(new Date().toISOString());
      db.exec('COMMIT');
    } catch (error) { db.exec('ROLLBACK'); throw error; }
  }
  if (arguments.length < 2 && !db.prepare('SELECT 1 FROM schema_migrations WHERE version=41').get()) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const columns=new Set(db.prepare('PRAGMA table_info(model_calls)').all().map((column)=>column.name));
      if(!columns.has('agent_run_id'))db.exec('ALTER TABLE model_calls ADD COLUMN agent_run_id TEXT');
      if(!columns.has('agent_step'))db.exec('ALTER TABLE model_calls ADD COLUMN agent_step INTEGER');
      if(!columns.has('workflow_run_id'))db.exec('ALTER TABLE model_calls ADD COLUMN workflow_run_id TEXT');
      if(!columns.has('root_run_id'))db.exec('ALTER TABLE model_calls ADD COLUMN root_run_id TEXT');
      if(!columns.has('stage_id'))db.exec('ALTER TABLE model_calls ADD COLUMN stage_id TEXT');
      db.exec('CREATE INDEX IF NOT EXISTS idx_model_calls_agent_run ON model_calls(agent_run_id,agent_step,id)');
      db.prepare('INSERT INTO schema_migrations(version,applied_at) VALUES(41,?)').run(new Date().toISOString());
      db.exec('COMMIT');
    } catch (error) { db.exec('ROLLBACK'); throw error; }
  }
  if (arguments.length < 2 && !db.prepare('SELECT 1 FROM schema_migrations WHERE version=42').get()) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const addColumns = (table, definitions) => {
        const columns=new Set(db.prepare(`PRAGMA table_info(${table})`).all().map((column)=>column.name));
        for (const [name, definition] of definitions) if (!columns.has(name)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${definition}`);
      };
      addColumns('agent_runs', [['root_run_id','TEXT'],['workflow_run_id','TEXT'],['stage_id','TEXT'],['parent_run_id','TEXT']]);
      addColumns('agent_tool_calls', [['root_run_id','TEXT'],['workflow_run_id','TEXT'],['stage_id','TEXT']]);
      addColumns('tool_executions', [['agent_run_id','TEXT'],['agent_tool_call_id','TEXT'],['workflow_run_id','TEXT'],['root_run_id','TEXT'],['stage_id','TEXT']]);
      db.exec('CREATE INDEX IF NOT EXISTS idx_agent_runs_root ON agent_runs(root_run_id,started_at); CREATE INDEX IF NOT EXISTS idx_agent_runs_workflow ON agent_runs(workflow_run_id,started_at); CREATE INDEX IF NOT EXISTS idx_agent_tool_calls_root ON agent_tool_calls(root_run_id,started_at); CREATE INDEX IF NOT EXISTS idx_tool_executions_agent_run ON tool_executions(agent_run_id,id);');
      db.prepare('INSERT INTO schema_migrations(version,applied_at) VALUES(42,?)').run(new Date().toISOString());
      db.exec('COMMIT');
    } catch (error) { db.exec('ROLLBACK'); throw error; }
  }
  if (arguments.length < 2 && !db.prepare('SELECT 1 FROM schema_migrations WHERE version=43').get()) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const columns=new Set(db.prepare('PRAGMA table_info(tool_executions)').all().map((column)=>column.name));
      if(!columns.has('side_effect'))db.exec("ALTER TABLE tool_executions ADD COLUMN side_effect TEXT NOT NULL DEFAULT 'none'");
      if(!columns.has('replay_policy'))db.exec("ALTER TABLE tool_executions ADD COLUMN replay_policy TEXT NOT NULL DEFAULT 'never'");
      db.prepare('INSERT INTO schema_migrations(version,applied_at) VALUES(43,?)').run(new Date().toISOString());
      db.exec('COMMIT');
    } catch (error) { db.exec('ROLLBACK'); throw error; }
  }
  if (arguments.length < 2 && !db.prepare('SELECT 1 FROM schema_migrations WHERE version=44').get()) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const addColumns = (table, definitions) => {
        const columns = new Set(db.prepare(`PRAGMA table_info(${table})`).all().map((column) => column.name));
        for (const [name, definition] of definitions) if (!columns.has(name)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${definition}`);
      };
      addColumns('source_runs', [['root_run_id', 'TEXT'], ['workflow_run_id', 'TEXT'], ['stage_id', 'TEXT']]);
      addColumns('subscription_runs', [['root_run_id', 'TEXT'], ['workflow_run_id', 'TEXT'], ['stage_id', 'TEXT']]);
      db.exec('CREATE INDEX IF NOT EXISTS idx_source_runs_root ON source_runs(root_run_id,started_at); CREATE INDEX IF NOT EXISTS idx_subscription_runs_root ON subscription_runs(root_run_id,started_at);');
      db.prepare('INSERT INTO schema_migrations(version,applied_at) VALUES(44,?)').run(new Date().toISOString());
      db.exec('COMMIT');
    } catch (error) { db.exec('ROLLBACK'); throw error; }
  }
  if (arguments.length < 2 && !db.prepare('SELECT 1 FROM schema_migrations WHERE version=45').get()) {
    db.exec('BEGIN IMMEDIATE');
    try {
      db.exec(`CREATE TABLE IF NOT EXISTS github_project_feedback_snapshots (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        generated_at TEXT NOT NULL,
        metric_window_start TEXT NOT NULL DEFAULT '',
        metric_window_end TEXT NOT NULL DEFAULT '',
        source_metric_ids_json TEXT NOT NULL DEFAULT '[]',
        source_batch_ids_json TEXT NOT NULL DEFAULT '[]',
        matched_project_count INTEGER NOT NULL DEFAULT 0,
        sample_count INTEGER NOT NULL DEFAULT 0,
        confidence TEXT NOT NULL DEFAULT 'low' CHECK(confidence IN ('low','medium','high')),
        baseline_json TEXT NOT NULL DEFAULT '{}',
        scenario_signals_json TEXT NOT NULL DEFAULT '[]',
        project_type_signals_json TEXT NOT NULL DEFAULT '[]',
        repository_signals_json TEXT NOT NULL DEFAULT '[]',
        adjustments_json TEXT NOT NULL DEFAULT '{}',
        recommendations_json TEXT NOT NULL DEFAULT '[]',
        unresolved_questions_json TEXT NOT NULL DEFAULT '[]',
        samples_json TEXT NOT NULL DEFAULT '[]',
        can_apply INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','applied','rejected')),
        applied_at TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_github_project_feedback_generated ON github_project_feedback_snapshots(generated_at DESC);
      CREATE INDEX IF NOT EXISTS idx_github_project_feedback_status ON github_project_feedback_snapshots(status,id DESC);`);
      db.prepare('INSERT INTO schema_migrations(version,applied_at) VALUES(45,?)').run(new Date().toISOString());
      db.exec('COMMIT');
    } catch (error) { db.exec('ROLLBACK'); throw error; }
  }
  if (arguments.length < 2 && !db.prepare('SELECT 1 FROM schema_migrations WHERE version=46').get()) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const candidateColumns = new Set(db.prepare('PRAGMA table_info(candidates)').all().map((column) => column.name));
      for (const [name, definition] of [
        ['material_type', "TEXT NOT NULL DEFAULT ''"],
        ['content_route', "TEXT NOT NULL DEFAULT 'article'"],
        ['content_class', "TEXT NOT NULL DEFAULT 'news_event'"],
        ['classification_status', "TEXT NOT NULL DEFAULT 'needs_review'"],
        ['classification_confidence', 'REAL'],
        ['classification_reason', "TEXT NOT NULL DEFAULT ''"],
        ['classification_evidence_json', "TEXT NOT NULL DEFAULT '[]'"],
        ['classification_features_json', "TEXT NOT NULL DEFAULT '{}'"],
        ['article_eligible', 'INTEGER NOT NULL DEFAULT 1'],
        ['article_eligibility_reason', "TEXT NOT NULL DEFAULT ''"],
        ['editorial_category', "TEXT NOT NULL DEFAULT ''"],
        ['article_route_approved', 'INTEGER NOT NULL DEFAULT 0'],
        ['article_route_evidence_json', "TEXT NOT NULL DEFAULT '[]'"],
      ]) {
        if (!candidateColumns.has(name)) db.exec(`ALTER TABLE candidates ADD COLUMN ${name} ${definition}`);
      }
      db.exec(`UPDATE candidates SET material_type='repository'
        WHERE content_class='github_project' OR hotspot_id IN (
          SELECT id FROM hotspots WHERE lower(COALESCE(source_group,''))='github' OR lower(COALESCE(url,'')) LIKE 'https://github.com/%'
        )`);
      db.exec(`UPDATE candidates SET material_type='event' WHERE content_class IN ('open_source_technology','open_source_trend') AND material_type=''`);
      db.exec(`UPDATE candidate_tracks SET output_mode=REPLACE(REPLACE(output_mode,'technology-cards','event-cards'),'trend-cards','event-cards')
        WHERE output_mode LIKE '%technology-cards%' OR output_mode LIKE '%trend-cards%'`);
      db.exec(`UPDATE candidates SET editorial_category=CASE
        WHEN material_type='repository' THEN '开源项目与开发者生态'
        WHEN editorial_category<>'' THEN editorial_category
        WHEN content_class='open_source_technology' THEN '产品与技术动态'
        WHEN content_class='open_source_trend' THEN '行业趋势与市场变化'
        WHEN hotspot_id IN (SELECT id FROM hotspots WHERE category LIKE '%AI/技术动态%' OR category='产品与技术动态') THEN '产品与技术动态'
        WHEN hotspot_id IN (SELECT id FROM hotspots WHERE category LIKE '%大厂战略%' OR category='大厂与商业战略') THEN '大厂与商业战略'
        WHEN hotspot_id IN (SELECT id FROM hotspots WHERE category LIKE '%职场生态%' OR category='职场与组织变化') THEN '职场与组织变化'
        WHEN hotspot_id IN (SELECT id FROM hotspots WHERE category LIKE '%行业趋势%' OR category='行业趋势与市场变化') THEN '行业趋势与市场变化'
        WHEN hotspot_id IN (SELECT id FROM hotspots WHERE category='政策与公共议题') THEN '政策与公共议题'
        ELSE '' END`);
      db.exec(`UPDATE candidates SET article_eligible=0,content_route='social_only',article_eligibility_reason='GitHub 项目默认只进入项目内容流'
        WHERE material_type='repository' AND article_route_approved=0`);
      db.exec(`DELETE FROM candidate_tracks WHERE track='article' AND candidate_row_id IN
        (SELECT id FROM candidates WHERE material_type='repository' AND article_route_approved=0)`);
      for (const [table, names] of [
        ['event_records', ['content_class','classification_confidence','classification_reason','classification_evidence_json','classification_features_json','classification_missing_evidence_json','article_eligible','social_eligible','default_route','classification_status']],
      ]) {
        const columns = new Set(db.prepare(`PRAGMA table_info(${table})`).all().map((column) => column.name));
        for (const name of names) if (columns.has(name)) db.exec(`ALTER TABLE ${table} DROP COLUMN ${name}`);
      }
      db.prepare('INSERT INTO schema_migrations(version,applied_at) VALUES(46,?)').run(new Date().toISOString());
      db.exec('COMMIT');
    } catch (error) { db.exec('ROLLBACK'); throw error; }
  }
  // Repair databases that already recorded v46, whose migration dropped
  // candidate classification fields still used by the current repository.
  if (arguments.length < 2) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const candidateColumns = new Set(db.prepare('PRAGMA table_info(candidates)').all().map((column) => column.name));
      for (const [name, definition] of [
        ['content_class', "TEXT NOT NULL DEFAULT 'news_event'"],
        ['classification_status', "TEXT NOT NULL DEFAULT 'needs_review'"],
        ['classification_confidence', 'REAL'],
        ['classification_reason', "TEXT NOT NULL DEFAULT ''"],
        ['classification_evidence_json', "TEXT NOT NULL DEFAULT '[]'"],
        ['classification_features_json', "TEXT NOT NULL DEFAULT '{}'"],
        ['article_eligible', 'INTEGER NOT NULL DEFAULT 1'],
        ['article_eligibility_reason', "TEXT NOT NULL DEFAULT ''"],
      ]) {
        if (!candidateColumns.has(name)) db.exec(`ALTER TABLE candidates ADD COLUMN ${name} ${definition}`);
      }
      db.exec('COMMIT');
    } catch (error) { db.exec('ROLLBACK'); throw error; }
  }
  // Editorial material brief is additive and kept outside the public schema
  // counter so existing v45 databases receive the field without changing the
  // migration contract consumed by older clients.
  if (arguments.length < 2) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const columns = new Set(db.prepare('PRAGMA table_info(editorial_sessions)').all().map((column) => column.name));
      if (!columns.has('material_brief_json')) db.exec("ALTER TABLE editorial_sessions ADD COLUMN material_brief_json TEXT NOT NULL DEFAULT '{}'");
      const candidateColumns = new Set(db.prepare('PRAGMA table_info(candidates)').all().map((column) => column.name));
      if (!candidateColumns.has('editorial_mode')) {
        db.exec("ALTER TABLE candidates ADD COLUMN editorial_mode TEXT NOT NULL DEFAULT 'research'");
        db.exec("UPDATE candidates SET editorial_mode='manual' WHERE pool_role IN ('人工补选','人工晋级文章','综合选题')");
      }
      db.exec('COMMIT');
    } catch (error) { db.exec('ROLLBACK'); throw error; }
  }
  // Artifact trace columns are additive and kept outside the public schema
  // counter so existing v43 databases can receive them without changing the
  // migration contract consumed by older clients.
  if (arguments.length < 2) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const columns = new Set(db.prepare('PRAGMA table_info(artifacts)').all().map((column) => column.name));
      for (const [name, definition] of [['agent_run_id','TEXT'],['root_run_id','TEXT'],['workflow_run_id','TEXT'],['stage_id','TEXT']]) {
        if (!columns.has(name)) db.exec(`ALTER TABLE artifacts ADD COLUMN ${name} ${definition}`);
      }
      db.exec('CREATE INDEX IF NOT EXISTS idx_artifacts_root_run ON artifacts(root_run_id,modified_at); CREATE INDEX IF NOT EXISTS idx_artifacts_agent_run ON artifacts(agent_run_id,modified_at);');
      db.exec('COMMIT');
    } catch (error) { db.exec('ROLLBACK'); throw error; }
  }
  // 文稿审核状态与正文绑定：手动保存后必须重新审核，避免沿用旧门禁结果。
  if (arguments.length < 2) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const columns = new Set(db.prepare('PRAGMA table_info(documents)').all().map((column) => column.name));
      if (!columns.has('review_state')) db.exec("ALTER TABLE documents ADD COLUMN review_state TEXT NOT NULL DEFAULT 'unverified'");
      if (!columns.has('reviewed_content_hash')) db.exec("ALTER TABLE documents ADD COLUMN reviewed_content_hash TEXT NOT NULL DEFAULT ''");
      if (!columns.has('reviewed_at')) db.exec('ALTER TABLE documents ADD COLUMN reviewed_at TEXT');
      db.exec("UPDATE documents SET review_state=CASE WHEN status='needs_review' THEN 'needs_review' WHEN status='finalized' THEN 'passed' ELSE 'unverified' END WHERE review_state='unverified' AND status IN ('needs_review','finalized')");
      db.exec('COMMIT');
    } catch (error) { db.exec('ROLLBACK'); throw error; }
  }
  // Repair invariant for databases that were stamped at a newer schema version
  // before batch naming introduced its sequence table. The table is additive and
  // safe to create on every startup; without it, creating a batch fails with
  // SQLITE_ERROR even though listing existing batches still works.
  if (arguments.length < 2) {
    const batchColumns = new Set(db.prepare('PRAGMA table_info(batches)').all().map((column) => column.name));
    if (!batchColumns.has('daily_sequence')) db.exec("ALTER TABLE batches ADD COLUMN daily_sequence INTEGER NOT NULL DEFAULT 0");
    db.exec('CREATE TABLE IF NOT EXISTS batch_daily_sequences (batch_date TEXT PRIMARY KEY, next_sequence INTEGER NOT NULL DEFAULT 1)');
  }
  if (arguments.length < 2 && !db.prepare('SELECT 1 FROM schema_migrations WHERE version=47').get()) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const columns = new Set(db.prepare('PRAGMA table_info(card_editorial_sessions)').all().map((column) => column.name));
      if (!columns.has('storyboard_structure_snapshot_json')) db.exec("ALTER TABLE card_editorial_sessions ADD COLUMN storyboard_structure_snapshot_json TEXT NOT NULL DEFAULT '{}'");
      db.prepare('INSERT INTO schema_migrations(version,applied_at) VALUES(47,?)').run(new Date().toISOString());
      db.exec('COMMIT');
    } catch (error) { db.exec('ROLLBACK'); throw error; }
  }
  if (arguments.length < 2 && !db.prepare('SELECT 1 FROM schema_migrations WHERE version=48').get()) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const columns = new Set(db.prepare('PRAGMA table_info(card_editorial_sessions)').all().map((column) => column.name));
      if (!columns.has('visual_paradigm_json')) db.exec("ALTER TABLE card_editorial_sessions ADD COLUMN visual_paradigm_json TEXT NOT NULL DEFAULT '{}'");
      db.prepare('INSERT INTO schema_migrations(version,applied_at) VALUES(48,?)').run(new Date().toISOString());
      db.exec('COMMIT');
    } catch (error) { db.exec('ROLLBACK'); throw error; }
  }
  if (arguments.length < 2 && !db.prepare('SELECT 1 FROM schema_migrations WHERE version=49').get()) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const columns = new Set(db.prepare('PRAGMA table_info(content_feedback_snapshots)').all().map((column) => column.name));
      if (!columns.has('account_scope_json')) db.exec("ALTER TABLE content_feedback_snapshots ADD COLUMN account_scope_json TEXT NOT NULL DEFAULT '{}'");
      if (!columns.has('account_baseline_json')) db.exec("ALTER TABLE content_feedback_snapshots ADD COLUMN account_baseline_json TEXT NOT NULL DEFAULT '{}'");
      if (!columns.has('experiment_suggestions_json')) db.exec("ALTER TABLE content_feedback_snapshots ADD COLUMN experiment_suggestions_json TEXT NOT NULL DEFAULT '{}'");
      db.prepare('INSERT INTO schema_migrations(version,applied_at) VALUES(49,?)').run(new Date().toISOString());
      db.exec('COMMIT');
    } catch (error) { db.exec('ROLLBACK'); throw error; }
  }
  if (arguments.length < 2 && !db.prepare('SELECT 1 FROM schema_migrations WHERE version=50').get()) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const documentColumns = new Set(db.prepare('PRAGMA table_info(documents)').all().map((column) => column.name));
      if (!documentColumns.has('review_acknowledgement_json')) db.exec("ALTER TABLE documents ADD COLUMN review_acknowledgement_json TEXT NOT NULL DEFAULT '{}'");
      const aiRunColumns = new Set(db.prepare('PRAGMA table_info(ai_runs)').all().map((column) => column.name));
      if (!aiRunColumns.has('failure_json')) db.exec("ALTER TABLE ai_runs ADD COLUMN failure_json TEXT NOT NULL DEFAULT '{}'");
      db.prepare('INSERT INTO schema_migrations(version,applied_at) VALUES(50,?)').run(new Date().toISOString());
      db.exec('COMMIT');
    } catch (error) { db.exec('ROLLBACK'); throw error; }
  }
  if (arguments.length < 2 && !db.prepare('SELECT 1 FROM schema_migrations WHERE version=51').get()) {
    db.exec('BEGIN IMMEDIATE');
    try {
      // Radar discovery is additive to the batch production schema. Keep its
      // durable state in SQLite so workspace backups and restores carry it too.
      db.exec(`
        CREATE TABLE IF NOT EXISTS radar_items(
          id INTEGER PRIMARY KEY, url TEXT UNIQUE NOT NULL, title TEXT NOT NULL, summary TEXT,
          published INTEGER, first_seen INTEGER NOT NULL, last_seen INTEGER NOT NULL,
          picked INTEGER NOT NULL DEFAULT 0, role_override TEXT NOT NULL DEFAULT '');
        CREATE TABLE IF NOT EXISTS radar_origins(
          item_id INTEGER REFERENCES radar_items(id) ON DELETE CASCADE, source TEXT, label TEXT,
          PRIMARY KEY(item_id,source));
        CREATE TABLE IF NOT EXISTS radar_judgment(
          id INTEGER PRIMARY KEY CHECK(id=1), digest TEXT, judged INTEGER, size INTEGER, groups_json TEXT);
        CREATE TABLE IF NOT EXISTS radar_hn(
          item_id INTEGER PRIMARY KEY REFERENCES radar_items(id) ON DELETE CASCADE,
          story TEXT NOT NULL, points INTEGER NOT NULL, comments INTEGER NOT NULL, observed INTEGER NOT NULL);
        CREATE TABLE IF NOT EXISTS radar_schedule(
          source TEXT PRIMARY KEY, minutes INTEGER DEFAULT 0, due INTEGER DEFAULT 0,
          checked INTEGER, added INTEGER DEFAULT 0, error TEXT DEFAULT '');
        CREATE INDEX IF NOT EXISTS radar_time ON radar_items(coalesce(published,first_seen) DESC,id DESC);
        CREATE TABLE IF NOT EXISTS radar_runs(
          id INTEGER PRIMARY KEY AUTOINCREMENT, source TEXT NOT NULL, started INTEGER NOT NULL,
          finished INTEGER NOT NULL, duration_ms INTEGER NOT NULL DEFAULT 0, status TEXT NOT NULL,
          added INTEGER NOT NULL DEFAULT 0, fetched INTEGER NOT NULL DEFAULT 0, error TEXT NOT NULL DEFAULT '');
        CREATE INDEX IF NOT EXISTS radar_runs_source_time ON radar_runs(source,finished DESC);
        CREATE TABLE IF NOT EXISTS radar_heat(
          event_id TEXT NOT NULL, observed INTEGER NOT NULL, score INTEGER NOT NULL,
          points INTEGER NOT NULL DEFAULT 0, comments INTEGER NOT NULL DEFAULT 0,
          items INTEGER NOT NULL DEFAULT 0, platforms INTEGER NOT NULL DEFAULT 0,
          PRIMARY KEY(event_id,observed));
        CREATE INDEX IF NOT EXISTS radar_heat_time ON radar_heat(observed DESC);
        CREATE TABLE IF NOT EXISTS radar_value(
          event_id TEXT PRIMARY KEY, fingerprint TEXT NOT NULL, score INTEGER NOT NULL,
          dimensions_json TEXT NOT NULL DEFAULT '{}', category TEXT NOT NULL DEFAULT '未分类',
          format TEXT NOT NULL DEFAULT '文章或图文', reason TEXT NOT NULL DEFAULT '', evaluated_at INTEGER NOT NULL,
          event_digest TEXT NOT NULL DEFAULT '');
        CREATE TABLE IF NOT EXISTS radar_topics(
          id INTEGER PRIMARY KEY AUTOINCREMENT, event_id TEXT NOT NULL, title TEXT NOT NULL,
          thesis TEXT NOT NULL DEFAULT '', angle TEXT NOT NULL DEFAULT '', reader_benefit TEXT NOT NULL DEFAULT '',
          format TEXT NOT NULL DEFAULT '文章或图文', score INTEGER NOT NULL DEFAULT 0, reason TEXT NOT NULL DEFAULT '',
          item_ids_json TEXT NOT NULL DEFAULT '[]', selected INTEGER NOT NULL DEFAULT 0,
          created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, UNIQUE(event_id,title));
        CREATE INDEX IF NOT EXISTS radar_topics_event ON radar_topics(event_id);
        CREATE TABLE IF NOT EXISTS radar_follows(
          event_id TEXT PRIMARY KEY, followed_at INTEGER NOT NULL,
          seen_ids TEXT NOT NULL DEFAULT '[]', checked INTEGER);
        CREATE TABLE IF NOT EXISTS radar_event_links(
          event_id TEXT NOT NULL, batch_id TEXT NOT NULL REFERENCES batches(id) ON DELETE CASCADE,
          created_at INTEGER NOT NULL, PRIMARY KEY(event_id,batch_id));
        CREATE INDEX IF NOT EXISTS radar_links_batch ON radar_event_links(batch_id);
        CREATE TABLE IF NOT EXISTS radar_feedback(
          event_id TEXT PRIMARY KEY, verdict TEXT NOT NULL CHECK(verdict IN ('useful','not_interested')),
          reason TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
        CREATE TABLE IF NOT EXISTS radar_ai_calls(
          id INTEGER PRIMARY KEY AUTOINCREMENT, purpose TEXT NOT NULL, created_at INTEGER NOT NULL, status TEXT NOT NULL);
        CREATE INDEX IF NOT EXISTS radar_ai_calls_time ON radar_ai_calls(created_at);
      `);
      const ensureRadarColumns = (table, definitions) => {
        const existing = new Set(db.prepare(`PRAGMA table_info(${table})`).all().map((column) => column.name));
        for (const [name, definition] of Object.entries(definitions)) {
          if (!existing.has(name)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${definition}`);
        }
      };
      ensureRadarColumns('radar_items', { role_override: "TEXT NOT NULL DEFAULT ''" });
      ensureRadarColumns('radar_schedule', {
        label: 'TEXT', type: 'TEXT', mode: "TEXT NOT NULL DEFAULT 'manual'", role: "TEXT NOT NULL DEFAULT 'mixed'",
        adaptive: 'INTEGER NOT NULL DEFAULT 0', scanned: 'INTEGER NOT NULL DEFAULT 0',
        duration_ms: 'INTEGER NOT NULL DEFAULT 0', adapted_at: 'INTEGER', created_at: 'INTEGER',
      });
      // Existing explicit intervals were fixed cadences. Keep them fixed; new
      // auto-mode sources opt into adaptive cadence with adaptive=1.
      db.exec("UPDATE radar_schedule SET mode='auto' WHERE minutes>0 AND mode='manual' AND adaptive=0");
      // Role is new in v51. Give pre-existing rows the same defaults the UI
      // uses instead of leaving them on the neutral column default.
      db.exec(`UPDATE radar_schedule SET role='heat'
        WHERE role='mixed' AND (source IN ('radar:hn','radar:hn-front') OR source LIKE 'reddit:%' OR source LIKE 'x:%');
        UPDATE radar_schedule SET role='fact' WHERE role='mixed' AND source LIKE 'direct:%';
        UPDATE radar_schedule SET role='heat' WHERE role='fact' AND source LIKE 'direct:%hnrss.org%';
        UPDATE radar_schedule SET role='opinion' WHERE role='mixed' AND source LIKE 'wechat:%';`);
      db.prepare('INSERT INTO schema_migrations(version,applied_at) VALUES(51,?)').run(new Date().toISOString());
      db.exec('COMMIT');
    } catch (error) { db.exec('ROLLBACK'); throw error; }
  }
  if (arguments.length < 2 && !db.prepare('SELECT 1 FROM schema_migrations WHERE version=52').get()) {
    db.exec('BEGIN IMMEDIATE');
    try {
      // Durable producer/consumer queue for automatic radar grouping and value
      // evaluation. At most one waiting job of each kind is coalesced; a job
      // already running may be followed by one fresh queued job for new input.
      db.exec(`
        CREATE TABLE IF NOT EXISTS radar_inference_jobs(
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          kind TEXT NOT NULL CHECK(kind IN ('analyze','evaluate')),
          reason TEXT NOT NULL DEFAULT '',
          status TEXT NOT NULL DEFAULT 'queued' CHECK(status IN ('queued','running','completed','failed')),
          attempts INTEGER NOT NULL DEFAULT 0,
          max_attempts INTEGER NOT NULL DEFAULT 3,
          available_at INTEGER NOT NULL DEFAULT 0,
          created_at INTEGER NOT NULL,
          started_at INTEGER,
          finished_at INTEGER,
          error TEXT NOT NULL DEFAULT '',
          result_json TEXT NOT NULL DEFAULT '{}'
        );
        CREATE INDEX IF NOT EXISTS radar_inference_jobs_claim ON radar_inference_jobs(status,available_at,id);
        CREATE UNIQUE INDEX IF NOT EXISTS radar_inference_jobs_one_queued ON radar_inference_jobs(kind) WHERE status='queued';
      `);
      db.prepare('INSERT INTO schema_migrations(version,applied_at) VALUES(52,?)').run(new Date().toISOString());
      db.exec('COMMIT');
    } catch (error) { db.exec('ROLLBACK'); throw error; }
  }
  if (arguments.length < 2 && !db.prepare('SELECT 1 FROM schema_migrations WHERE version=53').get()) {
    db.exec('BEGIN IMMEDIATE');
    try {
      // Curated creation batches import user-selected radar topics. They reuse
      // the regular tagging/event-card/discussion-research pipeline while
      // bypassing source collection and Top-K selection.
      const columns = new Set(db.prepare('PRAGMA table_info(batches)').all().map((column) => column.name));
      if (!columns.has('curation_mode')) db.exec("ALTER TABLE batches ADD COLUMN curation_mode TEXT NOT NULL DEFAULT ''");
      db.prepare('INSERT INTO schema_migrations(version,applied_at) VALUES(53,?)').run(new Date().toISOString());
      db.exec('COMMIT');
    } catch (error) { db.exec('ROLLBACK'); throw error; }
  }
  if (arguments.length < 2 && !db.prepare('SELECT 1 FROM schema_migrations WHERE version=54').get()) {
    db.exec('BEGIN IMMEDIATE');
    try {
      // Phase-one radar catalog: bounded recent-event tags and incrementally
      // refreshed event cards. Rows are keyed by the current radar event id;
      // fingerprints make repeated analyze passes cache-only.
      db.exec(`
        CREATE TABLE IF NOT EXISTS radar_event_tags(
          event_id TEXT PRIMARY KEY,
          fingerprint TEXT NOT NULL,
          tags_json TEXT NOT NULL DEFAULT '{}',
          status TEXT NOT NULL DEFAULT 'ready',
          error TEXT NOT NULL DEFAULT '',
          generated_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS radar_event_cards(
          event_id TEXT PRIMARY KEY,
          fingerprint TEXT NOT NULL,
          card_json TEXT NOT NULL DEFAULT '{}',
          status TEXT NOT NULL DEFAULT 'ready',
          error TEXT NOT NULL DEFAULT '',
          generated_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        );
      `);
      db.prepare('INSERT INTO schema_migrations(version,applied_at) VALUES(54,?)').run(new Date().toISOString());
      db.exec('COMMIT');
    } catch (error) { db.exec('ROLLBACK'); throw error; }
  }
  if (arguments.length < 2 && !db.prepare('SELECT 1 FROM schema_migrations WHERE version=55').get()) {
    db.exec('BEGIN IMMEDIATE');
    try {
      // Phase-two radar event lineage and versioned event cards. Snapshot IDs
      // are ephemeral; canonical identities survive renames/merges, and every
      // card revision stores evidence membership and change kind.
      db.exec(`
        CREATE TABLE IF NOT EXISTS radar_event_lineage_snapshots(
          event_id TEXT PRIMARY KEY, canonical_id TEXT NOT NULL, item_ids_json TEXT NOT NULL DEFAULT '[]',
          title TEXT NOT NULL DEFAULT '', updated_at INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS radar_event_identities(
          canonical_id TEXT PRIMARY KEY, current_event_id TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'active',
          title TEXT NOT NULL DEFAULT '', first_seen INTEGER NOT NULL, last_seen INTEGER NOT NULL, updated_at INTEGER NOT NULL,
          merged_from_json TEXT NOT NULL DEFAULT '[]', split_from_json TEXT NOT NULL DEFAULT '[]'
        );
        CREATE INDEX IF NOT EXISTS radar_event_identities_status ON radar_event_identities(status);
        CREATE TABLE IF NOT EXISTS radar_event_evolution(
          id INTEGER PRIMARY KEY AUTOINCREMENT, canonical_id TEXT NOT NULL, event_id TEXT NOT NULL DEFAULT '',
          action TEXT NOT NULL, detail_json TEXT NOT NULL DEFAULT '{}', created_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS radar_event_evolution_canonical ON radar_event_evolution(canonical_id,id);
        CREATE TABLE IF NOT EXISTS radar_event_card_versions(
          id INTEGER PRIMARY KEY AUTOINCREMENT, canonical_id TEXT NOT NULL, revision INTEGER NOT NULL,
          card_json TEXT NOT NULL, item_ids_json TEXT NOT NULL DEFAULT '[]',
          change_kind TEXT NOT NULL DEFAULT 'created', added_item_ids_json TEXT NOT NULL DEFAULT '[]',
          removed_item_ids_json TEXT NOT NULL DEFAULT '[]', created_at INTEGER NOT NULL,
          UNIQUE(canonical_id,revision)
        );
        CREATE INDEX IF NOT EXISTS radar_event_card_versions_latest ON radar_event_card_versions(canonical_id,revision DESC);
      `);
      db.prepare('INSERT INTO schema_migrations(version,applied_at) VALUES(55,?)').run(new Date().toISOString());
      db.exec('COMMIT');
    } catch (error) { db.exec('ROLLBACK'); throw error; }
  }
  if (arguments.length < 2 && !db.prepare('SELECT 1 FROM schema_migrations WHERE version=56').get()) {
    db.exec('BEGIN IMMEDIATE');
    try {
      // Radar full-text enrichment cache and configurable daily fetch budget.
      // Tables were previously created lazily by radar-detail; migration makes
      // them part of the versioned schema without dropping existing rows.
      db.exec(`
        CREATE TABLE IF NOT EXISTS radar_details(
          item_id INTEGER PRIMARY KEY REFERENCES radar_items(id) ON DELETE CASCADE,
          content TEXT NOT NULL, method TEXT NOT NULL, checked INTEGER NOT NULL, error TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS radar_detail_budget(
          day TEXT PRIMARY KEY, attempts INTEGER NOT NULL
        );
      `);
      db.prepare('INSERT INTO schema_migrations(version,applied_at) VALUES(56,?)').run(new Date().toISOString());
      db.exec('COMMIT');
    } catch (error) { db.exec('ROLLBACK'); throw error; }
  }
  if (arguments.length < 2 && !db.prepare('SELECT 1 FROM schema_migrations WHERE version=57').get()) {
    db.exec('BEGIN IMMEDIATE');
    try {
      db.exec(`CREATE TABLE IF NOT EXISTS radar_creative_notes(
        event_id TEXT PRIMARY KEY, item_ids_json TEXT NOT NULL, content TEXT NOT NULL, updated_at INTEGER NOT NULL
      )`);
      db.prepare('INSERT INTO schema_migrations(version,applied_at) VALUES(57,?)').run(new Date().toISOString());
      db.exec('COMMIT');
    } catch (error) { db.exec('ROLLBACK'); throw error; }
  }
  if (arguments.length < 2 && !db.prepare('SELECT 1 FROM schema_migrations WHERE version=58').get()) {
    db.exec('BEGIN IMMEDIATE');
    try {
      // 创作记录把用户填写的整体意图与系统生成的导入说明分开保存。
      const columns = new Set(db.prepare('PRAGMA table_info(batches)').all().map((column) => column.name));
      if (!columns.has('user_creative_intent')) db.exec("ALTER TABLE batches ADD COLUMN user_creative_intent TEXT NOT NULL DEFAULT ''");
      if (!columns.has('selection_context')) db.exec("ALTER TABLE batches ADD COLUMN selection_context TEXT NOT NULL DEFAULT ''");
      db.prepare('INSERT INTO schema_migrations(version,applied_at) VALUES(58,?)').run(new Date().toISOString());
      db.exec('COMMIT');
    } catch (error) { db.exec('ROLLBACK'); throw error; }
  }
  if (arguments.length < 2 && !db.prepare('SELECT 1 FROM schema_migrations WHERE version=59').get()) {
    db.exec('BEGIN IMMEDIATE');
    try {
      db.exec(`CREATE TABLE IF NOT EXISTS radar_item_identities(
        identity TEXT PRIMARY KEY, item_id INTEGER NOT NULL REFERENCES radar_items(id) ON DELETE CASCADE
      );
      CREATE INDEX IF NOT EXISTS radar_item_identities_item ON radar_item_identities(item_id);`);
      db.prepare('INSERT INTO schema_migrations(version,applied_at) VALUES(59,?)').run(new Date().toISOString());
      db.exec('COMMIT');
    } catch (error) { db.exec('ROLLBACK'); throw error; }
  }
  if (arguments.length < 2 && !db.prepare('SELECT 1 FROM schema_migrations WHERE version=60').get()) {
    db.exec('BEGIN IMMEDIATE');
    try {
      db.exec(`CREATE TABLE candidate_tracks_new (
        id INTEGER PRIMARY KEY AUTOINCREMENT, candidate_row_id INTEGER NOT NULL,
        track TEXT NOT NULL CHECK(track IN ('article','social_cards','micro_post')),
        status TEXT NOT NULL DEFAULT 'pooled', score REAL, pool_role TEXT NOT NULL DEFAULT '',
        output_mode TEXT NOT NULL DEFAULT '', selected_at TEXT NOT NULL, locked_at TEXT,
        updated_at TEXT NOT NULL, UNIQUE(candidate_row_id,track),
        FOREIGN KEY(candidate_row_id) REFERENCES candidates(id) ON DELETE CASCADE
      );
      INSERT INTO candidate_tracks_new SELECT * FROM candidate_tracks;
      DROP TABLE candidate_tracks;
      ALTER TABLE candidate_tracks_new RENAME TO candidate_tracks;
      CREATE INDEX IF NOT EXISTS idx_candidate_tracks_track ON candidate_tracks(track,candidate_row_id);
      CREATE TABLE IF NOT EXISTS micro_posts (
        candidate_row_id INTEGER PRIMARY KEY REFERENCES candidates(id) ON DELETE CASCADE,
        title TEXT NOT NULL DEFAULT '', body TEXT NOT NULL DEFAULT '', tags_json TEXT NOT NULL DEFAULT '[]',
        sources_json TEXT NOT NULL DEFAULT '[]', review_json TEXT NOT NULL DEFAULT '{}',
        status TEXT NOT NULL DEFAULT 'draft', updated_at TEXT NOT NULL
      );`);
      db.prepare('INSERT INTO schema_migrations(version,applied_at) VALUES(60,?)').run(new Date().toISOString());
      db.exec('COMMIT');
    } catch (error) { db.exec('ROLLBACK'); throw error; }
  }
  if (arguments.length < 2 && !db.prepare('SELECT 1 FROM schema_migrations WHERE version=61').get()) {
    db.exec('BEGIN IMMEDIATE');
    try {
      // Canonical event-level evidence shared by radar scoring, event cards,
      // curated batches and later research stages. event_id is the ephemeral
      // current grouping id; canonical_id survives regroup/rename.
      db.exec(`
        CREATE TABLE IF NOT EXISTS radar_evidence_snapshots(
          canonical_id TEXT PRIMARY KEY,
          event_id TEXT NOT NULL,
          input_digest TEXT NOT NULL DEFAULT '',
          fingerprint TEXT NOT NULL DEFAULT '',
          status TEXT NOT NULL DEFAULT 'pending',
          snapshot_json TEXT NOT NULL DEFAULT '{}',
          updated_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS radar_evidence_snapshots_status ON radar_evidence_snapshots(status);
      `);
      db.prepare('INSERT INTO schema_migrations(version,applied_at) VALUES(61,?)').run(new Date().toISOString());
      db.exec('COMMIT');
    } catch (error) { db.exec('ROLLBACK'); throw error; }
  }
  if (arguments.length < 2 && !db.prepare('SELECT 1 FROM schema_migrations WHERE version=62').get()) {
    db.exec('BEGIN IMMEDIATE');
    try {
      // Preserve existing HN schedules and keys so historical origins remain linked.
      db.exec(`INSERT OR IGNORE INTO collection_sources
        (plugin_id,plugin_version,source_type,source_key,label,config_json,enabled,managed,origin,created_at,updated_at)
        SELECT 'hacker-news-collector','1.0.0','hn',source,
          CASE source WHEN 'radar:hn' THEN 'Hacker News · 最新' ELSE 'Hacker News · 热门讨论' END,
          json_object('section',CASE source WHEN 'radar:hn' THEN 'latest' ELSE 'front' END,'limit',50),
          CASE mode WHEN 'off' THEN 0 ELSE 1 END,0,'hn-migration',datetime('now'),datetime('now')
        FROM radar_schedule WHERE source IN ('radar:hn','radar:hn-front');
        UPDATE radar_schedule SET mode='manual',minutes=0,adaptive=0
          WHERE source IN ('radar:hn','radar:hn-front') AND mode='off';`);
      db.prepare('INSERT INTO schema_migrations(version,applied_at) VALUES(62,?)').run(new Date().toISOString());
      db.exec('COMMIT');
    } catch (error) { db.exec('ROLLBACK'); throw error; }
  }
  const violations = db.prepare('PRAGMA foreign_key_check').all();
  if (violations.length) throw new Error(`数据库迁移后存在 ${violations.length} 项外键完整性错误`);
}
