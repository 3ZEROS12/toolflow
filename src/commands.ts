import type { ExtensionAPI, ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import type { AutocompleteItem } from "@earendil-works/pi-tui";
import { composeComboRecipes } from "./composer.js";
import {
  activateRequestedTools,
  asToolHost,
  restoreToolFlowActivations,
  syncToolFlowStatusBar,
} from "./gate.js";
import { collectCapabilityInventory } from "./inventory.js";
import { saveToolFlowEnabled } from "./storage.js";
import type { ComboRecipe, ToolFlowSessionState } from "./types.js";
import { openToolFlowWorkbench, pickComboRecipe, renderInventoryListText } from "./ui.js";

const SUBCOMMANDS: readonly { name: string; description: string }[] = [
  { name: "on", description: "Enable ToolFlow advisory radar (default, non-blocking)" },
  { name: "strict", description: "Enable strict planning gate before mutating/shell tools" },
  { name: "off", description: "Disable ToolFlow and clear toolflow badge" },
  { name: "toggle", description: "Toggle ToolFlow on or off" },
  { name: "status", description: "Show mode status, inventory counts, and current combo" },
  { name: "list", description: "List discovered tools, skills, MCP servers, and dormant tools" },
  { name: "activate", description: "Pick or activate dormant/deferred tools by name" },
  { name: "compose", description: "Plan and launch a combo workflow (/toolflow compose <task>)" },
  { name: "reset", description: "Clear active combo plan and restore initial tool set" },
  { name: "help", description: "Explain how ToolFlow works and show commands" },
];

export const TOOLFLOW_HELP_TEXT = [
  "ToolFlow - Skill & Tool Synergy Orchestrator",
  "",
  "How it works automatically:",
  "  ToolFlow runs in gentle advisory radar mode by default on substantive tasks,",
  "  surfacing complementary skills/tools without blocking tool calls. Run",
  "  /toolflow strict to enforce a toolflow(action='plan') step before mutations.",
  "",
  "Commands & Agent controls:",
  "  /toolflow                 Open interactive Toolbox & Synergy Workbench",
  "  /toolflow compose <task>  Generate and launch a tailored tool+skill combo",
  "  /toolflow on | off        Enable advisory radar (default) or disable ToolFlow",
  "  /toolflow strict          Enable opt-in strict planning gate before edits/shell",
  "  /toolflow toggle          Switch ToolFlow on or off",
  "  /toolflow activate [name] Interactive picker (or name) for dormant/deferred tools",
  "  /toolflow list | status   Inspect tools, skills, MCP servers, and active combo",
  "  /toolflow reset           Restore pre-toolflow active tools and clear current plan",
  "  /toolflow help (?)        Show this guide (or ask the agent: 'turn off toolflow')",
].join("\n");

function applyToggle(
  pi: ExtensionAPI,
  ctx: ExtensionCommandContext,
  state: ToolFlowSessionState,
  cwd: string,
  nextEnabled: boolean,
  nextStrict = false
): void {
  state.enabled = nextEnabled;
  state.strict = nextEnabled && nextStrict;
  saveToolFlowEnabled(nextEnabled, state.strict);
  if (!nextEnabled) {
    state.requiresPlan = false;
    state.plannedThisRun = false;
    state.currentPlan = null;
    syncToolFlowStatusBar(ctx, state);
    ctx.ui?.notify?.("ToolFlow disabled.", "info");
    return;
  }
  if (!state.strict) {
    state.requiresPlan = false;
  }
  const inventory = collectCapabilityInventory(pi, cwd);
  syncToolFlowStatusBar(ctx, state, inventory);
  ctx.ui?.notify?.(
    state.strict ? "ToolFlow strict gate enabled." : "ToolFlow advisory radar enabled.",
    "info"
  );
}

function launchComboRecipe(
  pi: ExtensionAPI,
  ctx: ExtensionCommandContext,
  state: ToolFlowSessionState,
  cwd: string,
  goal: string,
  recipe: ComboRecipe
): void {
  const host = asToolHost(pi);
  const inventory = collectCapabilityInventory(pi, cwd);
  const activated = activateRequestedTools(host, state, recipe.activateTools, inventory);

  state.runId += 1;
  state.requiresPlan = true;
  state.plannedThisRun = true;
  state.suppressNextGateReset = true;
  state.currentPlan = {
    runId: state.runId,
    goal,
    rationale: recipe.strategy,
    combo: recipe.steps,
    activatedTools: activated,
    skillPaths: [],
    createdAt: Date.now(),
  };

  const refreshed = collectCapabilityInventory(pi, cwd);
  syncToolFlowStatusBar(ctx, state, refreshed);

  if (typeof pi.sendUserMessage === "function") {
    pi.sendUserMessage(recipe.kickoffPrompt);
  } else {
    ctx.ui?.notify?.(recipe.kickoffPrompt, "info");
  }
}

export function getToolFlowCompletions(
  argumentPrefix: string,
  dormantToolNames: readonly string[] = []
): AutocompleteItem[] | null {
  const trimmed = argumentPrefix.trimStart();
  const trailingSpace = /\s$/.test(trimmed);
  const parts = trimmed.trim().split(/\s+/).filter(Boolean);

  if (parts.length === 0 || (parts.length === 1 && !trailingSpace)) {
    const lower = (parts[0] || "").toLowerCase();
    const items = SUBCOMMANDS.filter((c) => !lower || c.name.startsWith(lower)).map((c) => ({
      value: c.name,
      label: c.name,
      description: c.description,
    }));
    return items.length > 0 ? items : null;
  }

  if (parts[0]?.toLowerCase() === "activate" && dormantToolNames.length > 0) {
    const q = (trailingSpace ? "" : parts[parts.length - 1] || "").toLowerCase();
    const head = trailingSpace ? parts : parts.slice(0, -1);
    const matches = dormantToolNames
      .filter((name) => !q || name.toLowerCase().includes(q))
      .map((name) => ({
        value: [...head, name].join(" "),
        label: name,
        description: "dormant tool",
      }));
    return matches.length > 0 ? matches : null;
  }

  return null;
}

export interface AutocompleteProviderLike {
  triggerCharacters?: string[];
  getSuggestions(
    lines: string[],
    cursorLine: number,
    cursorCol: number,
    options: { signal: AbortSignal; force?: boolean }
  ): Promise<{ items: AutocompleteItem[]; prefix: string } | null> | { items: AutocompleteItem[]; prefix: string } | null;
  applyCompletion(
    lines: string[],
    cursorLine: number,
    cursorCol: number,
    item: AutocompleteItem,
    prefix: string
  ): { lines: string[]; cursorLine: number; cursorCol: number };
  shouldTriggerFileCompletion?(lines: string[], cursorLine: number, cursorCol: number): boolean;
}

export function createToolFlowAutocompleteProvider(
  pi: ExtensionAPI,
  getCwd: () => string,
  current: AutocompleteProviderLike
): AutocompleteProviderLike {
  return {
    ...(current.triggerCharacters ? { triggerCharacters: current.triggerCharacters } : {}),
    async getSuggestions(lines, cursorLine, cursorCol, options) {
      if (cursorLine === 0 && options.force) {
        const commandText = (lines[cursorLine] ?? "").slice(0, cursorCol).trimStart();
        if (commandText.startsWith("/toolflow ")) {
          const argPrefix = commandText.slice("/toolflow ".length);
          const dormant = collectCapabilityInventory(pi, getCwd()).dormantTools.map((d) => d.name);
          const items = getToolFlowCompletions(argPrefix, dormant);
          if (items && items.length > 0) return { items, prefix: argPrefix };
        }
      }
      return current.getSuggestions(lines, cursorLine, cursorCol, options);
    },
    applyCompletion(lines, cursorLine, cursorCol, item, prefix) {
      return current.applyCompletion(lines, cursorLine, cursorCol, item, prefix);
    },
    ...(current.shouldTriggerFileCompletion
      ? { shouldTriggerFileCompletion: (lines, cursorLine, cursorCol) => current.shouldTriggerFileCompletion!(lines, cursorLine, cursorCol) }
      : {}),
  };
}

export function registerToolFlowCommand(
  pi: ExtensionAPI,
  getCwd: () => string,
  setCwd: (cwd: string) => void,
  state: ToolFlowSessionState
): void {
  if (typeof pi.registerCommand !== "function") return;

  pi.registerCommand("toolflow", {
    description: "ToolFlow strict synergy gate & workbench (/toolflow for UI, /toolflow help for guide)",
    getArgumentCompletions: (prefix: string) => {
      const dormant = collectCapabilityInventory(pi, getCwd()).dormantTools.map((d) => d.name);
      return getToolFlowCompletions(prefix, dormant);
    },
    handler: async (args: string, ctx: ExtensionCommandContext) => {
      const cwd = ctx.cwd || getCwd();
      setCwd(cwd);
      const trimmed = (args || "").trim();
      const lower = trimmed.toLowerCase();

      if (lower === "help" || lower === "--help" || lower === "-h" || lower === "?" || lower === "guide") {
        ctx.ui?.notify?.(TOOLFLOW_HELP_TEXT, "info");
        return;
      }

      if (lower === "on" || lower === "enable" || lower === "radar" || lower === "advisory") {
        applyToggle(pi, ctx, state, cwd, true, false);
        return;
      }

      if (lower === "strict" || lower === "strict on") {
        applyToggle(pi, ctx, state, cwd, true, true);
        return;
      }

      if (lower === "strict off") {
        applyToggle(pi, ctx, state, cwd, true, false);
        return;
      }

      if (lower === "off" || lower === "disable") {
        applyToggle(pi, ctx, state, cwd, false, false);
        return;
      }

      if (lower === "toggle") {
        applyToggle(pi, ctx, state, cwd, !state.enabled, state.strict);
        return;
      }

      if (lower === "reset") {
        const restored = restoreToolFlowActivations(asToolHost(pi), state);
        state.requiresPlan = false;
        state.plannedThisRun = false;
        state.currentPlan = null;
        state.lastIntentKey = "";
        state.suppressNextGateReset = false;
        state.blockedAttempts = 0;
        const inventory = collectCapabilityInventory(pi, cwd);
        syncToolFlowStatusBar(ctx, state, inventory);
        ctx.ui?.notify?.(
          restored
            ? "ToolFlow run cleared and initial active tools restored."
            : "ToolFlow run cleared.",
          "info"
        );
        return;
      }

      const inventory = collectCapabilityInventory(pi, cwd);

      if (lower === "list" || lower === "inventory") {
        ctx.ui?.notify?.(renderInventoryListText(inventory, state), "info");
        return;
      }

      if (lower === "status") {
        const extraCount = inventory.entries.filter((e) => !e.isBaseline).length;
        const planSummary = state.currentPlan
          ? `${state.currentPlan.goal} (${state.currentPlan.combo.map((c) => c.capability).join(" -> ")})`
          : "(none committed in this run)";
        ctx.ui?.notify?.(
          [
            `ToolFlow Status: ${!state.enabled ? "OFF" : state.strict ? "ON (strict)" : "ON (radar)"}`,
            `Capabilities: ${extraCount} non-baseline (${inventory.dormantTools.length} dormant) | MCP servers: ${inventory.mcpServers.length}`,
            `Active combo: ${planSummary}`,
            `Blocked premature mutations this session: ${state.blockedAttempts}`,
            "Tip: run /toolflow for workbench, /toolflow strict for planning gate, or /toolflow off to disable.",
          ].join("\n"),
          "info"
        );
        return;
      }

      if (lower === "activate" || lower.startsWith("activate ")) {
        let targets = trimmed.slice("activate".length).trim().split(/\s+/).filter(Boolean);
        if (targets.length === 0) {
          const dormantNames = inventory.dormantTools.map((d) => d.name);
          if (dormantNames.length === 0) {
            ctx.ui?.notify?.("No dormant tools are currently registered.", "info");
            return;
          }
          if (ctx.hasUI && typeof ctx.ui?.select === "function") {
            const labels = inventory.dormantTools.map((d) => `${d.name} — ${d.description}`);
            const picked = await ctx.ui.select("ToolFlow: activate dormant tool", labels);
            if (!picked) return;
            targets = [picked.split(/\s+—\s+/)[0].trim()];
          } else {
            ctx.ui?.notify?.(`Dormant tools available: ${dormantNames.join(", ")}. Run /toolflow activate <name>.`, "info");
            return;
          }
        }
        const activated = activateRequestedTools(asToolHost(pi), state, targets, inventory);
        const refreshed = collectCapabilityInventory(pi, cwd);
        syncToolFlowStatusBar(ctx, state, refreshed);
        ctx.ui?.notify?.(
          activated.length > 0
            ? `Activated: ${activated.join(", ")}`
            : `No dormant tool matched: ${targets.join(", ")}`,
          activated.length > 0 ? "info" : "warning"
        );
        return;
      }

      let goalToCompose = trimmed;
      const composeMatch = trimmed.match(/^(?:compose|plan|run)\b\s*(.*)$/i);
      if (composeMatch) {
        goalToCompose = composeMatch[1].trim();
        if (!goalToCompose) {
          if (ctx.hasUI && typeof ctx.ui?.input === "function") {
            goalToCompose = ((await ctx.ui.input("ToolFlow: describe task goal", "e.g., review UI and update docs")) || "").trim();
          }
          if (!goalToCompose) {
            ctx.ui?.notify?.("Usage: /toolflow compose <task> (or run /toolflow for the workbench).", "warning");
            return;
          }
        }
      } else if (trimmed && !/\s/.test(trimmed) && /^[\x20-\x7e]+$/.test(trimmed)) {
        ctx.ui?.notify?.(
          `Unknown subcommand "${trimmed}". Run /toolflow help, or /toolflow compose <task> to plan a workflow.`,
          "warning"
        );
        return;
      }

      if (!goalToCompose) {
        const boardResult = await openToolFlowWorkbench(ctx, inventory, state, {
          onToggleGate: () => {
            state.enabled = !state.enabled;
            if (!state.enabled) state.strict = false;
            saveToolFlowEnabled(state.enabled, state.strict);
            if (!state.enabled) {
              state.requiresPlan = false;
              state.plannedThisRun = false;
              state.currentPlan = null;
            }
            syncToolFlowStatusBar(ctx, state, collectCapabilityInventory(pi, cwd));
            return state.enabled;
          },
          onActivateTool: (toolName: string) => {
            const added = activateRequestedTools(
              asToolHost(pi),
              state,
              [toolName],
              collectCapabilityInventory(pi, cwd)
            );
            syncToolFlowStatusBar(ctx, state, collectCapabilityInventory(pi, cwd));
            return added.length > 0;
          },
          onRefreshInventory: () => collectCapabilityInventory(pi, cwd),
        });

        if (boardResult.action !== "compose") return;
        goalToCompose = boardResult.goal;
      }

      const recipes = await composeComboRecipes(goalToCompose, inventory, ctx);
      const selected = await pickComboRecipe(ctx, goalToCompose, recipes);
      if (!selected) return;

      launchComboRecipe(pi, ctx, state, cwd, goalToCompose, selected);
    },
  });
}
