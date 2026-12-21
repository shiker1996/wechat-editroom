import {digest,extractionPrompt,extract,initCache,inputOf} from './radar-facts.mjs';
import {arbitration,candidates,conflict,decide} from './radar-relations.mjs';

const version='facts-v1';
export function currentJudgment(db){
  const row=db.prepare('SELECT * FROM radar_judgment WHERE id=1').get();
  return row?{...row,groups:JSON.parse(row.groups_json)}:null;
}

function accepted([kind,confidence,title,why]){
  return title && why && ((kind==='same' && confidence>=0.78) ||
    (['progress','discussion'].includes(kind) && confidence>=0.90));
}
function link(a,b){return [a.member,b.member].sort().join('|');}

// A positive bridge does not authorize a union: require affirmative evidence
// for every cross-group pair, including non-retrieved and conflicting pairs.
export function assemble(reports,pairs,history=new Map()){
  const links=new Map(),owners=new Map();
  for(const r of reports)owners.set(r.member,[r]);
  const edges=pairs.filter(p=>accepted(p.verdict)).sort((a,b)=>
    Number(b.verdict[0]==='same')-Number(a.verdict[0]==='same') ||
    b.verdict[1]-a.verdict[1] || a.key.localeCompare(b.key));
  for(const p of edges)links.set(link(p.a,p.b),p);
  let blocked=0;
  for(const {a,b} of edges){
    const left=owners.get(a.member),right=owners.get(b.member);
    if(left===right)continue;
    if(left.some(x=>right.some(y=>conflict(x,y)||!links.has(link(x,y))))){blocked++;continue;}
    const joined=[...left,...right];
    for(const r of joined)owners.set(r.member,joined);
  }
  const groups=[],used=new Set(),members=new Map();
  const clusters=[...new Set(owners.values())].sort((a,b)=>b.length-a.length||a[0].hotspotId-b[0].hotspotId);
  const seen=new Set();
  const occurrences=new Map();
  for(const r of reports)occurrences.set(r.hotspotId,(occurrences.get(r.hotspotId)||0)+1);
  for(const cluster of clusters){
    cluster.sort((a,b)=>a.hotspotId-b.hotspotId);
    const ids=cluster.map(r=>r.hotspotId);
    const old=cluster.map(r=>history.get(r.hash)).filter(id=>id&&!used.has(id));
    const votes=new Map();
    for(const id of old)votes.set(id,(votes.get(id)||0)+1);
    old.sort((x,y)=>votes.get(y)-votes.get(x));
    let eventId=old[0]||'radar-'+digest(cluster.map(r=>r.hash)).slice(0,20);
    if(used.has(eventId))eventId='radar-'+digest([eventId,ids]).slice(0,20);
    used.add(eventId);
    for(const r of cluster)members.set(r.hash,eventId);
    if(cluster.length===1)continue;
    const relations=[];
    for(let i=0;i<cluster.length;i++)for(const other of cluster.slice(i+1)){
      const p=links.get(link(cluster[i],other));
      const [kind,confidence,title,why]=p.verdict;
      relations.push({ids:[cluster[i].hotspotId,other.hotspotId],kind,confidence,title,why,method:p.match.method,score:p.match.score});
    }
    const lead=relations.find(x=>x.kind==='progress')||relations.find(x=>x.kind==='same')||relations[0];
    const key=ids.join(',')+'|'+lead.title;
    if(seen.has(key))continue;
    seen.add(key);
    const [who,what,object]=cluster[0].parts;
    const roundup=cluster.every(r=>occurrences.get(r.hotspotId)>1 && r.quote.length<36);
    const title=cluster.some(r=>/控诉|指控|涉嫌|遭掉包/.test(r.quote)) ? '争议报道 · '+cluster[0].input.title : lead.title;
    groups.push({eventId,ids,title,who,what:roundup?'多份简报共同提及':what,object,roundup,why:lead.why,relations,
      evidence:Object.fromEntries(cluster.map(r=>[r.hotspotId,r.quote]))});
  }
  return {groups,members,blocked};
}

export async function judgeRadar(db,models){
  initCache(db);
  const now=Date.now();
  const inputs=db.prepare(`SELECT id,title,summary,published,first_seen FROM radar_items
    WHERE coalesce(published,first_seen) BETWEEN ? AND ? ORDER BY coalesce(published,first_seen) DESC,id DESC LIMIT 250`)
    .all(now-7*86400000,now).map(inputOf);
  if(inputs.length<2)throw new Error('近七天至少需要两条素材');
  const fingerprint=digest([version,extractionPrompt,arbitration,inputs]);
  const previous=currentJudgment(db);
  if(previous?.digest===fingerprint)return {cached:true,count:previous.groups.length,tagged:0,judgedPairs:0};
  const {reports,tagged}=await extract(db,models,inputs);
  const pairs=candidates(reports);
  const judgedPairs=await decide(db,models,pairs);
  const readMember=db.prepare('SELECT event_id FROM radar_members WHERE member=?');
  const history=new Map(reports.map(r=>[r.hash,readMember.get(r.hash)?.event_id]));
  const {groups,members,blocked}=assemble(reports,pairs,history);
  if(!reports.length)throw Error('未提取到有原文支撑的事实，保留之前的结果');
  db.exec('SAVEPOINT radar_publish');
  try{
    if(currentJudgment(db)?.digest!==previous?.digest)throw Error('归组结果已更新，请刷新重试');
    const write=db.prepare('INSERT OR REPLACE INTO radar_members VALUES(?,?)');
    for(const [member,id] of members)write.run(member,id);
    db.prepare('INSERT OR REPLACE INTO radar_judgment VALUES(1,?,?,?,?)')
      .run(fingerprint,Date.now(),inputs.length,JSON.stringify(groups));
    db.exec('RELEASE radar_publish');
  }catch(error){
    db.exec('ROLLBACK TO radar_publish; RELEASE radar_publish');
    throw error;
  }
  return {count:groups.length,cached:false,tagged,judgedPairs,blocked,candidates:pairs.length};
}
