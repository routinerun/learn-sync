// One file for the Cloudflare editor, when the Worker is deployed from the dashboard and not by wrangler.
import fs from "node:fs";

const sync = fs.readFileSync(new URL("src/sync.js", import.meta.url), "utf8");
const index = fs.readFileSync(new URL("src/index.js", import.meta.url), "utf8").replace(/^import .*\n/m, "");
fs.mkdirSync(new URL("dist/", import.meta.url), { recursive: true });
fs.writeFileSync(new URL("dist/worker.js", import.meta.url), sync + "\n" + index);
console.log("dist/worker.js", (sync + index).length, "chars");
