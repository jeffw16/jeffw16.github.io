// Re-stamp the calculator's asset URLs with a content hash. Run after editing
// any file in coastfire-calculator/:  npm run stamp
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { computeVersion, stampText } from "./assets.mjs";

export const ASSET_DIR = fileURLToPath(new URL("../coastfire-calculator/", import.meta.url));

export function readAssets(dir = ASSET_DIR) {
  const files = {};
  for (const name of readdirSync(dir)) {
    if (/\.(html|css|js)$/.test(name)) files[name] = readFileSync(join(dir, name), "utf8");
  }
  return files;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const files = readAssets();
  const version = computeVersion(files);
  for (const [name, text] of Object.entries(files)) {
    const stamped = stampText(name, text, version);
    if (stamped !== text) writeFileSync(join(ASSET_DIR, name), stamped);
  }
  console.log(`Stamped coastfire-calculator assets with v=${version}`);
}
