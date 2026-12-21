import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { collectCapabilityInventory } from "../src/inventory.js";
import {
  computeIntentKey,
  isNonActionChat,
  isShortFollowUp,
  selectSynergyCandidates,
} from "../src/matcher.js";
import {
  buildDeterministicRecipes,
  buildPreFlightSynergyMessage,
  composeComboRecipes,
} from "../src/composer.js";

function sampleInventory() {
  return collectCapabilityInventory(
    {
      getAllTools: () => [
        {
          name: "read",
          description: "Read files",
          parameters: {} as any,
          exposure: "direct",
          annotations: { readOnlyHint: true },
          sourceInfo: { source: "core" } as any,
        },
        {
          name: "edit",
          description: "Edit files",
          parameters: {} as any,
          exposure: "direct",
          sourceInfo: { source: "core" } as any,
        },
        {
          name: "bash",
          description: "Run bash commands",
          parameters: {} as any,
          exposure: "direct",
          sourceInfo: { source: "core" } as any,
        },
        {
          name: "mcp__web__search",
          description: "Search live web documentation and APIs",
          parameters: {} as any,
          exposure: "deferred",
          annotations: { readOnlyHint: true, openWorldHint: true },
          namespace: { name: "mcp__web", description: "Web search" },
          sourceInfo: { source: "mcp" } as any,
        },
        {
          name: "puppeteer_screenshot",
          description: "Take a browser screenshot and verify rendered layout",
          parameters: {} as any,
          exposure: "codemode",
          sourceInfo: { source: "extension" } as any,
        },
        {
          name: "generate_image",
          description: "Generate hero illustrations and diagram images",
          parameters: {} as any,
          exposure: "direct",
          sourceInfo: { source: "extension" } as any,
        },
      ],
      getActiveTools: () => ["read", "edit", "bash", "generate_image"],
      getCommands: () => [
        {
          name: "skill:docx",
          description: "Create polished Word documents (.docx)",
          source: "skill",
          sourceInfo: { path: "/skills/docx/SKILL.md", source: "skill" } as any,
        },
        {
          name: "skill:answer-me-with-html",
          description: "Build a visual interactive HTML page",
          source: "skill",
          sourceInfo: { path: "/skills/html/SKILL.md", source: "skill" } as any,
        },
      ],
      getMcpServers: () => [{ name: "web", config: {} as any, extensionPath: "mcp.ts" }],
    },
    process.cwd()
  );
}

describe("matcher and composer", () => {
  test("ignores greetings, acks, and slash commands while gating real tasks", () => {
    assert.equal(isNonActionChat(""), true);
    assert.equal(isNonActionChat("ok"), true);
    assert.equal(isNonActionChat("thanks!"), true);
    assert.equal(isNonActionChat("/model"), true);
    assert.equal(isNonActionChat("\u597d\u7684"), true);

    assert.equal(isNonActionChat("Build an interactive status report page"), false);
    assert.equal(isShortFollowUp("go ahead"), true);
    assert.equal(isShortFollowUp("\u7ee7\u7eed"), true);
    assert.equal(isShortFollowUp("Now also generate a docx report"), false);
    assert.notEqual(computeIntentKey("Build an HTML dashboard"), computeIntentKey("Export a Word docx summary"));
  });

  test("selectSynergyCandidates guarantees cross-role companions and surfaces dormant tools", () => {
    const inv = sampleInventory();
    const candidates = selectSynergyCandidates("Create a visual HTML architecture page and verify it", inv, 6);

    assert.equal(candidates.some((c) => c.isBaseline), false);
    const roles = new Set(candidates.map((c) => c.role));
    assert.ok(roles.has("craft"), "should surface a craft skill such as HTML explainer");
    assert.ok(roles.has("scout"), "should surface a scout tool");
    assert.ok(roles.has("verify"), "should surface browser verification even if not named directly");

    const preflight = buildPreFlightSynergyMessage("Build HTML explainer", inv, candidates);
    assert.ok(preflight.includes("<toolflow-synergy>"));
    assert.ok(preflight.includes("dormant"));
    assert.equal(/[\u4e00-\u9fa5]/.test(preflight), false);
  });

  test("preflight synergy message surfaces pending namespaces only while they are connecting", () => {
    const base = sampleInventory();
    const emptyMsg = buildPreFlightSynergyMessage("search the web for docs", base, [], false);
    assert.equal(emptyMsg.includes("Initializing namespaces"), false);

    const withPending = {
      ...base,
      pendingNamespaces: [
        { name: "mcp__docs", cleanName: "docs", description: "Docs server connecting" },
      ],
    };
    const pendingMsg = buildPreFlightSynergyMessage("search the web for docs", withPending, [], false);
    assert.ok(pendingMsg.includes("Initializing namespaces (tools not listed yet): mcp__docs (docs): Docs server connecting"));
  });

  test("composeComboRecipes parses model output safely and falls back cleanly offline", async () => {
    const inv = sampleInventory();

    const offline = buildDeterministicRecipes("Write a visual Word report with architecture diagrams", inv);
    assert.equal(offline.length, 2);
    assert.ok(offline[0].steps.length >= 2);
    assert.ok(offline[0].kickoffPrompt.includes("ToolFlow combo"));

    const mockCtx = {
      model: { id: "main-model", provider: "google", reasoning: false },
      modelRegistry: {
        getAvailable: () => [
          { id: "main-model", provider: "google", cost: { input: 2, output: 10 } },
          { id: "fast-flash", provider: "google", cost: { input: 0.1, output: 0.4 } },
        ],
        streamSimple: (_model: any) => ({
          result: async () => ({
            content: [
              {
                type: "text",
                text: JSON.stringify({
                  recipes: [
                    {
                      title: "Docs + Visual + Browser Verify",
                      strategy: "Research specs, draft HTML visual, and screenshot verify.",
                      steps: [
                        { capability: "mcp__web__search", role: "scout", purpose: "Fetch latest API docs" },
                        { capability: "skill:answer-me-with-html", role: "craft", purpose: "Design visual page" },
                        { capability: "puppeteer_screenshot", role: "verify", purpose: "Check layout" },
                      ],
                      activateTools: ["mcp__web__search"],
                    },
                  ],
                }),
              },
            ],
          }),
        }),
      },
    } as any;

    const recipes = await composeComboRecipes("Make a visual API explainer", inv, mockCtx);
    assert.equal(recipes.length, 1);
    assert.equal(recipes[0].title, "Docs + Visual + Browser Verify");
    assert.deepEqual(recipes[0].activateTools.sort(), ["mcp__web__search", "puppeteer_screenshot"]);
  });
});
