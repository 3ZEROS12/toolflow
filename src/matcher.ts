import { BASELINE_TOOL_NAMES, tokenizeKeywords } from "./inventory.js";
import type { CapabilityEntry, CapabilityInventory, CapabilityRole } from "./types.js";

const ROLES: readonly CapabilityRole[] = ["scout", "craft", "execute", "verify"];

const SHORT_ACKS = new Set([
  "ok",
  "okay",
  "yes",
  "no",
  "yep",
  "nope",
  "sure",
  "thanks",
  "thank you",
  "thx",
  "hi",
  "hello",
  "hey",
  "ping",
  "done",
  "cool",
  "nice",
  "lgtm",
  "good",
  "\u597d",
  "\u597d\u7684",
  "\u884c",
  "\u55ef",
  "\u8c22\u8c22",
  "\u4f60\u597d",
  "\u6536\u5230",
  "\u660e\u767d",
]);

const FOLLOW_UPS = new Set([
  "continue",
  "go ahead",
  "proceed",
  "do it",
  "next",
  "next step",
  "sounds good",
  "carry on",
  "looks good",
  "\u7ee7\u7eed",
  "\u5f00\u59cb",
  "\u5f00\u59cb\u5427",
  "\u7ee7\u7eed\u5427",
  "\u6309\u8fd9\u4e2a\u6765",
  "\u4e0b\u4e00\u6b65",
]);

const ALWAYS_READ_ONLY_TOOLS = new Set([
  "toolflow",
  "read",
  "grep",
  "find",
  "ls",
  "tool_search",
  "list_mcp_resources",
  "list_mcp_resource_templates",
  "read_mcp_resource",
]);

const READ_ONLY_ANCHOR_ACTIONS = new Set(["list", "status", "search"]);

function normalizePhrase(text: string): string {
  return text.trim().toLowerCase().replace(/[.!?~,\u3002\uff01\uff1f\uff0c]+$/g, "").trim();
}

export function isNonActionChat(prompt: string): boolean {
  const trimmed = prompt.trim();
  if (!trimmed) return true;
  if (trimmed.startsWith("/") || trimmed.startsWith("!")) return true;
  const normalized = normalizePhrase(trimmed);
  if (!normalized) return true;
  if (SHORT_ACKS.has(normalized)) return true;
  return normalized.length <= 2 && !/[a-z0-9]/i.test(normalized);
}

export function isShortFollowUp(prompt: string): boolean {
  const normalized = normalizePhrase(prompt);
  if (!normalized) return false;
  return FOLLOW_UPS.has(normalized);
}

export function computeIntentKey(prompt: string): string {
  const tokens = tokenizeKeywords(prompt).slice(0, 8).sort();
  if (tokens.length > 0) return tokens.join(" ");
  return normalizePhrase(prompt).slice(0, 40);
}

export function isSameTopicContinuation(
  prompt: string,
  activeGoal: string,
  previousPrompt: string
): boolean {
  if (isShortFollowUp(prompt)) return true;
  const trimmed = prompt.trim();
  if (!trimmed || trimmed.length > 140) return false;
  if (/\b(?:now|instead|switch to|unrelated|new task)\b|\u6362\u6210|\u53e6\u5916|\u65b0\u4efb\u52a1/i.test(trimmed)) {
    return false;
  }

  const priorText = `${activeGoal} ${previousPrompt}`;
  for (const bridge of DOMAIN_BRIDGES) {
    if (bridge.trigger.test(trimmed) && !bridge.trigger.test(priorText)) {
      return false;
    }
  }

  const currentTokens = tokenizeKeywords(trimmed);
  if (currentTokens.length === 0) return false;
  const priorTokens = new Set(tokenizeKeywords(priorText));
  const overlap = currentTokens.filter((token) => priorTokens.has(token)).length;
  return overlap >= 1 && currentTokens.length <= 12;
}

export function isReadOnlyToolCall(
  toolName: string,
  input: unknown,
  inventory?: CapabilityInventory
): boolean {
  if (ALWAYS_READ_ONLY_TOOLS.has(toolName)) return true;

  if (toolName === "invoke_subagent" && input && typeof input === "object") {
    const typeName = String((input as Record<string, unknown>).TypeName || "").toLowerCase();
    if (typeName === "research") return true;
  }

  if (toolName === "anchor" && input && typeof input === "object") {
    const action = String((input as Record<string, unknown>).action || "").toLowerCase();
    if (READ_ONLY_ANCHOR_ACTIONS.has(action)) return true;
  }

  if (inventory) {
    const matched = inventory.entries.find(
      (entry) => entry.name === toolName && entry.exposure !== "command"
    );
    if (matched?.readOnlyHint === true && matched.destructiveHint !== true) {
      return true;
    }
  }

  return false;
}

interface ScoredCandidate {
  entry: CapabilityEntry;
  score: number;
}

const DOMAIN_BRIDGES: Array<{ trigger: RegExp; boost: RegExp; weight: number }> = [
  {
    trigger: /\b(?:ui|frontend|page|web|html|css|component|browser|render|layout|visual|dom)\b/i,
    boost: /\b(?:browser|puppeteer|playwright|chrome|screenshot|evaluate|visual|html)\b/i,
    weight: 4,
  },
  {
    trigger: /\b(?:bug|fix|error|fail|crash|debug|broken|issue)\b/i,
    boost: /\b(?:debug|test|search|grep|browser|verify|inspect|review|systematic)\b/i,
    weight: 3.5,
  },
  {
    trigger: /\b(?:doc|docs|report|word|docx|pdf|sheet|xlsx|excel|csv|typst|slide|memo)\b/i,
    boost: /\b(?:docx|pdf|xlsx|typst|image|markdown|html|visual)\b/i,
    weight: 5,
  },
  {
    trigger: /\b(?:paper|research|study|arxiv|pubmed|clinical|trial|medical|citation|search|latest|news|api)\b/i,
    boost: /\b(?:search|ask|crawl|web|arxiv|pubmed|openalex|biorxiv|europepmc|openfda|mcp)\b/i,
    weight: 4.5,
  },
  {
    trigger: /\b(?:refactor|migrate|architect|multi|feature|system|workflow|pipeline|build|implement)\b/i,
    boost: /\b(?:subagent|orchestr|anchor|plan|test|review|verify|research|mcp)\b/i,
    weight: 3,
  },
];

function scoreEntry(
  prompt: string,
  promptTokens: Set<string>,
  inventory: CapabilityInventory,
  entry: CapabilityEntry
): number {
  let score = 0;
  const hay = `${entry.name} ${entry.cleanName} ${entry.description}`.toLowerCase();

  for (const token of entry.keywords) {
    if (promptTokens.has(token)) score += 3;
  }
  if (prompt.toLowerCase().includes(entry.cleanName.toLowerCase())) {
    score += 5;
  }

  for (const bridge of DOMAIN_BRIDGES) {
    if (bridge.trigger.test(prompt) && bridge.boost.test(hay)) {
      score += bridge.weight;
    }
  }

  for (const script of inventory.workspace.scripts) {
    if (entry.role === "verify" && (script === "test" || script === "check" || script === "lint")) {
      score += 0.5;
    }
  }

  // Slightly lift skills, MCP tools, and dormant tools so models do not overlook them.
  if (entry.kind === "skill") score += 1.2;
  if (entry.kind === "mcp" || entry.kind === "extension") score += 1.0;
  if (!entry.active) score += 0.8;
  if (entry.name === "anchor" && inventory.anchors.length > 0) score += 2.5;

  return score;
}

export function selectSynergyCandidates(
  prompt: string,
  inventory: CapabilityInventory,
  limit = 10
): CapabilityEntry[] {
  const pool = inventory.entries.filter((entry) => !entry.isBaseline && !BASELINE_TOOL_NAMES.has(entry.name));
  if (pool.length === 0) return [];

  const promptTokens = new Set(tokenizeKeywords(prompt));
  const scored: ScoredCandidate[] = pool
    .map((entry) => ({
      entry,
      score: scoreEntry(prompt, promptTokens, inventory, entry),
    }))
    .sort((a, b) => b.score - a.score || a.entry.cleanName.localeCompare(b.entry.cleanName));

  const picked: CapabilityEntry[] = [];
  const pickedIds = new Set<string>();

  // Guarantee cross-role representation first so complementary pairs always surface.
  for (const role of ROLES) {
    const roleMatch = scored.find((item) => item.entry.role === role && !pickedIds.has(item.entry.id));
    if (roleMatch && picked.length < limit) {
      picked.push(roleMatch.entry);
      pickedIds.add(roleMatch.entry.id);
    }
  }

  // Ensure at least one dormant/deferred tool is surfaced if relevant or available.
  const bestDormant = scored.find((item) => !item.entry.active && !pickedIds.has(item.entry.id));
  if (bestDormant && bestDormant.score > 1.0 && picked.length < limit) {
    picked.push(bestDormant.entry);
    pickedIds.add(bestDormant.entry.id);
  }

  for (const item of scored) {
    if (picked.length >= limit) break;
    if (!pickedIds.has(item.entry.id)) {
      picked.push(item.entry);
      pickedIds.add(item.entry.id);
    }
  }

  return picked;
}
