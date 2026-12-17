const PERMISSIVE = /^(MIT|ISC|Apache-2\.0|BSD-2-Clause|BSD-3-Clause|0BSD|CC0-1\.0|Unlicense|Python-2\.0|BlueOak-1\.0\.0|CC-BY-3\.0|CC-BY-4\.0|WTFPL|MIT-0|Unicode-DFS-2016|OFL-1\.1)$/i;
// 弱 copyleft（文件级，经 npm 安装且源码随包分发，可接受但记录）
const WEAK_COPYLEFT = /^(MPL-2\.0|EPL-1\.0|EPL-2\.0)$/i;
// 强 copyleft：直接失败
const STRONG_COPYLEFT = /GPL|AGPL|LGPL|SSPL/i;

export function classify(expression) {
  const value = String(expression).trim();
  // A flat SPDX OR expression offers a choice of licenses. Mixed expressions
  // remain conservative until a full SPDX parser is available.
  if (!/\bAND\b|[()]/i.test(value) && /\sOR\s/i.test(value)) {
    const options = value.split(/\s+OR\s+/i).map(classify);
    return options.includes('ok') ? 'ok' : options.includes('warn') ? 'warn' : 'fail';
  }
  const parts = value.replace(/[()]/g, '').split(/\s+(?:AND|OR)\s+/i).map(part => part.trim()).filter(Boolean);
  let level = 'ok';
  for (const part of parts) {
    if (STRONG_COPYLEFT.test(part)) return 'fail';
    if (PERMISSIVE.test(part)) continue;
    if (WEAK_COPYLEFT.test(part)) { level = 'warn'; continue; }
    level = 'warn';
  }
  return level;
}
