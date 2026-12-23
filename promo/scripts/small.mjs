// A copy of a finished film under 16 MB, for WhatsApp: 720 wide, two passes to land on the size.
// Usage: node scripts/small.mjs <film.mp4>
import { execFileSync } from "node:child_process";
import { existsSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { here } from "./bundle.mjs";
const tools = dirname(createRequire(createRequire(import.meta.url).resolve("@remotion/renderer")).resolve("@remotion/compositor-win32-x64-msvc/package.json"));
const film = resolve(process.argv[2]);
const out = film.replace(/\.mp4$/, "-whatsapp.mp4");
if (existsSync(out)) throw new Error(`already there: ${out}`);
const rate = Math.floor((14.8e6 * 8) / 42 / 1000) - 192;
const video = ["-vf", "scale=720:-2:flags=lanczos", "-c:v", "libx264", "-preset", "slow", "-profile:v", "high", "-pix_fmt", "yuv420p", "-b:v", `${rate}k`, "-maxrate", `${rate * 3}k`, "-bufsize", `${rate * 4}k`, "-passlogfile", here("../out/tmp/small")];
const run = (...a) => execFileSync(join(tools, "ffmpeg.exe"), ["-v", "error", "-i", film, ...video, ...a], { stdio: "inherit", cwd: tools });
run("-pass", "1", "-an", "-f", "null", "-");
run("-pass", "2", "-c:a", "aac", "-b:a", "192k", "-movflags", "+faststart", "-n", out);
const size = statSync(out).size;
if (size >= 16e6) throw new Error(`${size} bytes: too big`);
console.log(out, `${(size / 1e6).toFixed(1)} MB`);
