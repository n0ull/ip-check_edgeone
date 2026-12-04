/**
 * ADR 格式与文档相对链接校验门。用法：node scripts/verify-agent-notes.mjs（或 npm run verify:notes）
 * 校验项：
 *   1. .agents/notes/ 下仅允许 implemented/{architecture,feature,process}/yyyy-mm-dd-topic.md；
 *   2. 头部块：前 3 行内含 # Agent Note: <标题> 与 Status: implemented；
 *   3. 必选章节：## Problem、## Decision、## Alternatives considered、## Consequences；
 *   4. 禁止提案期章节：## Proposal、## Plan、## Migration plan、## Acceptance criteria；
 *   5. 仓库内全部 Markdown 文档的相对链接指向存在的文件。
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const notesDir = path.join(root, '.agents', 'notes');
const CLASSES = ['architecture', 'feature', 'process'];
const REQUIRED_SECTIONS = [
  '## Problem',
  '## Decision',
  '## Alternatives considered',
  '## Consequences',
];
const BANNED_SECTIONS = ['## Proposal', '## Plan', '## Migration plan', '## Acceptance criteria'];
const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', '.edgeone', '.tef_dist']);
const LINK_RE = /\[[^\]]*\]\(([^)]+)\)/g;

let failures = 0;
const fail = (rel, msg) => {
  failures++;
  console.log('✘ ' + rel + ': ' + msg);
};
const ok = (rel) => console.log('✔ ' + rel);

function walkMarkdown(dir, rel, onFile) {
  if (!existsSync(dir)) return;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) continue;
      walkMarkdown(path.join(dir, entry.name), rel ? rel + '/' + entry.name : entry.name, onFile);
    } else if (entry.isFile() && entry.name.endsWith('.md')) {
      onFile(path.join(dir, entry.name), rel ? rel + '/' + entry.name : entry.name);
    }
  }
}

function checkAdr(filePath, rel) {
  const parts = rel.split('/');
  if (parts.length !== 3 || parts[0] !== 'implemented' || !CLASSES.includes(parts[1])) {
    fail(rel, '路径不符合 implemented/{architecture,feature,process}/yyyy-mm-dd-topic.md');
    return;
  }
  if (!/^\d{4}-\d{2}-\d{2}-.+\.md$/.test(parts[2])) {
    fail(rel, '文件名不符合 yyyy-mm-dd-topic.md');
    return;
  }

  const text = readFileSync(filePath, 'utf8');
  const head = text.split(/\r?\n/).slice(0, 3);
  if (!head.some((l) => l.startsWith('# Agent Note: '))) {
    fail(rel, '缺少 # Agent Note: 头');
    return;
  }
  if (!head.includes('Status: implemented')) {
    fail(rel, '缺少 Status: implemented 行');
    return;
  }
  for (const section of REQUIRED_SECTIONS) {
    if (!text.includes(section)) {
      fail(rel, '缺少 ' + section);
      return;
    }
  }
  for (const banned of BANNED_SECTIONS) {
    if (text.includes(banned)) {
      fail(rel, '禁止提案期章节: ' + banned);
      return;
    }
  }
  ok('.agents/notes/' + rel);
}

function checkRelativeLinks(filePath, rel) {
  const text = readFileSync(filePath, 'utf8');
  // 跳过 fenced code blocks，避免示例代码中的括号被误判为链接
  const withoutCode = text.replace(/```[\s\S]*?```/g, '');
  let broken = 0;

  for (const match of withoutCode.matchAll(LINK_RE)) {
    const rawTarget = match[1].trim().split(/\s+/)[0];
    if (/^(https?:|mailto:|#)/i.test(rawTarget)) continue;
    const targetPath = rawTarget.split('#')[0];
    if (!targetPath) continue;
    const resolved = path.resolve(path.dirname(filePath), targetPath);
    if (!existsSync(resolved)) {
      fail(rel, '断链: ' + rawTarget);
      broken++;
    }
  }
  if (broken === 0) ok('links: ' + rel);
}

walkMarkdown(notesDir, '', checkAdr);
walkMarkdown(root, '', checkRelativeLinks);

console.log(failures === 0 ? '\nADR 与文档链接校验通过。' : '\n' + failures + ' 处失败。');
process.exit(failures === 0 ? 0 : 1);
