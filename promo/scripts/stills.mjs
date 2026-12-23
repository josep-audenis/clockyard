// Renders the storyboard's frames into out/stills. Usage: pnpm stills [id part]
import { getCompositions, openBrowser, renderStill } from "@remotion/renderer";
import { bundled, here } from "./bundle.mjs";
const serveUrl = await bundled();
const browser = await openBrowser("chrome", { chromiumOptions: { gl: "angle" } });
const all = (await getCompositions(serveUrl, { puppeteerInstance: browser })).filter((c) => c.id.includes(process.argv[2] ?? "still-"));
await Promise.all(
  all.map(async (composition) => {
    const output = here(`../out/stills/${composition.id.replace("still-", "")}.png`);
    await renderStill({ composition, serveUrl, output, puppeteerInstance: browser, timeoutInMilliseconds: 30000 });
    console.log(output);
  }),
);
await browser.close({ silent: true });
