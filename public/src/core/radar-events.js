const hour = 3600000;

function platform(key) {
  if (key.startsWith('radar:hn')) return 'hn';
  if (key.startsWith('direct:')) {
    try {
      const host = new URL(key.slice(7)).hostname;
      return host==='hnrss.org' ? 'hn' : host;
    } catch { return key; }
  }
  return key.split(':')[0];
}

// A digest can support multiple events. No transitive merge across shared reports.
export function radarEvents(rows, now, hot, decisions=[]) {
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
    let signal=null;
    const time=Math.max(...items.map(row=>row.published??row.first_seen));
    for(const row of items){
      for(const key of JSON.parse(row.origin_keys))platforms.add(platform(key));
      if(row.story && (!signal || row.points+row.comments>signal.points+signal.comments))
        signal={story:row.story,points:row.points,comments:row.comments,updated:row.observed};
    }
    const age=Math.max(0,(now-time)/hour);
    const activity=signal ? Math.log2(1+signal.points+signal.comments)*5 : 0;
    const breadth=Math.min(24,(platforms.size-1)*12)+Math.min(12,(items.length-1)*4);
    const score=Math.round((10+activity+breadth)*Math.pow(0.5,age/24));
    return {id:decision?.eventId??decision?.ids.join("-")??items[0].id,decision,title:decision?.title??items[0].title,time,items,platforms:platforms.size,signal,score};
  }).sort((a,b)=>(hot?b.score-a.score:0)||b.time-a.time||b.items[0].id-a.items[0].id);
}
