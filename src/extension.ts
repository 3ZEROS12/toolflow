import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import {
  createToolFlowAutocompleteProvider,
  registerToolFlowCommand,
  type AutocompleteProviderLike,
} from "./commands.js";
import { buildPreFlightSynergyMessage } from "./composer.js";
import {
  captureInitialToolSnapshot,
  createInitialSessionState,
  evaluateStrictToolGate,
  syncToolFlowStatusBar,
} from "./gate.js";
import { asToolHost } from "./gate.js";
import { collectCapabilityInventory } from "./inventory.js";
import {
  computeIntentKey,
  isNonActionChat,
  isSameTopicContinuation,
  selectSynergyCandidates,
} from "./matcher.js";
import { loadToolFlowConfig } from "./storage.js";
import { registerToolFlowTool } from "./tool.js";
import type { CapabilityInventory, ToolFlowSessionState } from "./types.js";

function extractPromptText(event: {
  messageType?: string;
  prompt?: string;
  message?: { content?: unknown };
}): string {
  if (typeof event.prompt === "string") return event.prompt;
  const content = event.message?.content;
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .filter((item: any) => item?.type === "text" && typeof item.text === "string")
      .map((item: any) => item.text)
      .join("\n");
  }
  return "";
}

export default function toolflowExtension(pi: ExtensionAPI): void {
  let activeCwd = "";
  let lastInventory: CapabilityInventory | undefined;
  let lastPrompt = "";
  let autocompleteRegistered = false;
  const state: ToolFlowSessionState = createInitialSessionState(true, false);

  const getCwd = () => activeCwd || process.cwd();
  const setCwd = (cwd: string) => {
    if (cwd) activeCwd = cwd;
  };

  const refreshInventoryAndBadge = (ctx: ExtensionContext | undefined, cwd: string): CapabilityInventory => {
    const inv = collectCapabilityInventory(pi, cwd);
    lastInventory = inv;
    syncToolFlowStatusBar(ctx, state, inv);
    return inv;
  };

  registerToolFlowTool(pi, getCwd, state);
  registerToolFlowCommand(pi, getCwd, setCwd, state);

  pi.on("session_start", async (_event, ctx) => {
    const cwd = ctx.cwd || getCwd();
    setCwd(cwd);

    const cfg = loadToolFlowConfig();
    state.enabled = cfg.enabled;
    state.strict = Boolean(cfg.enabled && cfg.strict);
    state.runId = 0;
    state.requiresPlan = false;
    state.plannedThisRun = false;
    state.currentPlan = null;
    state.initialActiveToolsSnapshot = null;
    state.activatedByToolFlow = [];
    state.lastIntentKey = "";
    state.suppressNextGateReset = false;
    state.blockedAttempts = 0;
    lastPrompt = "";

    captureInitialToolSnapshot(asToolHost(pi), state);
    refreshInventoryAndBadge(ctx, cwd);
    if (!autocompleteRegistered && ctx?.hasUI && typeof ctx.ui?.addAutocompleteProvider === "function") {
      autocompleteRegistered = true;
      ctx.ui.addAutocompleteProvider((current) =>
        createToolFlowAutocompleteProvider(pi, getCwd, current as AutocompleteProviderLike) as never
      );
    }
  });

  pi.on("mcp_servers_change", async (_event, ctx) => {
    refreshInventoryAndBadge(ctx, ctx.cwd || getCwd());
  });

  pi.on("before_agent_start", async (event, ctx) => {
    const cwd = ctx.cwd || getCwd();
    setCwd(cwd);

    if (!state.enabled) {
      syncToolFlowStatusBar(ctx, state);
      return undefined;
    }

    const promptText = extractPromptText(event);
    const previousPrompt = lastPrompt;
    lastPrompt = promptText;

    if (state.suppressNextGateReset) {
      state.suppressNextGateReset = false;
      refreshInventoryAndBadge(ctx, cwd);
      return undefined;
    }

    if (isNonActionChat(promptText)) {
      refreshInventoryAndBadge(ctx, cwd);
      return undefined;
    }

    const inventory = collectCapabilityInventory(pi, cwd);
    lastInventory = inventory;

    if (
      state.plannedThisRun &&
      state.currentPlan &&
      isSameTopicContinuation(promptText, state.currentPlan.goal, previousPrompt)
    ) {
      syncToolFlowStatusBar(ctx, state, inventory);
      return undefined;
    }

    state.runId += 1;
    state.requiresPlan = state.strict;
    state.plannedThisRun = false;
    state.currentPlan = null;
    state.lastIntentKey = computeIntentKey(promptText);

    syncToolFlowStatusBar(ctx, state, inventory);

    const candidates = selectSynergyCandidates(promptText, inventory, 10);
    return {
      message: {
        customType: "toolflow-synergy",
        content: buildPreFlightSynergyMessage(promptText, inventory, candidates, state.strict),
        display: false,
        details: {
          runId: state.runId,
          strict: state.strict,
          candidates: candidates.map((c) => c.name),
        },
      },
    };
  });

  pi.on("tool_call", async (event, ctx) => {
    if (!state.enabled) return undefined;
    const cwd = ctx.cwd || getCwd();
    const inventory = lastInventory ?? collectCapabilityInventory(pi, cwd);
    lastInventory = inventory;

    const decision = evaluateStrictToolGate(
      event.toolName,
      event.input,
      state,
      inventory,
      lastPrompt
    );
    if (!decision.blocked) return undefined;

    syncToolFlowStatusBar(ctx, state, inventory);
    return {
      block: true,
      reason: decision.reason,
    };
  });

  pi.on("session_shutdown", async () => {
    lastInventory = undefined;
    lastPrompt = "";
  });
}
