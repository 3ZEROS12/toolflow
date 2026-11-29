<p align="center">
  <img src="assets/hero-en.svg" alt="ToolFlow banner" width="100%" />
</p>

<h1 align="center">toolflow</h1>

<p align="center">
  <strong>Skill &amp; tool synergy orchestrator for Pi Coding Agent</strong>
</p>

<p align="center">
  <a href="https://opensource.org/licenses/MIT"><img src="https://img.shields.io/badge/License-MIT-7fbbb3?style=flat-square" alt="License: MIT" /></a>
  <img src="https://img.shields.io/badge/Tests-13%20Pass-a7c080?style=flat-square" alt="Tests: 13 Pass" />
  <img src="https://img.shields.io/badge/Pi_SDK-1.7%2B-d3c6aa?style=flat-square" alt="Pi SDK 1.7+" />
</p>

<p align="center">
  English | <a href="README_zh.md">简体中文</a>
</p>

---

## What It Solves

When a [Pi](https://github.com/earendil-works/pi) environment has dozens of skills, extension tools, and deferred MCP servers installed, models often grab the first familiar tool (`read`, `bash`, or one skill) and rush linearly to completion. `toolflow` scans what is actually registered at runtime (`getAllTools`, `getCommands`, `getMcpServers`) and enforces a quick composition step before file mutations, helping models combine complementary tools and letting users discover how their installed toolbox fits together.

## Core Behavior

- **Live capability inventory**: Groups installed tools, skills (`SKILL.md`), prompts, MCP tools, and dormant (`deferred` / `codemode`) tools into **Scout**, **Craft**, **Execute**, and **Verify** roles.
- **Pre-flight synergy radar**: On each new substantive task, surfaces relevant cross-role companions via `before_agent_start` `message` without altering `systemPrompt`, keeping prompt caches intact.
- **Strict by default (opt-out ready)**: Allows read-only inspection (`read`, `grep`, `find`, `ls`, `readOnlyHint` tools) immediately, while pausing mutating/shell tools until the model calls `toolflow` (`action: "plan"`). Dormant tools named in the plan are activated automatically. Run `/toolflow off` at any time to disable gating.
- **Interactive workbench & recipes**: Run `/toolflow` to browse capabilities by role or activate dormant tools; run `/toolflow <task>` to draft and launch tailored multi-tool combo recipes.

## Commands & Config

```bash
pi install npm:toolflow
```

| Command | Behavior |
| :--- | :--- |
| `/toolflow` | Open interactive capability workbench (press `?` inside for guide) |
| `/toolflow compose <task>` | Compose and run a tool+skill combo recipe |
| `/toolflow on \| off` | Enable (default) or disable strict gating cleanly |
| `/toolflow activate [name]` | Interactive picker (or name) for dormant/deferred tools |
| `/toolflow list \| status` | Print inventory or gate status (`/toolflow help` for full guide) |
| `/toolflow reset` | Clear active combo plan and restore pre-toolflow active tools |

You can also ask the agent in plain chat (`"show toolflow status"`, `"turn off toolflow"`, `"activate browser tools"`) — the `toolflow` tool supports `status`, `on`, `off`, `survey`, `plan`, and `activate`.

Preference overrides (`enabled: false`) live in `~/.pi/agent/toolflow.json` (respecting `PI_CODING_AGENT_DIR` and isolated under `NODE_TEST_CONTEXT`) and are removed automatically when set back `on`. If `pi-anchor` is installed, active anchors for the current repository are surfaced alongside inventory suggestions.

## Development

Requires `@earendil-works/pi-coding-agent` and `@earendil-works/pi-tui` (`>= 1.7.0`):

```bash
npm install
npm run check
```

Released under the [MIT License](LICENSE).
