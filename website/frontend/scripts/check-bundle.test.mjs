import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { scanDir } from "./check-bundle.mjs";

const base = join(
  import.meta.dirname,
  "..",
  "..",
  ".cache",
  "bundle-selfcheck",
);
mkdirSync(base, { recursive: true });

test("dirty folder reports MOCKSECRET and a JWT", () => {
  const dir = mkdtempSync(join(base, "dirty-"));
  try {
    writeFileSync(join(dir, "a.js"), 'var x="MOCKSECRET";');
    writeFileSync(
      join(dir, "b.js"),
      'var t="eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcdef";',
    );
    const r = scanDir(dir, { envNames: [] });
    assert.equal(r.hits.length, 2);
    assert.equal(r.files, 2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("clean folder reports 0 hits", () => {
  const dir = mkdtempSync(join(base, "clean-"));
  try {
    writeFileSync(join(dir, "a.js"), "var x=process.env.NODE_ENV;");
    assert.equal(scanDir(dir, { envNames: [] }).hits.length, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("unknown env name is a hit", () => {
  const dir = mkdtempSync(join(base, "env-"));
  try {
    writeFileSync(join(dir, "a.js"), "var x=process.env.SECRET_THING;");
    assert.equal(scanDir(dir, { envNames: [] }).hits.length, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
