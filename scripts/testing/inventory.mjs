import { readdirSync } from "node:fs";
import path from "node:path";
import { toolingFiles } from "./partition.mjs";
import { TOOLING_BROWSER_FILES, TOOLING_WEB_FILES } from "./catalog.mjs";
import { classifyWebTestFile } from "../../apps/web/test/test-layers.mjs";
const walk = (dir) =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory()
      ? walk(path.join(dir, e.name))
      : e.name.endsWith(".test.mjs")
        ? [path.join(dir, e.name)]
        : [],
  );
const roots = {
  "engine-unit": "packages/game-engine/test/unit",
  "engine-integration": "packages/game-engine/test/integration",
  "api-handler": "packages/api-handler/test",
  "api-worker": "apps/api/test",
  "sync-stress": "packages/api-handler/test-stress",
  "sync-runtime": "packages/api-handler/test-runtime",
};
export function nodeInventory(id, cwd = process.cwd()) {
  if (id === "computer-unit" || id === "computer-integration") {
    const names = id === "computer-unit"
      ? ["representation", "search", "search-fallback", "tactics", "exploration", "response-deadline", "response-defense"]
      : ["transition", "end-turn.integration", "partial-legality", "cache-pilot", "exploration.integration", "model-release.integration", "fast-select", "defensive-ending.integration"];
    return names.map(name => path.join(cwd, "packages/computer-player/tests", `${name}.test.mjs`));
  }
  if (roots[id]) return walk(path.join(cwd, roots[id]));
  if (["web-unit", "web-integration"].includes(id))
    return walk(path.join(cwd, "apps/web/test")).filter(
      (f) =>
        !TOOLING_WEB_FILES.includes(path.basename(f)) &&
        classifyWebTestFile(path.basename(f)) ===
          (id === "web-unit" ? "unit" : "integration"),
    );
  if (id === "tooling")
    return [
      ...[
        "scripts/testing/test",
        "tools/hosted-compute/test",
        "scripts/resources/test",
        "scripts/validation/test",
      ].flatMap((dir) => walk(path.join(cwd, dir))),
      ...readdirSync(path.join(cwd, "scripts"))
        .filter((f) => f.endsWith(".test.mjs") && !TOOLING_BROWSER_FILES.includes(f))
        .map((f) => path.join(cwd, "scripts", f)),
      ...TOOLING_WEB_FILES.map((f) => path.join(cwd, "apps/web/test", f)),
    ];
  if (id === "tooling-browser")
    return TOOLING_BROWSER_FILES.map((f) => path.join(cwd, "scripts", f));
  return null;
}
export function nodeLaneInventory(id, cwd, lane) {
  const all = nodeInventory(id, cwd);
  return id === "tooling" ? toolingFiles(all, lane, cwd) : all;
}
export function verifyInventory(expected, observations, cwd) {
  const normalize = (f) => (path.isAbsolute(f) ? path.relative(cwd, f) : f);
  const actual = (observations?.tests ?? []).map((t) =>
    normalize(t.file ?? ""),
  );
  const missing = expected.map(normalize).filter((f) => !actual.includes(f));
  return { expected: expected.map(normalize), missing, unexpected: [...new Set(actual)].filter(f => !expected.map(normalize).includes(f)) };
}
