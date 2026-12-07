import fs from 'fs/promises'
import crypto from 'crypto'
import {
  parseCliArgs,
  resolveUpyunConfig,
  getImageExt,
  normalizeContentType,
  normalizeDomain,
} from './opts.js'

function toErrorMessage(err) {
  if (!err) return '未知错误'
  if (typeof err === 'string') return err
  if (err instanceof Error) return err.message
  return err.message || String(err)
}

async function main() {
  const { file, opts } = parseCliArgs()
  const config = resolveUpyunConfig({ file, opts })
  const { inputFile, bucket, operator, password, domain, prefix, contentType } = config

  if (!bucket || !operator || !password) {
    console.log(
      JSON.stringify({
        success: false,
        message: '又拍云上传配置不完整，请在工作台“系统与配置中心”完成配置',
      }),
    )
    process.exitCode = 1
    return
  }

  const ext = getImageExt(inputFile)
  const finalContentType = normalizeContentType(contentType, inputFile, ext)

  const body = await fs.readFile(inputFile)
  const key = `${prefix}/${Date.now()}-${Math.random().toString(36).slice(2, 9)}.${ext}`
  const uri = `/${bucket}/${key.split('/').map(encodeURIComponent).join('/')}`
  const date = new Date().toUTCString()
  const contentMd5 = crypto.createHash('md5').update(body).digest('hex')
  // UpYun's REST signature protocol requires MD5(password) as the HMAC-SHA1 key;
  // this digest is only an in-memory signing intermediate, never a stored password hash.
  const passwordMd5 = crypto.createHash('md5').update(password).digest('hex')
  const signature = crypto
    .createHmac('sha1', passwordMd5)
    .update(`PUT&${uri}&${date}&${contentMd5}`)
    .digest('base64')
  const response = await fetch(`https://v0.api.upyun.com${uri}`, {
    method: 'PUT',
    headers: {
      Authorization: `UPYUN ${operator}:${signature}`,
      Date: date,
      'Content-MD5': contentMd5,
      'Content-Type': finalContentType,
    },
    body,
    signal: AbortSignal.timeout(120000),
  })
  const responseText = await response.text()
  if (!response.ok) {
    const safeText = responseText.replaceAll(operator, '[redacted]').replaceAll(password, '[redacted]').trim().slice(0, 600)
    throw new Error(`又拍云 REST 上传失败（HTTP ${response.status}）：${safeText || response.statusText}`)
  }

  const cleanDomain = normalizeDomain(domain)
  const encodedKey = key.split('/').map(encodeURIComponent).join('/')
  const url = `https://${cleanDomain}/${encodedKey}`

  console.log(JSON.stringify({ success: true, data: { url, key } }))
}

// 兼容 node 直接执行
main().catch((err) => {
  console.log(JSON.stringify({ success: false, message: toErrorMessage(err) }))
  process.exitCode = 1
})

