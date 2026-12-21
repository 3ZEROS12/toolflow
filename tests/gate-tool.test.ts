import { after, describe, test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { ExtensionAPI, PendingNamespace, ToolInfo } from "@earendil-works/pi-coding-agent";
import toolflowExtension from "../src/extension.js";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

after(() => {
  for (const dir of tempDirs) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

interface MockHarness {
  pi: ExtensionAPI;
  handlers: Map<string, Array<(event: any, ctx: any) => Promise<any>>>;
  tools: Map<string, any>;
  commands: Map<string, any>;
  statuses: Array<string | undefined>;
  notices: string[];
  activeTools: string[];
  sentUserMessages: string[];
  ctx: any;
}

function createMockHarness(
  cwd: string,
  initialActive = ["read", "edit", "write", "bash", "toolflow"],
  pendingNamespaces: PendingNamespace[] = []
): MockHarness {
  const handlers = new Map<string, Array<(event: any, ctx: any) => Promise<any>>>();
  const tools = new Map<string, any>();
  const commands = new Map<string, any>();
  const statuses: Array<string | undefined> = [];
  const notices: string[] = [];
  const sentUserMessages: string[] = [];
  let activeTools = [...initialActive];

  const allTools: ToolInfo[] = [
    { name: "read", description: "Read", parameters: {} as any, exposure: "direct", annotations: { readOnlyHint: true }, sourceInfo: { source: "core" } as any },
    { name: "edit", description: "Edit", parameters: {} as any, exposure: "direct", sourceInfo: { source: "core" } as any },
    { name: "write", description: "Write", parameters: {} as any, exposure: "direct", sourceInfo: { source: "core" } as any },
    { name: "bash", description: "Bash", parameters: {} as any, exposure: "direct", sourceInfo: { source: "core" } as any },
    { name: "grep", description: "Grep", parameters: {} as any, exposure: "direct", annotations: { readOnlyHint: true }, sourceInfo: { source: "core" } as any },
    { name: "mcp__search__ask", description: "Web research", parameters: {} as any, exposure: "deferred", annotations: { readOnlyHint: true, openWorldHint: true }, sourceInfo: { source: "mcp" } as any },
    { name: "mcp__browser__shot", description: "Capture screenshot", parameters: {} as any, exposure: "codemode", sourceInfo: { source: "mcp" } as any },
    { name: "anchor", description: "Sticky notes", parameters: {} as any, exposure: "direct", sourceInfo: { source: "extension" } as any },
    { name: "toolflow", description: "ToolFlow", parameters: {} as any, exposure: "direct", sourceInfo: { source: "extension" } as any },
  ];

  const slashCommands = [
    { name: "skill:docx", description: "Author Word docs", source: "skill", sourceInfo: { path: path.join(cwd, "docx", "SKILL.md"), source: "skill" } },
    { name: "skill:pdf", description: "Build PDF files", source: "skill", sourceInfo: { path: path.join(cwd, "pdf", "SKILL.md"), source: "skill" } },
  ];

  const ctx = {
    cwd,
    hasUI: false,
    ui: {
      setStatus: (_key: string, val: string | undefined) => {
        statuses.push(val);
      },
      notify: (msg: string) => {
        notices.push(msg);
      },
    },
  };

  const pi = {
    on(event: string, fn: any) {
      const list = handlers.get(event) ?? [];
      list.push(fn);
      handlers.set(event, list);
      return () => {};
    },
    registerTool(def: any) {
      tools.set(def.name, def);
    },
    registerCommand(name: string, def: any) {
      commands.set(name, def);
    },
    getAllTools: () => allTools,
    getActiveTools: () => activeTools,
    setActiveTools: (next: string[]) => {
      activeTools = [...next];
    },
    getCommands: () => slashCommands as any,
    getMcpServers: () => [{ name: "search", config: {}, extensionPath: "mcp.ts" }] as any,
    getPendingNamespaces: () => pendingNamespaces,
    sendUserMessage: (msg: string) => {
      sentUserMessages.push(msg);
    },
  } as unknown as ExtensionAPI;

  toolflowExtension(pi);

  return {
    pi,
    handlers,
    tools,
    commands,
    statuses,
    notices,
    get activeTools() {
      return activeTools;
    },
    sentUserMessages,
    ctx,
  };
}

async function emit(h: MockHarness, event: string, payload: any): Promise<any> {
  const list = h.handlers.get(event) ?? [];
  let res: any;
  for (const fn of list) {
    res = await fn(payload, h.ctx);
  }
  return res;
}

describe("advisory radar default, opt-in strict gate & toolflow tool", () => {
  test("advisory radar is ON by default (non-blocking), preserves Prompt Cache, and opt-in strict mode gates mutations until planned", async () => {
    const repo = makeTempDir("toolflow-gate-");
    const configPath = path.join(makeTempDir("toolflow-cfg-"), "toolflow.json");
    const prevCfg = process.env.TOOLFLOW_CONFIG_PATH;
    process.env.TOOLFLOW_CONFIG_PATH = configPath;

    try {
      fs.mkdirSync(path.join(repo, "docx"), { recursive: true });
      fs.writeFileSync(
        path.join(repo, "docx", "SKILL.md"),
        "---\nname: docx\ndescription: Author Word docs\n---\n# DOCX Rules\nAlways validate styles before saving.\n"
      );
      const h = createMockHarness(repo);
      await emit(h, "session_start", { type: "session_start", reason: "startup" });
      assert.ok(String(h.statuses.at(-1)).includes("radar"));

      // Greeting bypasses without locking or injecting context
      const greetRes = await emit(h, "before_agent_start", {
        type: "before_agent_start",
        messageType: "user",
        prompt: "hi",
        systemPrompt: "BASE_SYSTEM",
      });
      assert.equal(greetRes, undefined);

      // Substantive prompt injects non-cache-breaking advisory message and never blocks mutating tools by default
      const taskRes = await emit(h, "before_agent_start", {
        type: "before_agent_start",
        messageType: "user",
        prompt: "Create a Word docx summary and verify layout with screenshots",
        systemPrompt: "BASE_SYSTEM",
      });
      assert.ok(taskRes?.message);
      assert.equal(taskRes.systemPrompt, undefined);
      assert.equal(taskRes.message.customType, "toolflow-synergy");
      assert.equal(taskRes.message.display, false);
      assert.ok(taskRes.message.content.includes("Advisory Radar Mode"));
      assert.equal(await emit(h, "tool_call", { type: "tool_call", toolName: "edit", input: {} }), undefined);
      assert.equal(await emit(h, "tool_call", { type: "tool_call", toolName: "bash", input: {} }), undefined);

      // Enabling strict mode activates gating on the next substantive task
      const tfTool = h.tools.get("toolflow");
      const strictOut = await tfTool.execute("st1", { action: "strict" }, undefined, undefined, h.ctx);
      assert.ok(strictOut.content[0].text.includes("ON (strict gate)"));
      assert.ok(String(h.statuses.at(-1)).includes("strict"));

      await emit(h, "before_agent_start", {
        type: "before_agent_start",
        messageType: "user",
        prompt: "Build a polished Word docx report with visual screenshot verification",
        systemPrompt: "BASE_SYSTEM",
      });

      // Read-only tools stay unblocked before planning
      assert.equal(await emit(h, "tool_call", { type: "tool_call", toolName: "read", input: { path: "a" } }), undefined);
      assert.equal(
        await emit(h, "tool_call", { type: "tool_call", toolName: "invoke_subagent", input: { TypeName: "research" } }),
        undefined
      );
      assert.equal(
        await emit(h, "tool_call", { type: "tool_call", toolName: "anchor", input: { action: "list" } }),
        undefined
      );

      // Mutating tools are blocked in strict mode before calling toolflow.plan
      const editBlocked = await emit(h, "tool_call", { type: "tool_call", toolName: "edit", input: {} });
      assert.equal(editBlocked?.block, true);
      assert.ok(editBlocked.reason.includes("ToolFlow strict gate"));

      const bashBlocked = await emit(h, "tool_call", { type: "tool_call", toolName: "bash", input: {} });
      assert.equal(bashBlocked?.block, true);

      // survey lists capabilities cleanly without prematurely lifting mutation gate
      const surveyOut = await tfTool.execute("1", { action: "survey", goal: "docx report" }, undefined, undefined, h.ctx);
      assert.ok(surveyOut.content[0].text.includes("mcp__browser__shot"));
      const stillBlocked = await emit(h, "tool_call", { type: "tool_call", toolName: "write", input: {} });
      assert.equal(stillBlocked?.block, true);

      // plan unlocks execution, resolves SKILL.md path, and activates dormant tool listed in combo
      const planOut = await tfTool.execute(
        "2",
        {
          action: "plan",
          goal: "Generate docx report and verify visually",
          rationale: "Combine docx craft skill, browser screenshot verification, and search",
          combo: [
            { capability: "skill:docx", role: "craft", purpose: "Follow docx formatting rules" },
            { capability: "mcp__browser__shot", role: "verify", purpose: "Inspect rendered output" },
          ],
          activateTools: ["mcp__search__ask"],
        },
        undefined,
        undefined,
        h.ctx
      );
      assert.ok(planOut.content[0].text.includes("Unlocked".toLowerCase()) || planOut.content[0].text.includes("unlocked"));
      assert.ok(planOut.content[0].text.includes("SKILL.md"));
      assert.ok(planOut.content[0].text.includes("Always validate styles before saving."));
      assert.ok(h.activeTools.includes("mcp__browser__shot"));
      assert.ok(h.activeTools.includes("mcp__search__ask"));
      assert.ok(String(h.statuses.at(-1)).includes("2 chained"));

      // Mutating tools now pass cleanly
      assert.equal(await emit(h, "tool_call", { type: "tool_call", toolName: "write", input: {} }), undefined);
      assert.equal(await emit(h, "tool_call", { type: "tool_call", toolName: "bash", input: {} }), undefined);

      // Short follow-up & same-topic refinement stay unlocked
      const followUpRes = await emit(h, "before_agent_start", {
        type: "before_agent_start",
        messageType: "user",
        prompt: "continue",
        systemPrompt: "BASE_SYSTEM",
      });
      assert.equal(followUpRes, undefined);
      const refineRes = await emit(h, "before_agent_start", {
        type: "before_agent_start",
        messageType: "user",
        prompt: "Adjust heading margins in the docx report",
        systemPrompt: "BASE_SYSTEM",
      });
      assert.equal(refineRes, undefined);
      assert.equal(await emit(h, "tool_call", { type: "tool_call", toolName: "edit", input: {} }), undefined);

      // Agent can inspect status and switch between strict, off, and default advisory radar
      const statusOut = await tfTool.execute("s1", { action: "status" }, undefined, undefined, h.ctx);
      assert.ok(statusOut.content[0].text.includes("ON (strict gate)"));
      const offOut = await tfTool.execute("s2", { action: "off" }, undefined, undefined, h.ctx);
      assert.ok(offOut.content[0].text.includes("OFF"));
      assert.equal(h.statuses.at(-1), undefined);
      assert.equal(await emit(h, "tool_call", { type: "tool_call", toolName: "edit", input: {} }), undefined);
      const onOut = await tfTool.execute("s3", { action: "on" }, undefined, undefined, h.ctx);
      assert.ok(onOut.content[0].text.includes("ON (advisory radar)"));
      assert.ok(String(h.statuses.at(-1)).includes("radar"));

      // Re-enabling strict mode re-locks on a new substantive task
      await tfTool.execute("s4", { action: "strict" }, undefined, undefined, h.ctx);
      await emit(h, "before_agent_start", {
        type: "before_agent_start",
        messageType: "user",
        prompt: "Now refactor database schema migrations across the server",
        systemPrompt: "BASE_SYSTEM",
      });
      const reLocked = await emit(h, "tool_call", { type: "tool_call", toolName: "edit", input: {} });
      assert.equal(reLocked?.block, true);
    } finally {
      if (prevCfg === undefined) delete process.env.TOOLFLOW_CONFIG_PATH;
      else process.env.TOOLFLOW_CONFIG_PATH = prevCfg;
    }
  });

  test("pending MCP namespaces surface in status, survey, and preflight only while connecting", async () => {
    const repo = makeTempDir("toolflow-pending-");
    const configPath = path.join(makeTempDir("toolflow-cfg3-"), "toolflow.json");
    const prevCfg = process.env.TOOLFLOW_CONFIG_PATH;
    process.env.TOOLFLOW_CONFIG_PATH = configPath;
    try {
      const emptyHarness = createMockHarness(repo);
      await emit(emptyHarness, "session_start", { type: "session_start", reason: "startup" });
      const emptyTool = emptyHarness.tools.get("toolflow");
      const emptyStatus = await emptyTool.execute("s0", { action: "status" }, undefined, undefined, emptyHarness.ctx);
      const emptySurvey = await emptyTool.execute("s1", { action: "survey" }, undefined, undefined, emptyHarness.ctx);
      assert.equal(emptyStatus.content[0].text.includes("Initializing namespaces"), false);
      assert.equal(emptySurvey.content[0].text.includes("Initializing namespaces"), false);
      assert.deepEqual(emptyStatus.details.pendingNamespaces, []);

      const pending: PendingNamespace[] = [
        {
          namespace: { name: "mcp__docs", description: "Docs server connecting" },
          ready: new Promise<void>(() => {}),
        },
      ];
      const h = createMockHarness(repo, undefined, pending);
      await emit(h, "session_start", { type: "session_start", reason: "startup" });
      const tfTool = h.tools.get("toolflow");
      const statusOut = await tfTool.execute("p1", { action: "status" }, undefined, undefined, h.ctx);
      const surveyOut = await tfTool.execute("p2", { action: "survey" }, undefined, undefined, h.ctx);
      assert.ok(statusOut.content[0].text.includes("Initializing namespaces (tools not listed yet): mcp__docs (docs): Docs server connecting"));
      assert.ok(surveyOut.content[0].text.includes("Initializing namespaces (tools not listed yet):"));
      assert.ok(surveyOut.content[0].text.includes("- mcp__docs — Docs server connecting"));
      assert.deepEqual(statusOut.details.pendingNamespaces, ["mcp__docs"]);

      const preflight = await emit(h, "before_agent_start", {
        type: "before_agent_start",
        messageType: "user",
        prompt: "Search documentation and build a docx report",
        systemPrompt: "BASE_SYSTEM",
      });
      assert.equal(preflight.systemPrompt, undefined);
      assert.ok(preflight.message.content.includes("Initializing namespaces (tools not listed yet): mcp__docs (docs): Docs server connecting"));
    } finally {
      if (prevCfg === undefined) delete process.env.TOOLFLOW_CONFIG_PATH;
      else process.env.TOOLFLOW_CONFIG_PATH = prevCfg;
    }
  });

  test("user can switch between off, strict, and default advisory radar cleanly without host pollution", async () => {
    const repo = makeTempDir("toolflow-off-");
    const configPath = path.join(makeTempDir("toolflow-cfg2-"), "toolflow.json");
    const prevCfg = process.env.TOOLFLOW_CONFIG_PATH;
    process.env.TOOLFLOW_CONFIG_PATH = configPath;

    try {
      const h1 = createMockHarness(repo);
      await emit(h1, "session_start", { type: "session_start", reason: "startup" });
      assert.ok(String(h1.statuses.at(-1)).includes("radar"));

      const cmd = h1.commands.get("toolflow");
      await cmd.handler("off", h1.ctx);
      assert.equal(h1.statuses.at(-1), undefined);
      assert.equal(fs.existsSync(configPath), true);

      // Reload in a second session: stays OFF
      const h2 = createMockHarness(repo);
      await emit(h2, "session_start", { type: "session_start", reason: "reload" });
      assert.equal(h2.statuses.at(-1), undefined);
      const startRes = await emit(h2, "before_agent_start", {
        type: "before_agent_start",
        messageType: "user",
        prompt: "Refactor CLI entry",
        systemPrompt: "BASE",
      });
      assert.equal(startRes, undefined);
      assert.equal(await emit(h2, "tool_call", { type: "tool_call", toolName: "edit", input: {} }), undefined);

      // Enabling strict persists strict:true
      await h2.commands.get("toolflow").handler("strict", h2.ctx);
      assert.equal(fs.existsSync(configPath), true);
      assert.ok(String(h2.statuses.at(-1)).includes("strict"));

      // Returning to default advisory radar ('on') removes the override file cleanly
      await h2.commands.get("toolflow").handler("on", h2.ctx);
      assert.equal(fs.existsSync(configPath), false);
      assert.ok(String(h2.statuses.at(-1)).includes("radar"));
    } finally {
      if (prevCfg === undefined) delete process.env.TOOLFLOW_CONFIG_PATH;
      else process.env.TOOLFLOW_CONFIG_PATH = prevCfg;
    }
  });
});
