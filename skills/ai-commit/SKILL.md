---
name: ai-commit
description: >
  Generate a Conventional Commit message from the staged diff, confirm it, then
  commit and optionally push. Use when the user asks to commit staged changes,
  wants an AI-written commit message, or says "ai commit". 中文触发：AI 提交、
  提交暂存区、生成提交信息、提交并推送。
whenToUse: >
  The user wants a commit produced from what is already staged (`git add`-ed).
  Not for unstaging, amending, rebasing, or reviewing diffs.
---

The `aicommit` tool runs the whole flow: it reads `git diff --cached`, asks the
configured default model for one Conventional Commit line, shows a confirmation
card (提交并推送 / 仅提交 / 取消), then runs `git commit` and optionally `git push`.

Call that tool instead of writing the message yourself.

## Steps

1. Call `aicommit` with no arguments.
2. 工具返回提交结果（成功时包含生成的提交信息）。把结果直接告诉用户：
   - 以 `已提交` 开头 → 提交成功，把这条提交信息给用户看。
   - 以 `已提交（推送失败）` 开头 → **提交已经成功**，只是推送失败。如实说明，别让用户以为要重新提交。
   - 以 `失败：` 开头 → 失败。转述原因，再给出工具附带的处理建议。

用户同时会在输入框上方看到通知条和确认卡片，不需要你在聊天里重复描述界面。

## Do not

- 不要把本技能的指令、你的思考过程或「我应该…」这类句子写进回答。只输出工具返回的结果。
- 不要自己编提交信息：类型和格式由工具强制。
- 不要直接跑 `git commit` / `git push`：那会跳过确认卡片。
- 返回 `暂存区没有改动` 时不要重试，提示用户先 `git add`。

## Failures

| Message | Meaning |
| --- | --- |
| `git diff 失败 ... unknown option cached` | workspace is not a git repo |
| `未配置默认模型` / `未确定当前会话模型` | pick a model in DSH settings first |
| `Permission denied (publickey)` / `Authentication failed` | local git credentials for the push step only — the commit already landed |
| 工具 `aicommit` 不存在 / no such tool | 插件没启用：见下面「工具不存在」 |

## 工具不存在

如果根本没有 `aicommit` 工具可调，说明插件没加载，不要尝试用 `git` 命令代替。
告诉用户去 DSH 插件管理里确认 `@local/ai-commit` 已安装**且已启用**，
装完刷新页面（技能与工具目录是会话级缓存）。
