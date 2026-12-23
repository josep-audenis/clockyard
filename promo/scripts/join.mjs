// Puts the rendered pieces and the sound together as a new version; an earlier one is never written over.
// Usage: node scripts/join.mjs <9x16|4x5> [scale=1] [blur|plain=blur] [name=film]
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { here } from "./bundle.mjs";
const [format, scale = "1", mode = "blur", name = "film"] = process.argv.slice(2);
export const tools = dirname(createRequire(createRequire(import.meta.url).resolve("@remotion/renderer")).resolve("@remotion/compositor-win32-x64-msvc/package.json"));
const list = here(`../out/pieces/${format}-${scale}-${mode}/list.txt`);
for (const [, file] of readFileSync(list, "utf8").matchAll(/'(.+)'/g)) if (!existsSync(file)) throw new Error(`missing piece: ${file}`);
const dir = here("../out/film");
mkdirSync(dir, { recursive: true });
let n = 1;
while (existsSync(`${dir}/clockyard-${name}-${format}-v${n}.mp4`)) n++;
const out = `${dir}/clockyard-${name}-${format}-v${n}.mp4`;
execFileSync(join(tools, "ffmpeg.exe"), ["-v", "error", "-f", "concat", "-safe", "0", "-i", list, "-i", here("../out/sound/film.wav"), "-map", "0:v", "-map", "1:a", "-c:v", "copy", "-c:a", "aac", "-b:a", "320k", "-movflags", "+faststart", "-n", out], { stdio: "inherit", cwd: tools });
// The source it was made from stays beside it. Relative paths: some tars read "C:" as another computer.
execFileSync("tar", ["-czf", `out/film/clockyard-${name}-${format}-v${n}.source.tgz`, "src", "scripts", "data", "STORYBOARD.md", "package.json", "pnpm-lock.yaml", "tsconfig.json"], { cwd: here(".."), stdio: "inherit" });
console.log(out);
