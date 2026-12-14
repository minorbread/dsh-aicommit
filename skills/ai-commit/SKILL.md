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
2. Report the returned text to the user verbatim — it is the outcome (committed,
   cancelled, or the reason it failed). The result arrives as a notification and
   a confirmation card above the input box, not as a chat message.

## Do not

- Do not compose the commit message yourself: the tool enforces
  `type(scope): subject` and the allowed type list.
- Do not run `git commit` / `git push` directly — that skips the confirmation card.
- Do not retry on `暂存区没有改动`; tell the user to `git add` first.

## Failures

| Message | Meaning |
| --- | --- |
| `git diff 失败 ... unknown option cached` | workspace is not a git repo |
| `未配置默认模型` | pick a default model in DSH settings first |
| `Permission denied (publickey)` / `Authentication failed` | local git credentials for the push step only — the commit already landed |
