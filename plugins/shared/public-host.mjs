import dns from 'node:dns/promises';
import net from 'node:net';

export function privateIp(address){
  if(net.isIPv4(address)){
    const [a,b,c]=address.split('.').map(Number);
    return a===10||a===127||a===0||(a===100&&b>=64&&b<=127)||(a===169&&b===254)
      ||(a===172&&b>=16&&b<=31)||(a===192&&((b===0&&c===0)||(b===0&&c===2)||(b===168)))
      ||(a===198&&(b===18||b===19||(b===51&&c===100)))||(a===203&&b===0&&c===113)||a>=224;
  }
  const value=String(address||'').toLowerCase().split('%')[0];
  if(!net.isIPv6(value))return true;
  if(value.startsWith('::ffff:')){const mapped=value.slice(7);return net.isIPv4(mapped)?privateIp(mapped):true;}
  if(value.startsWith('2002:')){const parts=value.split(':');if(!/^[0-9a-f]{4}$/.test(parts[1]||'')||!/^[0-9a-f]{4}$/.test(parts[2]||''))return true;const hex=`${parts[1]}${parts[2]}`;return privateIp([0,2,4,6].map((offset)=>parseInt(hex.slice(offset,offset+2),16)).join('.'));}
  return !/^[23][0-9a-f]{0,3}:/.test(value)||value.startsWith('2001:db8:')||value.startsWith('2001:10:')||value.startsWith('2001:2:')||value.startsWith('2001:0:');
}

// Clash/TUN fake-IP mode normally uses this benchmarking range for every
// hostname. It must still be rejected when it is a literal answer or when an
// independent public resolver confirms that the real target is not public.
export function isFakeIpAddress(address){
  if(!net.isIPv4(address))return false;
  const [a,b]=address.split('.').map(Number);
  return a===198&&(b===18||b===19);
}

const DOH_ENDPOINTS=[
  'https://dns.google/resolve',
  'https://cloudflare-dns.com/dns-query',
];
const verifiedCache=new Map();

export async function queryPublicDoh(host,{fetchImpl=fetch,timeoutMs=3500}={}){
  let lastError=null;
  for(const endpoint of DOH_ENDPOINTS){
    try{
      const addresses=[];
      for(const type of ['A','AAAA']){
        const url=new URL(endpoint);
        url.searchParams.set('name',host);
        url.searchParams.set('type',type);
        const response=await fetchImpl(url.href,{headers:{accept:'application/dns-json'},redirect:'error',signal:AbortSignal.timeout(timeoutMs)});
        if(!response.ok)throw new Error(`HTTP ${response.status}`);
        const payload=await response.json();
        if(Number(payload?.Status)!==0)throw new Error(`DNS 状态 ${payload?.Status}`);
        for(const answer of Array.isArray(payload?.Answer)?payload.Answer:[]){
          if((answer.type===1||answer.type===28)&&net.isIP(answer.data))addresses.push(answer.data);
        }
      }
      const unique=[...new Set(addresses)];
      if(!unique.length)throw new Error('没有 A/AAAA 记录');
      return unique;
    }catch(error){lastError=error;}
  }
  throw new Error(`独立公网 DNS 查询失败：${lastError?.message||'无可用服务'}`);
}

/**
 * Resolve a host for an outbound web fetch. Normal public DNS answers pass
 * through to the caller's existing private-address check. If the system
 * resolver returns only proxy fake-IPs, verify the real A/AAAA records through
 * independent HTTPS DNS and still reject any private/reserved answer.
 */
export async function resolvePublicHost(host,{lookup=dns.lookup,isPrivate=privateIp,dohQuery=queryPublicDoh,cacheTtlMs=60000}={}){
  const hostname=String(host||'').trim().replace(/^\[|\]$/g,'').toLowerCase();
  if(net.isIP(hostname))return [{address:hostname}];
  const local=await lookup(hostname,{all:true});
  if(!local.length)return [];
  if(!local.every(item=>isFakeIpAddress(item.address)))return local.map(({address})=>({address}));
  const cached=verifiedCache.get(hostname);
  if(cacheTtlMs>0&&cached&&cached.expires>Date.now())return cached.addresses.map(address=>({address}));
  let verified;
  try{verified=await dohQuery(hostname);}
  catch(error){throw Object.assign(new Error(`目标域名使用本机代理 fake-IP，但独立公网 DNS 复核失败：${error.message}`),{code:'PUBLIC_DNS_UNVERIFIED'});}
  const addresses=[...new Set(verified)];
  if(!addresses.length||addresses.some(address=>isPrivate(address)))
    throw Object.assign(new Error('目标域名经独立公网 DNS 复核仍解析到了本机、内网或保留地址'),{code:'PRIVATE_TARGET'});
  if(cacheTtlMs>0)verifiedCache.set(hostname,{addresses,expires:Date.now()+cacheTtlMs});
  return addresses.map(address=>({address}));
}

export function clearPublicHostCache(){verifiedCache.clear();}
