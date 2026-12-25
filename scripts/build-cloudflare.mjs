// Next.js reads .env.local during builds and can inline its values into the
// Worker bundle. Keep local credentials out of the build and restore them.
import { spawn } from "node:child_process";
import { constants } from "node:fs";
import { access, mkdtemp, rename, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const backupDir = await mkdtemp(path.join(os.tmpdir(), "mootlm-cloudflare-env-"));
const hidden = [];
try {
  for (const name of [".env.local", ".env.production.local"]) {
    try {
      await access(name, constants.F_OK);
    } catch {
      continue;
    }
    await rename(name, path.join(backupDir, name));
    hidden.push(name);
  }
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (/^(?:GROQ|GEMINI|OPENROUTER|ELEVENLABS|RIME)_|(?:API_KEY|SECRET_KEY)$/.test(key)) delete env[key];
  }
  const command = path.resolve("node_modules/.bin/opennextjs-cloudflare");
  const code = await new Promise((resolve, reject) => {
    const child = spawn(command, ["build"], { stdio: "inherit", env });
    child.once("error", reject);
    child.once("exit", (status, signal) => resolve(status ?? (signal ? 1 : 0)));
  });
  process.exitCode = code;
} finally {
  for (const name of hidden) await rename(path.join(backupDir, name), name);
  await rm(backupDir, { recursive: true });
}
