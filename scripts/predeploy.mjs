// Brings the database up to date before the new code goes live, so the code never
// meets old tables. The very first deploy has no database yet: deploying creates
// it, and postdeploy adds the tables.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const wrangler = fileURLToPath(new URL("../node_modules/wrangler/bin/wrangler.js", import.meta.url));
const run = (args, options) => execFileSync(process.execPath, [wrangler, ...args], options);
const config = readFileSync(new URL("../wrangler.jsonc", import.meta.url), "utf8");
const database = /"database_name"\s*:\s*"([^"]+)"/.exec(config)?.[1];

try {
  // --force skips the question, since answering no would let the deploy carry on.
  run(["d1", "migrations", "apply", "DB", "--remote", "--force"], { stdio: "inherit" });
} catch (error) {
  let output;
  try {
    output = run(["d1", "list", "--json"], { encoding: "utf8", stdio: ["inherit", "pipe", "inherit"] });
  } catch {
    console.error(
      "\nCouldn't reach your D1 databases. In a Cloudflare build, give its API token the D1 Edit permission and run the build again. On your computer, run `npx wrangler login` first.",
    );
    throw error;
  }
  // A database that exists but couldn't be migrated must stop the deploy.
  if (!database || JSON.parse(output).some(({ name }) => name === database)) throw error;
  console.log("There is no database yet. This first deploy creates it, so the error above is expected.");
}
