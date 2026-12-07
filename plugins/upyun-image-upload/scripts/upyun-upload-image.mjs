import fs from 'node:fs/promises';
import crypto from 'node:crypto';
import { parseCliArgs, resolveUpyunConfig, getImageExt, normalizeContentType, normalizeDomain } from './opts.mjs';

function message(error){return error instanceof Error?error.message:String(error||'未知错误');}
async function main(){
  const {file,opts}=parseCliArgs();const config=resolveUpyunConfig({file,opts});const {inputFile,bucket,operator,password,domain,prefix,contentType}=config;
  if(!bucket||!operator||!password){console.log(JSON.stringify({success:false,message:'又拍云上传配置不完整，请在系统与配置中心完成配置'}));process.exitCode=1;return;}
  const ext=getImageExt(inputFile),body=await fs.readFile(inputFile),key=`${prefix}/${Date.now()}-${Math.random().toString(36).slice(2,9)}.${ext}`;
  const uri=`/${bucket}/${key.split('/').map(encodeURIComponent).join('/')}`;
  const date=new Date().toUTCString();
  const contentMd5=crypto.createHash('md5').update(body).digest('hex');
  // UpYun's REST signature protocol requires MD5(password) as the HMAC-SHA1 key;
  // this digest is only an in-memory signing intermediate, never a stored password hash.
  const passwordMd5=crypto.createHash('md5').update(password).digest('hex');
  const signature=crypto.createHmac('sha1',passwordMd5).update(`PUT&${uri}&${date}&${contentMd5}`).digest('base64');
  const response=await fetch(`https://v0.api.upyun.com${uri}`,{
    method:'PUT',
    headers:{
      Authorization:`UPYUN ${operator}:${signature}`,
      Date:date,
      'Content-MD5':contentMd5,
      'Content-Type':normalizeContentType(contentType,inputFile,ext),
    },
    body,
    signal:AbortSignal.timeout(120000),
  });
  const responseText=await response.text();
  if(!response.ok){
    const safeText=responseText.replaceAll(operator,'[redacted]').replaceAll(password,'[redacted]').trim().slice(0,600);
    throw new Error(`又拍云 REST 上传失败（HTTP ${response.status}）：${safeText||response.statusText}`);
  }
  const encodedKey=key.split('/').map(encodeURIComponent).join('/');
  console.log(JSON.stringify({success:true,data:{url:`https://${normalizeDomain(domain)}/${encodedKey}`,key}}));
}
main().catch((error)=>{console.log(JSON.stringify({success:false,message:message(error).slice(0,800)}));process.exitCode=1;});
