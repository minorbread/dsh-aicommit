// Host half of @local/ai-commit.
// Flow: git diff --cached -> AI (current conversation model) -> user confirms -> git commit / push.
// Every git call goes through the abstract subprocess service (no shell, argv arrays only).
// Exposed as a skill (skills/ai-commit/SKILL.md) wrapping the aicommit tool: no slash command.

const SYSTEM = [
  'You write git commit messages.',
  'Format: a subject line "type(scope): subject", then an optional blank line and "- " bullet items.',
  'Group the changes by feature/behaviour: each bullet covers one cohesive function, never one file or one small edit. Merge related details into the same bullet; aim for 1-4 bullets and drop trivial internal churn.',
  'Keep the type prefix in English: feat, fix, docs, style, refactor, perf, test, build, ci, chore, revert.',
  'Write scope, subject and every bullet in Simplified Chinese (简体中文). Never write them in English.',
  'Describe the outcome of each group: be specific, not vague. Bad: "更新代码". Good: "修复暂存区为空时的报错".',
  'Keep the subject under 50 characters. Omit the scope when no clear module applies.',
  'No code fence, no quotes, no explanation, no trailing period.',
].join(' ');

const MAX_DIFF_CHARS = 12000;
const COLLECT = { maxBytes: 400000, spill: { maxBytes: 400000 } };
const EFFORT_RANK = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];

async function git(sub, cwd, args, signal) {
  const proc = sub.spawn({
    argv: ['git', ...args],
    cwd,
    stdio: { stdin: 'ignore', stdout: COLLECT, stderr: COLLECT },
    graceMs: 5000,
    signal,
  });
  const outcome = await proc.done;
  const stdout = proc.collected.stdout?.readFrom(0)?.text ?? '';
  const stderr = proc.collected.stderr?.readFrom(0)?.text ?? '';
  if (outcome.exitCode !== 0) {
    // git dumps its whole usage text for a bad option; the first line is the only
    // part a reader can act on, and a 100-line wall of text derails the model.
    const first = (stderr || stdout).trim().split(/\r?\n/).filter(Boolean)[0] ?? '';
    throw new Error(`git ${args[0]} 失败 (exit ${outcome.exitCode}): ${first.slice(0, 300)}`);
  }
  return stdout;
}

// `git diff --cached` outside a repo falls through to `--no-index` and reports a
// confusing "unknown option cached". Check first so the message says what's wrong.
async function isGitRepo(sub, cwd, signal) {
  try {
    const out = await git(sub, cwd, ['rev-parse', '--is-inside-work-tree'], signal);
    return out.trim() === 'true';
  } catch {
    return false;
  }
}

const COMMIT_HEADER = /^[a-z]+(?:\([^)]+\))?!?:\s*\S/;

// Keep the subject line plus the bullet body: a multi-change commit is not
// complete without its list. Anything not already bulleted becomes one.
export function cleanMessage(text) {
  let s = text.trim()
    .replace(/^```(?:text|markdown)?\s*/i, '')
    .replace(/```$/, '')
    .trim();
  const lines = s.split(/\r?\n/).map((l) => l.trim());
  // Skip a preamble line if the model added one; prefer the real header.
  let headerIdx = lines.findIndex((l) => COMMIT_HEADER.test(l));
  if (headerIdx < 0) headerIdx = lines.findIndex((l) => l);
  if (headerIdx < 0) return '';
  const header = lines[headerIdx].replace(/^["'`“”「」]|["'`“”「」]$/g, '').trim();
  const body = [];
  for (const line of lines.slice(headerIdx + 1)) {
    if (!line) continue;
    body.push(/^[-*]\s+/.test(line) ? line.replace(/^[-*]\s+/, '- ') : `- ${line}`);
  }
  return body.length ? `${header}\n\n${body.join('\n')}` : header;
}

// The model THIS conversation is actually using, not the profile default.
function currentRouteOf(agent, models) {
  try {
    const cfg = agent?.session?.requestHeader?.()?.config;
    if (cfg?.provider && cfg?.model) return { provider: cfg.provider, model: cfg.model };
  } catch {}
  try {
    const o = agent?.options;
    if (o?.provider && o?.model) return { provider: o.provider, model: o.model };
  } catch {}
  const sel = models?.currentSelection?.();
  if (sel?.provider && sel?.model) return { provider: sel.provider, model: sel.model };
  return undefined;
}

// Lowest available reasoning effort: a one-line commit message needs no deep thinking.
async function lowestEffort(llm, route) {
  if (typeof llm.resolveModelInfo !== 'function') return undefined;
  const info = await Promise.resolve(llm.resolveModelInfo(route.provider, route.model)).catch(() => undefined);
  const efforts = info?.reasoning?.efforts;
  if (!Array.isArray(efforts)) return undefined;
  let best;
  let bestRank = Infinity;
  for (const entry of efforts) {
    const id = typeof entry === 'string' ? entry : entry?.id;
    const rank = EFFORT_RANK.indexOf(id);
    if (rank >= 0 && rank < bestRank) { best = id; bestRank = rank; }
  }
  return best;
}

async function generateMessage(ctx, agent, diff, signal) {
  const llm = ctx.get('llm');
  if (!llm) throw new Error('当前环境缺少 llm 服务');
  const route = currentRouteOf(agent, ctx.get('agentDefaultModel'));
  if (!route) throw new Error('未确定当前会话模型，请先在设置中选择模型');
  const effort = await lowestEffort(llm, route);

  let text = '';
  for await (const chunk of llm.stream({
    provider: route.provider,
    model: route.model,
    ...(effort ? { reasoningEffort: effort } : {}),
    system: SYSTEM,
    messages: [{ role: 'user', content: [{ type: 'text', text: `以下是暂存的 git diff，请据此生成提交信息：\n\n${diff}` }] }],
    maxTokens: 1024,
    signal,
  })) {
    if (chunk.type === 'text-delta') text += chunk.text;
    if (chunk.type === 'finish' && (chunk.reason?.kind === 'error' || chunk.reason?.kind === 'aborted')) {
      throw new Error(`AI 生成失败: ${chunk.reason.failure?.message ?? chunk.reason.kind}`);
    }
  }
  const message = cleanMessage(text);
  if (!message) throw new Error('AI 没有返回可用的提交信息');
  return message;
}

// Core services must exist before this plugin loads; llm/agentDefaultModel are
// resolved lazily at call time so the plugin still loads if a route is absent.
export const inject = ['subprocess', 'tools', 'userQuestions', 'workingDirectory'];

export function apply(ctx) {
  const sub = ctx.subprocess;
  const tools = ctx.tools;
  const questions = ctx.userQuestions;
  const wd = ctx.workingDirectory;

  async function commitFlow(agent, signal) {
    const cwd = wd ? await wd.ensure(agent, signal) : process.cwd();
    if (!(await isGitRepo(sub, cwd, signal))) {
      throw new Error(`当前目录不是 git 仓库：${cwd}`);
    }
    const diff = await git(sub, cwd, ['diff', '--cached', '--no-color'], signal);
    if (!diff.trim()) return '暂存区没有改动，请先 git add。';

    const promptDiff = diff.length > MAX_DIFF_CHARS
      ? diff.slice(0, MAX_DIFF_CHARS) + '\n…(diff 过长，已截断)'
      : diff;
    const message = await generateMessage(ctx, agent, promptDiff, signal);

    const answer = await questions.ask({
      agent,
      signal,
      questions: [{
        id: 'action',
        header: 'AI 提交',
        question: `AI 生成的提交信息：\n\n${message}\n\n要执行什么操作？`,
        options: [
          { label: '提交并推送', description: 'git commit 然后 git push' },
          { label: '仅提交', description: '只执行 git commit' },
          { label: '取消', description: '不做任何改动' },
        ],
      }],
    });
    const choice = answer.answers.find((a) => a.id === 'action')?.selected?.[0];
    if (choice !== '提交并推送' && choice !== '仅提交') return '已取消，未提交。';

    await git(sub, cwd, ['commit', '-m', message], signal);
    if (choice === '提交并推送') {
      try {
        await git(sub, cwd, ['push'], signal);
      } catch (err) {
        // The commit already landed; say so, or the failure reads like nothing happened.
        const detail = err instanceof Error ? err.message : String(err);
        return `已提交（推送失败）：${message}\n\n${detail}`;
      }
      return `已提交并推送：${message}`;
    }
    return `已提交（未推送）：${message}`;
  }

  // raw error -> what the user can actually do about it
  function explain(message) {
    if (/不是 git 仓库|unknown option cached|not a git repository/i.test(message)) {
      return '请把会话工作目录切到那个 git 仓库再重试。';
    }
    if (/未配置默认模型|未确定当前会话模型|缺少 llm 服务/.test(message)) {
      return '先在 DSH 设置里选一个默认模型，再重试。';
    }
    if (/暂存区没有改动/.test(message)) return '先 git add 要提交的改动。';
    if (/Permission denied|Authentication failed|Could not read from remote/i.test(message)) {
      return '提交已经成功，只是推送失败。检查本机 git 凭据（SSH key 或 PAT）。';
    }
    return '';
  }

  async function safeFlow(agent, signal) {
    try {
      return await commitFlow(agent, signal);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const hint = explain(message);
      return hint ? `失败：${message}\n\n${hint}` : `失败：${message}`;
    }
  }

  const offTool = tools.register({
    name: 'aicommit',
    description: '分析当前仓库暂存区的 diff，用 AI 生成中文 Conventional Commit 提交信息（type(scope): 中文描述），然后让用户确认是否提交以及是否推送到远程。使用说明见 ai-commit 技能。',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: String(value) }],
    },
    execute: async (_args, exec) => safeFlow(exec.agent, exec.signal),
  });

  ctx.effect(() => () => {
    offTool();
  });
}
