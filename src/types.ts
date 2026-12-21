export type CapabilityRole = "scout" | "craft" | "execute" | "verify";

export type CapabilityKind = "tool" | "skill" | "prompt" | "extension" | "mcp";

export type ToolExposureKind =
  | "direct"
  | "model-only"
  | "codemode"
  | "deferred"
  | "hidden"
  | "command";

export interface CapabilityEntry {
  id: string;
  name: string;
  cleanName: string;
  kind: CapabilityKind;
  role: CapabilityRole;
  description: string;
  exposure: ToolExposureKind;
  active: boolean;
  isBaseline: boolean;
  namespace?: string;
  sourcePath?: string;
  mcpServer?: string;
  readOnlyHint?: boolean;
  openWorldHint?: boolean;
  destructiveHint?: boolean;
  keywords: string[];
}

export interface WorkspaceSnapshot {
  cwd: string;
  name: string;
  kind: string;
  scripts: string[];
  markers: string[];
}

export interface AnchorHint {
  id: string;
  title: string;
  nextStep?: string;
}

export interface PendingNamespaceSummary {
  name: string;
  cleanName: string;
  description?: string;
  instructions?: string;
}

export interface CapabilityInventory {
  cwd: string;
  generatedAt: number;
  entries: CapabilityEntry[];
  mcpServers: string[];
  pendingNamespaces: PendingNamespaceSummary[];
  activeToolNames: string[];
  dormantTools: CapabilityEntry[];
  byRole: Record<CapabilityRole, CapabilityEntry[]>;
  workspace: WorkspaceSnapshot;
  anchors: AnchorHint[];
}

export interface ComboStep {
  capability: string;
  role: CapabilityRole;
  purpose: string;
}

export interface ComboPlan {
  runId: number;
  goal: string;
  rationale: string;
  combo: ComboStep[];
  activatedTools: string[];
  skillPaths: string[];
  createdAt: number;
}

export interface ComboRecipe {
  id: string;
  title: string;
  strategy: string;
  steps: ComboStep[];
  activateTools: string[];
  kickoffPrompt: string;
}

export interface ToolFlowConfig {
  enabled: boolean;
  strict?: boolean;
}

export interface ToolFlowSessionState {
  enabled: boolean;
  strict: boolean;
  runId: number;
  requiresPlan: boolean;
  plannedThisRun: boolean;
  currentPlan: ComboPlan | null;
  initialActiveToolsSnapshot: string[] | null;
  activatedByToolFlow: string[];
  lastIntentKey: string;
  suppressNextGateReset: boolean;
  blockedAttempts: number;
}
