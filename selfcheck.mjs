// Run: node selfcheck.mjs   (no deps beyond the yaml package already in the profile)
// Fails if SKILL.md stops being a valid skill, or the bundle stops exposing it.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parse } from 'yaml';

const root = dirname(fileURLToPath(import.meta.url));
const skillPath = join(root, 'skills', 'ai-commit', 'SKILL.md');

function fail(msg) { console.error('FAIL: ' + msg); process.exit(1); }

// 1. package.json must export ./package.json (the patch resolves that subpath) and ship skills/.
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
if (pkg.exports?.['./package.json'] !== './package.json') fail('package.json must export "./package.json"');
if (!pkg.files?.includes('skills')) fail('package.json files[] must include "skills"');
if (!pkg.dsh?.bundle?.patch) fail('package.json must declare dsh.bundle.patch');

// 2. The patch must register both halves: the host plugin and the skill provider.
const patch = readFileSync(join(root, 'cordis.patch.yml'), 'utf8');
if (!patch.includes("name: '@local/ai-commit'")) fail('patch does not insert the host plugin');
if (!patch.includes('dsh-skill-filesystem')) fail('patch does not register the skill provider');
if (!patch.includes("resolve('@local/ai-commit/package.json')")) fail('patch skill dir is not anchored to the package');

// 3. SKILL.md must satisfy the provider's parser: closing ---, name, description.
const raw = readFileSync(skillPath, 'utf8').replace(/^\uFEFF/, '');
const firstNl = raw.indexOf('\n');
if (raw.slice(0, firstNl).trim() !== '---') fail('SKILL.md must start with --- frontmatter');
let lineStart = firstNl + 1, closing;
while (lineStart <= raw.length) {
  const nl = raw.indexOf('\n', lineStart);
  const lineEnd = nl < 0 ? raw.length : nl;
  if (raw.slice(lineStart, lineEnd).replace(/\r$/, '').trimEnd() === '---') {
    closing = { start: lineStart, bodyStart: nl < 0 ? raw.length : nl + 1 };
    break;
  }
  if (nl < 0) break;
  lineStart = nl + 1;
}
if (!closing) fail('SKILL.md frontmatter is never closed');
const fm = parse(raw.slice(firstNl + 1, closing.start));
if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(fm?.name ?? '')) fail(`invalid skill name: ${fm?.name}`);
if (typeof fm.description !== 'string' || !fm.description.trim()) fail('skill needs a non-empty description');
if (fm.name !== 'ai-commit') fail(`skill name must match its directory, got "${fm.name}"`);
if (!raw.slice(closing.bodyStart).trim()) fail('SKILL.md body is empty');
for (const legacy of ['disableModelInvocation', 'modelInvocable', 'userInvocable']) {
  if (Object.hasOwn(fm, legacy)) fail(`legacy frontmatter key "${legacy}" is rejected by the provider`);
}

// 4. The host file must not re-add the slash command this change removed.
const host = readFileSync(join(root, 'index.js'), 'utf8');
if (/\bcommands\.register\s*\(/.test(host)) fail('index.js still registers a slash command');
if (!/tools\.register\s*\(/.test(host)) fail('index.js no longer registers the aicommit tool');

// 5. Commit messages stay Chinese, and a failed push never looks like a failed commit.
if (!host.includes('简体中文')) fail('SYSTEM prompt lost the Simplified-Chinese instruction');
if (!host.includes('Group the changes')) fail('SYSTEM prompt lost the group-by-feature instruction');
if (!host.includes('已提交（推送失败）')) fail('a failed push would report as a plain failure');

// 6. A bad git invocation must not dump its usage text into the result.
if (!/slice\(0, 300\)/.test(host)) fail('git stderr is not truncated; a usage dump can reach the model');
if (!/isGitRepo/.test(host)) fail('missing the not-a-git-repo precheck');

// 7. Multi-line commit messages (subject + bullet body) survive cleanMessage.
const { cleanMessage } = await import(pathToFileURL(join(root, 'index.js')).href);
const multi = cleanMessage('```\nfeat(x): 新功能\n\n- 第一条\n* 第二条\n\n第三条\n```');
const expected = 'feat(x): 新功能\n\n- 第一条\n- 第二条\n- 第三条';
if (multi !== expected) fail(`cleanMessage mangled the body: ${JSON.stringify(multi)}`);
if (cleanMessage('fix(y): 修复问题') !== 'fix(y): 修复问题') fail('cleanMessage broke the single-line form');

console.log('OK: ai-commit skill is valid and wired (skill + tool, no slash command)');
