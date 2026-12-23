// Renders the film's picture in short pieces that can resume. A piece is made again only when the markup of one of its
// frames, or the CSS, has changed. "blur" renders every moment of every frame and averages them (scripts/average.py).
// Usage: node scripts/render.mjs <9x16|4x5> [scale=1] [blur|plain=blur] [from beat] [to beat]
import { ensureBrowser, getCompositions, makeCancelSignal, openBrowser, renderFrames, renderMedia } from "@remotion/renderer";
import { build } from "esbuild";
import { execFile, execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { promisify } from "node:util";
import { bundled, here } from "./bundle.mjs";
const [format, scale = "1", mode = "blur", from = "0", to = "84"] = process.argv.slice(2);
const blurred = mode === "blur";
const PIECE = blurred ? 30 : 120; // frames; every piece opens its tabs anew, so light ones are longer
const LIMIT = 420_000; // for one piece
const TRIES = 3;
const [width, height] = format === "9x16" ? [1080, 1920] : [1080, 1350];
const css = createHash("sha256");
for (const f of ["../src/film.css", "../src/look.tsx", "average.py", "../../apps/web/src/styles/tokens.css", "../../apps/web/src/styles/global.css"]) css.update(readFileSync(here(f)));
const edited = () => Math.max(...[here("../src"), here("../data")].flatMap((d) => readdirSync(d).map((f) => statSync(`${d}/${f}`).mtimeMs)));
const before = edited();
const salt = [css.digest("hex"), scale, mode].join();

const tmp = here(`../out/tmp/${format}-${mode}`);
mkdirSync(tmp, { recursive: true });
await build({ entryPoints: [here("markup.src.tsx")], bundle: true, platform: "node", format: "esm", jsx: "automatic", outfile: `${tmp}/markup.mjs`, loader: { ".css": "empty" }, nodePaths: [here("../node_modules")], banner: { js: 'import { createRequire } from "node:module"; const require = createRequire(import.meta.url);' }, define: { "process.env.NODE_ENV": '"production"' }, logLevel: "error" });
const { fingerprint, moments } = await import(`file:///${tmp.replaceAll("\\", "/")}/markup.mjs`);

const dir = here(`../out/pieces/${format}-${scale}-${mode}`);
mkdirSync(dir, { recursive: true });
const whole = from === "0" && to === "84";
// Gone until this render is finished: join.mjs must not pass the last one's picture off as this one's.
if (whole) rmSync(`${dir}/list.txt`, { force: true });
const pieces = [];
const t0 = Date.now();
for (let f = from * 30; f < to * 30; f += PIECE) pieces.push({ f, file: `${dir}/${String(f).padStart(4, "0")}-${fingerprint(width, height, f, f + PIECE, blurred, salt)}.mp4` });
const todo = pieces.filter(({ file }) => !existsSync(file));
console.log(`${pieces.length} pieces, ${todo.length} to render (compared in ${((Date.now() - t0) / 1000).toFixed(0)} s)`);
if (todo.length) {
  await ensureBrowser();
  const serveUrl = await bundled();
  // A piece is named after its markup: were the source changed meanwhile, the name would lie.
  if (edited() !== before) throw new Error("the source changed while this started: run it again");
  let browser = await openBrowser("chrome", { chromiumOptions: { gl: "angle" } });
  const composition = (await getCompositions(serveUrl, { puppeteerInstance: browser })).find((c) => c.id === `${blurred ? "moments" : "film"}-${format}`);
  const inputProps = composition.defaultProps;
  /** Renders suspect moments again (scripts/lost.py) until two renders in a row are the same picture. */
  const python = (args, input = "") => JSON.parse(execFileSync("python", [here("lost.py"), ...args], { input }).toString());
  const repair = async (shots, first, counts, common) => {
    const names = readdirSync(shots).sort();
    const sure = new Set();
    const mended = [];
    for (let round = 0; ; round++) {
      const found = python([shots, counts.join()]).filter((m) => !sure.has(m));
      if (!found.length) return `, ${sure.size} looked at twice${mended.length ? `, mended ${mended}` : ""}`;
      if (round === 6) throw new Error(`moments ${found} do not come out the same twice`);
      const extra = `${tmp}/again`;
      const pairs = [];
      rmSync(extra, { recursive: true, force: true });
      for (let i = 0, j; i < found.length; i = j) {
        for (j = i + 1; j < found.length && found[j] - found[j - 1] <= 4; ) j++;
        mkdirSync(`${extra}/${i}`, { recursive: true });
        await renderFrames({ ...common, concurrency: 2, frameRange: [first + found[i], first + found[j - 1]], jpegQuality: 97, outputDir: `${extra}/${i}`, onStart() {}, onFrameUpdate() {} });
        for (const [k, file] of readdirSync(`${extra}/${i}`).sort().entries()) pairs.push([found[i] + k, names[found[i] + k], `${i}/${file}`]);
      }
      const differ = new Set(python(["--differ", shots, extra], JSON.stringify(pairs)));
      for (const [m, old, fresh] of pairs) {
        if (!differ.has(m)) sure.add(m);
        else {
          renameSync(`${extra}/${fresh}`, `${shots}/${old}`);
          sure.delete(m);
          mended.push(m);
        }
      }
    }
  };
  const render = async (f, part, cancelSignal) => {
    const common = { composition, serveUrl, inputProps, scale: Number(scale), imageFormat: "jpeg", concurrency: Number(process.env.TABS ?? 8), puppeteerInstance: browser, cancelSignal, logLevel: "error", timeoutInMilliseconds: 90_000 };
    if (!blurred) return renderMedia({ ...common, codec: "h264", muted: true, frameRange: [f, f + PIECE - 1], crf: 20, pixelFormat: "yuv420p", colorSpace: "bt709", jpegQuality: 85, outputLocation: part });
    const { first, counts } = moments(f, f + PIECE);
    const shots = `${tmp}/shots`;
    rmSync(shots, { recursive: true, force: true });
    mkdirSync(shots);
    const n = counts.reduce((a, b) => a + b);
    await renderFrames({ ...common, frameRange: [first, first + n - 1], jpegQuality: 97, outputDir: shots, onStart() {}, onFrameUpdate() {} });
    const again = await repair(shots, first, counts, common);
    await promisify(execFile)("python", [here("average.py"), shots, counts.join(), part]);
    rmSync(shots, { recursive: true, force: true });
    return `, ${n} moments${again}`;
  };
  for (const [k, { f, file }] of todo.entries()) {
    for (let attempt = 1; ; attempt++) {
      const { cancelSignal, cancel } = makeCancelSignal();
      const timer = setTimeout(cancel, LIMIT);
      const start = Date.now();
      try {
        const part = `${file}.part.mp4`;
        const note = await render(f, part, cancelSignal);
        renameSync(part, file);
        console.log(`${k + 1}/${todo.length} beats ${f / 30}-${(f + PIECE) / 30}: ${((Date.now() - start) / 1000).toFixed(1)} s${blurred ? note : ""}`);
        break;
      } catch (error) {
        console.log(`beats ${f / 30}: try ${attempt} failed: ${error.message}`);
        if (attempt === TRIES) throw error;
        await browser.close({ silent: true }).catch(() => {});
        browser = await openBrowser("chrome", { chromiumOptions: { gl: "angle" } });
      } finally {
        clearTimeout(timer);
      }
    }
  }
  await browser.close({ silent: true });
}
// The pieces the film is made of now, in order: what join.mjs puts together.
if (whole) writeFileSync(`${dir}/list.txt`, pieces.map(({ file }) => `file '${file.replaceAll("\\", "/")}'`).join("\n"));
