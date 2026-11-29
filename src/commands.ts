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
  { name: "on", description: "Enable strict tool & skill synergy gate (default)" },
  { name: "off", description: "Disable strict gate and clear toolflow badge" },
  { name: "toggle", description: "Toggle strict gate on or off" },
  { name: "status", description: "Show gate status, inventory counts, and current combo" },
  { name: "list", description: "List discovered tools, skills, MCP servers, and dormant tools" },
  { name: "activate", description: "Activate dormant/deferred tools by name" },
  { name: "reset", description: "Clear active combo plan and restore initial tool set" },
  { name: "help", description: "Show toolflow command help" },
];

export const TOOLFLOW_HELP_TEXT = [
  "ToolFlow — Skill & Tool Synergy Orchestrator",
  "",
  "Usage:",
  "  /toolflow                 Open interactive Toolbox & Synergy Workbench",
  "  /toolflow <task>          Generate and launch a tailored tool+skill combo",
  "  /toolflow on | off        Enable or disable strict synergy gate (default: on)",
  "  /toolflow toggle          Switch strict gate state",
  "  /toolflow list            Print installed tools, skills, MCPs, and dormant tools",
  "  /toolflow activate <name> Activate dormant/deferred tool(s)",
  "  /toolflow status          Show gate status and active combo plan",
  "  /toolflow reset           Reset run state and restore pre-toolflow active tools",
  "  /toolflow help            Print this help message",
].join("\n");

function applyToggle(
  pi: ExtensionAPI,
  ctx: ExtensionCommandContext,
  state: ToolFlowSessionState,
  cwd: string,
  nextEnabled: boolean
): void {
  state.enabled = nextEnabled;
  saveToolFlowEnabled(nextEnabled);
  if (!nextEnabled) {
    state.requiresPlan = false;
    state.plannedThisRun = false;
    state.currentPlan = null;
    syncToolFlowStatusBar(ctx, state);
    ctx.ui?.notify?.("ToolFlow strict gate disabled.", "info");
    return;
  }
  const inventory = collectCapabilityInventory(pi, cwd);
  syncToolFlowStatusBar(ctx, state, inventory);
  ctx.ui?.notify?.("ToolFlow strict gate enabled.", "info");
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

export function getToolFlowCompletions(argumentPrefix: string): AutocompleteItem[] | null {
  const trimmed = argumentPrefix.trimStart();
  if (trimmed.includes(" ")) return null;
  const lower = trimmed.toLowerCase();
  const items = SUBCOMMANDS.filter((c) => !lower || c.name.startsWith(lower)).map((c) => ({
    value: c.name,
    label: c.name,
    description: c.description,
  }));
  return items.length > 0 ? items : null;
}

export function registerToolFlowCommand(
  pi: ExtensionAPI,
  getCwd: () => string,
  setCwd: (cwd: string) => void,
  state: ToolFlowSessionState
): void {
  if (typeof pi.registerCommand !== "function") return;

  pi.registerCommand("toolflow", {
    description: "Organize and compose installed skills, plugins, and MCP tools",
    getArgumentCompletions: getToolFlowCompletions,
    handler: async (args: string, ctx: ExtensionCommandContext) => {
      const cwd = ctx.cwd || getCwd();
      setCwd(cwd);
      const trimmed = (args || "").trim();
      const lower = trimmed.toLowerCase();

      if (lower === "help" || lower === "--help" || lower === "-h") {
        ctx.ui?.notify?.(TOOLFLOW_HELP_TEXT, "info");
        return;
      }

      if (lower === "on" || lower === "enable") {
        applyToggle(pi, ctx, state, cwd, true);
        return;
      }

      if (lower === "off" || lower === "disable") {
        applyToggle(pi, ctx, state, cwd, false);
        return;
      }

      if (lower === "toggle") {
        applyToggle(pi, ctx, state, cwd, !state.enabled);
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
            `ToolFlow Status: ${state.enabled ? "ON (strict)" : "OFF"}`,
            `Capabilities: ${extraCount} non-baseline (${inventory.dormantTools.length} dormant) | MCP servers: ${inventory.mcpServers.length}`,
            `Active combo: ${planSummary}`,
            `Blocked premature mutations this session: ${state.blockedAttempts}`,
          ].join("\n"),
          "info"
        );
        return;
      }

      if (lower === "activate" || lower.startsWith("activate ")) {
        const targets = trimmed.slice("activate".length).trim().split(/\s+/).filter(Boolean);
        if (targets.length === 0) {
          const dormantNames = inventory.dormantTools.map((d) => d.name);
          ctx.ui?.notify?.(
            dormantNames.length > 0
              ? `Dormant tools available: ${dormantNames.join(", ")}. Run /toolflow activate <name>.`
              : "No dormant tools are currently registered.",
            "info"
          );
          return;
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
      if (!goalToCompose) {
        const boardResult = await openToolFlowWorkbench(ctx, inventory, state, {
          onToggleGate: () => {
            state.enabled = !state.enabled;
            saveToolFlowEnabled(state.enabled);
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
