const hour = 3600000;

function platform(key) {
  if (key.startsWith('radar:hn')) return 'hn';
  if (key.startsWith('rsshub:')) {
    // Routes from different namespaces represent different sites. Parameters
    // and subroutes within a namespace still belong to the same platform.
    const namespace = key.slice(7).split(/[/?#]/).filter(Boolean)[0];
    return namespace ? `rsshub:${namespace.toLowerCase()}` : 'rsshub';
  }
  if (key.startsWith('direct:')) {
    try {
      const host = new URL(key.slice(7)).hostname;
      return host==='hnrss.org' ? 'hn' : host;
    } catch { return key; }
  }
  return key.split(':')[0];
}

function originsOf(row) {
  if (Array.isArray(row.origins) && row.origins.length) return row.origins;
  try {
    return JSON.parse(row.origin_keys || '[]').map(source => ({ source, role: 'mixed' }));
  } catch {
    return [];
  }
}

function historyScore(history, id) {
  if (!history) return null;
  // Event ids are numeric for singletons and strings for grouped events.
  // radar_heat stores the textual event id, so normalize before lookup.
  const key = String(id);
  const value = history instanceof Map ? history.get(key) : history[key];
  const score = typeof value === 'object' ? value?.score : value;
  return Number.isFinite(Number(score)) ? Number(score) : null;
}

// A digest can support multiple events. No transitive merge across shared reports.
export function radarEvents(rows, now, hot, decisions=[], history=null) {
  const byId=new Map(rows.map(row=>[row.id,row]));
  const assigned=new Set(), groups=[];
  for(const decision of decisions){
    const items=decision.ids.map(id=>byId.get(id)).filter(Boolean);
    if(items.length<2)continue;
    for(const item of items)assigned.add(item.id);
    groups.push({items,decision});
  }
  for(const row of rows)if(!assigned.has(row.id))groups.push({items:[row]});
  return groups.map(({items,decision})=>{
    const platforms=new Set();
    const heatPlatforms=new Set();
    const roleCounts={fact:0,heat:0,opinion:0,mixed:0};
    let signal=null;
    let heatItems=0;
    const time=Math.max(...items.map(row=>row.published??row.first_seen));
    for(const row of items){
      for(const origin of originsOf(row)){
        const role=Object.hasOwn(roleCounts,origin.role)?origin.role:'mixed';
        roleCounts[role]+=1;
        platforms.add(platform(origin.source));
        if(role==='heat'||role==='mixed')heatPlatforms.add(platform(origin.source));
      }
      if(originsOf(row).some(origin=>origin.role==='heat'||origin.role==='mixed'))heatItems+=1;
      if(row.story && (!signal || row.points+row.comments>signal.points+signal.comments))
        signal={story:row.story,points:row.points,comments:row.comments,updated:row.observed};
    }
    const age=Math.max(0,(now-time)/hour);
    const activity=signal ? Math.log2(1+signal.points+signal.comments)*5 : 0;
    // Only heat/mixed sources contribute distribution heat. Fact sources still
    // count as evidence and opinion sources as angles, without pretending that
    // every repost is independent audience attention.
    const breadth=Math.min(24,Math.max(0,heatPlatforms.size-1)*12)+Math.min(12,Math.max(0,heatItems-1)*4);
    const score=Math.round((10+activity+breadth)*Math.pow(0.5,age/24));
    const id=decision?.eventId??decision?.ids.join("-")??items[0].id;
    const previousScore=historyScore(history,id);
    const scoreDelta=previousScore==null?0:score-previousScore;
    return {id,decision,title:decision?.title??items[0].title,time,items,platforms:platforms.size,
      heatPlatforms:heatPlatforms.size,roleCounts,signal,score,previousScore,scoreDelta,
      trend:previousScore==null?'new':scoreDelta>=5?'rising':scoreDelta<=-5?'cooling':'steady'};
  }).sort((a,b)=>(hot?b.score-a.score:0)||b.time-a.time||b.items[0].id-a.items[0].id);
}
