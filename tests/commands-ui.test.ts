import { after, describe, test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import toolflowExtension from "../src/extension.js";
import { createToolFlowAutocompleteProvider, getToolFlowCompletions } from "../src/commands.js";
import { openToolFlowWorkbench } from "../src/ui.js";
import { createInitialSessionState } from "../src/gate.js";
import { collectCapabilityInventory } from "../src/inventory.js";
import { clampColumns, displayWidth } from "../src/width.js";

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

describe("commands, UI workbench, and width", () => {
  test("slash completions cover subcommands and /toolflow <goal> launches without relocking", async () => {
    const repo = makeTempDir("toolflow-cmd-");
    const configPath = path.join(makeTempDir("toolflow-cmd-cfg-"), "toolflow.json");
    const prevCfg = process.env.TOOLFLOW_CONFIG_PATH;
    process.env.TOOLFLOW_CONFIG_PATH = configPath;

    try {
      const all = getToolFlowCompletions("");
      assert.ok(all && all.some((c) => c.value === "off") && all.some((c) => c.value === "activate") && all.some((c) => c.value === "compose"));
      const partial = getToolFlowCompletions("ac");
      assert.deepEqual(partial?.map((c) => c.value), ["activate"]);
      const dormant = getToolFlowCompletions("activate ", ["mcp__browser__open"]);
      assert.deepEqual(dormant?.map((c) => c.value), ["activate mcp__browser__open"]);
      assert.equal(getToolFlowCompletions("build a feature"), null);

      const handlers = new Map<string, any>();
      const commands = new Map<string, any>();
      const notices: string[] = [];
      const sentMessages: string[] = [];
      let activeTools = ["read", "edit", "bash", "toolflow"];

      const pi = {
        on: (ev: string, fn: any) => handlers.set(ev, fn),
        registerTool: () => {},
        registerCommand: (name: string, def: any) => commands.set(name, def),
        getAllTools: () => [
          { name: "read", description: "Read", parameters: {} as any, exposure: "direct", annotations: { readOnlyHint: true }, sourceInfo: { source: "core" } as any },
          { name: "edit", description: "Edit", parameters: {} as any, exposure: "direct", sourceInfo: { source: "core" } as any },
          { name: "bash", description: "Bash", parameters: {} as any, exposure: "direct", sourceInfo: { source: "core" } as any },
          { name: "mcp__browser__open", description: "Open browser page to verify", parameters: {} as any, exposure: "deferred", sourceInfo: { source: "mcp" } as any },
          { name: "toolflow", description: "ToolFlow", parameters: {} as any, exposure: "direct", sourceInfo: { source: "extension" } as any },
        ],
        getActiveTools: () => activeTools,
        setActiveTools: (next: string[]) => {
          activeTools = [...next];
        },
        getCommands: () => [
          { name: "skill:html-demo", description: "Visual HTML explainer", source: "skill", sourceInfo: { path: "/skills/html.md", source: "skill" } },
        ],
        getMcpServers: () => [],
        sendUserMessage: (msg: string) => sentMessages.push(msg),
      } as unknown as ExtensionAPI;

      toolflowExtension(pi);

      const ctx: any = {
        cwd: repo,
        hasUI: false,
        ui: {
          setStatus: () => {},
          notify: (msg: string) => notices.push(msg),
        },
      };

      await handlers.get("session_start")({ type: "session_start", reason: "startup" }, ctx);

      const cmd = commands.get("toolflow");
      await cmd.handler("help", ctx);
      await cmd.handler("list", ctx);
      await cmd.handler("status", ctx);
      assert.equal(notices.length, 3);
      assert.ok(notices[1].includes("mcp__browser__open"));

      // Unknown short single token warns without launching an accidental LLM compose
      await cmd.handler("foobar", ctx);
      assert.equal(sentMessages.length, 0);
      assert.ok(notices.at(-1)?.includes("Unknown subcommand"));

      // Tab completion via createToolFlowAutocompleteProvider handles dormant names on force=true
      let delegated = 0;
      const wrapped = createToolFlowAutocompleteProvider(pi, () => repo, {
        getSuggestions() {
          delegated++;
          return null;
        },
        applyCompletion(lines, cursorLine, cursorCol) {
          return { lines, cursorLine, cursorCol };
        },
      });
      const forced = await wrapped.getSuggestions(["/toolflow activate "], 0, 19, { signal: new AbortController().signal, force: true });
      assert.equal(delegated, 0);
      assert.deepEqual(forced?.items.map((i) => i.value), ["activate mcp__browser__open"]);

      // /toolflow <goal> activates dormant tools and dispatches without locking itself out
      await cmd.handler("Build visual demo and verify layout", ctx);
      assert.equal(sentMessages.length, 1);
      assert.ok(sentMessages[0].includes("ToolFlow combo"));
      assert.ok(activeTools.includes("mcp__browser__open"));

      const hookStart = handlers.get("before_agent_start");
      const suppressed = await hookStart(
        { type: "before_agent_start", messageType: "user", prompt: sentMessages[0], systemPrompt: "S" },
        ctx
      );
      assert.equal(suppressed, undefined);
      assert.equal(
        await handlers.get("tool_call")({ type: "tool_call", toolName: "edit", input: {} }, ctx),
        undefined
      );

      // /toolflow reset restores initial active tools
      await cmd.handler("reset", ctx);
      assert.equal(activeTools.includes("mcp__browser__open"), false);
    } finally {
      if (prevCfg === undefined) delete process.env.TOOLFLOW_CONFIG_PATH;
      else process.env.TOOLFLOW_CONFIG_PATH = prevCfg;
    }
  });

  test("custom workbench handles navigation, gate toggle, compose, and RPC select fallback", async () => {
    const repo = makeTempDir("toolflow-ui-");
    const inv = collectCapabilityInventory(
      {
        getAllTools: () => [
          { name: "mcp__a__tool", description: "Dormant MCP tool", parameters: {} as any, exposure: "deferred", sourceInfo: { source: "mcp" } as any },
        ],
        getActiveTools: () => ["read"],
        getCommands: () => [
          { name: "skill:docx", description: "Word doc helper", source: "skill" as const, sourceInfo: { path: "/s/SKILL.md", source: "skill" } as any },
        ],
      },
      repo
    );
    const state = createInitialSessionState(true);
    let toggled = false;
    let activated = false;

    const customCtx: any = {
      hasUI: true,
      ui: {
        custom: async (factory: any) => {
          let result: any;
          const comp = factory(
            { requestRender: () => {} },
            { fg: (_c: string, text: string) => text },
            {},
            (res: any) => {
              result = res;
            }
          );
          const lines = comp.render(48);
          assert.ok(lines.length >= 4);
          for (const line of lines) {
            assert.ok(displayWidth(line) <= 48);
          }

          comp.handleInput("g");
          comp.handleInput("?");
          const helpLines = comp.render(48);
          assert.ok(helpLines.some((l: string) => l.includes("How ToolFlow works")));
          for (const line of helpLines) {
            assert.ok(displayWidth(line) <= 48);
          }
          comp.handleInput("?");
          comp.handleInput("6");
          comp.handleInput("a");
          comp.handleInput("c");
          comp.handleInput("ship ");
          comp.handleInput("docs");
          comp.handleInput("\r");
          return result;
        },
      },
    };

    const res = await openToolFlowWorkbench(customCtx, inv, state, {
      onToggleGate: () => {
        toggled = true;
        state.enabled = !state.enabled;
        return state.enabled;
      },
      onActivateTool: () => {
        activated = true;
        return true;
      },
      onRefreshInventory: () => inv,
    });
    assert.equal(toggled, true);
    assert.equal(activated, true);
    assert.deepEqual(res, { action: "compose", goal: "ship docs" });

    // RPC stub where ui.custom returns undefined should degrade to ui.select
    let selectCalled = false;
    const rpcCtx: any = {
      hasUI: true,
      ui: {
        custom: async () => undefined,
        select: async () => {
          selectCalled = true;
          return "Close";
        },
        notify: () => {},
      },
    };
    const rpcRes = await openToolFlowWorkbench(rpcCtx, inv, state, {
      onToggleGate: () => true,
      onActivateTool: () => true,
      onRefreshInventory: () => inv,
    });
    assert.equal(selectCalled, true);
    assert.deepEqual(rpcRes, { action: "close" });

    assert.ok(displayWidth(clampColumns("\u4e2d\u6587\u6d4b\u8bd5ABC", 6)) <= 6);
  });
});
