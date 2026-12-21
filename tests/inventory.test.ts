import { after, describe, test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { RegisteredMcpServer, SlashCommandInfo, ToolInfo } from "@earendil-works/pi-coding-agent";
import { collectCapabilityInventory, formatPendingNamespaceSummary } from "../src/inventory.js";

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

function fakeTool(
  name: string,
  description: string,
  opts: Partial<ToolInfo> = {}
): ToolInfo {
  return {
    name,
    description,
    parameters: {} as any,
    exposure: opts.exposure ?? "direct",
    sourceInfo: opts.sourceInfo ?? { path: "core", source: "core", scope: "builtin" } as any,
    annotations: opts.annotations,
    namespace: opts.namespace,
    promptGuidelines: opts.promptGuidelines,
  };
}

function fakeSkill(name: string, description: string, skillPath?: string): SlashCommandInfo {
  return {
    name: `skill:${name}`,
    description,
    source: "skill",
    sourceInfo: { path: skillPath ?? `/skills/${name}/SKILL.md`, source: "skill", scope: "user" } as any,
  };
}

describe("inventory", () => {
  test("collects tools, dormant deferred/codemode tools, MCP servers, and skills grouped by role", () => {
    const repo = makeTempDir("toolflow-inv-repo-");
    fs.writeFileSync(
      path.join(repo, "package.json"),
      JSON.stringify({ name: "demo-app", scripts: { test: "vitest", build: "tsup" } })
    );
    fs.writeFileSync(path.join(repo, "tsconfig.json"), "{}");

    const skillDir = path.join(repo, ".pi", "skills", "pdf");
    fs.mkdirSync(skillDir, { recursive: true });
    const skillPath = path.join(skillDir, "SKILL.md");
    fs.writeFileSync(skillPath, "---\nname: pdf\ndescription: Build and verify PDF exports.\n---\n# PDF Skill\n");

    const host = {
      getAllTools: () => [
        fakeTool("read", "Read files", { annotations: { readOnlyHint: true } }),
        fakeTool("edit", "Edit files"),
        fakeTool("bash", "Run shell commands"),
        fakeTool("hidden_internal", "Should stay hidden", { exposure: "hidden" }),
        fakeTool("toolflow", "Self tool should be omitted"),
        fakeTool("mcp__docs__search", "Search external API docs", {
          exposure: "deferred",
          annotations: { readOnlyHint: true, openWorldHint: true },
          namespace: { name: "mcp__docs", description: "Live documentation server" },
        }),
        fakeTool("browser_screenshot", "Capture UI screenshot and verify DOM assertions", {
          exposure: "codemode",
          sourceInfo: { path: "ext-browser.js", source: "extension", scope: "user" } as any,
        }),
        fakeTool("image_generate", "Generate brand assets", {
          exposure: "direct",
          sourceInfo: { path: "ext-img.js", source: "extension", scope: "user" } as any,
        }),
      ],
      getActiveTools: () => ["read", "edit", "bash", "image_generate", "toolflow"],
      getCommands: () => [
        fakeSkill("pdf", "", skillPath),
        {
          name: "review",
          description: "Run code quality review",
          source: "prompt" as const,
          sourceInfo: { path: "/prompts/review.md", source: "prompt", scope: "user" } as any,
        },
      ],
      getMcpServers: (): RegisteredMcpServer[] => [
        { name: "docs", config: { description: "Docs server", command: "node" } as any, extensionPath: "mcp.ts" },
      ],
    };

    const inv = collectCapabilityInventory(host, repo);
    assert.equal(inv.workspace.name, "demo-app");
    assert.equal(inv.workspace.kind, "typescript");
    assert.deepEqual(inv.workspace.scripts, ["test", "build"]);
    assert.deepEqual(inv.mcpServers, ["docs"]);

    assert.equal(inv.entries.some((e) => e.name === "hidden_internal"), false);
    assert.equal(inv.entries.some((e) => e.name === "toolflow"), false);

    const dormantNames = inv.dormantTools.map((d) => d.name).sort();
    assert.deepEqual(dormantNames, ["browser_screenshot", "mcp__docs__search"]);

    const pdfSkill = inv.entries.find((e) => e.name === "skill:pdf");
    assert.ok(pdfSkill);
    assert.equal(pdfSkill.description, "Build and verify PDF exports.");
    assert.equal(pdfSkill.role, "craft");

    const docsMcp = inv.entries.find((e) => e.name === "mcp__docs__search");
    assert.ok(docsMcp);
    assert.equal(docsMcp.kind, "mcp");
    assert.equal(docsMcp.role, "scout");

    const browser = inv.entries.find((e) => e.name === "browser_screenshot");
    assert.ok(browser);
    assert.equal(browser.role, "verify");
  });

  test("collects pending namespaces from getPendingNamespaces with clean names and dedup, empty when none", () => {
    const repo = makeTempDir("toolflow-pending-");
    const pending = [
      {
        namespace: {
          name: "mcp__docs",
          description: "Docs MCP server still connecting",
          instructions: "Prefer search first.",
        },
        ready: Promise.resolve(),
      },
      {
        namespace: { name: "mcp__docs", description: "Duplicate declaration" },
        ready: Promise.resolve(),
      },
      {
        namespace: { name: "mcp__browser", description: "Browser server connecting" },
        ready: Promise.resolve(),
      },
    ];
    const inv = collectCapabilityInventory(
      { getPendingNamespaces: () => pending },
      repo
    );
    assert.deepEqual(
      inv.pendingNamespaces.map((ns) => ns.name),
      ["mcp__docs", "mcp__browser"]
    );
    assert.equal(inv.pendingNamespaces[0].cleanName, "docs");
    assert.equal(inv.pendingNamespaces[0].description, "Docs MCP server still connecting");
    assert.equal(inv.pendingNamespaces[0].instructions, "Prefer search first.");
    assert.equal(inv.pendingNamespaces[1].cleanName, "browser");
    assert.equal(
      formatPendingNamespaceSummary(inv.pendingNamespaces),
      "mcp__docs (docs): Docs MCP server still connecting, mcp__browser (browser): Browser server connecting"
    );

    const emptyInv = collectCapabilityInventory({}, repo);
    assert.deepEqual(emptyInv.pendingNamespaces, []);
    assert.equal(formatPendingNamespaceSummary(emptyInv.pendingNamespaces), "");
  });

  test("reads workspace-scoped active anchors when ANCHOR_DIR is set without leaking sibling repos", () => {
    const repoA = makeTempDir("toolflow-repo-a-");
    const repoB = makeTempDir("toolflow-repo-b-");
    const anchorDir = makeTempDir("toolflow-anchor-dir-");

    fs.writeFileSync(
      path.join(anchorDir, "state.json"),
      JSON.stringify({
        anchors: [
          { id: 1, title: "Repo A goal", cwd: repoA, status: "active", steps: ["step 1", "step 2"] },
          { id: 2, title: "Repo B leak", cwd: repoB, status: "active", steps: ["hidden"] },
          { id: 3, title: "Global rule", project: "global", status: "active" },
        ],
      })
    );

    const prev = process.env.ANCHOR_DIR;
    process.env.ANCHOR_DIR = anchorDir;
    try {
      const invA = collectCapabilityInventory({}, repoA);
      assert.deepEqual(
        invA.anchors.map((a) => a.title),
        ["Repo A goal", "Global rule"]
      );
      assert.equal(invA.anchors[0].nextStep, "step 1");
    } finally {
      if (prev === undefined) delete process.env.ANCHOR_DIR;
      else process.env.ANCHOR_DIR = prev;
    }
  });
});
