import * as fs from "node:fs";
import * as path from "node:path";
import type { PendingNamespace, RegisteredMcpServer, SlashCommandInfo, ToolInfo } from "@earendil-works/pi-coding-agent";
import { loadWorkspaceAnchorHints } from "./storage.js";
import type {
  CapabilityEntry,
  CapabilityInventory,
  CapabilityKind,
  CapabilityRole,
  PendingNamespaceSummary,
  ToolExposureKind,
  WorkspaceSnapshot,
} from "./types.js";

export interface InventoryHost {
  getAllTools?: () => readonly ToolInfo[];
  getActiveTools?: () => readonly string[];
  getCommands?: () => readonly SlashCommandInfo[];
  getMcpServers?: () => readonly RegisteredMcpServer[];
  getPendingNamespaces?: () => readonly PendingNamespace[];
}

export const BASELINE_TOOL_NAMES = new Set([
  "read",
  "edit",
  "write",
  "bash",
  "powershell",
  "grep",
  "find",
  "ls",
]);

const SKILL_READ_CACHE = new Map<string, { mtimeMs: number; size: number; summary: string }>();

const STOP_WORDS = new Set([
  "the", "and", "for", "with", "that", "this", "from", "into", "when", "where", "your",
  "use", "used", "using", "tool", "tools", "skill", "skills", "user", "file", "files",
  "can", "will", "not", "are", "was", "were", "has", "have", "all", "any", "only",
  "make", "call", "read", "write", "run", "command", "extension", "pi",
]);

export function tokenizeKeywords(text: string): string[] {
  const lowered = text.toLowerCase();
  const ascii = lowered.match(/[a-z0-9][a-z0-9_+.-]{1,}/g) ?? [];
  const tokens = new Set<string>();
  for (const word of ascii) {
    if (word.length >= 2 && !STOP_WORDS.has(word)) {
      tokens.add(word);
      if (word.includes("-") || word.includes("_") || word.includes("/")) {
        for (const sub of word.split(/[-_/]+/)) {
          if (sub.length >= 2 && !STOP_WORDS.has(sub)) tokens.add(sub);
        }
      }
    }
  }
  return [...tokens];
}

export function cleanCapabilityName(raw: string): string {
  let clean = raw.trim();
  if (clean.startsWith("skill:")) clean = clean.slice("skill:".length);
  if (clean.startsWith("mcp__")) {
    const parts = clean.split("__").filter(Boolean);
    if (parts.length >= 3) clean = `${parts[1]}/${parts.slice(2).join("_")}`;
  }
  return clean.replace(/^pi-/, "").trim() || raw;
}

function cleanNamespaceName(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.startsWith("mcp__")) {
    const rest = trimmed.slice("mcp__".length).trim();
    if (rest) return rest;
  }
  return cleanCapabilityName(trimmed);
}

export function formatPendingNamespaceSummary(pending: readonly PendingNamespaceSummary[], max = 6): string {
  const shown = pending.slice(0, max).map((ns) => {
    const label = ns.cleanName && ns.cleanName !== ns.name ? `${ns.name} (${ns.cleanName})` : ns.name;
    if (!ns.description) return label;
    const desc = ns.description.length > 80 ? `${ns.description.slice(0, 77)}...` : ns.description;
    return `${label}: ${desc}`;
  });
  const extra = pending.length - shown.length;
  return extra > 0 ? `${shown.join(", ")} (+${extra} more)` : shown.join(", ");
}

function readSkillSummary(filePath: string | undefined): string | undefined {
  if (!filePath || !filePath.endsWith(".md")) return undefined;
  try {
    const stat = fs.statSync(filePath);
    if (!stat.isFile()) return undefined;
    const cached = SKILL_READ_CACHE.get(filePath);
    if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
      return cached.summary || undefined;
    }

    const raw = fs.readFileSync(filePath, "utf-8");
    const head = raw.split(/\r?\n/).slice(0, 50).join("\n");
    let summary = "";
    const descMatch = head.match(/^\s*description:\s*(.+)$/im);
    if (descMatch && descMatch[1]) {
      summary = descMatch[1].trim().replace(/^["']|["']$/g, "");
    } else {
      const heading = head.split(/\r?\n/).find((line) => /^#+\s+\S/.test(line));
      if (heading) summary = heading.replace(/^#+\s+/, "").trim();
    }
    SKILL_READ_CACHE.set(filePath, { mtimeMs: stat.mtimeMs, size: stat.size, summary });
    return summary || undefined;
  } catch {
    return undefined;
  }
}

export function readSkillExcerpt(filePath: string | undefined, maxLines = 14): string | undefined {
  if (!filePath || !filePath.endsWith(".md")) return undefined;
  try {
    if (!fs.existsSync(filePath)) return undefined;
    const raw = fs.readFileSync(filePath, "utf-8");
    const lines = raw.split(/\r?\n/);
    let startIdx = 0;
    if (lines[0]?.trim() === "---") {
      const endFrontmatter = lines.indexOf("---", 1);
      if (endFrontmatter > 0) startIdx = endFrontmatter + 1;
    }
    const picked = lines
      .slice(startIdx)
      .map((l) => l.trimEnd())
      .filter((l) => l.trim().length > 0)
      .slice(0, maxLines);
    if (picked.length === 0) return undefined;
    const joined = picked.join("\n");
    return joined.length > 650 ? `${joined.slice(0, 647)}...` : joined;
  } catch {
    return undefined;
  }
}

export function classifyCapabilityRole(input: {
  name: string;
  description: string;
  kind: CapabilityKind;
  namespace?: string;
  readOnlyHint?: boolean;
  openWorldHint?: boolean;
  destructiveHint?: boolean;
}): CapabilityRole {
  const nameLower = input.name.toLowerCase();
  const descLower = `${input.description} ${input.namespace || ""}`.toLowerCase();
  const lower = `${nameLower} ${descLower}`;

  if (/\b(?:test|tdd|review|audit|lint|assert|validate|screenshot|inspect|coverage|e2e|debug|debugging)\b/.test(nameLower)) {
    return "verify";
  }
  if (
    (input.readOnlyHint && input.openWorldHint) ||
    /\b(?:search|find|grep|ls|fetch|crawl|web|news|docs?|literature|arxiv|pubmed|openalex|biorxiv|europepmc|openfda|anchor|memory|recall|ask|sitemap|read_resource|list_resources|tool_search)\b/.test(
      lower
    )
  ) {
    return "scout";
  }
  if (
    input.kind === "skill" ||
    input.kind === "prompt" ||
    /\b(?:plan|spec|architect|design|workflow|orchestrat|subagent|swarm|docx|pdf|xlsx|typst|html|diagram|mermaid|translate|lingual|template)\b/.test(
      lower
    )
  ) {
    if (/\b(?:test|review|audit|lint|coverage|e2e|qa)\b/.test(lower) && !/\b(?:docx|pdf|xlsx|typst|html|diagram)\b/.test(lower)) {
      return "verify";
    }
    return "craft";
  }
  if (/\b(?:test|verify|audit|review|lint|check|assert|validate|screenshot|inspect|coverage|e2e)\b/.test(lower)) {
    return "verify";
  }
  if (input.readOnlyHint && !input.destructiveHint) {
    return "scout";
  }
  return "execute";
}

function summarizeWorkspace(cwd: string): WorkspaceSnapshot {
  const safeCwd = path.resolve(cwd || process.cwd());
  const snapshot: WorkspaceSnapshot = {
    cwd: safeCwd,
    name: path.basename(safeCwd) || "workspace",
    kind: "general",
    scripts: [],
    markers: [],
  };

  try {
    const pkgPath = path.join(safeCwd, "package.json");
    if (fs.existsSync(pkgPath)) {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf-8")) as {
        name?: unknown;
        scripts?: Record<string, unknown>;
      };
      if (typeof pkg.name === "string" && pkg.name.trim()) snapshot.name = pkg.name.trim();
      if (pkg.scripts && typeof pkg.scripts === "object") {
        snapshot.scripts = Object.keys(pkg.scripts).slice(0, 8);
      }
      snapshot.markers.push("package.json");
      snapshot.kind = "node";
    }
    for (const marker of ["tsconfig.json", "pyproject.toml", "Cargo.toml", "go.mod", "Dockerfile", ".git"]) {
      if (fs.existsSync(path.join(safeCwd, marker))) {
        snapshot.markers.push(marker);
        if (marker === "pyproject.toml") snapshot.kind = "python";
        if (marker === "Cargo.toml") snapshot.kind = "rust";
        if (marker === "go.mod") snapshot.kind = "go";
      }
    }
    if (fs.existsSync(path.join(safeCwd, "tsconfig.json")) && snapshot.kind === "node") {
      snapshot.kind = "typescript";
    }
  } catch {
    // Ignore unreadable workspace metadata
  }

  return snapshot;
}

function inferMcpServerName(tool: ToolInfo): string | undefined {
  if (tool.name.startsWith("mcp__")) {
    const parts = tool.name.split("__");
    if (parts[1]) return parts[1];
  }
  const nsName = tool.namespace?.name;
  if (nsName && nsName.startsWith("mcp__")) {
    return nsName.slice("mcp__".length);
  }
  return nsName || undefined;
}

function inferToolKind(tool: ToolInfo): CapabilityKind {
  if (tool.name.startsWith("mcp__") || tool.namespace?.name?.startsWith("mcp__")) {
    return "mcp";
  }
  if (tool.sourceInfo?.source === "extension") {
    return "extension";
  }
  return "tool";
}

function inferCommandKind(cmd: SlashCommandInfo): CapabilityKind {
  if (cmd.source === "skill") return "skill";
  if (cmd.source === "prompt") return "prompt";
  return "extension";
}

export function collectCapabilityInventory(host: InventoryHost, cwd: string): CapabilityInventory {
  const safeCwd = path.resolve(cwd || process.cwd());
  const rawTools = host.getAllTools?.() ?? [];
  const activeToolNames = [...(host.getActiveTools?.() ?? [])];
  const activeSet = new Set(activeToolNames);
  const rawCommands = host.getCommands?.() ?? [];
  const mcpServers = (host.getMcpServers?.() ?? []).map((s) => s.name).filter(Boolean);
  const pendingNamespaces: PendingNamespaceSummary[] = [];
  const seenPending = new Set<string>();
  for (const pending of host.getPendingNamespaces?.() ?? []) {
    const ns = pending?.namespace;
    const rawName = typeof ns?.name === "string" ? ns.name.trim() : "";
    if (!rawName || seenPending.has(rawName)) continue;
    seenPending.add(rawName);
    const summary: PendingNamespaceSummary = {
      name: rawName,
      cleanName: cleanNamespaceName(rawName),
    };
    const description = typeof ns?.description === "string" ? ns.description.trim() : "";
    if (description) summary.description = description;
    const instructions = typeof ns?.instructions === "string" ? ns.instructions.trim() : "";
    if (instructions) summary.instructions = instructions;
    pendingNamespaces.push(summary);
  }

  const entries: CapabilityEntry[] = [];
  const seenIds = new Set<string>();

  for (const tool of rawTools) {
    if (!tool || !tool.name || tool.name === "toolflow" || tool.exposure === "hidden") continue;
    const id = `tool:${tool.name}`;
    if (seenIds.has(id)) continue;
    seenIds.add(id);

    const kind = inferToolKind(tool);
    const mcpServer = inferMcpServerName(tool);
    const description = (tool.description || tool.namespace?.description || `${tool.name} tool`).trim();
    const isBaseline = BASELINE_TOOL_NAMES.has(tool.name);
    const active = activeToolNames.length > 0 ? activeSet.has(tool.name) : tool.exposure === "direct" || tool.exposure === "model-only";
    const exposure = (tool.exposure || "direct") as ToolExposureKind;

    entries.push({
      id,
      name: tool.name,
      cleanName: cleanCapabilityName(tool.name),
      kind,
      role: classifyCapabilityRole({
        name: tool.name,
        description,
        kind,
        namespace: tool.namespace?.description || tool.namespace?.name,
        readOnlyHint: tool.annotations?.readOnlyHint,
        openWorldHint: tool.annotations?.openWorldHint,
        destructiveHint: tool.annotations?.destructiveHint,
      }),
      description,
      exposure,
      active,
      isBaseline,
      namespace: tool.namespace?.name,
      sourcePath: tool.sourceInfo?.path,
      mcpServer,
      readOnlyHint: tool.annotations?.readOnlyHint,
      openWorldHint: tool.annotations?.openWorldHint,
      destructiveHint: tool.annotations?.destructiveHint,
      keywords: tokenizeKeywords(
        `${tool.name} ${cleanCapabilityName(tool.name)} ${description} ${tool.namespace?.description || ""}`
      ),
    });
  }

  for (const cmd of rawCommands) {
    if (!cmd || !cmd.name || cmd.name === "toolflow") continue;
    const kind = inferCommandKind(cmd);
    const id = `${kind}:${cmd.name}`;
    if (seenIds.has(id)) continue;
    seenIds.add(id);

    const skillSummary = kind === "skill" ? readSkillSummary(cmd.sourceInfo?.path) : undefined;
    const description = (cmd.description || skillSummary || `${kind}: ${cmd.name}`).trim();
    const clean = cleanCapabilityName(cmd.name);

    entries.push({
      id,
      name: cmd.name,
      cleanName: clean,
      kind,
      role: classifyCapabilityRole({ name: clean, description, kind }),
      description,
      exposure: "command",
      active: true,
      isBaseline: false,
      sourcePath: cmd.sourceInfo?.path,
      keywords: tokenizeKeywords(`${cmd.name} ${clean} ${description}`),
    });
  }

  const byRole: Record<CapabilityRole, CapabilityEntry[]> = {
    scout: [],
    craft: [],
    execute: [],
    verify: [],
  };
  for (const entry of entries) {
    byRole[entry.role].push(entry);
  }

  const dormantTools = entries.filter(
    (entry) => !entry.isBaseline && entry.exposure !== "command" && !entry.active
  );

  return {
    cwd: safeCwd,
    generatedAt: Date.now(),
    entries,
    mcpServers,
    pendingNamespaces,
    activeToolNames,
    dormantTools,
    byRole,
    workspace: summarizeWorkspace(safeCwd),
    anchors: loadWorkspaceAnchorHints(safeCwd),
  };
}
