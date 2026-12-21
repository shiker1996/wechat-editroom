const hour = 3600000;
const stop = new Set('show ask hn the for with and from how new this that your its into launches releases'.split(' '));

function signature(title) {
  const text = title.normalize('NFKC').toLowerCase().replace(/^(show|ask) hn:\s*/, '');
  const tokens = new Set();
  for (const word of text.match(/[\p{Script=Han}]+|[a-z0-9]+(?:\.[0-9]+)*/gu) || []) {
    if (/^\p{Script=Han}/u.test(word)) {
      for (let i=1;i<word.length;i++) tokens.add(word.slice(i-1,i+1));
    } else if (!stop.has(word) && word.length>1) tokens.add(word);
  }
  return {text, tokens, numbers:(text.match(/\d+(?:\.\d+)*/g)||[]).sort().join('|')};
}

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

// Compare only to the group's first headline so weak matches cannot chain together.
export function radarEvents(rows, now, hot) {
  const groups=[], index=new Map();
  for (const row of rows) {
    const sig=signature(row.title);
    const timestamp=row.published ?? row.first_seen;
    const candidates=new Map();
    for(const token of sig.tokens) {
      for(const group of index.get(token)||[]) {
        if(Math.abs(timestamp-group.time)<=48*hour && sig.numbers===group.sig.numbers)
          candidates.set(group,(candidates.get(group)||0)+1);
      }
    }
    let best, max=0;
    for(const [group,shared] of candidates) {
      const similarity=2*shared/(sig.tokens.size+group.sig.tokens.size);
      if(similarity>max && ((shared>=4 && similarity>=0.78) ||
        (shared>=2 && sig.text===group.sig.text && sig.text.length>=12))) {
        best=group;
        max=similarity;
      }
    }
    if(!best) {
      best={sig,time:timestamp,items:[],platforms:new Set(),signal:null};
      groups.push(best);
      for(const token of sig.tokens) {
        if(!index.has(token)) index.set(token,[]);
        index.get(token).push(best);
      }
    }
    for(const key of JSON.parse(row.origin_keys)) best.platforms.add(platform(key));
    if(row.story && (!best.signal || row.points+row.comments>best.signal.points+best.signal.comments))
      best.signal={story:row.story,points:row.points,comments:row.comments,updated:row.observed};
    best.items.push(row);
  }
  return groups.map(({time,items,platforms,signal})=>{
    const age=Math.max(0,(now-time)/hour);
    const activity=signal ? Math.log2(1+signal.points+signal.comments)*5 : 0;
    const breadth=Math.min(24,(platforms.size-1)*12)+Math.min(12,(items.length-1)*4);
    const score=Math.round((10+activity+breadth)*Math.pow(0.5,age/24));
    return {id:items[0].id,title:items[0].title,time,items,platforms:platforms.size,signal,score};
  }).sort((a,b)=>(hot?b.score-a.score:0)||b.time-a.time||b.id-a.id);
}
