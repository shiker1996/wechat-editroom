// Count distinct configured sources across all reports in an event.
export function radarEventSources(event) {
  const sources = new Map();
  for (const item of event.items || []) {
    for (const origin of item.origins || []) {
      const key = String(origin.source || origin.label || "").trim();
      if (key && !sources.has(key)) sources.set(key, String(origin.label || key));
    }
    if (!(item.origins || []).length) {
      try {
        for (const key of JSON.parse(item.origin_keys || "[]")) {
          if (key && !sources.has(key)) sources.set(key, String(key));
        }
      } catch { /* Legacy rows may lack source keys. */ }
    }
  }
  return [...sources].map(([key, label]) => ({ key, label }));
}

export function radarSourceMark(label) {
  const name = String(label).replace(/^@/, "").split(/\s*·\s*|\//)[0].trim();
  if (/^Hacker News$/i.test(name)) return "HN";
  if (/^GitHub$/i.test(name)) return "GH";
  if (/^IT之家$/i.test(name)) return "IT";
  return [...name].slice(0, /[\u3400-\u9fff]/.test(name) ? 1 : 2).join("").toUpperCase() || "源";
}
