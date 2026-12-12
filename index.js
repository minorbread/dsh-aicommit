// Host half of @local/ai-commit.
// Flow: git diff --cached -> AI (configured default model) -> user confirms -> git commit / push.
// Every git call goes through the abstract subprocess service (no shell, argv arrays only).

const SYSTEM = [
  'You are a git commit message generator.',
  'Reply with ONLY one line: a Conventional Commit message in the form "type(scope): subject".',
  'Allowed types: feat, fix, docs, style, refactor, perf, test, build, ci, chore, revert.',
  'No markdown, no quotes, no explanation, no trailing period.',
].join(' ');

const MAX_DIFF_CHARS = 12000;
const COLLECT = { maxBytes: 400000, spill: { maxBytes: 400000 } };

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
    throw new Error(`git ${args[0]} 失败 (exit ${outcome.exitCode}): ${(stderr || stdout).trim()}`);
  }
  return stdout;
}

function cleanMessage(text) {
  let s = text.trim()
    .replace(/^```(?:text|markdown)?\s*/i, '')
    .replace(/```$/, '')
    .trim();
  s = s.split(/\r?\n/).map((l) => l.trim()).find(Boolean) ?? '';
  return s.replace(/^["'`]|["'`]$/g, '').trim();
}

async function generateMessage(ctx, diff, signal) {
  const llm = ctx.get('llm');
  const models = ctx.get('agentDefaultModel');
  if (!llm || !models) throw new Error('当前环境缺少 llm 服务或默认模型设置');
  const sel = models.currentSelection();
  if (!sel?.provider || !sel?.model) throw new Error('未配置默认模型，请先在设置中选择模型');

  let text = '';
  for await (const chunk of llm.stream({
    provider: sel.provider,
    model: sel.model,
    system: SYSTEM,
    messages: [{ role: 'user', content: [{ type: 'text', text: `以下是暂存的 git diff，请据此生成提交信息：\n\n${diff}` }] }],
    maxTokens: 200,
    signal,
  })) {
    if (chunk.type === 'text-delta') text += chunk.text;
    if (chunk.type === 'finish' && (chunk.reason.kind === 'error' || chunk.reason.kind === 'aborted')) {
      throw new Error(`AI 生成失败: ${chunk.reason.failure?.message ?? chunk.reason.kind}`);
    }
  }
  const message = cleanMessage(text);
  if (!message) throw new Error('AI 没有返回可用的提交信息');
  return message;
}

// Core services must exist before this plugin loads; llm/agentDefaultModel are
// resolved lazily at call time so the plugin still loads if a route is absent.
export const inject = ['subprocess', 'commands', 'tools', 'userQuestions', 'workingDirectory'];

export function apply(ctx) {
  const sub = ctx.subprocess;
  const commands = ctx.commands;
  const tools = ctx.tools;
  const questions = ctx.userQuestions;
  const wd = ctx.workingDirectory;

  async function commitFlow(agent, signal) {
    const cwd = wd ? await wd.ensure(agent, signal) : process.cwd();
    const diff = await git(sub, cwd, ['diff', '--cached', '--no-color'], signal);
    if (!diff.trim()) return '暂存区没有改动，请先 git add。';

    const promptDiff = diff.length > MAX_DIFF_CHARS
      ? diff.slice(0, MAX_DIFF_CHARS) + '\n…(diff 过长，已截断)'
      : diff;
    const message = await generateMessage(ctx, promptDiff, signal);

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
      await git(sub, cwd, ['push'], signal);
      return `已提交并推送：${message}`;
    }
    return `已提交（未推送）：${message}`;
  }

  async function safeFlow(agent, signal) {
    try {
      return await commitFlow(agent, signal);
    } catch (err) {
      return `失败：${err instanceof Error ? err.message : String(err)}`;
    }
  }

  const offCommand = commands.register({
    name: 'aicommit',
    description: '根据暂存区 diff 用 AI 生成提交信息，确认后提交并可选推送',
    handler: async (inv) => {
      const text = await safeFlow(inv.agent, inv.signal);
      return { kind: text.startsWith('失败：') ? 'error' : 'success', text };
    },
  });

  const offTool = tools?.register({
    name: 'aicommit',
    description: '分析当前仓库暂存区的 diff，用 AI 生成 Conventional Commit 提交信息，然后让用户确认是否提交以及是否推送到远程。',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: String(value) }],
    },
    execute: async (_args, exec) => safeFlow(exec.agent, exec.signal),
  });

  ctx.effect(() => () => {
    offCommand();
    offTool?.();
  });
}
