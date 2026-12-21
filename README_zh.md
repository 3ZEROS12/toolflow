<p align="center">
  <img src="assets/hero-en.svg" alt="ToolFlow banner" width="100%" />
</p>

<h1 align="center">toolflow</h1>

<p align="center">
  <strong>面向 Pi 的 Skill 与插件工具协同编排器</strong>
</p>

<p align="center">
  <a href="https://opensource.org/licenses/MIT"><img src="https://img.shields.io/badge/License-MIT-7fbbb3?style=flat-square" alt="License: MIT" /></a>
  <img src="https://img.shields.io/badge/Tests-16%20Pass-a7c080?style=flat-square" alt="Tests: 16 Pass" />
  <img src="https://img.shields.io/badge/Pi_SDK-1.10%2B-d3c6aa?style=flat-square" alt="Pi SDK 1.10+" />
</p>

<p align="center">
  <a href="README.md">English</a> | 简体中文
</p>

---

## 解决什么问题

当你在 [Pi](https://github.com/earendil-works/pi) 里装了很多 Skills、扩展插件和 MCP 服务时，模型常常习惯只顺手抓一个 `bash`、`read` 或单一 Skill 直接撸完，导致大半装备处于闲置或折叠状态；用户自己也很难记住每件工具该怎么配对。`toolflow` 直接向 Pi 1.10 运行时采集全部真实能力，在动手改代码前做一次轻量的跨工具搭配规划，帮你和模型把装好的插件组合用出更好的效果。

## 核心机制

- **实时能力盘点**：通过 `getAllTools`、`getCommands` 与 `getMcpServers` 动态采集已启用工具、沉睡（`deferred` / `codemode`）工具与 `SKILL.md`，按 **侦察（Scout）/ 专项（Craft）/ 执行（Execute）/ 验收（Verify）** 分类。
- **默认温和雷达推荐（不拦截）**：新任务到来时通过 `before_agent_start` 的独立 `message` 浮现互补能力提示，不改写 `systemPrompt`、也不拦截工具调用，完整保留 Prompt Cache；普通寒暄与短追问自动跳过。
- **可选严格护航门禁（`/toolflow strict`）**：开启后只读探查随时可用，首次修改文件或执行 Shell 前需先调用 `toolflow`（`action: "plan"`）选定工具组合（方案里提到的沉睡工具会自动激活）。可随时用 `/toolflow on` 切回温和模式或 `/toolflow off` 关闭。
- **交互工作台与组合配方**：直接输入 `/toolflow` 浏览并管理手头装备，或输入 `/toolflow <想法>` 现场生成并启动多工具串联方案。

## 安装与常用命令

```bash
pi install npm:toolflow
```

| 命令 | 说明 |
| :--- | :--- |
| `/toolflow` | 打开交互式能力工作台（按 `?` 查看用法说明） |
| `/toolflow compose <task>` | 基于当前已装装备生成并启动多工具组合方案 |
| `/toolflow on \| off` | 开启温和雷达推荐（默认）或关闭 `toolflow` |
| `/toolflow strict` | 开启严格规划门禁（首次修改/执行前需先 `plan`） |
| `/toolflow activate [name]` | 交互选择（或按名）唤醒沉睡的 `deferred` / `codemode` 工具 |
| `/toolflow list \| status` | 查看已发现的工具/Skills 或当前模式状态（`/toolflow help` 查看指南） |
| `/toolflow reset` | 清除当前组合计划并恢复初始活跃工具集 |

你也可以直接在对话里让 agent 控制（例如“查看 toolflow 状态”、“开启 toolflow 严格模式”、“关闭 toolflow”、“激活浏览器工具”），内置 `toolflow` 工具已支持 `status` / `on` / `strict` / `off` / `activate`。

模式配置保存在 `~/.pi/agent/toolflow.json`（遵守 `PI_CODING_AGENT_DIR` 与测试隔离），恢复默认 `on` 时会自动清理该文件；若工作区启用了 `pi-anchor`，活动便签也会一并呈现在盘点摘要中。

## 本地开发与校验

依赖 `@earendil-works/pi-coding-agent` 与 `@earendil-works/pi-tui`（`>= 1.10.0`）：

```bash
npm install
npm run check
```

基于 [MIT License](LICENSE) 开源。
