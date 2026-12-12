import fs from "node:fs";
import path from "node:path";
import type { NextConfig } from "next";

// TalkingHead pins three@0.180.x, so npm keeps a second copy nested under it;
// JudgeAvatar's own `import "three"` would otherwise pull the root 0.185.1 and
// three logs "Multiple instances" at runtime. Alias every "three" import to
// the copy TalkingHead ships with so both share one module. If a future
// install dedupes that copy away, the root package is the one in use.
const nestedThree = path.resolve(
  process.cwd(),
  "node_modules/@met4citizen/talkinghead/node_modules/three"
);
const threeAlias = fs.existsSync(nestedThree)
  ? nestedThree
  : path.resolve(process.cwd(), "node_modules/three");

const nextConfig: NextConfig = {
  // A phone opens the dev server by its LAN address, not localhost. Next 16
  // blocks cross-origin access to dev resources by default, so the HMR socket
  // is refused and the page stays server-rendered: no brief is ever fetched
  // and the 3D judge never mounts. Allowlist the LAN hosts we develop from.
  allowedDevOrigins: [
    "192.168.6.142",
    "192.168.6.*",
    "192.168.*.*",
    "10.*.*.*",
    "172.16.*.*",
  ],
  // transformers.js ships native/wasm onnxruntime binaries — keep it out of
  // the webpack bundle and load it from node_modules at runtime.
  // better-sqlite3 and sqlite-vec ship native .node binaries, and unpdf pulls
  // in pdf.js — webpack must not try to bundle any of them.
  webpack: (config) => {
    config.resolve.alias = {
      ...config.resolve.alias,
      // Exact-match only ("three$"): a prefix alias would also capture
      // "three/addons/*" and bypass three's exports map.
      "three$": threeAlias,
    };
    return config;
  },
  serverExternalPackages: [

    "@huggingface/transformers",
    "kokoro-js",
    "better-sqlite3",
    "sqlite-vec",
    "unpdf",
  ],
  // Cross-origin isolation unlocks SharedArrayBuffer, which lets the
  // onnxruntime WASM backend run Kokoro TTS multithreaded instead of on a
  // single core — a large cut to time-to-first-audio. "credentialless"
  // (rather than require-corp) keeps CORS fetches like the Hugging Face
  // model download working. Voice already requires Chrome, which supports it.
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
          { key: "Cross-Origin-Embedder-Policy", value: "credentialless" },
        ],
      },
    ];
  },
};

export default nextConfig;
