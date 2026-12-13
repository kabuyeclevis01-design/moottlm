// OpenNext's automatic migration derives service bindings from package.json.
// Workers Builds overrides the deployment name separately; give both the same input.
import { existsSync, readFileSync, writeFileSync } from "node:fs";

const workerName = process.env.WRANGLER_CI_OVERRIDE_NAME;
if (workerName) {
  const manifest = JSON.parse(readFileSync("package.json", "utf8"));
  if (manifest.name !== workerName) {
    manifest.name = workerName;
    writeFileSync("package.json", JSON.stringify(manifest, null, 2) + "\n");
  }
}

// Wrangler runs OpenNext migration before the adapter invokes npm run build
// a second time. Preserve the generated assets and self-reference bindings.
if (existsSync("open-next.config.ts") && existsSync("wrangler.jsonc")) {
  const { default: ts } = await import("typescript");
  const path = "wrangler.jsonc";
  const { config, error } = ts.parseConfigFileTextToJson(path, readFileSync(path, "utf8"));
  if (error) throw new Error("Cannot read the generated Wrangler configuration");
  if (!config.ai) {
    config.ai = { binding: "AI" };
    writeFileSync(path, JSON.stringify(config, null, 2) + "\n");
  }
}
