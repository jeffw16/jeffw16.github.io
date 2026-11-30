import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { cpSync, mkdtempSync, mkdirSync, rmSync, readFileSync } from "node:fs";
import { createServer } from "node:net";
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

const freePort = () => new Promise((resolve, reject) => {
  const s = createServer();
  s.once("error", reject);
  s.listen(0, () => { const { port } = s.address(); s.close(() => resolve(port)); });
});

describe("dev scripts in a path with a space", () => {
  it("npm run stamp runs and keeps the assets stamped", () => {
    const out = execFileSync(process.execPath, [join(copy, "scripts", "stamp-assets.mjs")], { encoding: "utf8" });
    assert.match(out, /Stamped coastfire-calculator assets with v=[0-9a-f]+/);
    const html = readFileSync(join(copy, "coastfire-calculator", "index.html"), "utf8");
    const original = readFileSync(join(repo, "coastfire-calculator", "index.html"), "utf8");
    assert.equal(html, original);
  });

  it("npm run serve starts and serves the calculator", async () => {
    const port = await freePort();
    const child = spawn(process.execPath, [join(copy, "scripts", "serve.mjs")], { env: { ...process.env, PORT: String(port) }, stdio: ["ignore", "pipe", "inherit"] });
    try {
      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("serve.mjs printed nothing: it did not start")), 5000);
        child.stdout.on("data", (d) => { if (String(d).includes("Serving")) { clearTimeout(timer); resolve(); } });
        child.once("exit", (code) => { clearTimeout(timer); reject(new Error(`serve.mjs exited with ${code}`)); });
      });
      const res = await fetch(`http://localhost:${port}/coastfire-calculator/`);
      assert.equal(res.status, 200);
      assert.match(await res.text(), /<title>/);
    } finally {
      child.kill();
    }
  });
});
