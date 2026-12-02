import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { cleanCapabilityName } from "./inventory.js";
import { isReadOnlyToolCall, selectSynergyCandidates } from "./matcher.js";
import type { CapabilityInventory, ToolFlowSessionState } from "./types.js";
import { clampColumns } from "./width.js";

export interface ToolHostControls {
  getActiveTools?: () => readonly string[];
  setActiveTools?: (toolNames: string[]) => void;
}

export function createInitialSessionState(enabled: boolean, strict = false): ToolFlowSessionState {
  return {
    enabled,
    strict,
    runId: 0,
    requiresPlan: false,
    plannedThisRun: false,
    currentPlan: null,
    initialActiveToolsSnapshot: null,
    activatedByToolFlow: [],
    lastIntentKey: "",
    suppressNextGateReset: false,
    blockedAttempts: 0,
  };
}

export function captureInitialToolSnapshot(host: ToolHostControls, state: ToolFlowSessionState): void {
  if (state.initialActiveToolsSnapshot !== null) return;
  const active = host.getActiveTools?.();
  if (Array.isArray(active)) {
    state.initialActiveToolsSnapshot = [...active];
  }
}

export function activateRequestedTools(
  host: ToolHostControls,
  state: ToolFlowSessionState,
  requested: readonly string[],
  inventory: CapabilityInventory
): string[] {
  if (!requested.length || typeof host.getActiveTools !== "function" || typeof host.setActiveTools !== "function") {
    return [];
  }

  captureInitialToolSnapshot(host, state);

  const registeredTools = new Map(
    inventory.entries
      .filter((entry) => entry.exposure !== "command" && entry.exposure !== "hidden")
      .map((entry) => [entry.name, entry] as const)
  );

  const current = [...host.getActiveTools()];
  const nextSet = new Set(current);
  const newlyActivated: string[] = [];

  for (const rawName of requested) {
    const req = rawName.trim();
    if (!req) continue;
    let exactName = registeredTools.has(req) ? req : "";
    if (!exactName) {
      const cleaned = cleanCapabilityName(req).toLowerCase();
      const matched = [...registeredTools.values()].find(
        (entry) => entry.cleanName.toLowerCase() === cleaned
      );
      if (matched) exactName = matched.name;
    }
    if (!exactName || nextSet.has(exactName)) continue;

    nextSet.add(exactName);
    newlyActivated.push(exactName);
    if (!state.activatedByToolFlow.includes(exactName)) {
      state.activatedByToolFlow.push(exactName);
    }
  }

  if (newlyActivated.length > 0) {
    host.setActiveTools([...nextSet]);
  }

  return newlyActivated;
}

export function restoreToolFlowActivations(host: ToolHostControls, state: ToolFlowSessionState): boolean {
  if (typeof host.setActiveTools !== "function" || !state.initialActiveToolsSnapshot) {
    state.activatedByToolFlow = [];
    return false;
  }
  host.setActiveTools([...state.initialActiveToolsSnapshot]);
  state.activatedByToolFlow = [];
  return true;
}

export function evaluateStrictToolGate(
  toolName: string,
  input: unknown,
  state: ToolFlowSessionState,
  inventory: CapabilityInventory,
  activePrompt?: string
): { blocked: false } | { blocked: true; reason: string } {
  if (!state.enabled || !state.strict || !state.requiresPlan || state.plannedThisRun) {
    return { blocked: false };
  }

  if (isReadOnlyToolCall(toolName, input, inventory)) {
    return { blocked: false };
  }

  state.blockedAttempts += 1;
  const candidates = selectSynergyCandidates(activePrompt || toolName, inventory, 6);
  const hintList =
    candidates.length > 0
      ? candidates
          .map((c) => `${c.kind === "skill" ? `skill:${c.cleanName}` : c.name}(${c.role}${c.active ? "" : ",dormant"})`)
          .join(", ")
      : "no extra plugins detected";

  return {
    blocked: true,
    reason:
      `ToolFlow strict gate paused \`${toolName}\`: before your first mutating or shell tool call, inspect available capabilities and call \`toolflow\` (action: "plan") with your goal, rationale, and tool/skill combo. Surfaced companions: ${hintList}. (Read-only inspection like read/grep/find/ls stays unlocked.)`,
  };
}

export function formatToolFlowStatusBadge(
  state: ToolFlowSessionState,
  inventory?: CapabilityInventory
): string | undefined {
  if (!state.enabled) {
    return undefined;
  }

  if (state.plannedThisRun && state.currentPlan) {
    const chain = state.currentPlan.combo
      .slice(0, 3)
      .map((s) => cleanCapabilityName(s.capability))
      .join(" -> ");
    const suffix = state.currentPlan.combo.length > 3 ? " -> …" : "";
    return clampColumns(`\u232c ${state.currentPlan.combo.length} chained · ${chain}${suffix}`, 40);
  }

  const extraCount = inventory ? inventory.entries.filter((e) => !e.isBaseline).length : 0;
  if (state.strict) {
    if (state.requiresPlan && !state.plannedThisRun) {
      return clampColumns(`\u232c strict · await plan (${extraCount} caps)`, 38);
    }
    return clampColumns(`\u232c strict · ${extraCount} ready`, 34);
  }

  return clampColumns(`\u232c radar · ${extraCount} ready`, 34);
}

export function syncToolFlowStatusBar(
  ctx: Pick<ExtensionContext, "ui"> | undefined,
  state: ToolFlowSessionState,
  inventory?: CapabilityInventory
): void {
  if (!ctx?.ui?.setStatus) return;
  ctx.ui.setStatus("toolflow", formatToolFlowStatusBadge(state, inventory));
}

export function asToolHost(pi: Pick<ExtensionAPI, "getActiveTools" | "setActiveTools">): ToolHostControls {
  return {
    getActiveTools: typeof pi.getActiveTools === "function" ? () => pi.getActiveTools() : undefined,
    setActiveTools: typeof pi.setActiveTools === "function" ? (names) => pi.setActiveTools(names) : undefined,
  };
}
