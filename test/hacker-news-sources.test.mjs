import test from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../server/platform/core/store.mjs';
import { Radar, radarCollector } from '../server/features/collection/application/radar.mjs';
import { CollectionSourceService } from '../server/features/collection/application/source-service.mjs';
import { createBuiltinCollectorRegistry } from '../server/platform/collectors/builtin-registry.mjs';
import { runDatabaseMigrations } from '../server/platform/persistence/migrations.mjs';

test('HN 是可添加、暂停、删除和重新添加的普通来源', () => {
  const store = new Store(':memory:');
  try {
    const repository = store.repositories.collectionSources;
    const service = new CollectionSourceService({ repository, registry: createBuiltinCollectorRegistry() });
    const radar = new Radar(store, async () => []);
    assert.equal(radar.catalog().length, 0);
    const source = service.create({ pluginId: 'hacker-news-collector', config: { section: 'latest', limit: 50 } });
    const front = service.create({ pluginId: 'hacker-news-collector', config: { section: 'front', limit: 50 } });
    assert.throws(() => service.create({ pluginId: 'hacker-news-collector', config: { section: 'latest', limit: 20 } }), /已经存在/);
    radar.configure(source.source_key, { mode: 'auto' });
    radar.save(source.source_key, source.label, [{ title: 'Example', url: 'https://example.org/a', story: '123', points: 10, comments: 2 }]);
    repository.setEnabled(source.id, false);
    assert.equal(radar.catalog().some(s => s.id === source.id), false);
    repository.remove(source.id);
    assert.equal(radar.status().some(s => s.key === source.source_key), false);
    assert.equal(radar.status().some(s => s.key === front.source_key), true);
    assert.equal(store.db.prepare('SELECT count(*) n FROM radar_items').get().n, 1);
    const restored = service.create({ pluginId: 'hacker-news-collector', config: { section: 'latest' } });
    assert.equal(radar.status().find(s => s.key === restored.source_key).mode, 'manual');
  } finally { store.close(); }
});

test('旧内置 HN 调度迁移后保留模式、角色与暂停状态', () => {
  const store = new Store(':memory:');
  try {
    const db = store.db;
    db.prepare("INSERT INTO radar_schedule(source,label,type,mode,role,minutes,due,adaptive,created_at,error) VALUES(?,?,?,?,?,?,?,?,?,?)")
      .run('radar:hn', 'HN', 'hn', 'auto', 'heat', 30, 0, 1, Date.now(), '');
    db.prepare("INSERT INTO radar_schedule(source,label,type,mode,role,minutes,due,adaptive,created_at,error) VALUES(?,?,?,?,?,?,?,?,?,?)")
      .run('radar:hn-front', 'HN front', 'hn', 'off', 'heat', 0, 0, 0, Date.now(), '');
    db.prepare('DELETE FROM schema_migrations WHERE version=62').run();
    runDatabaseMigrations(db);
    const radar = new Radar(store, async () => []);
    assert.equal(radar.status().find(s => s.key === 'radar:hn').mode, 'auto');
    assert.equal(radar.status().find(s => s.key === 'radar:hn').role, 'heat');
    assert.equal(radar.status().find(s => s.key === 'radar:hn-front').enabled, false);
    assert.equal(store.repositories.collectionSources.list().length, 2);
  } finally { store.close(); }
});

test('普通 HN 来源通过采集运行器保留互动数据', async t => {
  const originalFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = originalFetch; });
  globalThis.fetch = async url => {
    assert.match(String(url), /search\?tags=front_page&hitsPerPage=50$/);
    return { ok: true, json: async () => ({ hits: [{
      objectID: '123', title: 'Example', url: 'https://example.org/a',
      created_at: new Date().toISOString(), points: 42, num_comments: 7,
    }] }) };
  };
  const store = new Store(':memory:');
  try {
    const service = new CollectionSourceService({ repository: store.repositories.collectionSources, registry: createBuiltinCollectorRegistry() });
    const source = service.create({ pluginId: 'hacker-news-collector', config: { section: 'front' } });
    const collect = radarCollector(process.cwd(), { workspaceRoot: process.cwd(), rsshub: {}, radar: {} }, {
      resolve: () => ({ configured: false, values: {} }),
    });
    const radar = new Radar(store, collect);
    assert.deepEqual(await radar.refresh(source.source_key), { added: 1, duplicates: 0 });
    const metrics = store.db.prepare('SELECT story,points,comments FROM radar_hn').get();
    assert.equal(metrics.story, '123');
    assert.equal(metrics.points, 42);
    assert.equal(metrics.comments, 7);
  } finally { store.close(); }
});
