import { build } from "esbuild";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
const root = fileURLToPath(new URL("../..", import.meta.url));
const outfile = fileURLToPath(new URL("../node_modules/.cache/trace.mjs", import.meta.url));
await build({ entryPoints: [fileURLToPath(new URL("./trace.src.ts", import.meta.url))], bundle: true, platform: "node", format: "esm", outfile, logLevel: "warning" });
execFileSync(process.execPath, [outfile, root], { stdio: "inherit" });
