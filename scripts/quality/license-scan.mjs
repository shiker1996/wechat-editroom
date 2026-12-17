// 许可证扫描：检查根 package-lock 与技能级 lockfile 中全部依赖的许可证。
// 强 copyleft（GPL/AGPL/LGPL/SSPL）直接失败；未知或许可证缺失列出警告。
import fs from 'node:fs';
import path from 'node:path';

import { classify } from './license-classification.mjs';

const lockfiles = ['package-lock.json',
  ...fs.readdirSync('skills', { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && fs.existsSync(path.join('skills', entry.name, 'package-lock.json')))
    .map((entry) => path.join('skills', entry.name, 'package-lock.json'))];

const failures = [];
const warnings = [];
let checked = 0;

for (const lockfile of lockfiles) {
  const lock = JSON.parse(fs.readFileSync(lockfile, 'utf8'));
  for (const [name, info] of Object.entries(lock.packages ?? {})) {
    if (!name || info.dev === true && lockfile !== 'package-lock.json') continue;
    if (!name) continue;
    const license = String(info.license ?? info.licenses ?? '').trim();
    if (!license) { warnings.push(`${lockfile} ${name}：未声明许可证`); continue; }
    checked += 1;
    const level = classify(license);
    if (level === 'fail') failures.push(`${lockfile} ${name}：强 copyleft 许可证 ${license}`);
    else if (level === 'warn') warnings.push(`${lockfile} ${name}：弱 copyleft 或未识别许可证 ${license}`);
  }
}

for (const item of warnings) console.warn(`警告：${item}`);
if (failures.length) {
  console.error(`许可证扫描失败，发现 ${failures.length} 个 copyleft 依赖：`);
  for (const item of failures) console.error(`  ${item}`);
  process.exit(1);
}
console.log(`许可证扫描通过：${checked} 个依赖均为宽松许可证（${warnings.length} 个待人工确认）`);
