export function addTestHackerNewsSources(store) {
  for (const section of ['latest', 'front']) {
    store.repositories.collectionSources.upsert({
      pluginId: 'hacker-news-collector', pluginVersion: '1.0.0', sourceType: 'hn',
      sourceKey: section === 'front' ? 'radar:hn-front' : 'radar:hn',
      label: section === 'front' ? 'Hacker News · 热门讨论' : 'Hacker News · 最新',
      config: { section, limit: 50 }, enabled: true, origin: 'test',
    });
  }
}
