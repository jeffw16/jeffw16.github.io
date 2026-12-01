import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { cpSync, mkdtempSync, mkdirSync, rmSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn, execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

// A checkout can live in a directory whose name needs URL-escaping (a space, say).
// The dev scripts must still find their files and run.
const repo = fileURLToPath(new URL("../", import.meta.url));
let copy;

before(() => {
  copy = join(mkdtempSync(join(tmpdir(), "coastfire ")), "my repo");
  mkdirSync(copy);
  cpSync(join(repo, "scripts"), join(copy, "scripts"), { recursive: true });
  cpSync(join(repo, "coastfire-calculator"), join(copy, "coastfire-calculator"), { recursive: true });
});
after(() => rmSync(join(copy, ".."), { recursive: true, force: true }));

describe("dev scripts in a path with a space", () => {
  it("npm run stamp runs and restores stamps that have gone stale", () => {
    // Whatever state the repo's stamps are in, start the copy from known-stale ones.
    const dir = join(copy, "coastfire-calculator");
    const files = readdirSync(dir).filter((n) => /\.(html|css|js)$/.test(n));
    let stale = 0;
    for (const name of files) {
      const text = readFileSync(join(dir, name), "utf8");
      const staled = text.replace(/\?v=[0-9a-f]+/g, () => (stale++, "?v=0000000000"));
      writeFileSync(join(dir, name), staled);
    }
    assert.ok(stale > 0, "the calculator has stamped asset URLs");
    const out = execFileSync(process.execPath, [join(copy, "scripts", "stamp-assets.mjs")], { encoding: "utf8" });
    const [, version] = out.match(/Stamped coastfire-calculator assets with v=([0-9a-f]+)/) ?? [];
    assert.ok(version, `unexpected output: ${out}`);
    let stamped = 0;
    for (const name of files) {
      const text = readFileSync(join(dir, name), "utf8");
      assert.doesNotMatch(text, /\?v=0000000000/, `${name} still has a stale stamp`);
      for (const [, v] of text.matchAll(/\?v=([0-9a-f]+)/g)) { assert.equal(v, version, `${name} has a stray stamp`); stamped++; }
    }
    assert.equal(stamped, stale);
  });

  it("npm run serve starts and serves the calculator", async () => {
    // PORT=0 lets the OS pick a free port, which serve.mjs reports once it listens.
    const child = spawn(process.execPath, [join(copy, "scripts", "serve.mjs")], { env: { ...process.env, PORT: "0" }, stdio: ["ignore", "pipe", "inherit"] });
    const exited = new Promise((resolve) => child.once("exit", resolve));
    try {
      const port = await new Promise((resolve, reject) => {
        let seen = "";
        const timer = setTimeout(() => reject(new Error("serve.mjs printed nothing: it did not start")), 15000);
        child.stdout.on("data", (d) => {
          seen += d;
          const m = seen.match(/Serving .* on http:\/\/localhost:(\d+)\//);
          if (m) { clearTimeout(timer); resolve(Number(m[1])); }
        });
        child.once("exit", (code) => { clearTimeout(timer); reject(new Error(`serve.mjs exited with ${code}`)); });
      });
      assert.ok(port > 0);
      const res = await fetch(`http://localhost:${port}/coastfire-calculator/`);
      assert.equal(res.status, 200);
      assert.match(await res.text(), /<title>/);
    } finally {
      child.kill();
      await exited;
    }
  });
});
