import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { formatPendingNamespaceSummary } from "./inventory.js";
import { selectSynergyCandidates } from "./matcher.js";
import type {
  CapabilityEntry,
  CapabilityInventory,
  CapabilityRole,
  ComboRecipe,
  ComboStep,
} from "./types.js";

const LIGHTWEIGHT_HINT = /flash|mini|haiku|nano|lite|micro|fast|small/i;

function ROLE_LABEL(role: CapabilityRole): string {
  if (role === "scout") return "Scout";
  if (role === "craft") return "Craft / Skill";
  if (role === "execute") return "Execute";
  return "Verify";
}

function formatEntryBullet(entry: CapabilityEntry): string {
  const prefix = entry.kind === "skill" ? `skill:${entry.cleanName}` : entry.name;
  const tags: string[] = [];
  if (!entry.active) tags.push(`dormant (${entry.exposure})`);
  if (entry.kind === "mcp" && entry.mcpServer) tags.push(`mcp:${entry.mcpServer}`);
  if (entry.kind === "skill" && entry.sourcePath) tags.push(`SKILL.md`);
  const tagText = tags.length > 0 ? ` [${tags.join(", ")}]` : "";
  const shortDesc = entry.description.length > 90 ? `${entry.description.slice(0, 87)}...` : entry.description;
  return `- **${prefix}**${tagText}: ${shortDesc}`;
}

export function buildPreFlightSynergyMessage(
  prompt: string,
  inventory: CapabilityInventory,
  candidates?: CapabilityEntry[],
  strict = false
): string {
  const chosen = candidates ?? selectSynergyCandidates(prompt, inventory, 10);
  const lines: string[] = [
    "<toolflow-synergy>",
    `Workspace: \`${inventory.workspace.name}\` (${inventory.workspace.kind})` +
      (inventory.workspace.scripts.length > 0 ? ` | scripts: ${inventory.workspace.scripts.join(", ")}` : ""),
  ];

  if (inventory.anchors.length > 0) {
    const anchorSummary = inventory.anchors
      .slice(0, 2)
      .map((a) => (a.nextStep ? `${a.title} -> next: ${a.nextStep}` : a.title))
      .join(" ; ");
    lines.push(`Active Anchors: ${anchorSummary}`);
  }

  if (inventory.pendingNamespaces.length > 0) {
    lines.push(
      `Initializing namespaces (tools not listed yet): ${formatPendingNamespaceSummary(inventory.pendingNamespaces)}`
    );
  }

  if (chosen.length > 0) {
    lines.push("", "Surfaced Installed Capabilities (Grouped by Role):");
    for (const role of ["scout", "craft", "execute", "verify"] as const) {
      const group = chosen.filter((entry) => entry.role === role);
      if (group.length === 0) continue;
      lines.push(`[${ROLE_LABEL(role)}]`);
      for (const item of group) lines.push(formatEntryBullet(item));
    }
  } else {
    lines.push("", "No extra extension/skill/MCP capabilities detected beyond core tools.");
  }

  const totalExtra = inventory.entries.filter((e) => !e.isBaseline).length;
  const dormantCount = inventory.dormantTools.length;
  if (strict) {
    lines.push(
      "",
      `Inventory totals: ${totalExtra} specialized tools/skills (${dormantCount} dormant).`,
      "Strict Synergy Rule:",
      "1. Pause before defaulting to a single brute-force tool (`bash` / `edit` / 1 skill).",
      "2. Read-only inspection (`read`, `grep`, `find`, `ls`, read-only search) is open immediately; mutating/shell tools stay gated until you call `toolflow` (`action: \"plan\"`).",
      "3. In `toolflow` plan, combine 2+ complementary capabilities above when they improve discovery, execution, or verification (and list any dormant tool names so `toolflow` activates them automatically).",
      "</toolflow-synergy>"
    );
  } else {
    lines.push(
      "",
      `Inventory totals: ${totalExtra} specialized tools/skills (${dormantCount} dormant).`,
      "Synergy Guidance (Advisory Radar Mode):",
      "1. Prefer combining 2+ complementary capabilities above across Scout -> Craft -> Execute -> Verify when they improve the result.",
      "2. Tools are not gated in advisory mode. Call `toolflow` (`action: \"plan\"` or `\"activate\"`) anytime to wake dormant tools or commit a multi-tool combo.",
      "</toolflow-synergy>"
    );
  }

  return lines.join("\n");
}

function isChatModel(model: any): boolean {
  return Boolean(model && typeof model.id === "string" && (!model.type || model.type === "chat"));
}

function costScore(model: any): number {
  const input = typeof model?.cost?.input === "number" ? model.cost.input : Number.POSITIVE_INFINITY;
  const output = typeof model?.cost?.output === "number" ? model.cost.output : Number.POSITIVE_INFINITY;
  return input + output * 3;
}

export function resolveFastCompositionModel(ctx: ExtensionContext | undefined): any {
  if (!ctx?.modelRegistry) return undefined;
  let available: any[] = [];
  try {
    available = (ctx.modelRegistry.getAvailable?.() ?? []).filter(isChatModel);
  } catch {
    return ctx.model;
  }
  const anchor = ctx.model;
  if (!anchor) {
    return [...available].sort((a, b) => costScore(a) - costScore(b))[0];
  }
  const sameProvider = available.filter((m) => (m.provider || "") === (anchor.provider || ""));
  if (sameProvider.length === 0) return anchor;
  const sorted = [...sameProvider].sort((a, b) => {
    const diff = costScore(a) - costScore(b);
    if (diff !== 0) return diff;
    const lightA = LIGHTWEIGHT_HINT.test(`${a.id} ${a.name || ""}`) ? 0 : 1;
    const lightB = LIGHTWEIGHT_HINT.test(`${b.id} ${b.name || ""}`) ? 0 : 1;
    return lightA - lightB;
  });
  const candidate = sorted[0];
  if (!candidate) return anchor;
  const cheaper = costScore(candidate) < costScore(anchor);
  const lighter =
    costScore(candidate) === costScore(anchor) &&
    !LIGHTWEIGHT_HINT.test(`${anchor.id}`) &&
    LIGHTWEIGHT_HINT.test(`${candidate.id}`);
  return cheaper || lighter ? candidate : anchor;
}

function extractStreamText(result: any): string {
  if (typeof result === "string") return result.trim();
  const blocks = result?.content;
  if (!Array.isArray(blocks)) return "";
  return blocks
    .filter((b: any) => b?.type === "text" && typeof b.text === "string")
    .map((b: any) => b.text)
    .join("")
    .trim();
}

function parseJsonSafe(raw: string): Record<string, unknown> | null {
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const text = (fenced ? fenced[1] : raw).trim();
  const first = text.indexOf("{");
  const last = text.lastIndexOf("}");
  if (first === -1 || last <= first) return null;
  const slice = text.slice(first, last + 1);
  try {
    const parsed = JSON.parse(slice);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    if (Object.prototype.hasOwnProperty.call(parsed, "__proto__")) return null;
    return parsed as Record<string, unknown>;
  } catch {
    return null;
  }
}

export function buildDeterministicRecipes(
  goal: string,
  inventory: CapabilityInventory
): ComboRecipe[] {
  const candidates = selectSynergyCandidates(goal, inventory, 8);
  const scout = candidates.find((c) => c.role === "scout");
  const craft = candidates.find((c) => c.role === "craft");
  const exec = candidates.find((c) => c.role === "execute");
  const verify = candidates.find((c) => c.role === "verify");

  const fullSteps: ComboStep[] = [];
  if (scout) {
    fullSteps.push({
      capability: scout.name,
      role: "scout",
      purpose: `Gather context with ${scout.cleanName} before editing`,
    });
  }
  if (craft) {
    fullSteps.push({
      capability: craft.name,
      role: "craft",
      purpose: `Follow ${craft.cleanName} workflow guidance`,
    });
  }
  fullSteps.push({
    capability: exec ? exec.name : "edit",
    role: "execute",
    purpose: exec ? `Execute core changes via ${exec.cleanName}` : "Apply targeted implementation edits",
  });
  if (verify) {
    fullSteps.push({
      capability: verify.name,
      role: "verify",
      purpose: `Independently verify output with ${verify.cleanName}`,
    });
  }

  const activateTools = candidates
    .filter((c) => !c.active && c.exposure !== "command")
    .map((c) => c.name);

  const focusedSteps = fullSteps.slice(0, Math.min(2, fullSteps.length));

  const formatKickoff = (title: string, steps: ComboStep[]) =>
    [
      `Execute task using the "${title}" ToolFlow combo:`,
      `Goal: ${goal}`,
      ...steps.map((s, idx) => `${idx + 1}. [${s.role}] \`${s.capability}\` — ${s.purpose}`),
      "Read any listed SKILL.md files upfront and complete every verification step before concluding.",
    ].join("\n");

  return [
    {
      id: "synergy-full",
      title: `Full Synergy (${fullSteps.length} capabilities)`,
      strategy: "Pair discovery, specialist skill/tool craft, execution, and verification.",
      steps: fullSteps,
      activateTools,
      kickoffPrompt: formatKickoff("Full Synergy", fullSteps),
    },
    {
      id: "synergy-focused",
      title: `Focused Pair (${focusedSteps.length} capabilities)`,
      strategy: "Minimal multi-tool loop without extra ceremony.",
      steps: focusedSteps,
      activateTools: focusedSteps
        .map((s) => s.capability)
        .filter((name) => activateTools.includes(name)),
      kickoffPrompt: formatKickoff("Focused Pair", focusedSteps),
    },
  ];
}

function normalizeStepRole(value: unknown): CapabilityRole {
  if (value === "scout" || value === "craft" || value === "execute" || value === "verify") {
    return value;
  }
  return "execute";
}

export async function composeComboRecipes(
  goal: string,
  inventory: CapabilityInventory,
  ctx?: ExtensionContext
): Promise<ComboRecipe[]> {
  const fallback = buildDeterministicRecipes(goal, inventory);
  const model = resolveFastCompositionModel(ctx);
  if (!model || !ctx?.modelRegistry?.streamSimple) {
    return fallback;
  }

  const candidates = selectSynergyCandidates(goal, inventory, 14);
  const catalogLines = candidates
    .map((c) => `- ${c.name} [${c.role}, ${c.kind}, active=${c.active}]: ${c.description}`)
    .join("\n");

  const systemPrompt =
    "You orchestrate installed Pi skills, extension tools, and MCP tools into multi-tool workflows. Return strict JSON only.";
  const userText = [
    `User goal: ${goal}`,
    `Workspace: ${inventory.workspace.name} (${inventory.workspace.kind}), scripts: ${inventory.workspace.scripts.join(", ") || "none"}`,
    "Installed non-baseline capabilities:",
    catalogLines || "(none)",
    "",
    "Design 2 distinct practical tool/skill combo recipes using ONLY capability names listed above plus core tools if needed.",
    'Return JSON: {"recipes":[{"title":"...","strategy":"...","steps":[{"capability":"exact_name","role":"scout|craft|execute|verify","purpose":"..."}],"activateTools":["dormant_tool_name"]}]}',
  ].join("\n");

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15000);
  try {
    const reqOpts: Record<string, any> = { maxTokens: 1400, signal: controller.signal };
    if (model.reasoning && model.thinkingLevelMap?.off === null) reqOpts.reasoning = "minimal";
    const stream = ctx.modelRegistry.streamSimple(
      model,
      {
        systemPrompt,
        messages: [{ role: "user", content: [{ type: "text", text: userText }], timestamp: Date.now() }],
      },
      reqOpts
    );
    const raw = extractStreamText(await stream.result());
    const parsed = parseJsonSafe(raw);
    const rawRecipes = Array.isArray(parsed?.recipes) ? parsed.recipes : [];
    const recipes: ComboRecipe[] = [];

    for (let i = 0; i < rawRecipes.length && i < 3; i++) {
      const rec = rawRecipes[i];
      if (!rec || typeof rec !== "object") continue;
      const item = rec as Record<string, unknown>;
      const rawSteps = Array.isArray(item.steps) ? item.steps : [];
      const steps: ComboStep[] = rawSteps
        .filter((s): s is Record<string, unknown> => Boolean(s && typeof s === "object"))
        .map((s) => ({
          capability: String(s.capability || "").trim(),
          role: normalizeStepRole(s.role),
          purpose: String(s.purpose || "Apply capability").trim(),
        }))
        .filter((s) => Boolean(s.capability));
      if (steps.length === 0) continue;

      const title = typeof item.title === "string" && item.title.trim() ? item.title.trim() : `Combo ${i + 1}`;
      const strategy = typeof item.strategy === "string" ? item.strategy.trim() : "Multi-capability workflow";
      const dormantKnown = new Set(inventory.dormantTools.map((d) => d.name));
      const requestedActivations = Array.isArray(item.activateTools)
        ? item.activateTools.map((v) => String(v).trim()).filter((v) => dormantKnown.has(v))
        : [];
      for (const s of steps) {
        if (dormantKnown.has(s.capability) && !requestedActivations.includes(s.capability)) {
          requestedActivations.push(s.capability);
        }
      }

      recipes.push({
        id: `llm-${i + 1}`,
        title,
        strategy,
        steps,
        activateTools: requestedActivations,
        kickoffPrompt: [
          `Execute task using the "${title}" ToolFlow combo (${strategy}):`,
          `Goal: ${goal}`,
          ...steps.map((s, idx) => `${idx + 1}. [${s.role}] \`${s.capability}\` — ${s.purpose}`),
          "Read listed skills upfront and complete verification before concluding.",
        ].join("\n"),
      });
    }

    return recipes.length > 0 ? recipes : fallback;
  } catch {
    return fallback;
  } finally {
    clearTimeout(timeout);
  }
}
