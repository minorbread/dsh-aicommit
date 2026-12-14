# dsh-aicommit

一个 [DeepSeek Harness](https://github.com/)（DSH）插件：读取当前 git 仓库的**暂存区 diff**，用 AI 生成 Conventional Commit 提交信息，弹窗让你确认后执行 `git commit`，可选 `git push`。

参考 [di-sukharev/opencommit](https://github.com/di-sukharev/opencommit) 的思路，做成 DSH 原生插件。

## 功能

- 只对**已暂存**（`git add` 过）的改动生成提交信息，不碰未暂存内容
- 调用当前 profile 配置的**默认模型**生成一条 `type(scope): subject` 格式的提交信息
- 生成后弹出确认卡片，三个选项：**提交并推送** / **仅提交** / **取消**
- 所有 git 操作走 DSH 的 subprocess 服务（argv 数组，不经 shell），异常会带 exit code 和 stderr 返回

## 安装

DSH 的插件通过 `plugin_manager` 安装到本地目录，不支持直接填 GitHub URL。先 clone 再装：

```bash
git clone https://github.com/minorbread/dsh-aicommit.git
```

然后在 DSH 对话里说：

> 安装本地 bundle `dsh-aicommit` 目录

（等价于调用 `plugin_manager` 的 `install_bundle`，target 指向 clone 出来的目录）

装完**刷新 Web GUI 页面**让技能目录缓存更新。若重装了同名插件，先移除旧的 bundle 再装。

## 使用

本插件**不注册斜杠命令**，能力通过技能暴露：模型看到 `ai-commit` 技能后，按技能说明调用 `aicommit` 工具。

直接用日常说法即可，模型会自动带上技能：

- 「提交暂存区」「AI 提交」「生成提交信息并推送」

技能的发现与下发由 DSH 的 `ctx.skills` 负责，`skills/ai-commit/SKILL.md` 是唯一真源（技能名、描述都在其 frontmatter 里）。

运行结果不是聊天消息，而是**输入框上方的通知条 + 确认卡片**，别当成没反应。会话销毁后结果只留在 console 里。

## 前提

- 当前会话打开的是 **git 仓库**（`C:\...\jjmn` 这类非 git 目录会报 `git diff unknown option`）
- 已经 `git add` 过要提交的改动（暂存区为空会提示「暂存区没有改动」）
- 在 DSH 设置里**配置好默认模型**（用 `llm` + `agentDefaultModel` 服务）
- 选「提交并推送」时仓库要配好 remote；推送的认证由本机 git 配置（HTTPS PAT 或 SSH key）负责

## 工作流程

```
git diff --cached --no-color
        ↓  (超过 12000 字符自动截断)
llm.stream(默认模型) → 一条 Conventional Commit 信息
        ↓
userQuestions.ask(提交并推送 / 仅提交 / 取消)
        ↓
git commit -m <message>   → 可选 git push
```

## 常见问题

**说了「提交暂存区」但模型没调用工具？**
确认插件已加载、且刷新过 GUI 页面（技能目录是会话级缓存）；必要时直接点名技能「用 ai-commit 技能提交」。留意通知条而非聊天区。

**报 `git diff 失败 (exit 129): unknown option cached`？**
当前目录不是 git 仓库（`git diff` 走了 `--no-index` 分支）。切到真正的仓库再试。

**报「未配置默认模型」？**
去 DSH 设置里选一个默认模型；插件不自带模型，走的是 profile 的默认模型。

**推送失败 `Permission denied (publickey)` / `Authentication failed`？**
是本机 git 凭据问题，与插件无关。GitHub 需要把 SSH 公钥加到 GitHub，或用带 `repo` 权限的 PAT 走 HTTPS。

## 文件结构

| 文件 | 作用 |
| --- | --- |
| `index.js` | Host 插件主体：注册 `aicommit` 工具、git 流程、AI 生成 |
| `skills/ai-commit/SKILL.md` | 技能本体：何时用、怎么调、失败怎么读（技能唯一真源） |
| `cordis.patch.yml` | bundle patch：插入 `ai-commit` 插件行 + 文件系统技能提供方 |
| `package.json` | bundle 清单，声明 patch、`skills` 与导出资源 |
| `selfcheck.mjs` | 自检：`node selfcheck.mjs`，校验技能与接线没被改坏 |
| `locale/en.json`、`locale/zh.json` | 插件管理器里显示的中英文标题/描述 |
| `icon.svg` | 图标 |
