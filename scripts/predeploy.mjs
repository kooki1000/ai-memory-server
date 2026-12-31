// Brings the database up to date before the new code goes live, so the code never
// meets old tables. The very first deploy has no database yet: deploying creates
// it, and postdeploy adds the tables.
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const wrangler = fileURLToPath(new URL("../node_modules/wrangler/bin/wrangler.js", import.meta.url));
const run = (args, options) => execFileSync(process.execPath, [wrangler, ...args], options);

try {
  run(["d1", "migrations", "apply", "DB", "--remote"], { stdio: "inherit" });
} catch (error) {
  const output = run(["d1", "list", "--json"], { encoding: "utf8", stdio: ["inherit", "pipe", "inherit"] });
  // A database that exists but couldn't be migrated must stop the deploy.
  if (JSON.parse(output).some(({ name }) => name === "ai-memory")) throw error;
  console.log("There is no database yet. This first deploy creates it, so the error above is expected.");
}
