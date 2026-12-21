import type { ExtensionCommandContext, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Key, matchesKey } from "@earendil-works/pi-tui";
import { cleanCapabilityName, formatPendingNamespaceSummary } from "./inventory.js";
import type {
  CapabilityEntry,
  CapabilityInventory,
  CapabilityRole,
  ComboRecipe,
  ToolFlowSessionState,
} from "./types.js";
import { clampColumns } from "./width.js";

type WorkbenchTab = "all" | CapabilityRole | "dormant";

const TABS: readonly { id: WorkbenchTab; label: string }[] = [
  { id: "all", label: "All" },
  { id: "scout", label: "Scout" },
  { id: "craft", label: "Craft" },
  { id: "execute", label: "Exec" },
  { id: "verify", label: "Verify" },
  { id: "dormant", label: "Dormant" },
];

export interface WorkbenchActions {
  onToggleGate: () => boolean;
  onActivateTool: (toolName: string) => boolean;
  onRefreshInventory: () => CapabilityInventory;
}

export type WorkbenchResult =
  | { action: "close" }
  | { action: "compose"; goal: string };

function filterEntries(inventory: CapabilityInventory, tab: WorkbenchTab): CapabilityEntry[] {
  const nonBaseline = inventory.entries.filter((e) => !e.isBaseline);
  if (tab === "all") return nonBaseline;
  if (tab === "dormant") return nonBaseline.filter((e) => !e.active && e.exposure !== "command");
  return nonBaseline.filter((e) => e.role === tab);
}

export function renderInventoryListText(inventory: CapabilityInventory, state: ToolFlowSessionState): string {
  const specialized = inventory.entries.filter((e) => !e.isBaseline);
  const modeText = !state.enabled ? "OFF" : state.strict ? "ON (strict)" : "ON (radar)";
  const lines: string[] = [
    `ToolFlow Toolbox · ${inventory.workspace.name} · Mode: ${modeText}`,
    `Capabilities: ${specialized.length} non-baseline (${inventory.dormantTools.length} dormant) | MCP servers: ${inventory.mcpServers.length}`,
  ];

  if (inventory.pendingNamespaces.length > 0) {
    lines.push(
      `Initializing namespaces (tools not listed yet): ${formatPendingNamespaceSummary(inventory.pendingNamespaces)}`
    );
  }

  if (state.currentPlan) {
    lines.push(
      `Active combo (${state.currentPlan.combo.length}): ${state.currentPlan.combo.map((c) => cleanCapabilityName(c.capability)).join(" -> ")}`
    );
  }

  for (const role of ["scout", "craft", "execute", "verify"] as const) {
    const items = specialized.filter((e) => e.role === role);
    if (items.length === 0) continue;
    lines.push("", `[${role.toUpperCase()}]`);
    for (const item of items.slice(0, 12)) {
      const badge = item.exposure === "command" ? item.kind : item.active ? "active" : "dormant";
      lines.push(`- ${item.name} (${badge}): ${clampColumns(item.description, 72)}`);
    }
    if (items.length > 12) {
      lines.push(`  (+${items.length - 12} more)`);
    }
  }

  return lines.join("\n");
}

export async function openToolFlowWorkbench(
  ctx: ExtensionCommandContext | ExtensionContext,
  initialInventory: CapabilityInventory,
  state: ToolFlowSessionState,
  actions: WorkbenchActions
): Promise<WorkbenchResult> {
  if (!ctx.hasUI) {
    ctx.ui?.notify?.(renderInventoryListText(initialInventory, state), "info");
    return { action: "close" };
  }

  if (typeof ctx.ui.custom === "function") {
    const customResult = await ctx.ui.custom<WorkbenchResult>((tui, theme, _kb, done) => {
      let inventory = initialInventory;
      let tabIndex = 0;
      let cursor = 0;
      let notice = "";
      let showHelp = false;
      let composing = false;
      let goalDraft = "";

      const getItems = () => filterEntries(inventory, TABS[tabIndex].id);

      const moveCursor = (delta: number) => {
        const items = getItems();
        if (items.length === 0) {
          cursor = 0;
          return;
        }
        cursor = (cursor + delta + items.length) % items.length;
      };

      const switchTab = (nextIdx: number) => {
        tabIndex = (nextIdx + TABS.length) % TABS.length;
        cursor = 0;
        notice = "";
      };

      return {
        render(width: number): string[] {
          const cols = Math.max(36, width || 80);
          const items = getItems();
          if (cursor >= items.length) cursor = Math.max(0, items.length - 1);

          const gateTag = !state.enabled
            ? theme.fg("warning", "OFF")
            : state.strict
              ? theme.fg("success", "STRICT ON")
              : theme.fg("success", "RADAR ON");
          const out: string[] = [];

          out.push(
            clampColumns(
              `${theme.fg("accent", "ToolFlow Workbench")}  ${gateTag}  ${theme.fg("dim", `${inventory.entries.filter((e) => !e.isBaseline).length} tools/skills · ${inventory.dormantTools.length} dormant`)}`,
              cols
            )
          );

          const tabBar = TABS.map((tab, idx) => {
            const count = filterEntries(inventory, tab.id).length;
            const label = `${tab.label}(${count})`;
            return idx === tabIndex ? theme.fg("accent", `[${label}]`) : theme.fg("muted", ` ${label} `);
          }).join(" ");
          out.push(clampColumns(tabBar, cols));
          out.push(
            clampColumns(
              theme.fg("dim", "Auto-active on tasks (read free; edits wait for plan) · ? help"),
              cols
            )
          );
          out.push(theme.fg("dim", "-".repeat(Math.min(cols, 76))));

          if (showHelp) {
            out.push(clampColumns(theme.fg("accent", "How ToolFlow works (press ? to close):"), cols));
            out.push(clampColumns("  1. Strict gate runs automatically when you chat with the agent.", cols));
            out.push(clampColumns("  2. Read tools stay free; edits pause until agent plans a combo.", cols));
            out.push(clampColumns("  3. Press g to turn gate on/off, a to wake dormant tool, c to compose.", cols));
            out.push(clampColumns("  4. In chat you can tell agent: 'turn off toolflow' or 'toolflow status'.", cols));
            return out;
          }

          if (composing) {
            out.push(clampColumns(theme.fg("accent", "Compose combo for task (Enter to launch, Esc to cancel):"), cols));
            out.push(clampColumns(`> ${goalDraft}_`, cols));
            return out;
          }

          if (items.length === 0) {
            out.push(theme.fg("muted", "  No capabilities in this category."));
          } else {
            const windowSize = 9;
            const start = Math.max(0, Math.min(cursor - Math.floor(windowSize / 2), items.length - windowSize));
            const visible = items.slice(start, start + windowSize);
            for (let i = 0; i < visible.length; i++) {
              const entry = visible[i];
              const selected = start + i === cursor;
              const prefix = selected ? theme.fg("accent", "> ") : "  ";
              const stateMark =
                entry.exposure === "command"
                  ? theme.fg("dim", entry.kind)
                  : entry.active
                    ? theme.fg("success", "active")
                    : theme.fg("warning", "dormant");
              const line = `${prefix}${entry.name} [${entry.role}/${stateMark}] ${theme.fg("dim", entry.description)}`;
              out.push(clampColumns(line, cols));
            }
          }

          const current = items[cursor];
          if (current) {
            out.push(theme.fg("dim", "-".repeat(Math.min(cols, 76))));
            out.push(
              clampColumns(
                `${theme.fg("accent", current.name)}: ${current.description}`,
                cols
              )
            );
            if (current.sourcePath) {
              out.push(clampColumns(theme.fg("dim", `Source: ${current.sourcePath}`), cols));
            }
          }

          if (notice) {
            out.push(clampColumns(theme.fg("warning", notice), cols));
          }

          out.push(
            clampColumns(
              theme.fg("dim", "Up/Down move · Tab/Left/Right filter · a activate dormant · g toggle gate · c compose · Esc close"),
              cols
            )
          );
          return out;
        },
        invalidate() {},
        handleInput(data: string): void {
          if (composing) {
            if (matchesKey(data, Key.escape)) {
              composing = false;
              goalDraft = "";
              tui.requestRender();
              return;
            }
            if (matchesKey(data, Key.enter)) {
              const goal = goalDraft.trim();
              if (goal) {
                done({ action: "compose", goal });
                return;
              }
              composing = false;
              tui.requestRender();
              return;
            }
            if (matchesKey(data, Key.backspace)) {
              goalDraft = goalDraft.slice(0, -1);
              tui.requestRender();
              return;
            }
            if (data.length >= 1 && !data.startsWith("\x1b") && data >= " ") {
              goalDraft += data;
              tui.requestRender();
            }
            return;
          }

          if (matchesKey(data, Key.escape) || data === "q") {
            done({ action: "close" });
            return;
          }
          if (data === "?") {
            showHelp = !showHelp;
            tui.requestRender();
            return;
          }
          if (matchesKey(data, Key.up) || data === "k") {
            moveCursor(-1);
            tui.requestRender();
            return;
          }
          if (matchesKey(data, Key.down) || data === "j") {
            moveCursor(1);
            tui.requestRender();
            return;
          }
          if (matchesKey(data, Key.tab) || matchesKey(data, Key.right) || data === "l") {
            switchTab(tabIndex + 1);
            tui.requestRender();
            return;
          }
          if (matchesKey(data, Key.left) || data === "h") {
            switchTab(tabIndex - 1);
            tui.requestRender();
            return;
          }
          if (data >= "1" && data <= "6") {
            switchTab(Number.parseInt(data, 10) - 1);
            tui.requestRender();
            return;
          }
          if (data === "g") {
            const next = actions.onToggleGate();
            notice = `Strict gate turned ${next ? "ON" : "OFF"}.`;
            tui.requestRender();
            return;
          }
          if (data === "a") {
            const items = getItems();
            const item = items[cursor];
            if (!item || item.exposure === "command" || item.active) {
              notice = "Select a dormant tool first.";
            } else {
              const ok = actions.onActivateTool(item.name);
              inventory = actions.onRefreshInventory();
              notice = ok ? `Activated ${item.name}.` : `Could not activate ${item.name}.`;
            }
            tui.requestRender();
            return;
          }
          if (data === "c" || matchesKey(data, Key.enter)) {
            composing = true;
            goalDraft = "";
            tui.requestRender();
          }
        },
      };
    });
    if (customResult !== undefined) {
      return customResult;
    }
  }

  // Fallback for select/notify hosts without custom component API
  if (typeof ctx.ui.select === "function") {
    const choice = await ctx.ui.select(
      `ToolFlow (${state.enabled ? "strict ON" : "OFF"} · ${initialInventory.entries.filter((e) => !e.isBaseline).length} capabilities)`,
      [
        "Compose a workflow for a task...",
        state.enabled ? "Turn strict gate OFF" : "Turn strict gate ON",
        "Print full toolbox inventory",
        "Close",
      ]
    );
    if (choice === "Compose a workflow for a task..." && typeof ctx.ui.input === "function") {
      const goal = await ctx.ui.input("Task goal", "e.g., review UI and update docs");
      if (goal && goal.trim()) return { action: "compose", goal: goal.trim() };
    } else if (choice?.startsWith("Turn strict gate")) {
      actions.onToggleGate();
    } else if (choice === "Print full toolbox inventory") {
      ctx.ui.notify(renderInventoryListText(initialInventory, state), "info");
    }
  } else {
    ctx.ui?.notify?.(renderInventoryListText(initialInventory, state), "info");
  }

  return { action: "close" };
}

export async function pickComboRecipe(
  ctx: ExtensionContext,
  goal: string,
  recipes: readonly ComboRecipe[]
): Promise<ComboRecipe | undefined> {
  if (recipes.length === 0) return undefined;
  if (!ctx.hasUI || typeof ctx.ui?.select !== "function") {
    return recipes[0];
  }

  const options = recipes.map((r) => {
    const chain = r.steps.map((s) => cleanCapabilityName(s.capability)).join(" -> ");
    return `${r.title}: ${chain} (${r.strategy})`;
  });
  options.push("Cancel");

  const picked = await ctx.ui.select(`ToolFlow recipes for: ${clampColumns(goal, 48)}`, options);
  if (!picked || picked === "Cancel") return undefined;
  const idx = options.indexOf(picked);
  return idx >= 0 && idx < recipes.length ? recipes[idx] : undefined;
}
