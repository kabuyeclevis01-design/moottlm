// OpenNext's automatic migration derives service bindings from package.json.
// Workers Builds overrides the deployment name separately; give both the same input.
import { readFileSync, writeFileSync } from "node:fs";

const workerName = process.env.WRANGLER_CI_OVERRIDE_NAME;
if (workerName) {
  const manifest = JSON.parse(readFileSync("package.json", "utf8"));
  if (manifest.name !== workerName) {
    manifest.name = workerName;
    writeFileSync("package.json", JSON.stringify(manifest, null, 2) + "\n");
  }
}
