// Behaviour check for the failure path: run the real plugin against a fake ctx
// whose cwd is NOT a git repo, and assert the error is short and actionable.
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(fileURLToPath(import.meta.url));
const mod = await import(pathToFileURL(join(root, 'index.js')).href);

const notRepo = process.argv[2] ?? 'C:/Users/Administrator/Downloads/jjmn';

let handler;
const toolRegistrations = [];
mod.apply({
  subprocess: {
    spawn({ argv, cwd }) {
      // Emulate real git: `rev-parse --is-inside-work-tree` fails outside a repo,
      // and `diff --cached` prints the full usage dump (137 lines).
      const isProbe = argv.includes('--is-inside-work-tree');
      const out = isProbe
        ? 'fatal: not a git repository (or any of the parent directories): .git\n'
        : 'error: unknown option `cached\'\nusage: git diff --no-index [<options>] <path> <path>\n' + 'x'.repeat(6000);
      const sink = () => ({ readFrom: () => ({ text: out }) });
      return {
        done: Promise.resolve({ exitCode: isProbe ? 128 : 129 }),
        collected: { stdout: sink(), stderr: sink() },
      };
    },
  },
  tools: {
    register(def) {
      toolRegistrations.push(def);
      handler = def.execute;
      return () => {};
    },
  },
  userQuestions: { ask: async () => ({ answers: [] }) },
  workingDirectory: { ensure: async () => notRepo },
  get: () => undefined,
  logger: { warn() {}, info() {}, debug() {} },
  effect: () => {},
});

if (!handler) { console.error('FAIL: no tool registered'); process.exit(1); }
const result = await handler({}, { agent: {}, signal: undefined });
const lines = result.split('\n').length;

console.log('--- tool result ---');
console.log(result);
console.log('--- checks ---');

const problems = [];
if (/usage: git diff/.test(result)) problems.push('git usage dump leaked into the result');
if (lines > 6) problems.push(`result is ${lines} lines; should be a short message`);
if (!result.startsWith('失败：')) problems.push('failure did not start with 失败：');
if (!/不是 git 仓库/.test(result)) problems.push('did not say the workspace is not a git repo');
if (!/工作目录/.test(result)) problems.push('did not tell the user what to do');
if (toolRegistrations.length !== 1) problems.push('expected exactly one tool');

if (problems.length) {
  for (const p of problems) console.error('FAIL: ' + p);
  process.exit(1);
}
console.log('OK: not-a-repo failure is short, explained, and keeps the usage dump out');
