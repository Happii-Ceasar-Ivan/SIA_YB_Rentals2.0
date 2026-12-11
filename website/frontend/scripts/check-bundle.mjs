// Builds with mocks OFF and scans the client-delivered files (.next/static) for mock
// code, secrets and unexpected env names. Node only, no dependencies.
// Run: npm run check:bundle
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

const MARKERS = [
  "MOCKSECRET",
  "yb.mock.state",
  "__ybMock",
  "uploads.example.test",
  "signature=mock",
  "mock-gateway",
  "-----BEGIN",
];
const JWT = /eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\./;
const ALLOWED_ENV = new Set(["NEXT_PUBLIC_USE_MOCKS", "NODE_ENV"]);

/** KEY NAMES (never values) from website/.env.example, minus NEXT_PUBLIC_ ones. */
export function readEnvNames(file) {
  if (!existsSync(file)) return [];
  const names = [];
  for (const line of readFileSync(file, "utf8").split(/\r?\n/)) {
    const m = /^\s*([A-Z][A-Z0-9_]*)\s*=/.exec(line);
    if (m && !m[1].startsWith("NEXT_PUBLIC_")) names.push(m[1]);
  }
  return names;
}

function* walk(dir) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) yield* walk(p);
    else yield p;
  }
}

const clip = (s) => s.slice(0, 20);

/** Scans every file under dir. Returns { files, hits: [{file, pattern, sample}] }. */
export function scanDir(dir, { envNames }) {
  const hits = [];
  let files = 0;
  for (const file of walk(dir)) {
    files++;
    const text = readFileSync(file, "latin1");
    const rel = relative(dir, file);
    for (const m of MARKERS)
      if (text.includes(m)) hits.push({ file: rel, pattern: m, sample: "" });
    const jwt = JWT.exec(text);
    if (jwt)
      hits.push({ file: rel, pattern: "jwt-shape", sample: clip(jwt[0]) });
    for (const n of envNames)
      if (new RegExp(`\\b${n}\\b`).test(text))
        hits.push({ file: rel, pattern: `env-name ${n}`, sample: "" });
    const seen = new Set();
    for (const m of text.matchAll(
      /process\.env\.([A-Za-z0-9_]+)|\b(NEXT_PUBLIC_[A-Z0-9_]+)/g,
    )) {
      const name = m[1] ?? m[2];
      if (ALLOWED_ENV.has(name) || seen.has(name)) continue;
      seen.add(name);
      hits.push({ file: rel, pattern: `env-ref ${name}`, sample: "" });
    }
  }
  return { files, hits };
}

function main() {
  const build = spawnSync("npx", ["next", "build"], {
    cwd: root,
    env: { ...process.env, NEXT_PUBLIC_USE_MOCKS: "false" },
    stdio: "inherit",
    shell: true,
  });
  if (build.status !== 0) {
    console.error("check:bundle: next build failed");
    process.exit(1);
  }
  const { files, hits } = scanDir(join(root, ".next", "static"), {
    envNames: readEnvNames(join(root, "..", ".env.example")),
  });
  if (existsSync(join(root, ".next", "server", "app", "mock-gateway")))
    hits.push({
      file: ".next/server/app/mock-gateway",
      pattern: "route exists",
      sample: "",
    });
  for (const h of hits)
    console.error(
      `HIT ${h.file}: ${h.pattern}${h.sample ? ` (${h.sample})` : ""}`,
    );
  console.log(`check:bundle: ${files} files scanned, ${hits.length} hits`);
  process.exit(hits.length ? 1 : 0);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1])
  main();
