import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "@sinclair/typebox";
import { activateRequestedTools, asToolHost, syncToolFlowStatusBar } from "./gate.js";
import {
  cleanCapabilityName,
  collectCapabilityInventory,
  formatPendingNamespaceSummary,
  readSkillExcerpt,
} from "./inventory.js";
import { selectSynergyCandidates } from "./matcher.js";
import { getToolFlowConfigPath, saveToolFlowEnabled } from "./storage.js";
import type { CapabilityEntry, CapabilityRole, ComboStep, ToolFlowSessionState } from "./types.js";

const ComboStepSchema = Type.Object({
  capability: Type.String({
    description: "Exact tool name, MCP tool, or skill name to include in the combo.",
  }),
  role: Type.Optional(
    Type.Union([
      Type.Literal("scout"),
      Type.Literal("craft"),
      Type.Literal("execute"),
      Type.Literal("verify"),
    ])
  ),
  purpose: Type.String({
    description: "Why this capability improves the result or pairs with the other steps.",
  }),
});

export const ToolFlowParams = Type.Object({
  action: Type.Union([
    Type.Literal("survey"),
    Type.Literal("plan"),
    Type.Literal("activate"),
    Type.Literal("status"),
    Type.Literal("off"),
    Type.Literal("on"),
    Type.Literal("strict"),
  ]),
  goal: Type.Optional(Type.String({ description: "Task goal when surveying or planning." })),
  role: Type.Optional(
    Type.Union([
      Type.Literal("all"),
      Type.Literal("scout"),
      Type.Literal("craft"),
      Type.Literal("execute"),
      Type.Literal("verify"),
    ])
  ),
  rationale: Type.Optional(
    Type.String({
      description: "Why this combination outperforms a single-tool approach (or why 1 tool suffices).",
    })
  ),
  combo: Type.Optional(Type.Array(ComboStepSchema, { description: "Ordered sequence of tools/skills to combine." })),
  activateTools: Type.Optional(
    Type.Array(Type.String(), {
      description: "Optional dormant/deferred tool names to activate right now.",
    })
  ),
});

function formatEntryLine(entry: CapabilityEntry): string {
  const status = entry.exposure === "command" ? "skill/cmd" : entry.active ? "active" : `dormant:${entry.exposure}`;
  const loc = entry.sourcePath ? ` | path: ${entry.sourcePath}` : "";
  return `- ${entry.name} [${entry.role} | ${entry.kind} | ${status}] — ${entry.description}${loc}`;
}

function resolveSkillPaths(combo: readonly ComboStep[], entries: readonly CapabilityEntry[]): string[] {
  const paths: string[] = [];
  const seen = new Set<string>();
  const skills = entries.filter((e) => e.kind === "skill" && e.sourcePath);

  for (const step of combo) {
    const target = cleanCapabilityName(step.capability).toLowerCase();
    const matched = skills.find(
      (s) => s.name.toLowerCase() === step.capability.toLowerCase() || s.cleanName.toLowerCase() === target
    );
    if (matched?.sourcePath && !seen.has(matched.sourcePath)) {
      seen.add(matched.sourcePath);
      paths.push(matched.sourcePath);
    }
  }
  return paths;
}

export function registerToolFlowTool(
  pi: ExtensionAPI,
  getCwd: () => string,
  state: ToolFlowSessionState
): void {
  if (typeof pi.registerTool !== "function") return;

  pi.registerTool({
    name: "toolflow",
    label: "ToolFlow Composer",
    description:
      "Survey all installed skills, extension tools, MCP servers, and dormant tools; activate deferred tools; inspect or toggle radar/strict mode (status/on/strict/off); and commit a synergistic multi-tool workflow.",
    promptSnippet:
      "Survey installed skills/MCP/extension tools, toggle ToolFlow radar or strict mode, activate dormant tools, and commit a tool-combination plan.",
    promptGuidelines: [
      "Prefer combining 2+ complementary tools or skills across Scout -> Craft -> Execute -> Verify rather than brute-forcing with a single tool.",
      "Call toolflow (action='plan' or 'activate') to wake dormant tools or commit a multi-tool workflow; when strict gate is enabled, call toolflow (action='plan') before mutating or shell tools.",
      "When the user asks how ToolFlow works, what tools are loaded, or wants to change ToolFlow mode, call toolflow with action 'status', 'on', 'strict', or 'off'.",
    ],
    parameters: ToolFlowParams,
    async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
      const cwd = ctx?.cwd || getCwd();
      const host = asToolHost(pi);
      const inventory = collectCapabilityInventory(pi, cwd);

      if (params.action === "status") {
        const extraCount = inventory.entries.filter((e) => !e.isBaseline).length;
        const planSummary = state.currentPlan
          ? `${state.currentPlan.goal} (${state.currentPlan.combo.map((c) => c.capability).join(" -> ")})`
          : "(none in this run)";
        const modeLabel = !state.enabled ? "OFF" : state.strict ? "ON (strict gate)" : "ON (advisory radar)";
        return {
          content: [
            {
              type: "text",
              text: [
                `ToolFlow Status: ${modeLabel}`,
                `Config path: ${getToolFlowConfigPath()}`,
                `Capabilities: ${extraCount} non-baseline (${inventory.dormantTools.length} dormant) | MCP servers: ${inventory.mcpServers.length}`,
                ...(inventory.pendingNamespaces.length > 0
                  ? [
                      `Initializing namespaces (tools not listed yet): ${formatPendingNamespaceSummary(inventory.pendingNamespaces)}`,
                    ]
                  : []),
                `Active combo: ${planSummary}`,
                `Blocked premature mutations this session: ${state.blockedAttempts}`,
              ].join("\n"),
            },
          ],
          details: {
            enabled: state.enabled,
            strict: state.strict,
            dormantCount: inventory.dormantTools.length,
            pendingNamespaces: inventory.pendingNamespaces.map((ns) => ns.name),
            blockedAttempts: state.blockedAttempts,
          },
        };
      }

      if (params.action === "off" || params.action === "on" || params.action === "strict") {
        const nextEnabled = params.action !== "off";
        const nextStrict = params.action === "strict";
        state.enabled = nextEnabled;
        state.strict = nextStrict;
        saveToolFlowEnabled(nextEnabled, nextStrict);
        if (!nextEnabled) {
          state.requiresPlan = false;
          state.plannedThisRun = false;
          state.currentPlan = null;
        } else if (!nextStrict) {
          state.requiresPlan = false;
        }
        syncToolFlowStatusBar(ctx, state, nextEnabled ? inventory : undefined);
        const label = !nextEnabled ? "OFF" : nextStrict ? "ON (strict gate)" : "ON (advisory radar)";
        return {
          content: [
            {
              type: "text",
              text: `ToolFlow turned ${label} (saved to ${getToolFlowConfigPath()}).`,
            },
          ],
          details: { enabled: nextEnabled, strict: nextStrict },
        };
      }

      if (params.action === "survey") {
        const roleFilter = params.role && params.role !== "all" ? params.role : undefined;
        const specialized = inventory.entries.filter(
          (entry) => !entry.isBaseline && (!roleFilter || entry.role === roleFilter)
        );
        const recommendations = params.goal
          ? selectSynergyCandidates(params.goal, inventory, 8)
          : [];

        const sections: string[] = [
          `ToolFlow Inventory for \`${inventory.workspace.name}\` (${specialized.length} non-baseline capabilities, ${inventory.dormantTools.length} dormant):`,
        ];

        if (recommendations.length > 0) {
          sections.push(
            "",
            `Recommended companions for "${params.goal}":`,
            ...recommendations.map(formatEntryLine)
          );
        }

        sections.push(
          "",
          roleFilter ? `Capabilities in role [${roleFilter}]:` : "All non-baseline capabilities:",
          ...(specialized.length > 0 ? specialized.map(formatEntryLine) : ["- (none registered beyond baseline tools)"])
        );

        if (inventory.pendingNamespaces.length > 0) {
          sections.push(
            "",
            "Initializing namespaces (tools not listed yet):",
            ...inventory.pendingNamespaces.map(
              (ns) => `- ${ns.name}${ns.description ? ` — ${ns.description}` : ""}`
            )
          );
        }

        if (inventory.anchors.length > 0) {
          sections.push(
            "",
            "Active workspace anchors:",
            ...inventory.anchors.map((a) => `- #${a.id}: ${a.title}${a.nextStep ? ` (next: ${a.nextStep})` : ""}`)
          );
        }

        return {
          content: [{ type: "text", text: sections.join("\n") }],
          details: {
            totalSpecialized: specialized.length,
            dormantCount: inventory.dormantTools.length,
            pendingNamespaces: inventory.pendingNamespaces.map((ns) => ns.name),
          },
        };
      }

      if (params.action === "activate") {
        const requested = params.activateTools ?? [];
        const activated = activateRequestedTools(host, state, requested, inventory);
        const refreshed = collectCapabilityInventory(pi, cwd);
        syncToolFlowStatusBar(ctx, state, refreshed);

        const message =
          activated.length > 0
            ? `Activated ${activated.length} dormant tool(s): ${activated.join(", ")}. Active tools now: ${refreshed.activeToolNames.length}.`
            : "No additional dormant tools matched the requested names (or they are already active).";

        return {
          content: [{ type: "text", text: message }],
          details: { activated, activeTools: refreshed.activeToolNames },
        };
      }

      // action === "plan"
      const comboInput = Array.isArray(params.combo) ? params.combo : [];
      const steps: ComboStep[] = comboInput
        .map((step) => ({
          capability: String(step.capability || "").trim(),
          role: (step.role || "execute") as CapabilityRole,
          purpose: String(step.purpose || "").trim(),
        }))
        .filter((step) => Boolean(step.capability));

      if (steps.length === 0) {
        return {
          content: [
            {
              type: "text",
              text: "ToolFlow plan requires at least 1 entry in `combo` specifying which tool or skill you will use and why. Call action='survey' first if you need the full list.",
            },
          ],
          isError: true,
          details: {},
        };
      }

      const dormantRequested = new Set<string>(params.activateTools ?? []);
      const dormantSet = new Set(inventory.dormantTools.map((d) => d.name));
      for (const step of steps) {
        if (dormantSet.has(step.capability)) {
          dormantRequested.add(step.capability);
        } else {
          const clean = cleanCapabilityName(step.capability).toLowerCase();
          const match = inventory.dormantTools.find((d) => d.cleanName.toLowerCase() === clean);
          if (match) dormantRequested.add(match.name);
        }
      }

      const activatedTools = activateRequestedTools(host, state, [...dormantRequested], inventory);
      const skillPaths = resolveSkillPaths(steps, inventory.entries);

      state.plannedThisRun = true;
      state.requiresPlan = true;
      state.currentPlan = {
        runId: state.runId,
        goal: (params.goal || "Execute current task").trim(),
        rationale: (params.rationale || "Selected complementary capabilities from inventory.").trim(),
        combo: steps,
        activatedTools,
        skillPaths,
        createdAt: Date.now(),
      };

      const refreshed = collectCapabilityInventory(pi, cwd);
      syncToolFlowStatusBar(ctx, state, refreshed);

      const receipt: string[] = [
        `Combo plan committed (${steps.length} capability step${steps.length === 1 ? "" : "s"}): ${state.currentPlan.goal}`,
        `Rationale: ${state.currentPlan.rationale}`,
        ...steps.map((s, idx) => `${idx + 1}. [${s.role}] ${s.capability} — ${s.purpose || "execute"}`),
      ];
      if (activatedTools.length > 0) {
        receipt.push(`Activated dormant tools: ${activatedTools.join(", ")}`);
      }
      if (skillPaths.length > 0) {
        receipt.push(`Read matching SKILL.md files before editing: ${skillPaths.join(", ")}`);
        for (const sp of skillPaths.slice(0, 2)) {
          const excerpt = readSkillExcerpt(sp, 10);
          if (excerpt) {
            receipt.push(`[Skill excerpt: ${sp}]\n${excerpt}`);
          }
        }
      }
      receipt.push("Mutating and shell tools are unlocked for this task.");

      return {
        content: [{ type: "text", text: receipt.join("\n") }],
        details: { plan: state.currentPlan },
      };
    },
  });
}
