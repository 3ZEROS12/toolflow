# TOOLFLOW AGENTS FIRMWARE

## 1. Package Metadata & Paths
- **Package**: `toolflow` | **Entry**: `src/index.ts` -> `dist/index.js` (built by `tsup`)
- **Flat module layout (`src/`)**:
  - `types.ts`, `storage.ts`, `width.ts` — domain contracts, isolated config (`toolflow.json`), read-only `~/.anchor/state.json` hints, and UAX #11 display clamping
  - `inventory.ts`, `matcher.ts`, `composer.ts` — live Pi 1.10 SDK discovery (`getAllTools`, `getActiveTools`, `getCommands`, `getMcpServers`, `getPendingNamespaces`), role classification (`scout`/`craft`/`execute`/`verify`), cross-role synergy selection, and fast/offline combo recipe composition
  - `gate.ts`, `tool.ts`, `ui.ts`, `commands.ts`, `extension.ts`, `index.ts` — strict default mutation gate, `toolflow` (`survey`/`plan`/`activate`/`status`/`on`/`off`) tool, `ctx.ui.custom()` workbench with `?` guide, `/toolflow` CLI with dormant completions + `addAutocompleteProvider` Tab fix, and Pi lifecycle wiring
- **Runtime storage**: `~/.pi/agent/toolflow.json` (written only when disabled; removed when `on`/default; isolated outside host home when `NODE_TEST_CONTEXT` is set). Read-only optional `ANCHOR_DIR/state.json` lookup.

## 2. Package Invariants
- **Zero Cold-Start Side Effects**: Importing `src/index.ts` never reads/writes disk or spawns processes.
- **Prompt-Cache Preservation**: `before_agent_start` returns `{ message }` (`customType: "toolflow-synergy"`, `display: false`) on substantive new tasks and never rewrites `event.systemPrompt`.
- **Strict by Default, Clean Opt-Out**: `enabled` defaults to `true`. On substantive runs before `toolflow` commits a `plan`, read-only tools (`read`, `grep`, `find`, `ls`, `tool_search`, `research` subagent, `readOnlyHint: true` tools) stay open while mutating/shell tools pause cleanly. `/toolflow off` removes gating, clears the badge, and persists `{ enabled: false }`.
- **Additive Dormant Tool Activation**: Activating `deferred`/`codemode` tools takes a pre-toolflow active snapshot so `/toolflow reset` restores cleanly without dropping core user tools.
- **Universal English Source**: `src/**` contains zero Han characters (`[\u4e00-\u9fa5]`).
- **Footer Badge Contract**: `setStatus("toolflow", ...)` emits concise `⌬ ...` status (`⌬ strict · N ready`, `⌬ await plan (...)`, or `⌬ N chained · a -> b -> c`) compatible with `pi-status-bar`.

## 3. Verification Commands
- `npm run check` — `tsc --noEmit`, `tsup` build, and full `node:test` suite (`tests/*.test.ts`).
- `npm run build` — `tsup` ESM/CJS/DTS bundle into `dist/`.
- `node ../../.scripts/fleet.mjs docs toolflow` — README style & badge metric check.
- `node ../../.scripts/fleet.mjs pack-check toolflow` — npm tarball hygiene dry-run.
