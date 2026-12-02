import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { AnchorHint, ToolFlowConfig } from "./types.js";

const TEST_CONFIG_FALLBACK = path.join(os.tmpdir(), `toolflow-test-${process.pid}.json`);

export function isTestEnvironment(): boolean {
  return Boolean(
    process.env.NODE_TEST_CONTEXT ||
      process.env.NODE_ENV === "test" ||
      process.env.VITEST
  );
}

export function normalizeWorkspacePath(inputPath: string): string {
  const resolved = path.resolve(inputPath || process.cwd()).replace(/\\/g, "/").replace(/\/+$/, "");
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

function expandHomeDir(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed === "~") return os.homedir();
  if (trimmed.startsWith("~/") || trimmed.startsWith("~\\")) {
    return path.join(os.homedir(), trimmed.slice(2));
  }
  return path.resolve(trimmed);
}

export function getPiAgentDir(): string {
  const envDir = process.env.PI_CODING_AGENT_DIR;
  if (envDir && envDir.trim()) {
    return expandHomeDir(envDir);
  }
  return path.join(os.homedir(), ".pi", "agent");
}

export function getToolFlowConfigPath(): string {
  const explicit = process.env.TOOLFLOW_CONFIG_PATH;
  if (explicit && explicit.trim()) {
    return path.resolve(explicit);
  }
  if (isTestEnvironment() && !process.env.PI_CODING_AGENT_DIR?.trim()) {
    return TEST_CONFIG_FALLBACK;
  }
  return path.join(getPiAgentDir(), "toolflow.json");
}

function atomicWriteJson(targetPath: string, data: unknown): void {
  const dir = path.dirname(targetPath);
  fs.mkdirSync(dir, { recursive: true });
  const tempPath = path.join(dir, `.toolflow.${process.pid}.${Date.now()}.tmp`);
  const payload = JSON.stringify(data, null, 2) + "\n";
  try {
    fs.writeFileSync(tempPath, payload, "utf-8");
    try {
      fs.renameSync(tempPath, targetPath);
    } catch {
      fs.copyFileSync(tempPath, targetPath);
    }
  } finally {
    try {
      if (fs.existsSync(tempPath)) fs.unlinkSync(tempPath);
    } catch {
      // Ignore cleanup failure
    }
  }
}

export function loadToolFlowConfig(): ToolFlowConfig {
  const filePath = getToolFlowConfigPath();
  if (!fs.existsSync(filePath)) {
    return { enabled: true, strict: false };
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, "utf-8")) as Record<string, unknown>;
    const enabled = parsed?.enabled === false ? false : true;
    const strict = enabled && parsed?.strict === true;
    return { enabled, strict };
  } catch {
    return { enabled: true, strict: false };
  }
}

export function saveToolFlowConfig(config: ToolFlowConfig): void {
  const filePath = getToolFlowConfigPath();
  const enabled = Boolean(config.enabled);
  const strict = enabled && Boolean(config.strict);
  if (enabled && !strict) {
    // Keep zero config clutter when default advisory radar mode is restored.
    try {
      if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
    } catch {
      atomicWriteJson(filePath, { enabled: true, strict: false });
    }
    return;
  }
  atomicWriteJson(filePath, strict ? { enabled: true, strict: true } : { enabled: false });
}

export function saveToolFlowEnabled(enabled: boolean, strict = false): void {
  saveToolFlowConfig({ enabled, strict });
}

interface RawAnchorEntry {
  id?: string | number;
  title?: string;
  cwd?: string;
  project?: string;
  status?: string;
  steps?: unknown;
  progress?: { done?: number; total?: number };
}

function extractNextIncompleteStep(steps: unknown, doneFallback?: number): string | undefined {
  if (!Array.isArray(steps) || steps.length === 0) return undefined;
  for (const step of steps) {
    if (typeof step === "string" && step.trim()) {
      return step.trim();
    }
    if (step && typeof step === "object") {
      const record = step as Record<string, unknown>;
      if (record.done !== true) {
        const text = typeof record.text === "string" ? record.text : typeof record.label === "string" ? record.label : "";
        if (text.trim()) return text.trim();
      }
    }
  }
  if (typeof doneFallback === "number" && doneFallback >= 0 && doneFallback < steps.length) {
    const fallback = steps[doneFallback];
    if (typeof fallback === "string" && fallback.trim()) return fallback.trim();
  }
  return undefined;
}

export function loadWorkspaceAnchorHints(cwd: string): AnchorHint[] {
  if (isTestEnvironment() && !process.env.ANCHOR_DIR?.trim()) {
    return [];
  }
  const anchorDir = process.env.ANCHOR_DIR?.trim()
    ? expandHomeDir(process.env.ANCHOR_DIR)
    : path.join(os.homedir(), ".anchor");
  const statePath = path.join(anchorDir, "state.json");
  if (!fs.existsSync(statePath)) return [];

  try {
    const raw = JSON.parse(fs.readFileSync(statePath, "utf-8")) as { anchors?: RawAnchorEntry[] };
    if (!raw || !Array.isArray(raw.anchors)) return [];

    const target = normalizeWorkspacePath(cwd);
    const out: AnchorHint[] = [];

    for (const item of raw.anchors) {
      if (!item || item.status !== "active") continue;
      const anchorCwd = typeof item.cwd === "string" && item.cwd.trim() ? normalizeWorkspacePath(item.cwd) : "";
      const project = typeof item.project === "string" ? item.project.trim().toLowerCase() : "";
      const targetsRepo = anchorCwd ? anchorCwd === target : project === "global";
      if (!targetsRepo) continue;

      const title = typeof item.title === "string" ? item.title.trim() : "";
      if (!title) continue;
      out.push({
        id: String(item.id ?? out.length + 1),
        title,
        nextStep: extractNextIncompleteStep(item.steps, item.progress?.done),
      });
    }

    return out;
  } catch {
    return [];
  }
}
