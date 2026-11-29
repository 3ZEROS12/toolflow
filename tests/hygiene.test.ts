import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import toolflowExtension, { getToolFlowConfigPath } from "../src/index.js";

const PACKAGE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SOURCE_ROOT = path.join(PACKAGE_ROOT, "src");
const HAN_PATTERN = /[\u4e00-\u9fa5]/;

function listSourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listSourceFiles(full));
    else if (entry.isFile() && entry.name.endsWith(".ts")) out.push(full);
  }
  return out;
}

test("english gate: zero Han characters inside src/**", () => {
  const offenders: string[] = [];
  for (const file of listSourceFiles(SOURCE_ROOT)) {
    const lines = fs.readFileSync(file, "utf-8").split(/\r?\n/);
    lines.forEach((line, idx) => {
      if (HAN_PATTERN.test(line)) {
        offenders.push(`${path.relative(SOURCE_ROOT, file)}:${idx + 1}`);
      }
    });
  }
  assert.deepEqual(offenders, [], `Found Han characters in: ${offenders.join(", ")}`);
});

test("hygiene: legacy optimizer and monolithic directories are cleanly gone", () => {
  for (const dir of ["core", "optimizer", "planner", "ui", "extension"]) {
    assert.equal(fs.existsSync(path.join(SOURCE_ROOT, dir)), false, `Legacy dir src/${dir} should be removed`);
  }
});

test("entrypoint: source and built bundle export default Pi extension factory", async () => {
  assert.equal(typeof toolflowExtension, "function");
  const distUrl = new URL("../dist/index.js", import.meta.url).href;
  const distMod = await import(distUrl);
  assert.equal(typeof distMod.default, "function");
});

test("hygiene: NODE_TEST_CONTEXT never reads or writes host ~/.pi config path", () => {
  const prevPi = process.env.PI_CODING_AGENT_DIR;
  const prevCfg = process.env.TOOLFLOW_CONFIG_PATH;
  delete process.env.PI_CODING_AGENT_DIR;
  delete process.env.TOOLFLOW_CONFIG_PATH;
  try {
    const resolved = path.resolve(getToolFlowConfigPath()).toLowerCase();
    const hostPi = path.join(os.homedir(), ".pi").toLowerCase();
    assert.equal(resolved.startsWith(hostPi), false, `Config path leaked into host ~/.pi: ${resolved}`);
  } finally {
    if (prevPi !== undefined) process.env.PI_CODING_AGENT_DIR = prevPi;
    if (prevCfg !== undefined) process.env.TOOLFLOW_CONFIG_PATH = prevCfg;
  }
});
