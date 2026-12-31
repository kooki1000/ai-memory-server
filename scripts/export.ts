// Writes every memory to memories.md. Reads your live database through your own
// `wrangler login`, so the server needs no export address of its own.
// Add --local for the copy `npm run dev` uses.
import { execFileSync } from "node:child_process";
import { chmodSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { toMarkdown } from "../src/markdown.ts";

const root = fileURLToPath(new URL("..", import.meta.url));
const wrangler = fileURLToPath(new URL("../node_modules/wrangler/bin/wrangler.js", import.meta.url));
const where = process.argv.includes("--local") ? "--local" : "--remote";
const query =
  "SELECT id, content, type, about, source, created_at, updated_at FROM memories WHERE deleted_at IS NULL ORDER BY about COLLATE NOCASE, created_at";

let output: string;
try {
  output = execFileSync(process.execPath, [wrangler, "d1", "execute", "DB", where, "--json", "--command", query], {
    cwd: root,
    encoding: "utf8",
    stdio: ["inherit", "pipe", "inherit"],
    maxBuffer: 512 * 1024 * 1024,
  });
} catch (error) {
  // With --json, wrangler explains what went wrong on standard output.
  console.error((error as { stdout?: string }).stdout || error);
  process.exit(1);
}

const memories = JSON.parse(output)[0].results;
const file = fileURLToPath(new URL("../memories.md", import.meta.url));
// Readable only by you, also when the file is already there.
writeFileSync(file, toMarkdown(memories), { mode: 0o600 });
chmodSync(file, 0o600);
console.log(`Wrote ${memories.length} memories to ${file}`);
