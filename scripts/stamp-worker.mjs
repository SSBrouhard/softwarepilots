// Build the release entry point from Git without embedding local configuration.
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
const source = git("rev-parse", "HEAD");
const dirty = git("status", "--porcelain", "--untracked-files=normal", "--", "packages/api/src", "packages/shared/src", "scripts/stamp-worker.mjs", "packages/api/wrangler.toml");
const folder = new URL("../packages/api/.wrangler/", import.meta.url);
mkdirSync(folder, { recursive: true });
writeFileSync(new URL("release-entry.ts", folder), `import app from "../src/index";
export default { fetch(request, env, ctx) {
  return app.fetch(request, { ...env, SOURCE_COMMIT: ${JSON.stringify(source)}, SOURCE_DIRTY: ${Boolean(dirty)} }, ctx);
} };
`);
