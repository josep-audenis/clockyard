import { expect, test, type Dialog, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { CircuitDocument } from "../src/editor/document";

// Must match the canvas defaults in src/canvas/scene.ts: view offset and grid cell, in CSS px.
const ORIGIN = 48;
const CELL = 16;

type At = { x: number; y: number };

/**
 * Screen position of a grid point at the view the canvas reports, once it is up to hear clicks there. A document that
 * does not fit the default view opens framed (ADR 0033), so call this after opening one, once it has settled.
 */
async function grid(page: Page): Promise<(x: number, y: number) => At> {
  const host = page.getByRole("main", { name: "Circuit canvas" });
  // Pixi starts asynchronously; its <canvas> goes in with its pointer handlers, so a click before it hits bare <main>.
  await host.locator("canvas").waitFor();
  // The canvas sets its view as a document opens, so it is current once the document shows anywhere.
  const box = await host.boundingBox();
  if (!box) throw new Error("canvas not visible");
  const [x0, y0, zoom] = ((await host.getAttribute("data-view")) ?? `${ORIGIN} ${ORIGIN} 1`).split(" ").map(Number);
  return (x, y) => ({ x: box.x + (x0 ?? ORIGIN) + x * CELL * (zoom ?? 1), y: box.y + (y0 ?? ORIGIN) + y * CELL * (zoom ?? 1) });
}

const click = (page: Page, at: At) => page.mouse.click(at.x, at.y);
/**
 * Under `?bench`: the canvas was not drawn between a load or inputs being sent and their state being shown, and was drawn
 * after it. `answer` is the measure spanning the two: `engine-ready` for a load, `engine-input` for inputs.
 */
async function drawnOnceWithState(page: Page, answer = "engine-ready") {
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const { sent, ready, draws } = await page.evaluate((answer) => {
    const state = performance.getEntriesByName(`clockyard:${answer}`).at(-1);
    return {
      sent: state?.startTime ?? NaN,
      ready: (state?.startTime ?? NaN) + (state?.duration ?? NaN),
      draws: performance.getEntriesByName("clockyard:draw").map((e) => e.startTime),
    };
  }, answer);
  // Drawn before the state, every wire would be drawn again when it came.
  expect(draws.filter((t) => t >= sent && t < ready)).toEqual([]);
  expect(draws.some((t) => t >= ready)).toBe(true);
}

async function drag(page: Page, from: At, to: At) {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 5 });
  await page.mouse.up();
}

const status = (page: Page) => page.getByRole("status");
/** Shows a tab of the left panel; opening something from it goes back to Parts. */
const openTab = (page: Page, name: "Parts" | "Projects" | "Learn") => page.getByRole("tab", { name }).click();
/** The cycle counter: outside the status region, which it would flood while running (ADR 0017). */
const counter = (page: Page) => page.getByText(/^Cycle \d+, clock (high|low)$/);
const readout = (page: Page, name: string) =>
  page.getByRole("list", { name: "Inputs and outputs" }).getByText(new RegExp(`^${name}:`));
const onOff = (bit: number) => (bit ? "on" : "off");

async function expectStates(page: Page, states: Record<string, number>) {
  for (const [name, bit] of Object.entries(states)) await expect(readout(page, name)).toHaveText(`${name}: ${onOff(bit)}`);
}

const example = (name: string) => fileURLToPath(new URL(`../../../examples/${name}.clockyard.json`, import.meta.url));
const solution = (name: string) => fileURLToPath(new URL(`../../../challenges/solutions/${name}.clockyard.json`, import.meta.url));

test("build two switches → AND → LED by hand, move a part, save and reload", async ({ page }) => {
  await page.goto("/simulator/");
  await expect(status(page)).toContainText("No circuit");
  const at = await grid(page);

  // Place with the part shortcuts; a click places the part centred on the cursor.
  for (const [key, x, y] of [["s", 1, 1], ["s", 1, 6], ["a", 8, 4], ["l", 14, 4]] as const) {
    await page.keyboard.press(key);
    await click(page, at(x, y));
  }
  // Ports: switch out at (2,1) and (2,6); AND a (6,3), b (6,5), out (10,4); LED in (13,4).
  await drag(page, at(2, 1), at(6, 3));
  await drag(page, at(2, 6), at(6, 5));
  await drag(page, at(10, 4), at(13, 4));
  await expect(status(page)).toContainText("Settled");

  const switches = { a: 0, b: 0 };
  const set = async (a: number, b: number) => {
    if (switches.a !== a) await click(page, at(1, 1));
    if (switches.b !== b) await click(page, at(1, 6));
    Object.assign(switches, { a, b });
    await expectStates(page, { "Switch 1": a, "Switch 2": b });
  };
  for (const [a, b] of [[0, 0], [0, 1], [1, 0], [1, 1]] as const) {
    await set(a, b);
    await expectStates(page, { "LED 1": a & b });
  }

  // Drag the AND body (clear of its ports) down four cells: wires stay attached by port ID.
  await drag(page, at(7, 4), at(7, 8));
  await expectStates(page, { "LED 1": 1 });
  await set(0, 1);
  await expectStates(page, { "LED 1": 0 });
  await set(1, 1);
  await expectStates(page, { "LED 1": 1 });

  // Export, start a new circuit, import the file: the circuit comes back; switch positions do not.
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Export" }).click();
  const saved = await download;
  expect(saved.suggestedFilename()).toBe("untitled.clockyard.json");
  const file = await saved.path();
  await page.reload();
  await openTab(page, "Projects");
  await page.getByRole("button", { name: "New circuit" }).click();
  await expect(status(page)).toContainText("No circuit");
  await page.locator('[data-testid="import-file"]').setInputFiles(file);
  await expect(status(page)).toContainText("Settled");
  await expectStates(page, { "Switch 1": 0, "Switch 2": 0, "LED 1": 0 });
  await click(page, at(1, 1));
  await click(page, at(1, 6));
  await expectStates(page, { "Switch 1": 1, "Switch 2": 1, "LED 1": 1 });
});

test("a cascaded circuit with fan-out evaluates every input combination", async ({ page }) => {
  await page.goto("/simulator/");
  await page.locator('[data-testid="import-file"]').setInputFiles(example("cascade-fanout"));
  await expect(status(page)).toContainText("Settled");
  const at = await grid(page);

  // Switch a at (0,0), b at (0,6); LED 1 shows a (fan-out), LED 2 shows (a XOR b) AND a.
  const switches = { a: 0, b: 0 };
  for (const [a, b] of [[0, 0], [0, 1], [1, 0], [1, 1]] as const) {
    if (switches.a !== a) await click(page, at(1, 1));
    if (switches.b !== b) await click(page, at(1, 7));
    Object.assign(switches, { a, b });
    await expectStates(page, { "Switch 1": a, "Switch 2": b, "LED 1": a, "LED 2": (a ^ b) & a });
  }
});

test("a circuit shared by link opens in another page and simulates the same way (ADR 0024)", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const notice = (p: Page) => p.locator(".file-notice");
  const copied = async (p: Page) => {
    await p.getByRole("button", { name: "Copy link" }).click();
    // Catch's link is over 8,000 characters (ADR 0039), so it carries the warning about long links.
    await expect(notice(p)).toHaveText(
      /^Link copied, [\d,]+ characters\. Anyone with it can read the whole circuit\.( Some apps cut links this long; a file from Export is safer\.)?$/,
    );
    return p.evaluate(() => navigator.clipboard.readText());
  };
  await page.goto("/simulator/");
  await page.locator('[data-testid="import-file"]').setInputFiles(example("and-gate"));
  await expect(status(page)).toContainText("Settled");
  const link = await copied(page);
  expect(link).toMatch(/^http:\/\/localhost:\d+\/simulator\/#circuit=1\.[A-Za-z0-9_-]+$/);

  // Opened in a new page: the same circuit, and the fragment leaves the address.
  const other = await context.newPage();
  await other.goto(link);
  await expect(status(other)).toContainText("Settled");
  expect(new URL(other.url()).hash).toBe("");
  const at = await grid(other);
  await expectStates(other, { "Switch 1": 0, "Switch 2": 0, "LED 1": 0 });
  await click(other, at(1, 1));
  await click(other, at(1, 6));
  await expectStates(other, { "Switch 1": 1, "Switch 2": 1, "LED 1": 1 });

  // A second link opened in the same tab replaces the circuit without asking, since work is saved in the browser
  // (ADR 0029), then opens and runs.
  await page.locator('[data-testid="import-file"]').setInputFiles(example("catch"));
  await expect(page.getByLabel("Project name")).toHaveValue("Catch");
  const game = await copied(page);
  let asked = "";
  other.once("dialog", (dialog) => {
    asked = dialog.message();
    void dialog.accept();
  });
  await other.goto(game);
  await expect(other.getByLabel("Project name")).toHaveValue("Catch");
  expect(asked).toBe("");
  expect(new URL(other.url()).hash).toBe("");
  await other.getByLabel("Speed").selectOption("1000");
  await other.getByRole("button", { name: "Run", exact: true }).click();
  await expect(counter(other)).toHaveText(/^Cycle \d{2,},/); // it runs
});

test("a link the clipboard refuses is shown to copy by hand (ADR 0024)", async ({ page }) => {
  await page.addInitScript(() => {
    navigator.clipboard.writeText = () => Promise.reject(new DOMException("Refused", "NotAllowedError"));
  });
  await page.goto("/simulator/");
  await page.locator('[data-testid="import-file"]').setInputFiles(example("and-gate"));
  await expect(status(page)).toContainText("Settled");
  await page.getByRole("button", { name: "Copy link" }).click();
  await expect(page.locator(".file-notice")).toHaveText(/^Copy this link by hand, [\d,]+ characters\./);
  await expect(page.getByLabel("Link to this circuit")).toHaveValue(/^http:\/\/localhost:\d+\/simulator\/#circuit=1\.[A-Za-z0-9_-]+$/);
});

const challenges = (page: Page) => page.getByRole("region", { name: "CHALLENGES" });
const challenge = (page: Page) => page.getByRole("region", { name: "Challenge", exact: true });
const checked = (page: Page) => challenge(page).locator(".challenge-result");
// A bench check takes about 0.2 s alone; the margin is for a loaded machine (a WSL run took over 5 s), and its
// tests are marked slow so their budget holds several checks.
const BENCH_CHECK = { timeout: 15_000 };
// The two biggest examples (about 170 KB each) are fetched and read when opened; a loaded machine took over 5 s.
const BIG_EXAMPLE = { timeout: 15_000 };

test("start the inverter challenge, build it from a NAND gate, Check passes; a link reopens it with its panel (ADR 0025)", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.goto("/simulator/");
  await openTab(page, "Learn");
  await challenges(page).getByRole("button", { name: "Inverter" }).click();
  // The starter opens on the sheet of the component to build, its pins already placed.
  await expect(page.getByRole("navigation", { name: "Sheet" })).toContainText("Inverter");
  await expect(challenge(page)).toContainText("Build a NOT gate from NAND gates");
  await challenge(page).getByRole("button", { name: "Check" }).click();
  await expect(checked(page)).toHaveText("Step 1 of 2 failed. With A = 0: Y should be 1 but is 0.");

  // Pin A's out at (2,1), pin Y's in at (20,1); a NAND placed at (10,6) has a (8,5), b (8,7) and out (12,6).
  const at = await grid(page);
  await page.getByRole("complementary", { name: "Parts" }).getByRole("button", { name: "NAND", exact: true }).click();
  await click(page, at(10, 6));
  await drag(page, at(8, 5), at(2, 1));
  await drag(page, at(8, 7), at(2, 1));
  await drag(page, at(12, 6), at(20, 1));
  await expect(status(page)).toContainText("Settled");
  await expect(checked(page)).toHaveText(""); // an edit puts the last report out of date
  await challenge(page).getByRole("button", { name: "Check" }).click();
  await expect(checked(page)).toHaveText("Passed, 2 of 2 steps.");

  // Shared by link: it opens on the main circuit with its panel, and still passes.
  await page.getByRole("button", { name: "Copy link" }).click();
  await expect(page.locator(".file-notice")).toHaveText(/^Link copied/);
  const other = await context.newPage();
  await other.goto(await page.evaluate(() => navigator.clipboard.readText()));
  await expect(challenge(other)).toContainText("Build a NOT gate from NAND gates");
  await challenge(other).getByRole("button", { name: "Check" }).click();
  await expect(checked(other)).toHaveText("Passed, 2 of 2 steps.");
  // Opening the component is not an edit: the report stays.
  await challenge(other).getByRole("button", { name: "Open Inverter" }).click();
  await expect(other.getByRole("navigation", { name: "Sheet" })).toContainText("Inverter");
  await expect(checked(other)).toHaveText("Passed, 2 of 2 steps.");
});

test("a wrong attempt names its first failing step; a part the challenge does not allow is named (ADR 0025)", async ({ page }) => {
  await page.goto("/simulator/");
  await openTab(page, "Learn");
  await challenges(page).getByRole("button", { name: "XOR from NAND gates" }).click();
  await expect(page.getByRole("navigation", { name: "Sheet" })).toContainText("XOR");
  const at = await grid(page);
  // Pin A's out at (2,1) straight to pin Y's in at (36,1): right until B is 1.
  await drag(page, at(2, 1), at(36, 1));
  await challenge(page).getByRole("button", { name: "Check" }).click();
  await expect(checked(page)).toHaveText("Step 2 of 4 failed. With A = 0, B = 1: Y should be 1 but is 0.");

  // An XOR gate in the middle behaves right but is not a NAND.
  await page.getByRole("button", { name: "Undo" }).click();
  await page.keyboard.press("x");
  await click(page, at(18, 3)); // a (16,2), b (16,4), out (20,3)
  await drag(page, at(16, 2), at(2, 1));
  await drag(page, at(16, 4), at(2, 5));
  await drag(page, at(20, 3), at(36, 1));
  await challenge(page).getByRole("button", { name: "Check" }).click();
  await expect(checked(page)).toHaveText("This challenge allows only these parts: nand. The component uses: xor.");
});

test("the one-bit register: the starter fails at the first edge that loads; the solution passes every step (ADR 0025)", async ({ page }) => {
  await page.goto("/simulator/");
  await openTab(page, "Learn");
  await challenges(page).getByRole("button", { name: "One-bit register" }).click();
  await expect(challenge(page)).toContainText("At each rising edge of clk");
  await challenge(page).getByRole("button", { name: "Check" }).click();
  // Steps 1 to 4 expect Q to stay 0; step 5 is the first rising edge with load 1.
  await expect(checked(page)).toHaveText("Step 5 of 25 failed. With D = 1, load = 1, clk = 1: Q should be 1 but is 0.");

  // The reference solution, imported as a file: it names its challenge, so the panel stays.
  await page.locator('[data-testid="import-file"]').setInputFiles(solution("06-register"));
  await expect(page.getByLabel("Project name")).toHaveValue("One-bit register: solution");
  await challenge(page).getByRole("button", { name: "Check" }).click();
  await expect(checked(page)).toHaveText("Passed, 25 of 25 steps.");
});

test("the program challenge: a program written in the ROM's editor is checked on the CPU's gates (ADR 0034)", async ({ page }) => {
  test.slow();
  await page.goto("/simulator/");
  await openTab(page, "Learn");
  await challenges(page).getByRole("button", { name: "11. Program" }).click();
  await expect(challenge(page)).toContainText("Write a program for the CPU");
  // An empty ROM is all NOPs: the CPU never halts.
  await challenge(page).getByRole("button", { name: "Check" }).click();
  await expect(checked(page)).toHaveText("Run Sum to 1, step 2 of 3 failed. With key = 1: halt should be 1 but is 0; out should be 1 but is 0.", BENCH_CHECK);

  // On the Program sheet: its ROM selected, a program written and assembled into it.
  await expect(page.getByRole("navigation", { name: "Sheet" })).toContainText("Program");
  const at = await grid(page);
  await click(page, at(10, 2)); // the ROM at (8,0)
  const inspector = page.getByRole("complementary", { name: "Inspector" });
  const source = inspector.getByLabel("Assembly", { exact: true });
  // It shows the key, not the sum: right for 1 only.
  await source.fill("LDA 0xFF\nOUT\nHLT");
  await page.getByRole("button", { name: "Assemble", exact: true }).click();
  await expect(inspector.getByRole("status")).toHaveText("Assembled 3 words.");
  await challenge(page).getByRole("button", { name: "Check" }).click();
  await expect(checked(page)).toHaveText("Run Sum to 2, step 2 of 3 failed. With key = 2: out should be 3 but is 2.", BENCH_CHECK);
  // The sum, counting the key down.
  await source.fill("LDA 0xFF\nSTA 0\nloop: LDA 1\nADD 0\nSTA 1\nLDA 0\nSBI 1\nSTA 0\nJZ done\nJMP loop\ndone: LDA 1\nOUT\nHLT");
  await page.getByRole("button", { name: "Assemble", exact: true }).click();
  await expect(inspector.getByRole("status")).toHaveText("Assembled 13 words.");
  await challenge(page).getByRole("button", { name: "Check" }).click();
  await expect(checked(page)).toHaveText("Passed all 5 runs, 15 steps: Sum to 1; Sum to 2; Sum to 5; Sum to 10; Sum to 22.", BENCH_CHECK);
});

test("the display challenge: its starter draws nothing, and the reference screen interface passes (ADR 0034)", async ({ page }) => {
  test.slow();
  await page.goto("/simulator/");
  await openTab(page, "Learn");
  await challenges(page).getByRole("button", { name: "12. Display" }).click();
  await expect(challenge(page)).toContainText("Connect the screen to the CPU");
  await challenge(page).getByRole("button", { name: "Check" }).click();
  await expect(checked(page)).toHaveText("Run One byte, step 2 of 3 failed. screen byte 3 should be 129 but is 0.", BENCH_CHECK);

  await page.locator('[data-testid="import-file"]').setInputFiles(solution("12-display"));
  await expect(page.getByLabel("Project name")).toHaveValue("Display: solution");
  await challenge(page).getByRole("button", { name: "Check" }).click();
  await expect(checked(page)).toHaveText("Passed all 3 runs, 9 steps: One byte; Two bytes; Other addresses.", BENCH_CHECK);
});

test("the CPU challenge: its starter never halts, and the reference CPU passes every run on the bench (ADR 0034)", async ({ page }) => {
  test.slow();
  await page.goto("/simulator/");
  await openTab(page, "Learn");
  await challenges(page).getByRole("button", { name: "10. CPU" }).click();
  await expect(challenge(page)).toContainText("Build a CPU that runs programs");
  // It opens on the CPU's own sheet, empty but for its pins; the main sheet is the computer round it.
  await expect(page.getByRole("navigation", { name: "Sheet" })).toContainText("CPU");
  await challenge(page).getByRole("button", { name: "Check" }).click();
  await expect(checked(page)).toHaveText("Run Load and show, step 1 of 3 failed. fetch should be 1 but is 0.", BENCH_CHECK);

  // The reference CPU, cut along its memory boundary, as the solution: every program runs on its gates.
  await page.locator('[data-testid="import-file"]').setInputFiles(solution("10-cpu"));
  await expect(page.getByLabel("Project name")).toHaveValue("CPU: solution");
  await challenge(page).getByRole("button", { name: "Check" }).click();
  await expect(checked(page)).toHaveText(/^Passed all 10 runs, 30 steps: Load and show; Add, subtract and flags; .*; Devices\.$/, BENCH_CHECK);
});

test("the landing page is at the root and opens the simulator, and links from before the move still open (ADR 0031)", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  // In this tab, as an old link pasted over the landing page's address: only the fragment changes.
  await page.evaluate(() => void (location.hash = "circuit=1.A"));
  await expect(page).toHaveURL(/\/simulator\/$/);
  await expect(page.getByRole("alert")).toHaveText("Could not open the link: This link is cut short or damaged.");

  await page.getByRole("link", { name: "Clockyard" }).click();
  await expect(page).toHaveURL(/:\d+\/$/);
  await page.getByRole("banner").getByRole("link", { name: "Open the editor" }).click();
  await expect(page).toHaveURL(/\/simulator\/$/);

  const other = await page.context().newPage();
  await other.goto("/");
  const link = await other.locator('a[data-example="half-adder"]').getAttribute("href");
  await other.goto("about:blank");
  await other.goto(`/#${link?.split("#")[1] ?? ""}`);
  await expect(other).toHaveURL(/\/simulator\/$/);
  await expect(other.getByLabel("Project name")).toHaveValue("Half adder");
});

test("a broken link shows its reason and opens nothing (ADR 0024)", async ({ page }) => {
  await page.goto("/simulator/#circuit=1.A");
  await expect(page.getByRole("alert")).toHaveText("Could not open the link: This link is cut short or damaged.");
  await expect(status(page)).toContainText("No circuit");
  expect(new URL(page.url()).hash).toBe("");
});

test("a broken file is refused and the circuit is kept", async ({ page }) => {
  await page.goto("/simulator/");
  await page.locator('[data-testid="import-file"]').setInputFiles(example("and-gate"));
  await expect(status(page)).toContainText("Settled");
  await page.locator('[data-testid="import-file"]').setInputFiles({
    name: "broken.clockyard.json",
    mimeType: "application/json",
    buffer: Buffer.from('{"format":"clockyard","version":99}'),
  });
  await expect(page.getByRole("alert")).toContainText("newer Clockyard");
  await expect(readout(page, "LED 1")).toHaveText("LED 1: off");
});

test("tri-state buffers share a bus: it reads Z with none enabled, a value with one, and X when two disagree (ADR 0035)", async ({ page }) => {
  // Two one-bit sources A and B behind buffers enabled by EA and EB, on one wire to the LED Bus.
  const part = (id: string, kind: string, x: number, y: number, label?: string) => ({ id, kind, position: { x, y }, rotation: 0, props: label ? { label } : {} });
  const wire = (id: string, from: [string, string], to: [string, string]) => ({ id, from: { component: from[0], port: from[1] }, to: { component: to[0], port: to[1] } });
  const bus = {
    format: "clockyard",
    version: 12,
    metadata: { name: "A bus", createdAt: "2026-11-21T10:00:00Z", modifiedAt: "2026-11-21T10:00:00Z" },
    circuit: {
      components: [
        part("a", "switch", 0, 0, "A"),
        part("ea", "switch", 0, 4, "EA"),
        part("ta", "tri", 8, 0),
        part("b", "switch", 0, 10, "B"),
        part("eb", "switch", 0, 14, "EB"),
        part("tb", "tri", 8, 10),
        part("l", "led", 20, 4, "Bus"),
      ],
      junctions: [],
      wires: [
        wire("w1", ["a", "out"], ["ta", "in"]),
        wire("w2", ["ea", "out"], ["ta", "en"]),
        wire("w3", ["b", "out"], ["tb", "in"]),
        wire("w4", ["eb", "out"], ["tb", "en"]),
        wire("w5", ["ta", "out"], ["l", "in"]),
        wire("w6", ["tb", "out"], ["l", "in"]),
      ],
    },
    definitions: [],
  };
  await page.goto("/simulator/");
  await expect(page.getByRole("button", { name: "Tri-state buffer", exact: true })).toBeVisible();
  await page.locator('[data-testid="import-file"]').setInputFiles({ name: "bus.clockyard.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(bus)) });
  await expect(page.getByLabel("Project name")).toHaveValue("A bus");
  // Two outputs on one wire, and no error: they are tri-state buffers. Nothing drives the bus yet.
  await expect(status(page)).toContainText("Settled");
  await expect(readout(page, "LED Bus")).toHaveText("LED Bus: Z");
  const at = await grid(page);
  await click(page, at(1, 5)); // EA
  await expect(readout(page, "LED Bus")).toHaveText("LED Bus: off");
  await click(page, at(1, 1)); // A
  await expect(readout(page, "LED Bus")).toHaveText("LED Bus: on");
  // B's buffer too: 1 against 0.
  await click(page, at(1, 15)); // EB
  await expect(readout(page, "LED Bus")).toHaveText("LED Bus: X");
  await expect(status(page)).toContainText("Settled");
  // Two drivers that agree are no conflict.
  await click(page, at(1, 11)); // B
  await expect(readout(page, "LED Bus")).toHaveText("LED Bus: on");
  await click(page, at(1, 5));
  await click(page, at(1, 15));
  await expect(readout(page, "LED Bus")).toHaveText("LED Bus: Z");
});

test("the shared bus example: one source enabled shows its value, both show X where they differ, neither shows Z (ADR 0035)", async ({ page }) => {
  await page.goto("/simulator/");
  await openTab(page, "Learn");
  await page.getByRole("region", { name: "EXAMPLES" }).getByRole("button", { name: "Shared bus" }).click();
  await expect(page.getByRole("textbox", { name: "Notes" })).toHaveValue(/^Two 8-bit sources, A and B, share one wire, the bus\./);
  await expect(status(page)).toContainText("Settled");
  await expect(readout(page, "LED Bus")).toHaveText("LED Bus: 0xZZ");
  const at = await grid(page);
  const value = page.getByLabel("Value");
  // A at (0,0) is a 5x2 wide switch: a click selects it and focuses its Value field.
  await click(page, at(2.5, 1));
  await expect(value).toBeFocused();
  await value.fill("0x5A");
  await value.press("Enter");
  await expect(readout(page, "LED Bus")).toHaveText("LED Bus: 0xZZ");
  await click(page, at(1, 5)); // Enable A
  await expect(readout(page, "LED Bus")).toHaveText("LED Bus: 90 (0x5A)");
  // B is 0: with both enabled, the bits where they differ are X, and here that is a bit in each hex digit.
  await click(page, at(1, 15)); // Enable B
  await expect(readout(page, "LED Bus")).toHaveText("LED Bus: 0xXX");
  await expect(status(page)).toContainText("Settled");
  // B's low digit made equal to A's: that digit is known again.
  await click(page, at(2.5, 11));
  await expect(value).toBeFocused();
  await value.fill("0x0A");
  await value.press("Enter");
  await expect(readout(page, "LED Bus")).toHaveText("LED Bus: 0xXA");
  await click(page, at(1, 5));
  await expect(readout(page, "LED Bus")).toHaveText("LED Bus: 10 (0x0A)");
  await click(page, at(1, 15));
  await expect(readout(page, "LED Bus")).toHaveText("LED Bus: 0xZZ");
});

test("two sources enabled on the shared bus are named in the problems dialog, selected together, and kept while running (ADR 0044)", async ({ page }) => {
  await page.goto("/simulator/");
  await openTab(page, "Learn");
  await page.getByRole("region", { name: "EXAMPLES" }).getByRole("button", { name: "Shared bus" }).click();
  await expect(status(page)).toContainText("Settled");
  const at = await grid(page);
  const value = page.getByLabel("Value");
  await click(page, at(2.5, 1)); // A
  await expect(value).toBeFocused();
  await value.fill("0x5A");
  await value.press("Enter");
  await click(page, at(1, 5)); // Enable A
  await expect(readout(page, "LED Bus")).toHaveText("LED Bus: 90 (0x5A)");
  await expect(status(page)).not.toContainText("warning");
  // B is 0: both enabled, they disagree, and both are named with what they drive.
  await click(page, at(1, 15)); // Enable B
  // Named as the sheet names them, not by their IDs (buffer-a, buffer-b).
  const said = "Tri-state buffer 1 (0x5A) and Tri-state buffer 2 (0x00) drive one bus at once; it reads X where they differ.";
  await expect(status(page)).toContainText("Settled, 1 warning");
  await expect(status(page)).toContainText(said);
  await page.getByRole("button", { name: "Details" }).click();
  const dialog = page.getByRole("dialog", { name: "Problems on this sheet" });
  await expect(dialog.getByRole("listitem")).toHaveText([`${said}Select`]);
  await dialog.getByRole("button", { name: "Select" }).click();
  await expect(page.getByText("2 items selected.")).toBeVisible();
  // A run with no clock settles nothing new: the conflict stands, and its warning stays.
  await page.getByRole("button", { name: "Run", exact: true }).click();
  await expect(status(page)).toContainText("Running");
  await expect(status(page)).toContainText(said);
  await page.getByRole("button", { name: "Pause", exact: true }).click();
  await expect(status(page)).toContainText("Settled, 1 warning");
  // One disabled: nothing to report.
  await click(page, at(1, 15));
  await expect(readout(page, "LED Bus")).toHaveText("LED Bus: 90 (0x5A)");
  await expect(status(page)).not.toContainText("warning");
});

test("one select on both enables, one through a NOT, moves the bus between sources with no conflict (ADR 0044)", async ({ page }) => {
  // S enables TA at once and TB through N, a delta later: the bus changes hands each flip, overlapping for a delta one way.
  const part = (id: string, kind: string, x: number, y: number, label?: string) => ({ id, kind, position: { x, y }, rotation: 0, props: label ? { label } : {} });
  const wire = (id: string, from: [string, string], to: [string, string]) => ({ id, from: { component: from[0], port: from[1] }, to: { component: to[0], port: to[1] } });
  const bus = {
    format: "clockyard",
    version: 13,
    metadata: { name: "A select", createdAt: "2026-12-14T10:00:00Z", modifiedAt: "2026-12-14T10:00:00Z" },
    circuit: {
      components: [
        part("a", "switch", 0, 0, "A"),
        part("b", "switch", 0, 10, "B"),
        part("s", "switch", 0, 20, "S"),
        part("n", "not", 6, 20),
        part("ta", "tri", 8, 0),
        part("tb", "tri", 8, 10),
        part("l", "led", 20, 4, "Bus"),
      ],
      junctions: [],
      wires: [
        wire("w1", ["a", "out"], ["ta", "in"]),
        wire("w2", ["b", "out"], ["tb", "in"]),
        wire("w3", ["s", "out"], ["ta", "en"]),
        wire("w4", ["s", "out"], ["n", "in"]),
        wire("w5", ["n", "out"], ["tb", "en"]),
        wire("w6", ["ta", "out"], ["l", "in"]),
        wire("w7", ["tb", "out"], ["l", "in"]),
      ],
    },
    definitions: [],
  };
  await page.goto("/simulator/");
  await expect(page.getByRole("button", { name: "Tri-state buffer", exact: true })).toBeVisible();
  await page.locator('[data-testid="import-file"]').setInputFiles({ name: "select.clockyard.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(bus)) });
  await expect(page.getByLabel("Project name")).toHaveValue("A select");
  await expect(status(page)).toContainText("Settled");
  await expect(readout(page, "LED Bus")).toHaveText("LED Bus: off");
  const at = await grid(page);
  await click(page, at(1, 1)); // A on; B stays off
  await expect(readout(page, "LED Bus")).toHaveText("LED Bus: off");
  for (const lit of ["on", "off", "on"]) {
    await click(page, at(1, 21)); // S
    await expect(readout(page, "LED Bus")).toHaveText(`LED Bus: ${lit}`);
    await expect(status(page)).toContainText("Settled");
    await expect(status(page)).not.toContainText("warning");
  }
});

/** Imports a document of parts and wires on the main sheet, and waits for it to settle. */
async function importParts(
  page: Page,
  name: string,
  components: { id: string; kind: string; x: number; y: number; label?: string }[],
  wires: [string, [string, string], [string, string]][],
) {
  const document = {
    format: "clockyard",
    version: 13,
    metadata: { name, createdAt: "2026-12-18T10:00:00Z", modifiedAt: "2026-12-18T10:00:00Z" },
    circuit: {
      components: components.map(({ id, kind, x, y, label }) => ({ id, kind, position: { x, y }, rotation: 0, props: label ? { label } : {} })),
      junctions: [],
      wires: wires.map(([id, from, to]) => ({ id, from: { component: from[0], port: from[1] }, to: { component: to[0], port: to[1] } })),
    },
    definitions: [],
  };
  await page.goto("/simulator/");
  await expect(page.getByRole("button", { name: "Tri-state buffer", exact: true })).toBeVisible();
  await page.locator('[data-testid="import-file"]').setInputFiles({ name: "parts.clockyard.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(document)) });
  await expect(page.getByLabel("Project name")).toHaveValue(name);
  await expect(status(page)).toContainText("Settled");
}

/** The parts the canvas marks for the next delta (ADR 0048), by ID. */
const nextParts = (page: Page) => page.getByRole("main", { name: "Circuit canvas" });

test("with Deltas on, each Next delta moves a switch change one gate along a chain, and Step finishes it (ADR 0048)", async ({ page }) => {
  await importParts(
    page,
    "A chain",
    [
      { id: "s", kind: "switch", x: 0, y: 0, label: "S" },
      { id: "n1", kind: "not", x: 6, y: 0 },
      { id: "n2", kind: "not", x: 12, y: 0 },
      { id: "n3", kind: "not", x: 18, y: 0 },
      { id: "n4", kind: "not", x: 24, y: 0 },
      { id: "l", kind: "led", x: 30, y: 0, label: "Out" },
    ],
    [
      ["w1", ["s", "out"], ["n1", "in"]],
      ["w2", ["n1", "out"], ["n2", "in"]],
      ["w3", ["n2", "out"], ["n3", "in"]],
      ["w4", ["n3", "out"], ["n4", "in"]],
      ["w5", ["n4", "out"], ["l", "in"]],
    ],
  );
  await expect(readout(page, "LED Out")).toHaveText("LED Out: off");
  const deltas = page.getByRole("button", { name: "Deltas", exact: true });
  await expect(deltas).toHaveAttribute("aria-pressed", "false");
  await expect(page.getByRole("button", { name: "Next delta" })).toHaveCount(0);
  await deltas.click();
  await expect(deltas).toHaveAttribute("aria-pressed", "true");
  await expect(status(page)).toContainText("Delta stepping");
  const at = await grid(page);
  await click(page, at(1, 1)); // S on: held, nothing evaluated yet
  await expect(status(page)).toContainText("Settling");
  await expect(status(page)).toContainText("Delta 1 is next, on 1 part.");
  await expect(nextParts(page)).toHaveAttribute("data-next", "s");
  // Delta 1 evaluates the switch; gate k changes in delta k + 1. The key does what the button does.
  await page.getByRole("button", { name: "Next delta" }).click();
  await expect(nextParts(page)).toHaveAttribute("data-next", "n1");
  await expect(status(page)).toContainText("Delta 2 is next");
  await nextParts(page).focus();
  await page.keyboard.press(".");
  await expect(nextParts(page)).toHaveAttribute("data-next", "n2");
  await page.keyboard.press(".");
  await expect(nextParts(page)).toHaveAttribute("data-next", "n3");
  await expect(readout(page, "LED Out")).toHaveText("LED Out: off");
  // Step finishes the settle and ticks nothing.
  await page.getByRole("button", { name: "Step", exact: true }).click();
  await expect(status(page)).toContainText("Settled");
  await expect(nextParts(page)).toHaveAttribute("data-next", "");
  await expect(readout(page, "LED Out")).toHaveText("LED Out: on");
  // Deltas off: a change settles at once again.
  await deltas.click();
  await expect(deltas).toHaveAttribute("aria-pressed", "false");
  await click(page, at(1, 1));
  await expect(readout(page, "LED Out")).toHaveText("LED Out: off");
  await expect(status(page)).toContainText("Settled");
  // The shortcuts list says which key steps.
  await page.keyboard.press("?");
  await expect(page.getByRole("dialog", { name: "Shortcuts and gestures" })).toContainText("Next delta, while Deltas is on");
});

test("with Deltas on, a delta inside a chip counts and outlines the chip once, however many of its parts it runs (ADR 0052)", async ({ page }) => {
  await page.goto("/simulator/");
  await page.locator('[data-testid="import-file"]').setInputFiles(example("4-bit-adder"));
  await expect(status(page)).toContainText("Settled");
  await page.getByRole("button", { name: "Deltas", exact: true }).click();
  await expect(status(page)).toContainText("Delta stepping");
  const at = await grid(page);
  const document = JSON.parse(readFileSync(example("4-bit-adder"), "utf8")) as CircuitDocument;
  const a0 = document.circuit.components.find((c) => c.props.label === "A0");
  if (!a0) throw new Error("no switch A0");
  await click(page, at(a0.position.x + 1, a0.position.y + 1));
  await expect(status(page)).toContainText("Delta 1 is next, on 1 part.");
  // A0 reaches an XOR and an AND of the first full adder: two gates, one chip on this sheet.
  await page.getByRole("button", { name: "Next delta" }).click();
  await expect(status(page)).toContainText("Delta 2 is next, on 1 part.");
  expect((await nextParts(page).getAttribute("data-next"))?.split(" ")).toHaveLength(1);
});

/**
 * Opens challenge 10's reference solution as a circuit that runs (ADR 0052): its bench's Clock switch is a clock here, and
 * the Program ROM holds `words`. As shipped it has a hand-worked clock and no program.
 */
async function runningCpu(page: Page, words: number[]) {
  const document = JSON.parse(readFileSync(solution("10-cpu"), "utf8")) as CircuitDocument;
  const part = (id: string) => {
    const found = document.circuit.components.find((c) => c.id === id);
    if (!found) throw new Error(`no part ${id}`);
    return found;
  };
  part("clk").kind = "clock";
  part("rom").props.data = words;
  await page.goto("/simulator/");
  await page.locator('[data-testid="import-file"]').setInputFiles({ name: "cpu.clockyard.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(document)) });
  await expect(readout(page, "LED Halted")).toHaveText("LED Halted: off");
  return document;
}
/** LDI 3; ADI 4; OUT; HLT: halts after 8 cycles with 7 on its output. */
const SEVEN = [0x1003, 0x6004, 0xb000, 0xc000];
/** loop: ADI 1; OUT; JMP loop. */
const COUNTING = [0x6001, 0xb000, 0x8000];
/** Clicks inside a part of a sheet, clear of its ports. */
async function clickPart(page: Page, sheet: { components: { id: string; position: At }[] }, id: string, clicks = 1) {
  const part = sheet.components.find((c) => c.id === id);
  if (!part) throw new Error(`no part ${id}`);
  const at = (await grid(page))(part.position.x + 2, part.position.y + 1.5);
  await page.mouse.click(at.x, at.y, { clickCount: clicks });
}
const sheetOf = (document: CircuitDocument, definition: string) => {
  const found = document.definitions.find((d) => d.id === definition);
  if (!found) throw new Error(`no definition ${definition}`);
  return found.circuit;
};
const crumbs = (page: Page) => page.getByRole("navigation", { name: "Sheet" });
const byte = (value: number) => `${value} (0x${value.toString(16).toUpperCase().padStart(2, "0")})`;

test("looking inside a running CPU: its registers follow every Step to the halt, and two chips of one definition show their own values (ADR 0052)", async ({ page }) => {
  const document = await runningCpu(page, SEVEN);
  const cpu = sheetOf(document, "cpu");
  await clickPart(page, document.circuit, "cpu");
  await page.getByRole("button", { name: "Look inside" }).click();
  await expect(crumbs(page)).toContainText("Main circuit›CPULive");
  // The program counter and accumulator after each cycle: an instruction is fetched, then executed.
  const steps = [[1, 0], [1, 3], [2, 3], [2, 7], [3, 7], [3, 7], [4, 7], [4, 7]] as const;
  await expect(readout(page, "Register 8 PC q")).toHaveText(`Register 8 PC q: ${byte(0)}`);
  for (const [cycle, [pc, a]] of steps.entries()) {
    await page.getByRole("button", { name: "Step", exact: true }).click();
    await expect(counter(page)).toHaveText(`Cycle ${cycle + 1}, clock low`);
    await expect(readout(page, "Register 8 PC q")).toHaveText(`Register 8 PC q: ${byte(pc)}`);
    await expect(readout(page, "Register 8 A q")).toHaveText(`Register 8 A q: ${byte(a)}`);
  }
  await expect(readout(page, "LED halt")).toHaveText("LED halt: on");
  await expect(readout(page, "LED out")).toHaveText(`LED out: ${byte(7)}`);
  // One definition, two chips, a level down: each shows its own.
  for (const [id, name, value] of [["pcr", "Register 8 PC", 4], ["a", "Register 8 A", 7]] as const) {
    await clickPart(page, cpu, id, 2);
    await expect(crumbs(page)).toContainText(`${name}Live`);
    await expect(readout(page, "LED q")).toHaveText(`LED q: ${byte(value)}`);
    await expect(readout(page, "Register 1")).toHaveText(`Register 1: ${byte(value)}`);
    await crumbs(page).getByRole("button", { name: "CPU" }).click();
    await expect(readout(page, "LED halt")).toHaveText("LED halt: on");
  }
  // Out again: nothing was reloaded.
  await crumbs(page).getByRole("button", { name: "Main circuit" }).click();
  await expect(crumbs(page)).toHaveCount(0);
  await expect(readout(page, "LED Output")).toHaveText(`LED Output: ${byte(7)}`);
  await expect(counter(page)).toHaveText("Cycle 8, clock low");
});

test("inside a running chip nothing can be changed, a run goes on through opening and leaving, and the view comes back (ADR 0052)", async ({ page }) => {
  const document = await runningCpu(page, COUNTING);
  const cpu = sheetOf(document, "cpu");
  const host = page.getByRole("main", { name: "Circuit canvas" });
  const cycle = async () => Number(/\d+/.exec((await counter(page).textContent()) ?? "")?.[0]);
  const running = () => expect(status(page)).toContainText("Running");
  await page.getByRole("button", { name: "Run", exact: true }).click();
  await running();
  const view = await host.getAttribute("data-view");
  const before = await cycle();
  await clickPart(page, document.circuit, "cpu", 2);
  await expect(crumbs(page)).toContainText("Main circuit›CPULive");
  await running();
  await expect.poll(cycle).toBeGreaterThan(before + 2);
  await page.getByRole("button", { name: "Pause", exact: true }).click();
  await expect(page.getByRole("button", { name: "Run", exact: true })).toBeVisible();

  // `clk` is a pin here, and the clock on the bench: a click selects it and changes nothing.
  const rows = page.getByRole("list", { name: "Inputs and outputs" }).locator("li");
  const values = await rows.allTextContents();
  const at = await grid(page);
  const clk = cpu.components.find((c) => c.id === "clk");
  if (!clk) throw new Error("no pin clk");
  await click(page, at(clk.position.x + 1, clk.position.y + 1));
  const inspector = page.getByRole("complementary", { name: "Inspector" });
  await expect(inspector.getByLabel("Label")).toHaveValue("clk");
  await expect(inspector.getByLabel("Label")).toBeDisabled();
  await expect(inspector).toContainText("You are looking inside a running chip.");
  await expect(page.getByRole("button", { name: "AND A", exact: true })).toBeDisabled();
  await expect(page.getByRole("button", { name: "Undo" })).toBeDisabled();
  // Neither a drag, Delete nor a part key changes a sheet.
  await drag(page, at(clk.position.x + 1, clk.position.y + 1), at(clk.position.x + 1, clk.position.y - 6));
  await click(page, at(clk.position.x + 1, clk.position.y + 1));
  await expect(inspector.getByLabel("Label")).toHaveValue("clk");
  await page.keyboard.press("Delete");
  await expect(status(page)).toContainText("You are looking inside a running chip.");
  await page.keyboard.press("a");
  await click(page, at(clk.position.x + 1, clk.position.y - 6));
  expect(await rows.allTextContents()).toEqual(values);
  await click(page, at(clk.position.x + 1, clk.position.y + 1));

  // Back with the view it had; the pin selected inside is not the bench's clock selected here.
  await crumbs(page).getByRole("button", { name: "Main circuit" }).click();
  await expect(host).toHaveAttribute("data-view", view ?? "");
  await expect(inspector).toContainText("Select a component to edit its properties.");
  await page.keyboard.press("Delete");
  await expect(rows.filter({ hasText: /^Clock/ })).toHaveCount(1);
  await expect(page.getByRole("button", { name: "Undo" })).toBeDisabled();

  // Edit component still opens it alone, from the start.
  await clickPart(page, document.circuit, "cpu");
  await page.getByRole("button", { name: "Edit component" }).click();
  await expect(crumbs(page)).toContainText("CPUOn its own");
  await expect(readout(page, "Register 8 PC q")).toHaveText(`Register 8 PC q: ${byte(0)}`);
  await crumbs(page).getByRole("button", { name: "Main circuit" }).click();
  // From inside, it comes back to the main circuit's own view too.
  await clickPart(page, document.circuit, "cpu", 2);
  await expect(crumbs(page)).toContainText("CPULive");
  await clickPart(page, cpu, "pcr");
  await page.getByRole("button", { name: "Edit component" }).click();
  await expect(crumbs(page)).toContainText("Register 8On its own");
  await crumbs(page).getByRole("button", { name: "Main circuit" }).click();
  await expect(host).toHaveAttribute("data-view", view ?? "");

  // Two presses that place a chip, or one that drags it, do not open it.
  const main = await grid(page);
  await page.getByRole("button", { name: "Mux 8", exact: true }).first().click();
  const free = main(20, 30);
  await page.mouse.click(free.x, free.y, { clickCount: 2 });
  await expect(page.getByRole("button", { name: "Look inside" })).toBeVisible();
  await expect(crumbs(page)).toHaveCount(0);
  await page.mouse.click(free.x, free.y);
  await page.mouse.down({ clickCount: 2 });
  await page.mouse.move(free.x + 40, free.y, { steps: 4 });
  await page.mouse.up({ clickCount: 2 });
  await expect(crumbs(page)).toHaveCount(0);
});

test("a chip's memory, program and unwired pins show inside it; with errors there is nothing to look into (ADR 0052)", async ({ page }) => {
  await page.goto("/simulator/");
  await page.locator('[data-testid="import-file"]').setInputFiles(solution("11-program"));
  await expect(status(page)).toContainText("Settled");
  const document = JSON.parse(readFileSync(solution("11-program"), "utf8")) as CircuitDocument;
  const chip = document.circuit.components.find((c) => c.definition === "program");
  if (!chip) throw new Error("no Program chip");
  await clickPart(page, document.circuit, chip.id, 2);
  await expect(crumbs(page)).toContainText("Live");
  const rom = sheetOf(document, "program").components.find((c) => c.kind === "rom");
  if (!rom) throw new Error("no ROM");
  await clickPart(page, sheetOf(document, "program"), rom.id);
  const inspector = page.getByRole("complementary", { name: "Inspector" });
  await expect(inspector.getByRole("textbox", { name: "Assembly" })).toBeDisabled();
  await expect(inspector.locator("[aria-current]")).toHaveCount(1);

  // A chip with only `a` wired: `b` has a wire inside it and reads 0, and `spare` has none anywhere.
  const part = (id: string, kind: string, x: number, y: number, more = {}) => ({ id, kind, position: { x, y }, rotation: 0, props: { label: id }, ...more });
  const wire = (id: string, from: [string, string], to: [string, string]) => ({ id, from: { component: from[0], port: from[1] }, to: { component: to[0], port: to[1] } });
  const small = (wires: object[]) => ({
    format: "clockyard",
    version: 13,
    metadata: { name: "Small", createdAt: "2026-12-30T00:00:00Z", modifiedAt: "2026-12-30T00:00:00Z" },
    circuit: { components: [part("s", "switch", 0, 0), part("t", "switch", 0, 6), part("chip", "custom", 8, 0, { definition: "d" })], junctions: [], wires: [wire("w", ["s", "out"], ["chip", "a"]), wire("v", ["t", "out"], ["chip", "clk"]), ...wires] },
    definitions: [
      {
        id: "d",
        name: "Pair",
        circuit: {
          components: [part("a", "switch", 0, 0), part("b", "switch", 0, 4), part("spare", "switch", 0, 8), part("clk", "switch", 0, 12), part("g", "or", 8, 0), part("y", "led", 16, 0), { ...part("m", "ram", 8, 8), props: { label: "m", width: 1, addressWidth: 1 } }],
          junctions: [],
          wires: [wire("1", ["a", "out"], ["g", "a"]), wire("2", ["b", "out"], ["g", "b"]), wire("3", ["g", "out"], ["y", "in"]), ...["din", "we"].map((port) => wire(port, ["a", "out"], ["m", port])), wire("5", ["clk", "out"], ["m", "clk"])],
        },
      },
    ],
  });
  const open = async (wires: object[]) => {
    page.once("dialog", (dialog) => void dialog.accept());
    await page.locator('[data-testid="import-file"]').setInputFiles({ name: "small.clockyard.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(small(wires))) });
    await expect(page.getByLabel("Project name")).toHaveValue("Small");
  };
  await open([]);
  await expect(crumbs(page)).toHaveCount(0);
  await click(page, (await grid(page))(1, 1));
  await expect(readout(page, "Switch s")).toHaveText("Switch s: on");
  await clickPart(page, small([]).circuit, "chip", 2);
  for (const row of ["Switch a: on", "Switch b: off", "Switch spare: not connected", "LED y: on"]) await expect(readout(page, row.split(":")[0] ?? "")).toHaveText(row);
  // Its RAM's words, before and after the switch on the main sheet clocks a 1 into the first.
  const ram = async () => {
    await clickPart(page, small([]).definitions[0]?.circuit ?? { components: [] }, "m");
    return inspector.getByLabel("RAM contents");
  };
  await expect(await ram()).toHaveText(/^0x0 0x0/);
  await crumbs(page).getByRole("button", { name: "Main circuit" }).click();
  await click(page, (await grid(page))(1, 7));
  await clickPart(page, small([]).circuit, "chip", 2);
  await expect(await ram()).toHaveText(/^0x1 0x0/);

  // Two switches on one input: refused, so nothing runs, and the way in says so.
  await open([wire("x", ["t", "out"], ["chip", "a"])]);
  await expect(status(page)).toContainText("Invalid");
  await clickPart(page, small([]).circuit, "chip", 2);
  await expect(page.getByRole("button", { name: "Look inside" })).toHaveAttribute("aria-disabled", "true");
  await expect(status(page)).toContainText("Nothing is running to look into");
  // The next press shows the circuit's own error again.
  await click(page, (await grid(page))(4, 10));
  await expect(status(page)).toContainText("An input has more than one driver.");
  await expect(crumbs(page)).toHaveCount(0);
});

test("inside a chip its button and keyboard work, its wires are watched, and what is held is let go on the way in and out (ADR 0052)", async ({ page }) => {
  const part = (id: string, kind: string, x: number, y: number, props = {}, more = {}) => ({ id, kind, position: { x, y }, rotation: 0, props: { label: id, ...props }, ...more });
  const wire = (id: string, from: [string, string], to: [string, string]) => ({ id, from: { component: from[0], port: from[1] }, to: { component: to[0], port: to[1] } });
  // The chip's `b` and the sheet's `b` are both buttons called `b`; each lights its own LED on the main sheet.
  const inner = {
    components: [part("in", "switch", 0, 0), part("b", "button", 0, 6, { binding: "KeyB" }), part("k", "keyboard", 0, 12), part("same", "led", 12, 0), part("out", "led", 12, 6), part("code", "led", 12, 12, { width: 8 })],
    junctions: [],
    wires: [wire("w", ["in", "out"], ["same", "in"]), wire("wb", ["b", "out"], ["out", "in"]), wire("wk", ["k", "out"], ["code", "in"])],
  };
  const main = {
    components: [part("s", "switch", 0, 0), part("b", "button", 0, 12), part("chip", "custom", 8, 0, {}, { definition: "d" }), part("lit", "led", 20, 0), part("own", "led", 20, 12)],
    junctions: [],
    wires: [wire("w", ["s", "out"], ["chip", "in"]), wire("x", ["chip", "out"], ["lit", "in"]), wire("y", ["b", "out"], ["own", "in"])],
  };
  const document = { format: "clockyard", version: 13, metadata: { name: "Held", createdAt: "2026-12-30T00:00:00Z", modifiedAt: "2026-12-30T00:00:00Z" }, circuit: main, definitions: [{ id: "d", name: "Pad", circuit: inner }] };
  await page.goto("/simulator/");
  await page.locator('[data-testid="import-file"]').setInputFiles({ name: "held.clockyard.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(document)) });
  await expect(readout(page, "LED own")).toHaveText("LED own: off");
  const cdp = await page.context().newCDPSession(page);
  const press = (at: At) => cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ ...at, id: 0 }] });
  const back = () => crumbs(page).getByRole("button", { name: "Main circuit" }).click();
  const cap = async (sheet: { components: { id: string; position: At }[] }) => {
    const at = sheet.components.find((c) => c.id === "b")?.position ?? { x: 0, y: 0 };
    return (await grid(page))(at.x + 2, at.y + 2);
  };

  // A finger on the sheet's button while the mouse opens the chip: nothing is reloaded, so the way in must let it go.
  await press(await cap(main));
  await expect(readout(page, "LED own")).toHaveText("LED own: on");
  await clickPart(page, main, "chip", 2);
  await expect(crumbs(page)).toContainText("Pad chipLive");
  // The chip's own button, by its cap, its key and the inspector; the finger's hold is over.
  await expect(readout(page, "LED out")).toHaveText("LED out: off");
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  const at = await cap(inner);
  await page.mouse.move(at.x, at.y);
  await page.mouse.down();
  await expect(readout(page, "LED out")).toHaveText("LED out: on");
  await page.mouse.up();
  await expect(readout(page, "LED out")).toHaveText("LED out: off");
  await page.keyboard.down("b");
  await expect(readout(page, "LED out")).toHaveText("LED out: on");
  await page.keyboard.up("b");
  await expect(readout(page, "LED out")).toHaveText("LED out: off");
  const inspector = page.getByRole("complementary", { name: "Inspector" });
  await page.keyboard.press("Escape"); // gives the keys back
  await inspector.getByRole("button", { name: "Press", exact: true }).focus();
  await page.keyboard.down("Space");
  await expect(readout(page, "LED out")).toHaveText("LED out: on");
  await page.keyboard.up("Space");
  await expect(readout(page, "LED out")).toHaveText("LED out: off");
  // Its keyboard takes the keys on a click.
  await clickPart(page, inner, "k");
  await expect(status(page)).toContainText("The keyboard has the keys");
  await page.keyboard.down("q");
  await expect(readout(page, "LED code")).toHaveText("LED code: 113 (0x71)");
  await page.keyboard.up("q");
  await expect(readout(page, "LED code")).toHaveText("LED code: 0 (0x00)");

  // A key still down on the way out is let go too: its code is gone when the chip is opened again.
  await page.keyboard.down("q");
  await expect(readout(page, "LED code")).toHaveText("LED code: 113 (0x71)");
  await back();
  await page.keyboard.up("q");
  await clickPart(page, main, "chip", 2);
  await expect(readout(page, "LED code")).toHaveText("LED code: 0 (0x00)");

  // A wire driven from around the chip is named by its pin, one driven inside by its part, both after the chip.
  for (const y of [1, 7]) {
    await click(page, (await grid(page))(11, y));
    await inspector.getByRole("button", { name: "Watch", exact: true }).click();
  }
  const waves = page.getByRole("region", { name: "Waveforms" });
  await expect(waves.getByRole("listitem")).toHaveText([/^Pad chip › Switch in/, /^Pad chip › Push button b/]);

  // Held on the way out: the main sheet's LED goes off, and its own button of the same ID never went on.
  await press(at);
  await expect(readout(page, "LED out")).toHaveText("LED out: on");
  await back();
  await expect(readout(page, "LED lit")).toHaveText("LED lit: off");
  await expect(readout(page, "LED own")).toHaveText("LED own: off");
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await expect(waves.getByRole("listitem")).toHaveCount(2);
  await waves.getByRole("button", { name: "Stop watching Pad chip › Switch in" }).click();
  await expect(waves.getByRole("listitem")).toHaveCount(1);
});

test("with Deltas on inside a chip, the bar says when the next delta is outside it; a problem outside is named by its chips (ADR 0052)", async ({ page }) => {
  const part = (id: string, kind: string, x: number, y: number, more = {}) => ({ id, kind, position: { x, y }, rotation: 0, props: { label: id }, ...more });
  const wire = (id: string, from: [string, string], to: [string, string]) => ({ id, from: { component: from[0], port: from[1] }, to: { component: to[0], port: to[1] } });
  const sheet = (components: ReturnType<typeof part>[], wires: ReturnType<typeof wire>[]) => ({ components, junctions: [], wires });
  // Two chips of one definition in a ring, so the loop and the delta are in one of them at a time.
  const document = {
    format: "clockyard",
    version: 13,
    metadata: { name: "Ring", createdAt: "2026-12-30T00:00:00Z", modifiedAt: "2026-12-30T00:00:00Z" },
    circuit: sheet(
      [part("s", "switch", 0, 0), part("calm", "custom", 8, 0, { definition: "pass" }), part("loop", "custom", 8, 10, { definition: "ring" })],
      [wire("w", ["s", "out"], ["loop", "on"])],
    ),
    definitions: [
      { id: "pass", name: "Pass", circuit: sheet([part("i", "switch", 0, 0), part("n", "not", 8, 0), part("o", "led", 16, 0)], [wire("1", ["i", "out"], ["n", "in"]), wire("2", ["n", "out"], ["o", "in"])]) },
      { id: "ring", name: "Ring", circuit: sheet([part("on", "switch", 0, 0), part("g", "nand", 8, 0), part("q", "led", 16, 0)], [wire("1", ["on", "out"], ["g", "a"]), wire("2", ["g", "out"], ["g", "b"]), wire("3", ["g", "out"], ["q", "in"])]) },
    ],
  };
  await page.goto("/simulator/");
  await page.locator('[data-testid="import-file"]').setInputFiles({ name: "ring.clockyard.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(document)) });
  await expect(page.getByLabel("Project name")).toHaveValue("Ring");
  await page.getByRole("button", { name: "Deltas" }).click();
  await click(page, (await grid(page))(1, 1));
  // The first delta is the switch itself, the second the gate it reaches.
  await page.getByRole("button", { name: "Next delta" }).click();
  await expect(status(page)).toContainText("Delta 2 is next, on 1 part.");
  await clickPart(page, document.circuit, "calm", 2);
  await expect(status(page)).toContainText("Delta 2 is next, outside this chip.");
  await crumbs(page).getByRole("button", { name: "Main circuit" }).click();
  await clickPart(page, document.circuit, "loop", 2);
  await expect(status(page)).toContainText("Delta 2 is next, on 1 part.");
  // Let it settle whole: it cannot, and the bar names the gate here, and from the other chip where it is.
  await page.getByRole("button", { name: "Deltas" }).click();
  await expect(status(page)).toContainText("Unstable");
  await expect(status(page)).toContainText("(NAND g)");
  await crumbs(page).getByRole("button", { name: "Main circuit" }).click();
  await expect(status(page)).toContainText("(Ring loop)");
  await clickPart(page, document.circuit, "calm", 2);
  await expect(status(page)).toContainText("(Ring loop › NAND g)");
  await page.getByRole("button", { name: /^Details$|^All \d+ problems$/ }).click();
  await expect(page.getByRole("dialog", { name: "Problems in the circuit" }).getByText("Ring loop › NAND g")).toHaveCount(1);
});

test("with Deltas on, a select moving a bus between sources shows it at X or Z for a delta, and no conflict is reported (ADR 0048)", async ({ page }) => {
  await importParts(
    page,
    "A select",
    [
      { id: "a", kind: "switch", x: 0, y: 0, label: "A" },
      { id: "b", kind: "switch", x: 0, y: 10, label: "B" },
      { id: "s", kind: "switch", x: 0, y: 20, label: "S" },
      { id: "n", kind: "not", x: 6, y: 20 },
      { id: "ta", kind: "tri", x: 8, y: 0 },
      { id: "tb", kind: "tri", x: 8, y: 10 },
      { id: "l", kind: "led", x: 20, y: 4, label: "Bus" },
    ],
    [
      ["w1", ["a", "out"], ["ta", "in"]],
      ["w2", ["b", "out"], ["tb", "in"]],
      ["w3", ["s", "out"], ["ta", "en"]],
      ["w4", ["s", "out"], ["n", "in"]],
      ["w5", ["n", "out"], ["tb", "en"]],
      ["w6", ["ta", "out"], ["l", "in"]],
      ["w7", ["tb", "out"], ["l", "in"]],
    ],
  );
  const at = await grid(page);
  await click(page, at(1, 1)); // A on, B off: the bus reads B
  await expect(readout(page, "LED Bus")).toHaveText("LED Bus: off");
  await page.getByRole("button", { name: "Deltas", exact: true }).click();
  await expect(status(page)).toContainText("Delta stepping");
  /** Steps the held settle to its end; the bus as the readout showed it after each delta. */
  const stepped = async () => {
    const seen: string[] = [];
    for (let delta = 1; ; delta++) {
      await expect(status(page)).toContainText(`Delta ${delta} is next`);
      await page.getByRole("button", { name: "Next delta" }).click();
      await expect(status(page)).toContainText(new RegExp(`Delta ${delta + 1} is next|Settled`));
      seen.push((await readout(page, "LED Bus").textContent()) ?? "");
      await expect(status(page)).not.toContainText(/conflict|warning|Unstable/);
      if ((await status(page).textContent())?.includes("Settled")) return seen;
    }
  };
  await click(page, at(1, 21)); // S on: TA drives a delta before TB lets go
  let seen = await stepped();
  expect(seen).toContain("LED Bus: X");
  expect(seen.at(-1)).toBe("LED Bus: on");
  await click(page, at(1, 21)); // S off: TA lets go a delta before TB drives
  seen = await stepped();
  expect(seen).toContain("LED Bus: Z");
  expect(seen.at(-1)).toBe("LED Bus: off");
});

test("invalid and unstable circuits are reported and recover", async ({ page }) => {
  await page.goto("/simulator/");
  const at = await grid(page);
  for (const [x, y] of [[1, 1], [1, 6]] as const) {
    await page.keyboard.press("s");
    await click(page, at(x, y));
  }

  // Two outputs wired together: invalid until the (selected) new wire is deleted.
  await drag(page, at(2, 1), at(2, 6));
  await expect(status(page)).toContainText("Invalid");
  await expect(status(page)).toContainText("Outputs are wired together.");
  await page.keyboard.press("Delete");
  await expect(status(page)).toContainText("Settled");

  // o = NOR(s, o) oscillates while switch 1 is off and settles once it is on.
  await page.getByRole("button", { name: "NOR", exact: true }).click();
  await click(page, at(8, 4)); // NOR at (6,2): a (6,3), b (6,5), out (10,4)
  await drag(page, at(2, 1), at(6, 3));
  await drag(page, at(10, 4), at(6, 5));
  await expect(status(page)).toContainText("Unstable");
  // The loop is left unknown (ADR 0035). A switch that has nothing to do with it settles the rest, and the loop is
  // still reported, now as what remains of it.
  await click(page, at(1, 6));
  await expect(status(page)).toContainText("Unstable");
  await expect(status(page)).toContainText("A loop did not settle: its outputs are unknown.");
  await click(page, at(1, 6));
  await expect(status(page)).toContainText("Unstable");
  await click(page, at(1, 1));
  await expect(status(page)).toContainText("Settled");

  // An unrelated edit reloads the engine from all-zero; the restored switch settles the loop again.
  await page.keyboard.press("l");
  await click(page, at(15, 10));
  await expectStates(page, { "Switch 1": 1, "LED 1": 0 });
  await expect(status(page)).toContainText("Settled");
});

test("undo and redo edits; a drag undoes in one step", async ({ page }) => {
  await page.goto("/simulator/");
  const at = await grid(page);
  await page.keyboard.press("s");
  await click(page, at(1, 1)); // switch at (0,0), out (2,1)
  await page.keyboard.press("l");
  await click(page, at(6, 1)); // LED at (5,0), in (5,1)
  await drag(page, at(2, 1), at(5, 1));
  await click(page, at(1, 1));
  await expectStates(page, { "Switch 1": 1, "LED 1": 1 });

  // Switch positions are not edits, so undo takes back the wire.
  await page.keyboard.press("Control+z");
  await expectStates(page, { "Switch 1": 1, "LED 1": 0 });
  await page.keyboard.press("Control+Shift+z");
  await expectStates(page, { "LED 1": 1 });

  // Drag the LED through several cells; one undo puts it back where it started.
  await drag(page, at(6.5, 1), at(6.5, 7));
  await page.keyboard.press("Control+z");
  await click(page, at(6.5, 1)); // selects the LED only if it is back at (5,0)
  await page.keyboard.press("Delete");
  await expect(readout(page, "LED 1")).toHaveCount(0);
});

test("identical LEDs each show their own signal as switches change (ADR 0030)", async ({ page }) => {
  await page.goto("/simulator/");
  await expect(status(page)).toContainText("No circuit");
  const at = await grid(page);
  for (const [key, x, y] of [["s", 1, 1], ["s", 1, 6], ["l", 8, 1], ["l", 8, 6]] as const) {
    await page.keyboard.press(key);
    await expect(status(page)).toContainText("Placing");
    await click(page, at(x, y));
  }
  await drag(page, at(2, 1), at(7, 1));
  await drag(page, at(2, 6), at(7, 6));
  await expect(status(page)).toContainText("Settled");
  const led = async (y: number) => {
    const { x, y: top } = at(8, y);
    return (await page.screenshot({ clip: { x: x - 14, y: top - 14, width: 28, height: 28 } })).toString("base64");
  };
  const same = async () => (await led(1)) === (await led(6));

  await click(page, at(1, 1));
  await expectStates(page, { "LED 1": 1, "LED 2": 0 });
  await expect.poll(same).toBe(false);
  await click(page, at(1, 6));
  await expectStates(page, { "LED 1": 1, "LED 2": 1 });
  await expect.poll(same).toBe(true);
  await click(page, at(1, 1));
  await expectStates(page, { "LED 1": 0, "LED 2": 1 });
  await expect.poll(same).toBe(false);
});

test("an opened file that does not fit the view is framed at most at 100%; one that fits opens at the start view (ADR 0033)", async ({ page }) => {
  await page.goto("/simulator/");
  const host = page.getByRole("main", { name: "Circuit canvas" });
  const view = async () => ((await host.getAttribute("data-view")) ?? "").split(" ").map(Number);
  await page.locator('[data-testid="import-file"]').setInputFiles(example("reference-cpu"));
  await expect(status(page)).toContainText("Settled");
  const [x0, y0, zoom] = await view();
  expect(zoom).toBeGreaterThanOrEqual(0.25);
  expect(zoom).toBeLessThan(1);
  // Framed: its ROM at (102, 27), say, is inside the canvas, as the start view's 1280 by 800 window could not show it all.
  const box = await host.boundingBox();
  const rom = { x: (x0 ?? 0) + 102 * 16 * (zoom ?? 1), y: (y0 ?? 0) + 27 * 16 * (zoom ?? 1) };
  expect(rom.x).toBeGreaterThan(0);
  expect(rom.y).toBeGreaterThan(0);
  expect(rom.x).toBeLessThan(box?.width ?? 0);
  expect(rom.y).toBeLessThan(box?.height ?? 0);
  // Small enough for the start view: back to it, whatever the view was.
  await page.locator('[data-testid="import-file"]').setInputFiles(example("and-gate"));
  // Its name, not "Settled", which the CPU's state may still show while the file is read.
  await expect(page.getByLabel("Project name")).toHaveValue("AND gate");
  expect(await view()).toEqual([48, 48, 1]);
});

test("a middle-button pan moves the view only: a part is clicked where it now shows (ADR 0030)", async ({ page }) => {
  await page.goto("/simulator/");
  await expect(status(page)).toContainText("No circuit");
  const at = await grid(page);
  await page.keyboard.press("s");
  await expect(status(page)).toContainText("Placing Switch");
  await click(page, at(1, 1));
  await expect(status(page)).toContainText("Settled");
  // The grid is the host's background, moved with the view: it shows that a pan frame placed the view.
  const host = page.locator("main canvas").locator("..");
  const before = await host.evaluate((element) => element.style.backgroundPosition);
  // Five cells right, three down.
  const from = at(10, 10);
  await page.mouse.move(from.x, from.y);
  await page.mouse.down({ button: "middle" });
  await page.mouse.move(from.x + 5 * CELL, from.y + 3 * CELL, { steps: 5 });
  await page.mouse.up({ button: "middle" });
  await expect.poll(() => host.evaluate((element) => element.style.backgroundPosition)).not.toBe(before);
  // Where it moved to, a click toggles the switch, and selects it; where it was is empty sheet, and a click there
  // clears the selection (at once, unlike a toggle, which waits for the engine).
  const none = page.getByText("Select a component to edit its properties.");
  await click(page, at(6, 4));
  await expectStates(page, { "Switch 1": 1 });
  await expect(none).toHaveCount(0);
  await click(page, at(1, 1));
  await expect(none).toBeVisible();
  await click(page, at(6, 4));
  await expectStates(page, { "Switch 1": 0 });
});

test("an empty sheet says how to start; placing is explained; Fit frames the sheet; the Undo button undoes", async ({ page }) => {
  await page.goto("/simulator/");
  const at = await grid(page);
  const hint = page.getByText("Empty sheet.");
  const undo = page.getByRole("button", { name: "Undo" });
  const zoom = page.getByRole("group", { name: "Zoom" });
  await expect(hint).toBeVisible();
  await expect(undo).toBeDisabled();

  await page.keyboard.press("s");
  await expect(status(page)).toContainText("Placing Switch");
  await expect(hint).toHaveCount(0);
  await click(page, at(1, 1));
  await expect(status(page)).not.toContainText("Placing");

  // One small part fits at the 2x cap, by key and by button.
  await expect(zoom).toContainText("100%");
  await page.keyboard.press("f");
  await expect(zoom).toContainText("200%");
  await zoom.getByRole("button", { name: "Zoom out" }).click();
  await expect(zoom).toContainText("160%");
  // The zoom buttons do not take the keyboard: F still fits after one.
  await page.keyboard.press("f");
  await expect(zoom).toContainText("200%");
  await zoom.getByRole("button", { name: "Zoom out" }).click();
  await zoom.getByRole("button", { name: "Fit" }).click();
  await expect(zoom).toContainText("200%");

  await undo.click();
  await expect(readout(page, "Switch 1")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Redo" })).toBeEnabled();
  await expect(hint).toBeVisible();

  // Fit on an empty sheet goes back to the start view: parts wired by the default grid work again.
  await click(page, at(20, 20)); // focus back on the canvas
  await page.keyboard.press("f");
  await expect(zoom).toContainText("100%");
  await page.keyboard.press("s");
  await click(page, at(1, 1)); // switch at (0,0), out (2,1)
  await page.keyboard.press("l");
  await click(page, at(6, 1)); // LED at (5,0), in (5,1)
  await drag(page, at(2, 1), at(5, 1));
  await click(page, at(1, 1));
  await expectStates(page, { "Switch 1": 1, "LED 1": 1 });

  // A field being typed in commits when a zoom button is clicked, and the keyboard goes to the canvas: F fits.
  const label = page.getByRole("complementary", { name: "Inspector" }).getByRole("textbox", { name: "Label" });
  await label.fill("A");
  await zoom.getByRole("button", { name: "Zoom out" }).click();
  await expect(zoom).toContainText("80%");
  await page.keyboard.press("f");
  await expect(zoom).toContainText("200%");
  await expect(label).toHaveValue("A");
  await expect(readout(page, "Switch A")).toHaveCount(1);
});

test("box-select, duplicate, drag the copy as a group, select all and delete", async ({ page }) => {
  await page.goto("/simulator/");
  const at = await grid(page);
  await page.keyboard.press("s");
  await click(page, at(1, 1)); // switch at (0,0), out (2,1)
  await page.keyboard.press("l");
  await click(page, at(6, 1)); // LED at (5,0), in (5,1)
  await drag(page, at(2, 1), at(5, 1));

  // Box around both parts, then duplicate: the copy lands 2 cells down-right with its own wire.
  await drag(page, at(-1, -1), at(8, 3));
  await page.keyboard.press("Control+d");
  await expectStates(page, { "Switch 2": 0, "LED 2": 0 });

  // The copy is selected: dragging its LED moves the copied switch too.
  await drag(page, at(8.5, 3), at(8.5, 9)); // LED copy from (7,2) to (7,8)
  await click(page, at(3, 9)); // the switch copy, now at (2,8)
  await expectStates(page, { "Switch 1": 0, "LED 1": 0, "Switch 2": 1, "LED 2": 1 });

  await page.keyboard.press("Control+a");
  await page.keyboard.press("Delete");
  await expect(readout(page, "Switch 1")).toHaveCount(0);
  await expect(status(page)).toContainText("No circuit");
});

test("copying selected page text does not stop the canvas copying afterwards", async ({ page }) => {
  await page.goto("/simulator/");
  const at = await grid(page);
  await page.keyboard.press("s");
  await click(page, at(1, 1));

  // Select some page text (the parts hint), as when reading a message, then go back to the canvas.
  await page.getByText("Pick a part or press its key").click({ clickCount: 3 });
  await drag(page, at(-1, -1), at(3, 3));
  await page.keyboard.press("Control+c");
  await page.keyboard.press("Control+v");
  await expectStates(page, { "Switch 2": 0 });
});

test("label parts in the inspector; labels name pins in the readout and status bar, undo, and survive a save", async ({ page }) => {
  await page.goto("/simulator/");
  const at = await grid(page);
  const inspector = page.getByRole("complementary", { name: "Inspector" });
  const label = inspector.getByRole("textbox", { name: "Label" });
  await expect(inspector).toContainText("Select a component to edit its properties.");

  await page.keyboard.press("s");
  await click(page, at(1, 1)); // switch at (0,0), out (2,1)
  await page.keyboard.press("l");
  await click(page, at(6, 1)); // LED at (5,0), in (5,1)
  await drag(page, at(2, 1), at(5, 1));
  await expect(inspector).toContainText("Routed automatically.");

  // Enter commits.
  await click(page, at(1, 1)); // selects the switch and turns it on
  await expect(label).toHaveAccessibleDescription("Names this input pin of the circuit.");
  await label.fill("A");
  await label.press("Enter");
  await expectStates(page, { "Switch A": 1, "LED 1": 1 });
  // The field shows what was stored, even when trimming leaves the label as it was.
  await label.fill("A  ");
  await label.press("Enter");
  await expect(label).toHaveValue("A");

  // Pressing the canvas commits to the part being edited, not the next selection.
  await click(page, at(6.5, 1));
  await label.fill("sum");
  await click(page, at(1, 1)); // and turns the switch off
  await expectStates(page, { "Switch A": 0, "LED sum": 0 });
  await expect(label).toHaveValue("A");

  // Escape cancels.
  await label.fill("B");
  await label.press("Escape");
  await expect(label).toHaveValue("A");
  // A second Escape hands the keyboard back to the canvas, where undo is the editor's.
  await label.press("Escape");
  await expect(readout(page, "Switch A")).toHaveCount(1);

  // Each label is one undo step.
  await page.keyboard.press("Control+z");
  await expect(readout(page, "LED 1")).toHaveCount(1);
  await page.keyboard.press("Control+Shift+z");
  await expect(readout(page, "LED sum")).toHaveCount(1);

  // A diagnostic names the labelled part it is about.
  await page.keyboard.press("a");
  await click(page, at(12, 8)); // AND at (10,6), inputs unconnected
  await label.fill("half");
  await label.press("Enter");
  await expect(status(page)).toContainText("An input is unconnected and reads 0. (AND half)");

  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Export" }).click();
  const file = await (await download).path();
  await page.reload();
  await openTab(page, "Projects");
  await page.getByRole("button", { name: "New circuit" }).click();
  await expect(status(page)).toContainText("No circuit");
  await page.locator('[data-testid="import-file"]').setInputFiles(file);
  await expectStates(page, { "Switch A": 0, "LED sum": 0 });
  await expect(status(page)).toContainText("(AND half)");
});

test("the half-adder example fans its inputs out through junctions", async ({ page }) => {
  await page.goto("/simulator/");
  await page.locator('[data-testid="import-file"]').setInputFiles(example("half-adder"));
  await expect(status(page)).toContainText("Settled");
  const at = await grid(page);

  // Switch A at (0,0), B at (0,10); each feeds the XOR and the AND through one junction.
  const switches = { a: 0, b: 0 };
  for (const [a, b] of [[0, 0], [0, 1], [1, 0], [1, 1]] as const) {
    if (switches.a !== a) await click(page, at(1, 1));
    if (switches.b !== b) await click(page, at(1, 11));
    Object.assign(switches, { a, b });
    await expectStates(page, { "Switch A": a, "Switch B": b, "LED Sum": a ^ b, "LED Carry": a & b });
  }
});

test("drop a wire on a wire to branch it at a junction; move and delete the junction", async ({ page }) => {
  await page.goto("/simulator/");
  const at = await grid(page);
  await page.keyboard.press("s");
  await click(page, at(1, 1)); // switch at (0,0), out (2,1)
  await page.keyboard.press("l");
  await click(page, at(11, 1)); // LED 1 at (10,0), in (10,1)
  await page.keyboard.press("l");
  await click(page, at(11, 7)); // LED 2 at (10,6), in (10,7)
  await drag(page, at(2, 1), at(10, 1));

  // From LED 2's input onto the middle of the first wire: a junction at (6,1) joins them.
  await drag(page, at(10, 7), at(6, 1.2));
  await click(page, at(1, 1));
  await expectStates(page, { "Switch 1": 1, "LED 1": 1, "LED 2": 1 });
  await expect(status(page)).toContainText("Settled");

  // The branch is one undo step.
  await page.keyboard.press("Control+z");
  await expectStates(page, { "LED 1": 1, "LED 2": 0 });
  await page.keyboard.press("Control+Shift+z");
  await expectStates(page, { "LED 2": 1 });

  // Select the junction and drag it down: connections hold. Then delete it: its three wires go.
  await click(page, at(6, 1));
  await drag(page, at(6, 1), at(6, 4));
  await expectStates(page, { "LED 1": 1, "LED 2": 1 });
  await click(page, at(6, 4));
  await page.keyboard.press("Delete");
  await expectStates(page, { "Switch 1": 1, "LED 1": 0, "LED 2": 0 });
  await page.keyboard.press("Control+z");
  await expectStates(page, { "LED 1": 1, "LED 2": 1 });

  // Dragging from an unselected junction draws a wire from it.
  await page.keyboard.press("l");
  await click(page, at(11, 11)); // LED 3 at (10,10), in (10,11); now the selection
  await drag(page, at(6, 4), at(10, 11));
  await expectStates(page, { "LED 1": 1, "LED 2": 1, "LED 3": 1 });
});

test("drag a wire segment to reshape it; reset its route from the inspector; both undo", async ({ page }) => {
  await page.goto("/simulator/");
  const at = await grid(page);
  const inspector = page.getByRole("complementary", { name: "Inspector" });
  await page.keyboard.press("s");
  await click(page, at(1, 1)); // switch at (0,0), out (2,1)
  await page.keyboard.press("l");
  await click(page, at(13, 1)); // LED at (12,0), in (12,1)
  await drag(page, at(2, 1), at(12, 1)); // a straight wire along row 1
  await expect(inspector).toContainText("Routed automatically.");

  // Pull its middle down four rows: it now runs along row 5, and is still the same connection.
  await drag(page, at(7, 1), at(7, 5));
  await expect(inspector).toContainText("Route shaped by hand.");
  await click(page, at(1, 1));
  await expectStates(page, { "Switch 1": 1, "LED 1": 1 });
  await click(page, at(7, 5)); // the moved segment is where the wire is now
  await expect(inspector).toContainText("Route shaped by hand.");

  await inspector.getByRole("button", { name: "Reset route" }).click();
  await expect(inspector).toContainText("Routed automatically.");
  await page.keyboard.press("Control+z");
  await expect(inspector).toContainText("Route shaped by hand.");
  await page.keyboard.press("Control+z");
  await click(page, at(7, 1)); // the drag undone: the wire is back on row 1
  await expect(inspector).toContainText("Routed automatically.");
});

test("R and Shift R rotate the selection; the circuit still works and both undo", async ({ page }) => {
  await page.goto("/simulator/");
  const at = await grid(page);
  await page.keyboard.press("s");
  await click(page, at(1, 1)); // switch at (0,0), out (2,1)
  await page.keyboard.press("n");
  await click(page, at(7.5, 6)); // NOT at (6,5): in (6,6), out (9,6)
  await page.keyboard.press("l");
  await click(page, at(15, 6)); // LED at (14,5), in (14,6)
  await drag(page, at(2, 1), at(6, 6));
  await drag(page, at(9, 6), at(14, 6));
  await expectStates(page, { "Switch 1": 0, "LED 1": 1 });

  await click(page, at(7, 6)); // select the NOT
  await page.keyboard.press("r"); // now 2 wide, 3 tall: input on top, output below
  await expectStates(page, { "LED 1": 1 });
  await click(page, at(1, 1));
  await expectStates(page, { "Switch 1": 1, "LED 1": 0 });
  await click(page, at(7, 6)); // still the NOT's body
  await page.keyboard.press("Shift+R");
  await page.keyboard.press("Control+z");
  await page.keyboard.press("Control+z");
  // Back to the start: the NOT's body is at (6..9, 5..7) again.
  await click(page, at(8.5, 6));
  await page.keyboard.press("Delete");
  await expectStates(page, { "LED 1": 0 });
  await expect(status(page)).toContainText("unconnected");
});

test("Escape during a drag puts the part back where the drag started", async ({ page }) => {
  await page.goto("/simulator/");
  const at = await grid(page);
  await page.keyboard.press("l");
  await click(page, at(3, 3)); // LED at (2,2)
  const [from, to] = [at(3, 3), at(10, 10)];
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 5 });
  await page.keyboard.press("Escape");
  await page.mouse.up();
  // Nothing to redo, and the LED is still at (2,2): a click there selects it, so Delete removes it.
  await page.keyboard.press("Control+Shift+z");
  await click(page, at(3, 3));
  await page.keyboard.press("Delete");
  await expect(readout(page, "LED 1")).toHaveCount(0);
});

test("a part cannot be placed with a port on a junction; it stays armed for a better spot", async ({ page }) => {
  await page.goto("/simulator/");
  const at = await grid(page);
  const inspector = page.getByRole("complementary", { name: "Inspector" });
  await page.keyboard.press("s");
  await click(page, at(1, 1)); // switch at (0,0), out (2,1)
  await page.keyboard.press("l");
  await click(page, at(11, 1)); // LED at (10,0), in (10,1)
  await page.keyboard.press("l");
  await click(page, at(11, 7)); // LED at (10,6), in (10,7)
  await drag(page, at(2, 1), at(10, 1));
  await drag(page, at(10, 7), at(6, 1.2)); // junction at (6,1)
  // Select all, then wait for the inspector to say so: it renders after the key, so a plain read can race it.
  const selected = async (items: number) => {
    await page.keyboard.press("Control+a");
    await expect(inspector).toContainText(`${items} items selected`);
  };
  await selected(7); // 3 parts, 1 junction, 3 wires

  // A NOT centred here would sit at (6,0) with its input on the junction: refused.
  await page.keyboard.press("n");
  await click(page, at(7.6, 1));
  await selected(7);
  // Still armed: a click on free ground places it.
  await click(page, at(7.6, 12));
  await selected(8);
});

test("R turns a part armed from the parts panel, before it is placed", async ({ page }) => {
  await page.goto("/simulator/");
  const at = await grid(page);
  await page.getByRole("button", { name: /^NOT/ }).click(); // focus stays on the tile
  await page.keyboard.press("r");
  await click(page, at(6, 6));
  // Read back from the saved file: the NOT was placed turned.
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Export" }).click();
  const saved = JSON.parse(readFileSync((await (await download).path()) as string, "utf8")) as CircuitDocument;
  expect(saved.circuit.components[0]?.rotation).toBe(90);
});

test("the 4-bit adder example adds through four instances of one full adder", async ({ page }) => {
  await page.goto("/simulator/");
  await page.locator('[data-testid="import-file"]').setInputFiles(example("4-bit-adder"));
  await expect(status(page)).toContainText("Settled");
  const at = await grid(page);
  // Switch Ai at (0, 10i), Bi at (4, 10i + 3), Cin at (0, 6).
  const flip = async (name: string) => {
    const [kind, bit] = [name[0], Number(name[1])];
    if (name === "Cin") return click(page, at(1, 7));
    return kind === "A" ? click(page, at(1, 10 * bit + 1)) : click(page, at(5, 10 * bit + 4));
  };
  for (const name of ["A0", "A2", "B0", "B1"]) await flip(name); // 5 + 3
  await expectStates(page, { "LED S0": 0, "LED S1": 0, "LED S2": 0, "LED S3": 1, "LED Cout": 0 });
  await flip("Cin"); // 5 + 3 + 1
  await expectStates(page, { "LED S0": 1, "LED S3": 1, "LED Cout": 0 });
  for (const name of ["A1", "A3", "B2", "B3"]) await flip(name); // 15 + 15 + 1 = 31
  await expectStates(page, { "LED S0": 1, "LED S1": 1, "LED S2": 1, "LED S3": 1, "LED Cout": 1 });
});

test("make a component from a selection, place another from Chips, open it on its own sheet and come back", async ({ page }) => {
  await page.goto("/simulator/");
  const at = await grid(page);
  const inspector = page.getByRole("complementary", { name: "Inspector" });
  const label = inspector.getByRole("textbox", { name: "Label" });
  await page.keyboard.press("s");
  await click(page, at(1, 1)); // switch at (0,0)
  await label.fill("In");
  await label.press("Enter");
  await page.keyboard.press("n");
  await click(page, at(7.5, 1)); // NOT at (6,0)
  await page.keyboard.press("l");
  await click(page, at(13, 1)); // LED at (12,0)
  await label.fill("Out");
  await label.press("Enter");
  await drag(page, at(2, 1), at(6, 1));
  await drag(page, at(9, 1), at(12, 1));

  await drag(page, at(-1, -1), at(15, 4)); // select it all
  await inspector.getByRole("textbox", { name: "Name of the new component" }).fill("Inverter");
  await inspector.getByRole("button", { name: "Make component" }).click();
  await expect(inspector).toContainText("Inverter");
  await expect(readout(page, "Switch In")).toHaveCount(0); // the switch now lives inside the component

  // Place a second instance from the Chips section.
  await page.getByRole("complementary", { name: "Parts" }).getByRole("button", { name: "Inverter", exact: true }).click();
  await click(page, at(3, 10));
  await expect(inspector.getByRole("button", { name: "Edit component" })).toBeVisible();

  // Open its definition: it simulates on its own, with its own switch.
  await inspector.getByRole("button", { name: "Edit component" }).click();
  await expect(page.getByRole("navigation", { name: "Sheet" })).toContainText("Inverter");
  await expectStates(page, { "Switch In": 0, "LED Out": 1 });
  await page.getByRole("button", { name: "Main circuit" }).click();
  await expect(page.getByRole("navigation", { name: "Sheet" })).toHaveCount(0);
  await expect(readout(page, "Switch In")).toHaveCount(0);
});

test("make a component of the middle of a circuit: wires across the selection's edge become pins, still wired", async ({ page }) => {
  await page.goto("/simulator/");
  const at = await grid(page);
  const inspector = page.getByRole("complementary", { name: "Inspector" });
  const label = inspector.getByRole("textbox", { name: "Label" });
  await page.keyboard.press("s");
  await click(page, at(1, 1)); // switch at (0,0)
  await label.fill("A");
  await label.press("Enter");
  for (const x of [7.5, 13.5]) {
    await page.keyboard.press("n");
    await click(page, at(x, 1)); // NOTs at (6,0) and (12,0)
  }
  await page.keyboard.press("l");
  await click(page, at(19, 1)); // LED at (18,0)
  await label.fill("Y");
  await label.press("Enter");
  await drag(page, at(2, 1), at(6, 1));
  await drag(page, at(9, 1), at(12, 1));
  await drag(page, at(15, 1), at(18, 1));
  await expectStates(page, { "Switch A": 0, "LED Y": 0 });

  // Only the two NOTs: the wires in and out cross the selection's edge (ADR 0016).
  await drag(page, at(5, -1), at(16, 3));
  await inspector.getByRole("textbox", { name: "Name of the new component" }).fill("Buffer");
  await inspector.getByRole("button", { name: "Make component" }).click();
  await expect(inspector).toContainText("Buffer");
  await expect(status(page)).toContainText("Settled");
  await click(page, at(1, 1));
  await expectStates(page, { "Switch A": 1, "LED Y": 1 });
});

test("rename a component from an instance's inspector; delete it from Chips only once nothing uses it", async ({ page }) => {
  await page.goto("/simulator/");
  await page.locator('[data-testid="import-file"]').setInputFiles(example("4-bit-adder"));
  await expect(status(page)).toContainText("Settled");
  const at = await grid(page);
  const parts = page.getByRole("complementary", { name: "Parts" });
  const inspector = page.getByRole("complementary", { name: "Inspector" });

  // In use on the main circuit: refused, with the reason.
  await parts.getByRole("button", { name: "Delete Full adder" }).click();
  await expect(parts.getByRole("alert")).toHaveText("Full adder is still used in the main circuit. Delete those instances first.");

  // Rename through an instance (the first full adder, at (12, 0)): every instance and the chip follow.
  await click(page, at(14, 3));
  const name = inspector.getByRole("textbox", { name: "Component name" });
  await name.fill("  Adder bit ");
  await name.press("Enter");
  await expect(name).toHaveValue("Adder bit");
  await expect(parts.getByRole("button", { name: "Adder bit", exact: true })).toBeVisible();
  await expect(inspector).toContainText("Adder bit");
  // The refusal follows the component: renamed with it, gone once nothing uses it (below).
  await expect(parts.getByRole("alert")).toHaveText("Adder bit is still used in the main circuit. Delete those instances first.");

  // Once nothing uses it, deleting asks first; cancelling keeps it.
  await page.keyboard.press("Control+a");
  await page.keyboard.press("Delete");
  page.once("dialog", (dialog) => void dialog.dismiss());
  await parts.getByRole("button", { name: "Delete Adder bit" }).click();
  await expect(parts.getByRole("alert")).toHaveCount(0);
  await expect(parts.getByRole("button", { name: "Adder bit", exact: true })).toBeVisible();
  let asked = "";
  page.once("dialog", (dialog) => {
    asked = dialog.message();
    void dialog.accept();
  });
  await parts.getByRole("button", { name: "Delete Adder bit" }).click();
  await expect(parts.getByRole("button", { name: "Adder bit", exact: true })).toHaveCount(0);
  expect(asked).toBe("Delete the component Adder bit? This cannot be undone.");
  await expect(parts).toContainText("Make component in the inspector");
  // The only undo step held its instances, so it went with it: undo cannot bring back a missing component.
  await page.keyboard.press("Control+z");
  await expect(readout(page, "Switch A0")).toHaveCount(0);
  await expect(status(page)).toContainText("No circuit");
});

test("the 8-bit adder example adds two 8-bit values typed in the inspector", async ({ page }) => {
  await page.goto("/simulator/");
  await page.locator('[data-testid="import-file"]').setInputFiles(example("8-bit-adder"));
  await expect(status(page)).toContainText("Settled");
  const at = await grid(page);
  const value = page.getByLabel("Value");
  // A at (0,0) and B at (0,12) are 5x2 wide switches: a click selects one and focuses its Value field (ADR 0014).
  await click(page, at(2.5, 1));
  await expect(value).toBeFocused();
  await value.fill("200");
  await value.press("Enter");
  await click(page, at(2.5, 13));
  await expect(value).toBeFocused();
  await value.fill("0x64");
  await value.press("Enter");
  await expect(readout(page, "Switch A")).toHaveText("Switch A: 200 (0xC8)");
  await expect(readout(page, "LED Sum")).toHaveText("LED Sum: 44 (0x2C)");
  await expect(readout(page, "LED Cout")).toHaveText("LED Cout: on");
  // Up steps B to 101; Cin adds one more: 302 wraps to 46 and still carries out.
  await value.press("ArrowUp");
  await expect(readout(page, "Switch B")).toHaveText("Switch B: 101 (0x65)");
  await click(page, at(1, 25));
  await expect(readout(page, "LED Sum")).toHaveText("LED Sum: 46 (0x2E)");
  await expect(readout(page, "LED Cout")).toHaveText("LED Cout: on");
  await expect(status(page)).toContainText("Settled");
});

test("an 8-bit switch wired to a 1-bit LED is a width mismatch until the LED is 8 bits too", async ({ page }) => {
  await page.goto("/simulator/");
  const at = await grid(page);
  const width = page.getByLabel("Width");
  await page.keyboard.press("s");
  await click(page, at(1, 1)); // switch at (0,0); at 8 bits it is 5x2 with out at (5,1)
  await width.fill("8");
  await width.press("Enter");
  await page.keyboard.press("l");
  await click(page, at(11, 1)); // LED at (10,0), in at (10,1)
  await drag(page, at(5, 1), at(10, 1));
  await expect(status(page)).toContainText("Invalid");
  await expect(status(page)).toContainText("Ports of different widths are wired together.");
  await expect(readout(page, "LED 1")).toHaveText("LED 1: unknown");

  await click(page, at(11, 1));
  await width.fill("8");
  await width.press("Enter");
  await expect(status(page)).toContainText("Settled");
  const value = page.getByLabel("Value");
  await click(page, at(2.5, 1));
  await expect(value).toBeFocused();
  await value.fill("0b1010_0101");
  await value.press("Enter");
  await expect(readout(page, "LED 1")).toHaveText("LED 1: 165 (0xA5)");
});

test("two labels named go join a far switch and LED; renaming one leaves both unmatched", async ({ page }) => {
  await page.goto("/simulator/");
  const at = await grid(page);
  const name = page.getByLabel("Name", { exact: true });
  const label = page.getByRole("button", { name: "Label", exact: true });
  await page.keyboard.press("s");
  await click(page, at(1, 1)); // switch at (0,0), out (2,1)
  await page.keyboard.press("l");
  await click(page, at(21, 12)); // LED at (20,11), in (20,12)

  // Each label is placed from the parts panel and named in the inspector, which takes the keyboard.
  for (const spot of [at(5, 1), at(16, 12)]) {
    await label.click();
    await click(page, spot);
    await expect(name).toBeFocused();
    await name.fill("go");
    await name.press("Enter");
  }
  await drag(page, at(2, 1), at(5, 1));
  await drag(page, at(20, 12), at(16, 12));
  await click(page, at(1, 1));
  await expectStates(page, { "Switch 1": 1, "LED 1": 1 });
  await expect(status(page)).toContainText("Settled");

  // A typo cuts the net, and both halves say so.
  // Its tag, left of the dot, since the wire leaves right. The canvas hit-tests tags against the boxes of the last frame
  // drawn, and the readout above can show the state a frame before that redraw, so the click is retried until it selects
  // the label.
  await expect(async () => {
    await click(page, at(15, 12));
    await expect(name).toHaveValue("go", { timeout: 500 });
  }).toPass();
  await name.fill("stop");
  await name.press("Enter");
  await expectStates(page, { "Switch 1": 1, "LED 1": 0 });
  const message = status(page).locator(".status-message");
  await expect(message).toHaveAttribute("title", /label `go` joins nothing/);
  await expect(message).toHaveAttribute("title", /label `stop` joins nothing/);
});

test("the readout lists the clock, flip-flops and each component holding state by its outputs (ADR 0033)", async ({ page }) => {
  await page.goto("/simulator/");
  await page.locator('[data-testid="import-file"]').setInputFiles(example("8-bit-counter"));
  await expect(status(page)).toContainText("Settled");
  const at = await grid(page);
  await click(page, at(1, 7)); // Count on
  await expectStates(page, { "Switch Count": 1 });
  await expect(readout(page, "Clock")).toHaveText("Clock: low");
  await page.getByRole("button", { name: "Step", exact: true }).click();
  await expect(readout(page, "Register Value")).toHaveText("Register Value: 1 (0x01)");
  await expect(readout(page, "Clock")).toHaveText("Clock: low");

  // The reference CPU's registers are all components holding a flip-flop: each is read by its output pin.
  await page.locator('[data-testid="import-file"]').setInputFiles(example("reference-cpu"));
  await expect(status(page)).toContainText("Settled");
  await expect(readout(page, "Register 8 PC q")).toHaveText("Register 8 PC q: 0 (0x00)");
  await expect(readout(page, "Register 1 H q")).toHaveText("Register 1 H q: off");
  // Parts without state inside (the ALU, the multiplexers) are not listed.
  await expect(page.getByRole("list", { name: "Inputs and outputs" }).getByText(/^8-bit adder|^Mux/)).toHaveCount(0);
});

test("an edit keeps the running state: the counter counts on after its wire is removed and put back (ADR 0033)", async ({ page }) => {
  await page.goto("/simulator/");
  await page.locator('[data-testid="import-file"]').setInputFiles(example("8-bit-counter"));
  await expect(status(page)).toContainText("Settled");
  const at = await grid(page);
  const value = readout(page, "Register Value");
  const step = page.getByRole("button", { name: "Step", exact: true });
  await click(page, at(1, 7)); // Count on
  await expectStates(page, { "Switch Count": 1 });
  for (let i = 0; i < 3; i++) await step.click();
  await expect(value).toHaveText("Register Value: 3 (0x03)");
  await expect(counter(page)).toHaveText("Cycle 3, clock low");

  // Two connectivity edits: the register's wire to its LED deleted, then put back by Undo.
  await click(page, at(28, 1));
  await page.keyboard.press("Delete");
  await expect(readout(page, "LED Q")).toHaveText("LED Q: 0 (0x00)");
  await expect(value).toHaveText("Register Value: 3 (0x03)");
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(readout(page, "LED Q")).toHaveText("LED Q: 3 (0x03)");
  // Neither time nor the count went back, and the next step adds one.
  await expect(counter(page)).toHaveText("Cycle 3, clock low");
  await step.click();
  await expect(value).toHaveText("Register Value: 4 (0x04)");
  await expect(counter(page)).toHaveText("Cycle 4, clock low");
  // Reset is still the way back to 0.
  await page.getByRole("button", { name: "Reset", exact: true }).click();
  await expect(value).toHaveText("Register Value: 0 (0x00)");
});

test("an LED added to a paused CPU leaves its registers and cycle where they were (ADR 0033)", async ({ page }) => {
  await page.goto("/simulator/");
  await page.locator('[data-testid="import-file"]').setInputFiles(example("reference-cpu"));
  await expect(status(page)).toContainText("Settled");
  const at = await grid(page);
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  await page.getByLabel("Speed").selectOption("1000");
  await button("Run").click();
  const cycle = async () => Number(/\d+/.exec((await counter(page).textContent()) ?? "")?.[0]);
  await expect.poll(cycle).toBeGreaterThan(50);
  await button("Pause").click();
  await expect(status(page)).not.toContainText("Running");
  const rows = page.getByRole("list", { name: "Inputs and outputs" }).locator("li");
  const registers = async () => (await rows.allTextContents()).filter((row) => row.startsWith("Register") || row.startsWith("Clock"));
  const before = await registers();
  const shown = await counter(page).textContent();
  // The program has run: the instruction register's high byte, an opcode, is never 0 once it has fetched (PC is, one
  // cycle in four, while the program waits for a key).
  expect(before.some((row) => /^Register 8 IR high q: (?!0 )/.test(row))).toBe(true);

  // A connectivity edit: an LED placed on empty sheet, in the gap between two regions (ADR 0039).
  await page.keyboard.press("l");
  await expect(status(page)).toContainText("Placing");
  await click(page, at(46, 20));
  await expect(rows.filter({ hasText: /^LED \d+: off$/ })).toHaveCount(1);
  await expect(status(page)).toContainText("Settled");
  expect(await registers()).toEqual(before);
  await expect(counter(page)).toHaveText(shown ?? "");
});

test("the 8-bit counter steps, resets, and after a run holds exactly the cycles it ran (ADR 0017)", async ({ page }) => {
  await page.goto("/simulator/");
  await page.locator('[data-testid="import-file"]').setInputFiles(example("8-bit-counter"));
  await expect(counter(page)).toHaveText("Cycle 0, clock low");
  const at = await grid(page);
  const q = readout(page, "LED Q");
  const cycle = async () => Number(/Cycle (\d+)/.exec(await counter(page).innerText())?.[1]);
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  await expect(q).toHaveText("LED Q: 0 (0x00)");
  await click(page, at(1, 7)); // Count on: the switch at (0,6) is the adder's carry in
  await expectStates(page, { "Switch Count": 1 });

  for (let i = 0; i < 3; i++) await button("Step").click();
  await expect(q).toHaveText("LED Q: 3 (0x03)");
  await expect(counter(page)).toHaveText("Cycle 3, clock low");
  await button("Reset").click();
  await expect(q).toHaveText("LED Q: 0 (0x00)");
  await expect(counter(page)).toHaveText("Cycle 0, clock low");

  // Run, then pause: the value is the number of rising edges, however fast it ran or where it paused.
  await page.getByLabel("Speed").selectOption("100");
  await button("Run").click();
  await expect(status(page)).toContainText("Running");
  await expect.poll(cycle).toBeGreaterThan(5);
  await button("Pause").click();
  await expect(status(page)).toContainText("Settled");
  const ran = await cycle();
  await expect(q).toHaveText(new RegExp(`^LED Q: ${ran % 256} `));
  // Step finishes the cycle under way, if any, and runs one more: it always ends low.
  await button("Step").click();
  await expect(q).toHaveText(new RegExp(`^LED Q: ${(ran + 1) % 256} `));
  await expect(counter(page)).toHaveText(`Cycle ${ran + 1}, clock low`);
});

test("a loop that oscillates while the clock is high pauses the run (ADR 0017)", async ({ page }) => {
  await page.goto("/simulator/");
  const at = await grid(page);
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  await button("Clock").click();
  await click(page, at(1, 1)); // clock at (0,0), out (2,1)
  await button("NAND").click();
  await click(page, at(8, 2)); // NAND at (6,0): a (6,1), b (6,3), out (10,2)
  await drag(page, at(2, 1), at(6, 1));
  await drag(page, at(10, 2), at(6, 3)); // its output back to its own input: stable while the clock is low
  await expect(status(page)).toContainText("Settled");
  await button("Run").click();
  await expect(status(page)).toContainText("Unstable");
  await expect(button("Run")).toBeVisible(); // paused by the worker, not by a click
  await expect(counter(page)).toHaveText("Cycle 1, clock high");
  await expect(status(page)).toContainText("Stopped: The circuit did not settle"); // and says so (ADR 0021)
  // A step is the user's: the reason goes.
  await button("Step").click();
  await expect(status(page)).not.toContainText("Stopped:");
});

test("a word written to a RAM by hand shows in its inspector, and Reset clears it (ADR 0018)", async ({ page }) => {
  await page.goto("/simulator/");
  const at = await grid(page);
  const inspector = page.getByRole("complementary", { name: "Inspector" });
  await page.getByRole("button", { name: "RAM", exact: true }).click();
  await click(page, at(12.5, 4)); // RAM at (10,0): addr (10,1), din (10,3), we (10,5), clk (10,7)
  await expect(page.getByText("256×8")).toHaveCount(0); // drawn on the canvas, not in the page
  // we and clk: 1-bit switches; din, placed last so it is the one selected: 8 bits, set to 42.
  for (const y of [5, 7, 3]) {
    await page.keyboard.press("s");
    await click(page, at(1, y)); // switches at (0,4), (0,6) and (0,2): out (2,5), (2,7), (2,3)
  }
  const width = inspector.getByRole("textbox", { name: "Width" });
  await width.fill("8");
  await width.press("Enter"); // now 5 wide: out (5,3)
  const value = inspector.getByLabel("Value");
  await value.fill("42");
  await value.press("Enter");
  await drag(page, at(5, 3), at(10, 3));
  await drag(page, at(2, 5), at(10, 5));
  await drag(page, at(2, 7), at(10, 7));
  await click(page, at(1, 5)); // we on
  await click(page, at(1, 7)); // a rising clk: 42 goes to address 0
  await click(page, at(12.5, 4)); // select the RAM
  const contents = inspector.getByLabel("RAM contents");
  await expect(contents).toContainText(/^0x2A 0x00/);
  await page.getByRole("button", { name: "Reset", exact: true }).click();
  await expect(contents).toContainText(/^0x00 0x00/);
});

test("a large RAM's inspector lists 256 words from any address (ADR 0049)", async ({ page }) => {
  // Reads of a memory can be dropped, as if their answers were late.
  await page.addInitScript(() => {
    const post = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function (this: Worker, message: { type?: string }) {
      if (!("dropReads" in window && message.type === "readMemory")) post.call(this, message);
    };
  });
  await page.goto("/simulator/");
  const at = await grid(page);
  const inspector = page.getByRole("complementary", { name: "Inspector" });
  const commit = async (name: string, value: string) => {
    const field = inspector.getByRole("textbox", { name });
    await field.fill(value);
    await field.press("Enter");
  };
  await page.getByRole("button", { name: "RAM", exact: true }).click();
  await click(page, at(22.5, 4)); // RAM at (20,0): addr (20,1), din (20,3), we (20,5), clk (20,7)
  const from = inspector.getByLabel("From address");
  await expect(from).toHaveCount(0); // 256 words are listed whole
  await commit("Address bits", "16");
  await expect(from).toHaveValue("0x0000");
  // clk, we, din and addr as switches: 42 is written to address 0x1234.
  for (const [y, width, value] of [[7], [5], [3, "8", "42"], [1, "16", "0x1234"]] as const) {
    await page.keyboard.press("s");
    await click(page, at(1, y));
    if (width) {
      await commit("Width", width);
      await commit("Value", value);
      await page.keyboard.press("Escape"); // Value keeps the keyboard; this hands it to the canvas
    }
  }
  await drag(page, at(5, 1), at(20, 1));
  await drag(page, at(5, 3), at(20, 3));
  await drag(page, at(2, 5), at(20, 5));
  await drag(page, at(2, 7), at(20, 7));
  await click(page, at(1, 5));
  await click(page, at(1, 7));
  await click(page, at(22.5, 4));
  const contents = inspector.getByLabel("RAM contents");
  const words = async () => (await contents.innerText()).trim().split(/\s+/);
  await expect.poll(async () => (await words()).length).toBe(256);
  await expect(contents).not.toContainText("0x2A");
  await expect(inspector).toContainText("Words 0x0000 to 0x00FF of 65536.");
  // In hex, decimal and binary, each shown as hex.
  await commit("From address", "0x1230");
  await expect(contents).toHaveText(/^0x00 0x00 0x00 0x00 0x2A 0x00/);
  await expect(inspector).toContainText("Words 0x1230 to 0x132F of 65536.");
  await commit("From address", "4660");
  await expect(from).toHaveValue("0x1234");
  await expect(contents).toHaveText(/^0x2A 0x00/);
  await commit("From address", "0b1001000110011");
  await expect(from).toHaveValue("0x1233");
  await expect(contents).toHaveText(/^0x00 0x2A/);
  // Until the new address is answered, the words of the one before are not shown under it.
  await page.evaluate(() => Object.assign(window, { dropReads: true }));
  await commit("From address", "0x1234");
  await expect(contents).toHaveText("…");
  await page.evaluate(() => Reflect.deleteProperty(window, "dropReads"));
  // Near the end, the words that remain.
  await commit("From address", "0xFFFE");
  await expect(contents).toHaveText(/^0x00 0x00\s*$/);
  await expect(inspector).toContainText("Words 0xFFFE to 0xFFFF of 65536.");
  // Past it: refused, and the list stays.
  await commit("From address", "65536");
  await expect(inspector.getByRole("alert")).toHaveText("Not an address from 0 to 65535.");
  await expect(inspector).toContainText("Words 0xFFFE to 0xFFFF of 65536.");
  // A smaller RAM starts again at 0.
  await commit("Address bits", "9");
  await expect(from).toHaveValue("0x000");
  await expect(inspector).toContainText("Words 0x000 to 0x0FF of 512.");
  await expect(contents).toHaveText("Not simulated: the circuit has errors."); // a 16-bit address no longer fits
  // Not for a screen, however large: its canvas shares the read.
  await page.getByRole("button", { name: "Screen", exact: true }).click();
  await click(page, at(30, 18));
  await commit("Address bits", "9");
  await expect(inspector).toContainText("Words 0x000 to 0x0FF of 512.");
  await expect(inspector.getByLabel("Screen contents")).toBeVisible();
  await expect(from).toHaveCount(0);
});

test("Reference CPU 2 draws its line one pixel at a time, calling one routine 32 times (ADR 0036)", async ({ page }) => {
  await page.goto("/simulator/");
  await openTab(page, "Learn");
  await page.getByRole("region", { name: "EXAMPLES" }).getByRole("button", { name: "Reference CPU 2" }).click();
  await expect(page.getByRole("textbox", { name: "Notes" })).toHaveValue(/^Reference CPU 2 \(docs\/reference-cpu-2\.md\)/, BIG_EXAMPLE);
  await expect(counter(page)).toHaveText("Cycle 0, clock low");
  // The stack pointer is on the sheet, with its LED.
  await expect(readout(page, "LED SP")).toHaveText("LED SP: 0 (0x0)");
  await page.getByLabel("Speed").selectOption("10000");
  await page.getByLabel("Run until").selectOption({ label: "Until LED Halted lights" });
  await page.getByRole("button", { name: "Run", exact: true }).click();
  await expect(readout(page, "LED Halted")).toHaveText("LED Halted: on", { timeout: 30_000 });
  // 32 pixels, the count on OUT, every call returned.
  await expect(readout(page, "LED Output")).toHaveText("LED Output: 32 (0x20)");
  await expect(readout(page, "LED SP")).toHaveText("LED SP: 0 (0x0)");
  // Rows 0 and 1 of the screen: pixel 0 at byte 0, bit 7; pixel 1 at byte 8, bit 6.
  const at = await grid(page);
  await click(page, at(29, 13)); // the screen at (19,8), as on the first CPU's sheet
  const contents = page.getByRole("region", { name: "Screen contents" });
  await expect(contents).toContainText("0x80 0x00 0x00 0x00 0x00 0x00 0x00 0x00\n0x40 0x00");
});

test("run until an LED lights: an instruction step on the reference CPU, then run to halt (ADR 0019)", async ({ page }) => {
  await page.goto("/simulator/");
  await page.locator('[data-testid="import-file"]').setInputFiles(example("reference-cpu"));
  await expect(counter(page)).toHaveText("Cycle 0, clock low");
  const at = await grid(page);
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  const until = page.getByLabel("Run until");
  await click(page, at(104.5, 29)); // the program ROM at (102,27)
  await page.getByLabel("Assembly", { exact: true }).fill("LDI 5\nADI 3\nOUT\nHLT");
  await button("Assemble").click();
  await page.getByLabel("Speed").selectOption("100");
  // Fetch is lit at reset: it goes dark and lights again as the next fetch begins, the clock high.
  await until.selectOption({ label: "Until LED Fetch lights" });
  await button("Run").click();
  await expect(counter(page)).toHaveText("Cycle 2, clock high");
  await expect(button("Run")).toBeVisible(); // stopped by the LED, not a click
  await button("Run").click();
  await expect(counter(page)).toHaveText("Cycle 4, clock high");
  // Run to the end of the program: LDI 5 / ADI 3 / OUT / HLT.
  await until.selectOption({ label: "Until LED Halted lights" });
  await button("Run").click();
  await expect(readout(page, "LED Halted")).toHaveText("LED Halted: on");
  await expect(readout(page, "LED Output")).toHaveText("LED Output: 8 (0x08)");
  await expect(counter(page)).toHaveText("Cycle 8, clock high");
  // The same file opened again: the LED is still there, so the choice stays, and so does the keyboard's place in the menu.
  await until.focus();
  await page.locator('[data-testid="import-file"]').setInputFiles(example("reference-cpu"));
  await expect(counter(page)).toHaveText("Cycle 0, clock low");
  await expect(until.locator("option:checked")).toHaveText("Until LED Halted lights");
  await expect(until).toBeFocused();
  await expect(readout(page, "LED Halted")).toHaveText("LED Halted: off");
});

test("an opened sheet is drawn once the engine's first state is in, not before it (ADR 0030)", async ({ page }) => {
  await page.goto("/simulator/?bench");
  await expect(status(page)).toContainText(/No circuit|Settled/);
  await page.evaluate(() => performance.clearMeasures());
  // Large enough that drawing it before the answer is the norm: on a small sheet the answer often beats the first frame.
  await page.locator('[data-testid="import-file"]').setInputFiles(example("reference-cpu"));
  await expect(status(page)).toContainText("Settled");
  await drawnOnceWithState(page);
});

test("a connectivity edit is drawn once its state is in, not before it (ADR 0030)", async ({ page }) => {
  await page.goto("/simulator/?bench");
  await page.locator('[data-testid="import-file"]').setInputFiles(example("reference-cpu"));
  await expect(status(page)).toContainText("Settled");
  const at = await grid(page);
  await click(page, at(104.5, 29)); // the program ROM at (102,27)
  await page.evaluate(() => performance.clearMeasures());
  // Assumes the answer comes within routing and the scene's 150 ms wait, as it does on any ordinary machine; a much slower
  // one would draw first and fail here without anything being broken.
  await page.keyboard.press("Delete");
  await page.waitForFunction(() => performance.getEntriesByName("clockyard:engine-ready").length > 0);
  await drawnOnceWithState(page);
});

test("a toggle is drawn once its state is in, not before it (ADR 0030)", async ({ page }) => {
  await page.goto("/simulator/?bench");
  await page.locator('[data-testid="import-file"]').setInputFiles(example("8-bit-adder"));
  await expect(status(page)).toContainText("Settled");
  const at = await grid(page);
  // Cin at (0,24), toggled a few times: on a sheet this small the answer sometimes beats the next frame anyway.
  for (let i = 0; i < 6; i++) {
    await page.evaluate(() => performance.clearMeasures());
    await click(page, at(1, 25));
    await page.waitForFunction(() => performance.getEntriesByName("clockyard:engine-input").length > 0);
    await drawnOnceWithState(page, "engine-input");
  }
});

test("every readout row reaches the browser's accessibility tree", async ({ page }) => {
  await page.goto("/simulator/");
  await page.locator('[data-testid="import-file"]').setInputFiles(example("4-bit-adder"));
  const rows = page.getByRole("list", { name: "Inputs and outputs" }).locator("li");
  await expect(rows.first()).toHaveText(/: (on|off)$/);
  const expected = await rows.allTextContents();
  expect(expected.length).toBeGreaterThan(0);
  // The browser's own tree: hiding rows from layout can remove them here while the page's DOM, and locators, still see them.
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Accessibility.enable");
  const { nodes } = await cdp.send("Accessibility.getFullAXTree");
  const spoken = nodes.filter((n) => n.role?.value === "StaticText" && !n.ignored).map((n) => String(n.name?.value));
  expect(spoken).toEqual(expect.arrayContaining(expected));
});

test("the program editor assembles into the ROM, lists errors by line, and the CPU runs the new program (ADR 0019)", async ({ page }) => {
  await page.goto("/simulator/");
  await page.locator('[data-testid="import-file"]').setInputFiles(example("reference-cpu"));
  await expect(counter(page)).toHaveText("Cycle 0, clock low");
  const at = await grid(page);
  const inspector = page.getByRole("complementary", { name: "Inspector" });
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  await click(page, at(104.5, 29)); // the program ROM at (102,27)
  const source = inspector.getByLabel("Assembly", { exact: true });
  const listing = inspector.getByRole("region", { name: "Disassembly" });
  await expect(source).toHaveValue(/LDA 0xFF/); // the shipped program: draw the key held
  await expect(listing).toContainText("00  LDA 255");
  // An error is listed by line and changes nothing.
  await source.fill("LDX 1");
  await button("Assemble").click();
  await expect(inspector.getByRole("alert")).toHaveText("Line 1: unknown instruction LDX");
  // The Contents box changes in the same render as the ROM's words: the error wrote nothing.
  const contents = inspector.getByLabel("Contents", { exact: true });
  await expect(contents).toHaveValue(/^0x20FF 0x9000/);
  // A new program: 7 + 2.
  await source.fill("LDI 7\nADI 2\nOUT\nHLT");
  await button("Assemble").click();
  await expect(inspector.getByRole("status")).toHaveText("Assembled 4 words.");
  await expect(listing).toContainText("00  LDI 7");
  await expect(listing).toContainText("01  ADI 2");
  // Reference CPU 2's instructions assemble too (ADR 0036). This sheet's CPU would run them as NOP, so the status
  // says how many there are.
  await source.fill("LDI 5\nCALL f\nHLT\nf: SHL\nRET");
  await button("Assemble").click();
  await expect(inspector.getByRole("status")).toHaveText("Assembled 5 words; 3 are instructions only Reference CPU 2 runs.");
  await expect(listing).toContainText("01  CALL 3");
  await button("Undo").click();
  await expect(listing).toContainText("01  ADI 2");
  // Undo brings back the old program, in the box as well as in the ROM.
  await button("Undo").click();
  await expect(source).toHaveValue(/LDA 0xFF/);
  await expect(listing).toContainText("00  LDA 255");
  // Words edited directly no longer match the kept source, and the editor says so. 7 + 2 again, by hand.
  await contents.fill("0x1007 0x6002 0xB000 0xC000");
  await contents.blur();
  await expect(inspector.getByText(/no longer match this source/)).toBeVisible();
  await expect(listing).toContainText("00  LDI 7");
  await page.getByLabel("Speed").selectOption("100");
  await page.getByLabel("Run until").selectOption({ label: "Until LED Halted lights" });
  await button("Run").click();
  await expect(readout(page, "LED Output")).toHaveText("LED Output: 9 (0x09)");
});

test("a program longer than its ROM holds is refused with the reason (ADR 0019)", async ({ page }) => {
  await page.goto("/simulator/");
  const at = await grid(page);
  const inspector = page.getByRole("complementary", { name: "Inspector" });
  await page.getByRole("button", { name: "ROM", exact: true }).click();
  await click(page, at(4.5, 3)); // a ROM at (2,1), selected
  for (const [name, value] of [["Width", "16"], ["Address bits", "1"]] as const) {
    const field = inspector.getByRole("textbox", { name, exact: true });
    await field.fill(value);
    await field.press("Enter");
  }
  const source = inspector.getByLabel("Assembly", { exact: true });
  await source.fill("NOP\nNOP\nNOP");
  await page.getByRole("button", { name: "Assemble", exact: true }).click();
  await expect(inspector.getByRole("alert")).toHaveText("3 words do not fit in 2 addresses: give the ROM more address bits.");
  await expect(inspector.getByRole("region", { name: "Disassembly" })).toContainText("Empty");
});

test("a ROM says which instruction set its program is in, and a program for the other set says so (ADR 0045)", async ({ page }) => {
  await page.goto("/simulator/");
  const at = await grid(page);
  const inspector = page.getByRole("complementary", { name: "Inspector" });
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  await page.getByRole("button", { name: "ROM", exact: true }).click();
  await click(page, at(4.5, 3)); // a ROM at (2,1), selected
  const width = inspector.getByRole("textbox", { name: "Width", exact: true });
  await width.fill("16");
  await width.press("Enter");
  const set = inspector.getByLabel("Instruction set", { exact: true });
  const source = inspector.getByLabel("Assembly", { exact: true });
  const listing = inspector.getByRole("region", { name: "Disassembly" });
  const hint = inspector.getByRole("status");
  await expect(set).toHaveValue("");
  // Reference CPU 3's assembly in a ROM still set for the first two: its errors, and why.
  await source.fill("LDI R0, 13\nJMP 0");
  await button("Assemble").click();
  await expect(inspector.getByRole("alert")).toContainText("Line 1: LDI takes one operand");
  await expect(inspector.getByRole("alert")).toContainText("This is Reference CPU 3 or Reference CPU 4 assembly: choose one of those instruction sets.");
  await set.selectOption({ label: "Reference CPU 3" });
  await expect(hint).toContainText("Reference CPU 3 assembly (docs/reference-cpu-3.md)");
  await button("Assemble").click();
  await expect(hint).toHaveText("Assembled 2 words.");
  await expect(listing).toContainText("00  LDI R0, 13");
  await expect(listing).toContainText("01  JMP 0");
  // Back to the first two: nothing is assembled again. The words read in that set, and the editor says which sets the
  // source is in.
  await set.selectOption({ label: "Reference CPU 1 and 2" });
  await expect(hint).toHaveText("This is Reference CPU 3 or Reference CPU 4 assembly: choose one of those instruction sets.");
  // The same words read as other instructions there: LDI R0, 13 is LDI 13, and JMP 0 is OUT.
  await expect(listing).toContainText("00  LDI 13");
  await expect(listing).toContainText("01  OUT");
  // A source every set reads, assembled in one, then looked at in another: the words are the first two's.
  await source.fill("JMP 0");
  await button("Assemble").click();
  await expect(listing).toContainText("00  JMP 0");
  await set.selectOption({ label: "Reference CPU 3" });
  await expect(hint).toHaveText("These words were assembled for Reference CPU 1 and 2: Assemble to write them for this instruction set.");
  // The choice is one edit: undo goes back to the first two's set, where the words match.
  await button("Undo").click();
  await expect(set).toHaveValue("");
  await expect(hint).toHaveText("Assembled 1 word.");
  // Reference CPU 4 (ADR 0049): what it adds to Reference CPU 3's language, and what its errors add.
  await set.selectOption({ label: "Reference CPU 4" });
  await expect(hint).toHaveText("These words were assembled for Reference CPU 1 and 2: Assemble to write them for this instruction set.");
  await source.fill("LDI R0, 456\nLDH R0, 1\nRET");
  await button("Assemble").click();
  await expect(inspector.getByRole("alert")).toHaveText("Line 1: 456 is out of range: operands are 0 to 255. Load the low byte with LDI, then the high byte with LDH");
  await source.fill("LDI R0, 200\nLDH R0, 1\nRET");
  await button("Assemble").click();
  await expect(hint).toHaveText("Assembled 3 words.");
  await expect(listing).toContainText("01  LDH R0, 1");
  await expect(listing).toContainText("02  RET");
  // Only this set reads LDH, so Reference CPU 3 names it alone.
  await set.selectOption({ label: "Reference CPU 3" });
  await expect(hint).toHaveText("This is Reference CPU 4 assembly: choose that instruction set.");
  // RET is another word on each: the words are Reference CPU 3's until assembled again.
  await source.fill("RET");
  await button("Assemble").click();
  await expect(hint).toHaveText("Assembled 1 word.");
  await set.selectOption({ label: "Reference CPU 4" });
  await expect(hint).toHaveText("These words were assembled for Reference CPU 3: Assemble to write them for this instruction set.");
  // JMP is the same word on both, so there is nothing to say but where this set is described.
  await set.selectOption({ label: "Reference CPU 3" });
  await source.fill("JMP 0");
  await button("Assemble").click();
  await expect(hint).toHaveText("Assembled 1 word.");
  await set.selectOption({ label: "Reference CPU 4" });
  await expect(hint).toContainText("Reference CPU 4 assembly (docs/reference-cpu-4.md)");
});

test("Phase 4 demo: a program loops through RAM on the CPU built from parts and shows 15 on the output (ADR 0019)", async ({ page }) => {
  await page.goto("/simulator/");
  await page.locator('[data-testid="import-file"]').setInputFiles(example("reference-cpu"));
  await expect(counter(page)).toHaveText("Cycle 0, clock low");
  const at = await grid(page);
  const inspector = page.getByRole("complementary", { name: "Inspector" });
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  const until = page.getByLabel("Run until");
  // 5 + 4 + 3 + 2 + 1, with the sum and the count in RAM and a loop that ends on Z.
  const program = [
    "        LDI 0",
    "        STA 0      ; sum",
    "        LDI 5",
    "        STA 1      ; n",
    "loop:   LDA 0",
    "        ADD 1",
    "        STA 0      ; sum += n",
    "        LDA 1",
    "        SBI 1",
    "        STA 1      ; n -= 1",
    "        JZ done",
    "        JMP loop",
    "done:   LDA 0",
    "        OUT",
    "        HLT",
  ].join("\n");
  await click(page, at(104.5, 29)); // the program ROM
  await inspector.getByLabel("Assembly", { exact: true }).fill(program);
  await button("Assemble").click();
  await expect(inspector.getByRole("status")).toHaveText("Assembled 15 words.");
  await page.getByLabel("Speed").selectOption("1000");
  // A clock cycle is not an instruction: one instruction step is two cycles, ending as the next fetch begins.
  await until.selectOption({ label: "Until LED Fetch lights" });
  await button("Run").click();
  await expect(counter(page)).toHaveText("Cycle 2, clock high");
  await expect(readout(page, "LED PC")).toHaveText("LED PC: 1 (0x01)");
  await expect(readout(page, "LED IR")).toHaveText("LED IR: 4096 (0x1000)"); // LDI 0, just executed
  await expect(button("Run")).toBeVisible(); // stopped by the LED, not a click
  await expect(page.locator(".status-live")).toContainText("Stopped: LED Fetch lit."); // and says so (ADR 0021)
  // Then to the end: the loop runs five times and the output device shows the sum.
  await until.selectOption({ label: "Until LED Halted lights" });
  await button("Run").click();
  await expect(readout(page, "LED Halted")).toHaveText("LED Halted: on");
  await expect(readout(page, "LED Output")).toHaveText("LED Output: 15 (0x0F)");
});

test("devices demo: a held key shows its code on two digits and is drawn on the screen (ADR 0021)", async ({ page }) => {
  await page.goto("/simulator/");
  await page.locator('[data-testid="import-file"]').setInputFiles(example("devices"));
  await expect(status(page)).toContainText("Settled");
  const at = await grid(page);
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  await page.getByLabel("Speed").selectOption("1000");
  await button("Run").click();
  // The keyboard takes the keys on a click; Shift+A gives "A", 0x41.
  await click(page, at(2, 15));
  await expect(status(page)).toContainText("The keyboard has the keys");
  await page.keyboard.down("Shift");
  await page.keyboard.down("A");
  await expect(readout(page, "Keyboard Keys")).toHaveText("Keyboard Keys: 65 (0x41)");
  await expect(readout(page, "Seven-segment High")).toHaveText("Seven-segment High: 102 (0x66)"); // 4
  await expect(readout(page, "Seven-segment Low")).toHaveText("Seven-segment Low: 6 (0x06)"); // 1
  // Held through at least two clock rises: the screen's word 0x41 takes the code.
  const cycle = async () => Number(/\d+/.exec((await counter(page).textContent()) ?? "")?.[0]);
  const held = await cycle();
  await expect.poll(cycle).toBeGreaterThanOrEqual(held + 2);
  await page.keyboard.up("A");
  await page.keyboard.up("Shift");
  await page.keyboard.press("Escape");
  await expect(status(page)).not.toContainText("The keyboard has the keys");
  await button("Pause").click();
  await click(page, at(25.5, 21.5)); // the screen
  const contents = page.getByRole("region", { name: "Screen contents" });
  await expect(contents).toContainText("0x00 0x41 0x00 0x00 0x00 0x00 0x00 0x00");
  await expect(readout(page, "Keyboard Keys")).toHaveText("Keyboard Keys: 0 (0x00)");
});

test("memory-mapped I/O demo: the shipped CPU program shows the key held on the digits and draws it on the screen (ADR 0022)", async ({ page }) => {
  await page.goto("/simulator/");
  await page.locator('[data-testid="import-file"]').setInputFiles(example("reference-cpu"));
  await expect(counter(page)).toHaveText("Cycle 0, clock low");
  const at = await grid(page);
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  await page.getByLabel("Speed").selectOption("1000");
  await button("Run").click();
  // The devices open in view; the program waits on KEY until a key is held.
  await click(page, at(36, 34)); // the keyboard at (34,33)
  await expect(status(page)).toContainText("The keyboard has the keys");
  await page.keyboard.down("Shift");
  await page.keyboard.down("A");
  await expect(readout(page, "Keyboard")).toHaveText("Keyboard: 65 (0x41)");
  await expect(readout(page, "Seven-segment High")).toHaveText("Seven-segment High: 102 (0x66)"); // 4
  await expect(readout(page, "Seven-segment Low")).toHaveText("Seven-segment Low: 6 (0x06)"); // 1
  // HEX is stored first; SDATA three instructions later, so hold through a few more of them.
  const cycle = async () => Number(/\d+/.exec((await counter(page).textContent()) ?? "")?.[0]);
  const shown = await cycle();
  await expect.poll(cycle).toBeGreaterThanOrEqual(shown + 8);
  await page.keyboard.up("A");
  await page.keyboard.up("Shift");
  // Pause gives the keys back too; no Escape, which a running CPU would read as key 27.
  await button("Pause").click();
  await expect(status(page)).not.toContainText("The keyboard has the keys");
  await expect(readout(page, "Seven-segment High")).toHaveText("Seven-segment High: 102 (0x66)");
  await click(page, at(29, 13)); // the screen at (19,8)
  const contents = page.getByRole("region", { name: "Screen contents" });
  await expect(contents).toContainText("0x00 0xFF 0x00 0x00 0x00 0x00 0x00 0x00");
  await expect(contents).not.toContainText(/0xFF[\s\S]*0xFF/); // byte 0x41 only
});

test("Multiply on Reference CPU 3 runs to its halt with 143, 0x8F, on the hex digits and OUT (ADR 0045)", async ({ page }) => {
  await page.goto("/simulator/");
  await openTab(page, "Learn");
  await page.getByRole("region", { name: "EXAMPLES" }).getByRole("button", { name: "Multiply", exact: true }).click();
  await expect(page.getByRole("textbox", { name: "Notes" })).toHaveValue(/^Multiply, on Reference CPU 3/, BIG_EXAMPLE);
  await expect(counter(page)).toHaveText("Cycle 0, clock low");
  await page.getByLabel("Speed").selectOption("1000");
  await page.getByLabel("Run until").selectOption({ label: "Until LED Halted lights" });
  await page.getByRole("button", { name: "Run", exact: true }).click();
  await expect(readout(page, "LED Halted")).toHaveText("LED Halted: on", { timeout: 30_000 });
  await expect(page.locator(".status-live")).toContainText("Stopped: LED Halted lit.");
  await expect(counter(page)).toHaveText(/^Cycle 100,/);
  await expect(readout(page, "Seven-segment High")).toHaveText("Seven-segment High: 127 (0x7F)"); // 8
  await expect(readout(page, "Seven-segment Low")).toHaveText("Seven-segment Low: 113 (0x71)"); // F
  await expect(readout(page, "LED Output")).toHaveText("LED Output: 143 (0x8F)");
});

test("Multiply 16 on Reference CPU 4 runs to its halt with 56,088, 0xDB18, on the four hex digits and OUT (ADR 0049)", async ({ page }) => {
  await page.goto("/simulator/");
  await openTab(page, "Learn");
  await page.getByRole("region", { name: "EXAMPLES" }).getByRole("button", { name: "Multiply 16" }).click();
  await expect(page.getByRole("textbox", { name: "Notes" })).toHaveValue(/^Multiply 16, on Reference CPU 4/, BIG_EXAMPLE);
  await expect(counter(page)).toHaveText("Cycle 0, clock low");
  await page.getByLabel("Speed").selectOption("1000");
  await page.getByLabel("Run until").selectOption({ label: "Until LED Halted lights" });
  await page.getByRole("button", { name: "Run", exact: true }).click();
  await expect(readout(page, "LED Halted")).toHaveText("LED Halted: on", { timeout: 30_000 });
  await expect(page.locator(".status-live")).toContainText("Stopped: LED Halted lit.");
  await expect(counter(page)).toHaveText(/^Cycle 108,/);
  await expect(readout(page, "Seven-segment Digit 3")).toHaveText("Seven-segment Digit 3: 94 (0x5E)"); // d
  await expect(readout(page, "Seven-segment Digit 2")).toHaveText("Seven-segment Digit 2: 124 (0x7C)"); // b
  await expect(readout(page, "Seven-segment Digit 1")).toHaveText("Seven-segment Digit 1: 6 (0x06)"); // 1
  await expect(readout(page, "Seven-segment Digit 0")).toHaveText("Seven-segment Digit 0: 127 (0x7F)"); // 8
  await expect(readout(page, "LED Output")).toHaveText("LED Output: 56088 (0xDB18)");
});

test("game demo: in Catch the first block is caught, a miss halts the run, and an arrow held moves the paddle (ADR 0023)", async ({ page }) => {
  // The game runs in real time: about 3 s a block at full speed, three times that or more in a busy
  // headless browser. The checks are outcomes, not the moment a key lands, so only the budget is long.
  test.setTimeout(300_000);
  const game = { timeout: 120_000 };
  await page.goto("/simulator/");
  await page.locator('[data-testid="import-file"]').setInputFiles(example("catch"));
  await expect(counter(page)).toHaveText("Cycle 0, clock low");
  const at = await grid(page);
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  const halted = readout(page, "LED Halted");
  const contents = page.getByRole("region", { name: "Screen contents" });
  await page.getByLabel("Speed").selectOption("10000");
  await page.getByLabel("Run until").selectOption({ label: "Until LED Halted lights" });
  // No keys: the first block falls in the paddle's lane 3 and scores; the second, in lane 0, is missed.
  await button("Run").click();
  await expect(readout(page, "Seven-segment Low")).toHaveText("Seven-segment Low: 6 (0x06)", game); // 1
  await expect(halted).toHaveText("LED Halted: on", game);
  await expect(page.locator(".status-live")).toContainText("Stopped: LED Halted lit.");
  await expect(readout(page, "Seven-segment High")).toHaveText("Seven-segment High: 63 (0x3F)"); // 0
  await click(page, at(29, 13)); // the screen at (19,8)
  await expect(contents).toContainText("0x3C 0x00 0x00 0xFF 0x00 0x00 0x00 0x00"); // row 31: block, paddle
  // Again, with Right held: the paddle moves to the right edge, so the first block is missed.
  await button("Reset").click();
  await expect(halted).toHaveText("LED Halted: off");
  await button("Run").click();
  await click(page, at(36, 34)); // the keyboard at (34,33)
  await expect(status(page)).toContainText("The keyboard has the keys");
  await page.keyboard.down("ArrowRight");
  await expect(halted).toHaveText("LED Halted: on", game);
  await page.keyboard.up("ArrowRight");
  await expect(readout(page, "Seven-segment Low")).toHaveText("Seven-segment Low: 63 (0x3F)"); // 0
  await click(page, at(29, 13));
  await expect(contents).toContainText("0x00 0x00 0x00 0x3C 0x00 0x00 0x00 0xFF"); // the block in lane 3, the paddle in lane 7
});

test("game demo: in Catch 2 the paddle moves a pixel at a time, under a block in another column, and scores (ADR 0036)", async ({ page }) => {
  // Real time, as for Catch: the checks are outcomes, and the key is held for a number of the CPU's
  // cycles rather than of seconds. The game runs at 1,000 cycles a second until the paddle has moved, so
  // seeing the score change, and the key landing, both take a small part of a row of fall.
  test.setTimeout(300_000);
  const game = { timeout: 120_000 };
  await page.goto("/simulator/");
  await openTab(page, "Learn");
  await page.getByRole("region", { name: "EXAMPLES" }).getByRole("button", { name: "Catch 2" }).click();
  await expect(page.getByRole("textbox", { name: "Notes" })).toHaveValue(/^Catch, drawn in single pixels/, BIG_EXAMPLE);
  await expect(counter(page)).toHaveText("Cycle 0, clock low");
  const at = await grid(page);
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  const low = readout(page, "Seven-segment Low");
  const speed = page.getByLabel("Speed");
  await speed.selectOption("1000");
  await page.getByLabel("Run until").selectOption({ label: "Until LED Halted lights" });
  // No keys: the first block falls in column 28, over the paddle at 28 to 35, and scores.
  await button("Run").click();
  await expect(low).toHaveText("Seven-segment Low: 6 (0x06)", game); // 1
  // The second falls in column 51. Right held for about 10 rows of its fall, two pixels a row, puts the
  // paddle's left column near 48: under 51 and 52 anywhere from 45 to 51. A row with both moves is 1,280
  // cycles at this block's delay, so 17 to 23 pixels is 11,000 to
  // 14,800 cycles held.
  const cycle = async () => Number(/\d+/.exec((await counter(page).textContent()) ?? "")?.[0]);
  await click(page, at(36, 34)); // the keyboard at (34,33), as on the first CPU's sheet
  await expect(status(page)).toContainText("The keyboard has the keys");
  const from = await cycle();
  await page.keyboard.down("ArrowRight");
  await expect.poll(cycle, { timeout: 60_000, intervals: [20] }).toBeGreaterThanOrEqual(from + 12_900);
  await page.keyboard.up("ArrowRight");
  await speed.selectOption("10000");
  await expect(low).toHaveText("Seven-segment Low: 91 (0x5B)", game); // 2
  // The third, in column 11, is missed: the run halts.
  await expect(readout(page, "LED Halted")).toHaveText("LED Halted: on", game);
  await click(page, at(29, 13)); // the screen at (19,8)
  const dump = page.getByRole("region", { name: "Screen contents" });
  await expect(dump).toHaveText(/0x[0-9A-F]{2}\s*$/); // the words have arrived
  const row31 = (await dump.textContent())?.trim().split("\n").at(-1) ?? "";
  // The paddle's 8 pixels, moved a pixel at a time: not on a byte's edge, and under columns 51 and 52.
  const lit = row31
    .trim()
    .split(/\s+/)
    .flatMap((b, byte) => Array.from({ length: 8 }, (_, bit) => ((Number(b) >> (7 - bit)) & 1 ? [8 * byte + bit] : [])).flat());
  expect(lit).toHaveLength(8);
  expect((lit.at(-1) ?? 0) - (lit[0] ?? 0)).toBe(7);
  expect(lit[0]).toBeGreaterThanOrEqual(45);
  expect(lit[0]).toBeLessThanOrEqual(51);
});

test("waveforms: the 8-bit counter stepped three times reads 0x00 to 0x03, and a cursor reads any tick (ADR 0026)", async ({ page }) => {
  await page.goto("/simulator/");
  await page.locator('[data-testid="import-file"]').setInputFiles(example("8-bit-counter"));
  await expect(counter(page)).toHaveText("Cycle 0, clock low");
  const at = await grid(page);
  await click(page, at(1, 7)); // Count on
  await expectStates(page, { "Switch Count": 1 });
  const inspector = page.getByRole("complementary", { name: "Inspector" });
  const waves = page.getByRole("region", { name: "Waveforms" });
  await expect(waves).toHaveCount(0);

  // Watch the clock's wire and the register's output, both before any step.
  await click(page, at(18, 9));
  await inspector.getByRole("button", { name: "Watch", exact: true }).click();
  await click(page, at(28, 1));
  await inspector.getByRole("button", { name: "Watch", exact: true }).click();
  await expect(inspector.getByRole("button", { name: "Stop watching" })).toBeVisible();
  const rows = waves.getByRole("listitem");
  await expect(rows).toHaveCount(2);
  await expect(rows.nth(0)).toContainText("Clockoff");
  await expect(rows.nth(1)).toContainText("Register Value q0 (0x00)");

  for (let i = 0; i < 3; i++) await page.getByRole("button", { name: "Step", exact: true }).click();
  await expect(waves.getByText("Now: tick 6")).toBeVisible();
  await expect(rows.nth(1)).toContainText("3 (0x03)");
  // Each value the register held for a whole cycle is written in its band; 0x00 lasted one tick, too short for text.
  await expect(waves.locator(".wave-text")).toHaveText(["01", "02", "03"]);
  await expect(waves.locator(".wave-bit")).toHaveAttribute("d", /^M0 20H12V4H24V20H36V4H48V20H60V4H72V20H84$/);

  // A cursor at tick 2, in cycle 1: the register reads 1, the clock low. Left twice reaches tick 0.
  const lanes = waves.getByRole("slider", { name: "Waveform cursor" });
  await lanes.click({ position: { x: 2.5 * 12, y: 30 } });
  await expect(waves.getByText("Cursor: tick 2, cycle 1")).toBeVisible();
  await expect(lanes).toHaveAttribute("aria-valuetext", "tick 2, cycle 1");
  await expect(rows.nth(1)).toContainText("1 (0x01)");
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("ArrowLeft");
  await expect(waves.getByText("Cursor: tick 0, cycle 0")).toBeVisible();
  await expect(rows.nth(1)).toContainText("0 (0x00)");
  await page.keyboard.press("Escape");
  await expect(waves.getByText("Now: tick 6")).toBeVisible();

  // Reset starts a new record: a cursor placed before it is gone.
  await lanes.click({ position: { x: 2.5 * 12, y: 30 } });
  await page.getByRole("button", { name: "Reset", exact: true }).click();
  await expect(waves.getByText("Now: tick 0")).toBeVisible();
  await expect(rows.nth(1)).toContainText("0 (0x00)");

  // Stopping the last watch hides the panel.
  await waves.getByRole("button", { name: "Stop watching Register Value q" }).click();
  await expect(rows).toHaveCount(1);
  await waves.getByRole("button", { name: "Stop watching Clock", exact: true }).click();
  await expect(waves).toHaveCount(0);
});

test("examples open from the list with their notes; notes edited here travel in a link (ADR 0027)", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.goto("/simulator/");
  const examples = page.getByRole("region", { name: "EXAMPLES" });
  const notes = page.getByRole("textbox", { name: "Notes" });
  await expect(notes).toHaveValue("");
  await openTab(page, "Learn");
  await examples.getByRole("button", { name: "4-bit adder" }).click();
  await expect(notes).toHaveValue(/^Four full adders in a chain add two 4-bit numbers/);
  await expect(page.getByRole("list", { name: "Inputs and outputs" })).toContainText("LED Cout");

  // Another example replaces it without asking: the work on screen is saved in the browser (ADR 0029). Where it
  // cannot be, the question stays (the persistence tests).
  await openTab(page, "Learn");
  await examples.getByRole("button", { name: "AND gate" }).click();
  await expect(notes).toHaveValue(/^The simplest circuit/);
  await expect(status(page)).toContainText("Settled");

  await notes.fill("Mine now.\n\nSecond paragraph.");
  await page.getByRole("button", { name: "Copy link" }).click();
  await expect(page.locator(".file-notice")).toHaveText(/^Link copied/);
  const other = await context.newPage();
  await other.goto(await page.evaluate(() => navigator.clipboard.readText()));
  await expect(other.getByRole("textbox", { name: "Notes" })).toHaveValue("Mine now.\n\nSecond paragraph.");
});

test("components come from an example: its 8-bit adder, with the full adder inside, adds in a new circuit (ADR 0027)", async ({ page }) => {
  await page.goto("/simulator/");
  const parts = page.getByRole("complementary", { name: "Parts" });
  await parts.getByRole("button", { name: "Add components…" }).click();
  const dialog = page.getByRole("dialog", { name: "Add components" });
  await dialog.getByLabel("From an example").selectOption({ label: "8-bit counter" });
  const choices = dialog.getByRole("group", { name: "Components in 8-bit counter" });
  await expect(choices.getByRole("checkbox")).toHaveCount(2);
  await choices.getByRole("checkbox", { name: "8-bit adder with Full adder" }).check();
  await dialog.getByRole("button", { name: "Add", exact: true }).click();
  await expect(dialog).toContainText("Added Full adder and 8-bit adder.");
  // Focus moved to Close; a part's shortcut key does nothing behind the dialog.
  await expect(dialog.getByRole("button", { name: "Close" })).toBeFocused();
  await page.keyboard.press("n");
  await dialog.getByRole("button", { name: "Close" }).click();
  await expect(parts.getByRole("button", { name: /^NOT/ })).toHaveAttribute("aria-pressed", "false");
  await expect(dialog).toBeHidden();

  // Placed, then opened on its own sheet, which simulates it: A at (0,0) and B at (0,12) as in the 8-bit adder example.
  const at = await grid(page);
  // A chip, not the example of the same name in the Examples list.
  await parts.locator(".chip-list").getByRole("button", { name: "8-bit adder", exact: true }).click();
  await click(page, at(10, 4));
  await page.getByRole("complementary", { name: "Inspector" }).getByRole("button", { name: "Edit component" }).click();
  const value = page.getByLabel("Value");
  await click(page, at(2.5, 1));
  await value.fill("200");
  await value.press("Enter");
  await click(page, at(2.5, 13));
  await value.fill("100");
  await value.press("Enter");
  await expect(readout(page, "LED Sum")).toHaveText("LED Sum: 44 (0x2C)");
  await expect(readout(page, "LED Cout")).toHaveText("LED Cout: on");
});

test("components whose IDs are taken by others arrive under new IDs and numbered names, and adding again adds nothing (ADR 0027)", async ({ page }) => {
  await page.goto("/simulator/");
  // Challenge 5's starter has its own 8-bit adder (pins only) and full adder, under the example's IDs.
  await openTab(page, "Learn");
  await challenges(page).getByRole("button", { name: "5. 8-bit adder" }).click();
  const parts = page.getByRole("complementary", { name: "Parts" });
  const dialog = page.getByRole("dialog", { name: "Add components" });
  const addAdder = async () => {
    await parts.getByRole("button", { name: "Add components…" }).click();
    await dialog.getByLabel("From an example").selectOption({ label: "8-bit counter" });
    await dialog.getByRole("checkbox", { name: "8-bit adder with Full adder" }).check();
    await dialog.getByRole("button", { name: "Add", exact: true }).click();
  };
  await addAdder();
  await expect(dialog).toContainText("Added Full adder 2 and 8-bit adder 2.");
  await dialog.getByRole("button", { name: "Close" }).click();
  const chips = parts.locator("[data-section=chips] .part-tile");
  // The open sheet is the starter's 8-bit adder, which is not offered as a chip on itself.
  await expect(chips).toHaveText(["Full adder", "Full adder 2", "8-bit adder 2"]);
  await addAdder();
  await expect(dialog).toContainText("Full adder 2 and 8-bit adder 2 were already here.");
  await dialog.getByRole("button", { name: "Close" }).click();
  await expect(chips).toHaveCount(3);
  // The challenge still checks its own 8-bit adder, which is unchanged: its starter still fails.
  await challenge(page).getByRole("button", { name: "Check" }).click();
  await expect(checked(page)).toHaveText(/^Step \d+ of 32 failed\./);
});

test("work is kept in the browser: a reload brings it back, New starts another, and the list reopens the first (ADR 0029)", async ({ page }) => {
  await page.goto("/simulator/");
  const projects = page.getByRole("region", { name: "PROJECTS" });
  const name = page.getByLabel("Project name");
  const saved = page.locator(".status-save");
  await openTab(page, "Projects");
  await expect(projects).toContainText("Saved in this browser as you work.");
  const at = await grid(page);
  await page.keyboard.press("s");
  await click(page, at(2, 2));
  await name.fill("Bench");
  await name.press("Enter");
  await expect(saved).toHaveText(/^Saved /);
  await openTab(page, "Projects");
  await expect(projects.getByRole("button", { name: /^Bench/ })).toHaveAttribute("aria-current", "true");

  await page.reload();
  await expect(name).toHaveValue("Bench");
  await expect(page.getByRole("list", { name: "Inputs and outputs" })).toContainText("Switch 1");

  // A new circuit is not a project until it changes; the first is still listed and reopens.
  await openTab(page, "Projects");
  await projects.getByRole("button", { name: "New circuit" }).click();
  await expect(name).toHaveValue("Untitled");
  await expect(page.getByRole("list", { name: "Inputs and outputs" })).not.toContainText("Switch 1");
  await openTab(page, "Projects");
  await expect(projects.getByRole("listitem")).toHaveCount(1);
  await page.keyboard.press("l");
  await click(page, at(2, 2));
  await openTab(page, "Projects");
  await expect(projects.getByRole("listitem")).toHaveCount(2);
  await openTab(page, "Projects");
  await projects.getByRole("button", { name: /^Bench/ }).click();
  await expect(name).toHaveValue("Bench");
  await expect(page.getByRole("list", { name: "Inputs and outputs" })).toContainText("Switch 1");

  // Deleting asks first; the circuit on screen stays.
  let asked = "";
  page.once("dialog", (dialog) => {
    asked = dialog.message();
    void dialog.accept();
  });
  await openTab(page, "Projects");
  await projects.getByRole("button", { name: "Delete project Untitled" }).click();
  await openTab(page, "Projects");
  await expect(projects.getByRole("listitem")).toHaveCount(1);
  expect(asked).toBe("Delete the project Untitled from this browser? This cannot be undone.");
});

/** The revision of every project the page's browser has stored, read straight from IndexedDB. */
const storedRevisions = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<number[]>((resolve, reject) => {
        const request = indexedDB.open("clockyard");
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const all = request.result.transaction("projects").objectStore("projects").getAll();
          all.onsuccess = () => {
            request.result.close();
            resolve((all.result as { revision: number }[]).map((p) => p.revision));
          };
        };
      }),
  );

test("a project another tab saved first is not overwritten: this tab's work becomes a copy (ADR 0029)", async ({ page, context }) => {
  await page.goto("/simulator/");
  const at = await grid(page);
  await page.keyboard.press("s");
  await click(page, at(2, 2));
  await expect(page.locator(".status-save")).toHaveText(/^Saved /);

  // The same project, open in a second tab, changed there first.
  const other = await context.newPage();
  await other.goto("/simulator/");
  await expect(other.getByLabel("Project name")).toHaveValue("Untitled");
  const there = await grid(other);
  await other.keyboard.press("l");
  await click(other, there(8, 2));
  // Stored by the other tab: its revision is 2 (the status says Saved as soon as a project opens).
  await expect.poll(() => storedRevisions(other)).toEqual([2]);

  await page.keyboard.press("n");
  await click(page, at(8, 8));
  await expect(page.locator(".status-save")).toHaveText("Another tab changed or deleted this project, so this work was saved as a copy.");
  await expect(page.getByLabel("Project name")).toHaveValue("Untitled (copy)");
  await openTab(page, "Projects");
  await expect(page.getByRole("region", { name: "PROJECTS" }).getByRole("listitem")).toHaveCount(2);
});

test("where the browser keeps no storage, the editor still works, says so, and asks before replacing (ADR 0029)", async ({ page }) => {
  await page.addInitScript(() => Object.defineProperty(window, "indexedDB", { value: undefined }));
  await page.goto("/simulator/");
  await openTab(page, "Projects");
  await expect(page.getByRole("region", { name: "PROJECTS" })).toContainText("Not saved in this browser: this browser keeps no storage for the page.");
  await expect(page.locator(".status-save")).toHaveText("Not saved in this browser");
  const at = await grid(page);
  await page.keyboard.press("s");
  await click(page, at(2, 2));
  let asked = "";
  page.once("dialog", (dialog) => {
    asked = dialog.message();
    void dialog.dismiss();
  });
  await openTab(page, "Learn");
  await page.getByRole("region", { name: "EXAMPLES" }).getByRole("button", { name: "AND gate" }).click();
  await expect.poll(() => asked).toBe("Replace the current circuit? Changes since your last export will be lost.");
  await expect(page.getByRole("list", { name: "Inputs and outputs" })).toContainText("Switch 1");
  // The wordmark's link to the about page asks too, and staying keeps the circuit.
  page.once("dialog", (dialog) => {
    asked = dialog.message();
    void dialog.dismiss();
  });
  await page.getByRole("link", { name: "Clockyard" }).click();
  await expect.poll(() => asked).toBe("Leave the editor? Unsaved changes will be lost.");
  await expect(page).toHaveURL(/\/simulator\/$/);
  await expect(page.getByRole("list", { name: "Inputs and outputs" })).toContainText("Switch 1");
});

test("a component saved to the library is added to another project, and a passed challenge stays marked (ADR 0029)", async ({ page }) => {
  await page.goto("/simulator/");
  const parts = page.getByRole("complementary", { name: "Parts" });
  await openTab(page, "Learn");
  await page.getByRole("region", { name: "EXAMPLES" }).getByRole("button", { name: "4-bit adder" }).click();
  await parts.getByRole("button", { name: "Save Full adder to your library" }).click();
  await expect(parts).toContainText("Full adder saved in your library.");
  // Saving it again replaces it, after asking.
  let asked = "";
  page.once("dialog", (dialog) => {
    asked = dialog.message();
    void dialog.accept();
  });
  await parts.getByRole("button", { name: "Save Full adder to your library" }).click();
  await expect(parts).toContainText("Full adder replaced in your library.");
  expect(asked).toBe("Replace Full adder in your library? Projects that already added it keep their copy.");

  await openTab(page, "Projects");
  await page.getByRole("button", { name: "New circuit" }).click();
  await parts.getByRole("button", { name: "Add components…" }).click();
  const dialog = page.getByRole("dialog", { name: "Add components" });
  await dialog.getByLabel("From an example or your library").selectOption({ label: "Full adder" });
  await dialog.getByRole("checkbox", { name: "Full adder" }).check();
  await dialog.getByRole("button", { name: "Add", exact: true }).click();
  await expect(dialog).toContainText("Added Full adder.");
  await dialog.getByRole("button", { name: "Close" }).click();
  await expect(parts.locator(".chip-list .part-tile", { hasText: "Full adder" })).toHaveCount(1);

  // The inverter, solved by its reference solution: checked, it is marked passed, and stays so after a reload.
  await page.locator('[data-testid="import-file"]').setInputFiles(solution("01-inverter"));
  await page.getByRole("region", { name: "Challenge", exact: true }).getByRole("button", { name: "Check" }).click();
  await expect(page.getByRole("region", { name: "Challenge", exact: true })).toContainText("First passed");
  await page.reload();
  await openTab(page, "Learn");
  await expect(challenges(page).getByRole("button", { name: "1. Inverter passed" })).toBeVisible();
  await openTab(page, "Learn");
  await expect(challenges(page).getByRole("button", { name: "2. XOR from NAND gates" })).not.toContainText("✓");
});

test("the chrome works from the keyboard: tabs, palette, placing a part, panes and a refused value (ADR 0032)", async ({ page }) => {
  await page.goto("/simulator/");
  const parts = page.getByRole("complementary", { name: "Parts" });
  const inspector = page.getByRole("complementary", { name: "Inspector" });
  const canvas = page.getByRole("main", { name: "Circuit canvas" });

  // Arrow keys walk the tabs, and each shows its own panel.
  await page.getByRole("tab", { name: "Parts" }).focus();
  await page.keyboard.press("ArrowRight");
  await expect(page.getByRole("tab", { name: "Projects" })).toHaveAttribute("aria-selected", "true");
  await expect(page.getByRole("button", { name: "New circuit" })).toBeVisible();
  await page.keyboard.press("End");
  await expect(page.getByRole("region", { name: "EXAMPLES" })).toBeVisible();
  await page.keyboard.press("Home");

  // Arrow keys walk the palette, and Enter puts the part on the sheet, selected.
  await parts.getByRole("button", { name: /^Switch/ }).focus();
  await page.keyboard.press("ArrowRight");
  await expect(parts.getByRole("button", { name: "Clock" })).toBeFocused();
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("Enter");
  await expect(readout(page, "Switch 1")).toHaveCount(1);

  // A refused value stays with its reason; Escape restores the old one, and a second hands the keyboard to the canvas.
  const width = inspector.getByRole("textbox", { name: "Width" });
  await width.fill("99");
  await width.press("Enter");
  await expect(width).toBeFocused();
  await expect(width).toHaveAttribute("aria-invalid", "true");
  await expect(inspector.getByRole("alert")).toHaveText("Enter a whole number from 1 to 32.");
  await width.press("Escape");
  await expect(width).toHaveValue("1");
  await expect(width).toBeFocused();
  await width.press("Escape");
  await expect(canvas).toBeFocused();

  // F6 moves between panes, and part keys belong to the canvas, not to a focused control.
  await page.keyboard.press("F6");
  await expect(inspector).toBeFocused();
  await page.keyboard.press("Shift+F6");
  await expect(canvas).toBeFocused();
  await page.getByRole("button", { name: "Step", exact: true }).focus();
  await page.keyboard.press("l");
  await expect(status(page)).not.toContainText("Placing");

  // A click on a button leaves the keys with the canvas, without its focus ring.
  await page.getByRole("button", { name: "Step", exact: true }).click();
  await expect(canvas).not.toBeFocused();
  await page.keyboard.press("l");
  await expect(status(page)).toContainText("Placing LED");
  await page.keyboard.press("Escape");

  await page.keyboard.press("?");
  await expect(page.getByRole("dialog", { name: "Shortcuts and gestures" })).toBeVisible();
});

test("a narrow window folds history and files into More, and starts with the notes closed (ADR 0032)", async ({ page }) => {
  await page.setViewportSize({ width: 700, height: 700 });
  await page.goto("/simulator/");
  const exportButton = page.getByRole("button", { name: "Export" });
  await expect(exportButton).toBeHidden();
  await page.getByRole("button", { name: "More" }).click();
  await expect(exportButton).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(exportButton).toBeHidden();

  const notes = page.getByRole("button", { name: "Notes" });
  await expect(notes).toHaveAttribute("aria-expanded", "false");
  await notes.click();
  await expect(page.getByRole("textbox", { name: "Notes" })).toBeVisible();
});

test("a push button is held by the pointer on its cap, and by its key once the circuit has the keys, across a Step (ADR 0038)", async ({ page }) => {
  const part = (id: string, kind: string, x: number, y: number, props = {}) => ({ id, kind, position: { x, y }, rotation: 0, props });
  const wire = (id: string, from: [string, string], to: [string, string]) => ({
    id,
    from: { component: from[0], port: from[1] },
    to: { component: to[0], port: to[1] },
  });
  // The button lights LED 1 directly, and is D flip-flop 1's d, clocked by the clock; LED 2 shows its q.
  const document = {
    format: "clockyard",
    version: 13,
    metadata: { name: "Button", createdAt: "2026-11-22T00:00:00Z", modifiedAt: "2026-11-22T00:00:00Z" },
    circuit: {
      components: [
        part("p", "button", 0, 0, { binding: "Digit1" }),
        part("l", "led", 8, 1),
        part("k", "clock", 0, 8),
        part("d", "dff", 8, 6),
        part("q", "led", 16, 6),
      ],
      junctions: [],
      wires: [wire("w1", ["p", "out"], ["l", "in"]), wire("w2", ["p", "out"], ["d", "d"]), wire("w3", ["k", "out"], ["d", "clk"]), wire("w4", ["d", "q"], ["q", "in"])],
    },
    definitions: [],
  };
  await page.goto("/simulator/");
  await page.locator('[data-testid="import-file"]').setInputFiles({ name: "button.clockyard.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(document)) });
  await expect(status(page)).toContainText("Settled");
  const at = await grid(page);
  const button = readout(page, "Push button 1");
  // The pointer on the cap holds it while down.
  const cap = at(2, 2);
  await page.mouse.move(cap.x, cap.y);
  await page.mouse.down();
  await expect(button).toHaveText("Push button 1: held");
  await expectStates(page, { "LED 1": 1 });
  await page.mouse.up();
  await expect(button).toHaveText("Push button 1: let go");
  // That press gave the circuit the keys, and selected it: Delete, a shortcut, does nothing now, and 1 holds it.
  await expect(status(page)).toContainText("The circuit has the keys: 1 holds buttons");
  await page.keyboard.press("Delete");
  await expect(button).toHaveText("Push button 1: let go");
  await page.keyboard.down("1");
  await expect(button).toHaveText("Push button 1: held");
  await page.keyboard.up("1");
  await expect(button).toHaveText("Push button 1: let go");
  // Held by its key across a Step, the flip-flop takes the 1.
  await page.keyboard.down("1");
  await page.getByRole("button", { name: "Step", exact: true }).click();
  await expect(counter(page)).toHaveText("Cycle 1, clock low");
  await expect(button).toHaveText("Push button 1: held");
  await page.keyboard.up("1");
  await expectStates(page, { "LED 2": 1, "LED 1": 0 });
  // Escape gives the keys back: 1 no longer holds it.
  await page.keyboard.press("Escape");
  await expect(status(page)).not.toContainText("has the keys");
  await page.keyboard.down("1");
  await expect(button).toHaveText("Push button 1: let go");
  await page.keyboard.up("1");

  // Two fingers hold the button and drag LED 2 away: the hold stays, the drag moves only the LED (touch through CDP).
  const cdp = await page.context().newCDPSession(page);
  const [led, to] = [at(17, 7), at(17, 13)];
  const touch = (type: "touchStart" | "touchMove" | "touchEnd", points: At[]) =>
    cdp.send("Input.dispatchTouchEvent", { type, touchPoints: points.map((p, id) => ({ x: p.x, y: p.y, id })) });
  await touch("touchStart", [cap]);
  await expect(button).toHaveText("Push button 1: held");
  await touch("touchStart", [cap, led]);
  for (let i = 1; i <= 5; i++) await touch("touchMove", [{ x: cap.x + 1, y: cap.y }, { x: led.x, y: led.y + ((to.y - led.y) * i) / 5 }]);
  // Chrome's touchEnd names the points that lift, not those that stay: this lifts the LED's finger.
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [{ x: to.x, y: to.y, id: 1 }] });
  // The readout already said held, so it is read after a Step the engine has answered: the cap's finger still holds it.
  await page.getByRole("button", { name: "Step", exact: true }).click();
  await expect(counter(page)).toHaveText("Cycle 2, clock low");
  await expect(button).toHaveText("Push button 1: held");
  await expectStates(page, { "LED 1": 1 });
  await touch("touchEnd", []);
  await expect(button).toHaveText("Push button 1: let go");
  // The drag did not take the button with it: its cap is where it was.
  await page.mouse.move(cap.x, cap.y);
  await page.mouse.down();
  await expect(button).toHaveText("Push button 1: held");
  await page.mouse.up();

  // Running, a press let go before the next tick is reported: clocked parts did not see it.
  await page.getByRole("button", { name: "Run", exact: true }).click();
  await expect(async () => {
    await page.mouse.move(cap.x, cap.y);
    await page.mouse.down();
    await page.mouse.up();
    await expect(status(page)).toContainText("Push button 1 was let go before a tick", { timeout: 500 });
  }).toPass({ timeout: 10_000 });
  await page.getByRole("button", { name: "Pause", exact: true }).click();
});

test("the playground's target: a 4-input AND held by four push buttons, with a note, saved and opened again (ADR 0038)", async ({ page }) => {
  const part = (id: string, kind: string, x: number, y: number, props = {}) => ({ id, kind, position: { x, y }, rotation: 0, props });
  const document = {
    format: "clockyard",
    version: 13,
    metadata: { name: "Four", createdAt: "2026-11-22T00:00:00Z", modifiedAt: "2026-11-22T00:00:00Z" },
    circuit: {
      components: [
        ...[0, 1, 2, 3].map((i) => part(`p${i}`, "button", 0, 6 * i, { binding: `Digit${i + 1}` })),
        part("g", "and", 10, 4, { inputCount: 4 }),
        part("l", "led", 18, 7),
      ],
      junctions: [],
      wires: [
        ...["a", "b", "c", "d"].map((port, i) => ({ id: `w${i}`, from: { component: `p${i}`, port: "out" }, to: { component: "g", port } })),
        { id: "wl", from: { component: "g", port: "out" }, to: { component: "l", port: "in" } },
      ],
    },
    definitions: [],
  };
  await page.goto("/simulator/");
  await page.locator('[data-testid="import-file"]').setInputFiles({ name: "four.clockyard.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(document)) });
  await expect(status(page)).toContainText("Settled");
  const at = await grid(page);
  // A note beside the gate, placed from the parts panel and written in the inspector.
  await page.getByRole("button", { name: "Text", exact: true }).click();
  await click(page, at(22, 2));
  const text = page.getByRole("textbox", { name: "Text" });
  await expect(text).toBeFocused();
  await text.fill("Lights when all four are held");
  await text.press("Control+Enter");
  await expect(page.getByRole("list", { name: "Inputs and outputs" }).getByText("Text: Lights when all four are held")).toHaveCount(1);
  // A press on button 1's cap gives the circuit the keys; then 1, 2 and 3 held leave the LED dark, and 4 lights it.
  const cap = at(2, 2);
  await click(page, cap);
  await expect(status(page)).toContainText("The circuit has the keys: 1, 2, 3, 4 hold buttons");
  for (const key of ["1", "2", "3"]) await page.keyboard.down(key);
  await expectStates(page, { "LED 1": 0 });
  await page.keyboard.down("4");
  await expectStates(page, { "LED 1": 1 });
  await page.keyboard.up("2");
  await expectStates(page, { "LED 1": 0 });
  for (const key of ["1", "3", "4"]) await page.keyboard.up(key);
  await page.keyboard.press("Escape");

  // Saved to a file and opened again: four inputs, the keys, the note, every button let go.
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Export" }).click();
  const file = await (await download).path();
  await openTab(page, "Projects");
  await page.getByRole("button", { name: "New circuit" }).click();
  await expect(status(page)).toContainText("No circuit");
  await page.locator('[data-testid="import-file"]').setInputFiles(file);
  await expect(status(page)).toContainText("Settled");
  await expect(page.getByRole("list", { name: "Inputs and outputs" }).getByText("Text: Lights when all four are held")).toHaveCount(1);
  for (const n of [1, 2, 3, 4]) await expect(readout(page, `Push button ${n}`)).toHaveText(`Push button ${n}: let go`);
  await expectStates(page, { "LED 1": 0 });
  const after = await grid(page);
  await click(page, after(12, 5)); // the gate's body
  await expect(page.getByRole("textbox", { name: "Inputs" })).toHaveValue("4");
  await click(page, after(0.5, 18.5)); // button 4's corner, off its cap: selects without holding
  await expect(page.getByRole("textbox", { name: "Key" })).toHaveValue("4");
});

test("a sheet's notes are listed in the Notes panel, and choosing one shows it at 100% without changing the selection (ADR 0039)", async ({ page }) => {
  const document = {
    format: "clockyard",
    version: 13,
    metadata: { name: "Far", createdAt: "2026-11-22T00:00:00Z", modifiedAt: "2026-11-22T00:00:00Z" },
    circuit: {
      components: [{ id: "s", kind: "switch", position: { x: 0, y: 0 }, rotation: 0, props: {} }],
      junctions: [],
      wires: [],
      notes: [
        { id: "far", position: { x: 120, y: 80 }, text: "Far away\nwhere nothing is" },
        { id: "near", position: { x: 4, y: 0 }, text: "Near" },
      ],
    },
    definitions: [],
  };
  await page.goto("/simulator/");
  await page.locator('[data-testid="import-file"]').setInputFiles({ name: "far.clockyard.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(document)) });
  await expect(status(page)).toContainText("Settled");
  const at = await grid(page);
  await click(page, at(1, 1)); // the switch, selected (and toggled)
  const list = page.getByRole("list", { name: "On this sheet" });
  await expect(list.getByRole("button")).toHaveText(["Near", "Far away"]);
  // From the keyboard, as from a click.
  await list.getByRole("button", { name: "Far away" }).focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("main", { name: "Circuit canvas" })).toHaveAttribute("data-view", `${16 - 120 * 16} ${16 - 80 * 16} 1`);
  await expect(page.getByText("Showing Far away.")).toBeAttached();
  // The inspector still shows the switch.
  await expect(page.getByRole("textbox", { name: "Label" })).toBeVisible();
});

for (const name of ["reference-cpu", "reference-cpu-2", "reference-cpu-3", "reference-cpu-4"]) {
  test(`${name} opens framed at 25% or more, and each region's note shows the whole region at 100% (ADR 0039)`, async ({ page }) => {
    const document = JSON.parse(readFileSync(example(name), "utf8")) as CircuitDocument;
    await page.goto("/simulator/");
    const host = page.getByRole("main", { name: "Circuit canvas" });
    const view = async () => ((await host.getAttribute("data-view")) ?? "").split(" ").map(Number);
    await page.locator('[data-testid="import-file"]').setInputFiles(example(name));
    await expect(status(page)).toContainText("Settled");
    // Framing never goes under 25% (it clamps there), so above it means the whole sheet fits.
    expect((await view())[2]).toBeGreaterThan(0.25);
    const box = await host.boundingBox();
    const list = page.getByRole("list", { name: "On this sheet" });
    expect(document.circuit.notes.length).toBeGreaterThanOrEqual(8);
    for (const note of document.circuit.notes) {
      const title = note.text.split("\n")[0] ?? "";
      await list.getByRole("button", { name: title, exact: true }).click();
      await expect(page.getByText(`Showing ${title}.`)).toBeAttached();
      // At 100%, the note one cell in from the canvas's top left (as viewShowing sets it).
      const [x0, y0] = [CELL * (1 - note.position.x), CELL * (1 - note.position.y)];
      await expect(host).toHaveAttribute("data-view", `${x0} ${y0} 1`);
      // The region, 44 by 40 cells from its note's corner, ends inside the canvas.
      expect(x0 + (note.position.x + 44) * CELL).toBeLessThanOrEqual(box?.width ?? 0);
      expect(y0 + (note.position.y + 40) * CELL).toBeLessThanOrEqual(box?.height ?? 0);
    }
  });
}

test("the program editor marks the word at the ROM's address, which moves on after each fetch (ADR 0039)", async ({ page }) => {
  await page.goto("/simulator/");
  await page.locator('[data-testid="import-file"]').setInputFiles(example("reference-cpu"));
  await expect(counter(page)).toHaveText("Cycle 0, clock low");
  const at = await grid(page);
  const inspector = page.getByRole("complementary", { name: "Inspector" });
  await click(page, at(104.5, 29)); // the program ROM at (102,27)
  await inspector.getByLabel("Assembly", { exact: true }).fill("LDI 5\nADI 3\nOUT\nHLT");
  await page.getByRole("button", { name: "Assemble", exact: true }).click();
  const marked = inspector.getByRole("region", { name: "Disassembly" }).locator('[aria-current="true"]');
  await expect(counter(page)).toHaveText("Cycle 0, clock low");
  await expect(marked).toHaveText(/^00 {2}LDI 5$/);
  // Two cycles an instruction: its fetch moves PC on, so the mark moves after the fetch, then stays for the execute.
  for (const [cycle, row] of [
    [1, "01  ADI 3"],
    [2, "01  ADI 3"],
    [3, "02  OUT"],
    [4, "02  OUT"],
  ] as const) {
    await page.getByRole("button", { name: "Step", exact: true }).click();
    await expect(counter(page)).toHaveText(`Cycle ${cycle}, clock low`);
    await expect(marked).toHaveText(row);
  }
  // A jump far down the listing: the box scrolls to the marked row; the inspector around it does not.
  await inspector.getByLabel("Assembly", { exact: true }).fill(["JMP 40", ...Array<string>(39).fill("NOP"), "HLT"].join("\n"));
  await page.getByRole("button", { name: "Assemble", exact: true }).click();
  await page.getByRole("button", { name: "Reset", exact: true }).click();
  await expect(counter(page)).toHaveText("Cycle 0, clock low");
  const listing = inspector.getByRole("region", { name: "Disassembly" });
  const inspectorTop = await inspector.evaluate((e) => e.scrollTop);
  for (let i = 0; i < 2; i++) await page.getByRole("button", { name: "Step", exact: true }).click();
  await expect(marked).toHaveText(/^28 {2}HLT$/);
  await expect.poll(() => listing.evaluate((e) => e.scrollTop)).toBeGreaterThan(0);
  expect(await inspector.evaluate((e) => e.scrollTop)).toBe(inspectorTop);
});

test("the readout lists each memory's address and word, and a screen's lit pixels (ADR 0040)", async ({ page }) => {
  await page.goto("/simulator/");
  await page.locator('[data-testid="import-file"]').setInputFiles(example("catch"));
  await expect(counter(page)).toHaveText("Cycle 0, clock low");
  await expect(readout(page, "ROM Program")).toHaveText(/^ROM Program: address 0 \(0x00\), word \d+ \(0x[0-9A-F]{4}\)$/);
  await expect(readout(page, "RAM Data")).toHaveText(/^RAM Data: address \d+ \(0x[0-9A-F]{2}\), data \d+ \(0x[0-9A-F]{2}\)$/);
  await expect(readout(page, "Screen")).toHaveText(/^Screen: \d+ of \d+ pixels on$/);
  // Stepping moves the program on: the ROM's address follows the PC.
  await page.getByRole("button", { name: "Step", exact: true }).click();
  await page.getByRole("button", { name: "Step", exact: true }).click();
  await expect(readout(page, "ROM Program")).toHaveText(/^ROM Program: address [1-9]\d* \(0x[0-9A-F]{2}\)/);
});

test("rough edges (ADR 0040): Make component on one gate gives a chip clear of the rest, and a bench challenge reads in paragraphs", async ({ page }) => {
  await page.goto("/simulator/");
  const at = await grid(page);
  const inspector = page.getByRole("complementary", { name: "Inspector" });
  // An AND between two switches and an LED, and a NOT left one cell below it.
  await page.keyboard.press("s");
  await click(page, at(1, 1)); // switch at (0,0)
  await page.keyboard.press("s");
  await click(page, at(1, 5)); // switch at (0,4)
  await page.keyboard.press("a");
  await click(page, at(8, 2)); // AND at (6,0)
  await page.keyboard.press("l");
  await click(page, at(13, 2)); // LED at (12,1)
  await page.keyboard.press("n");
  await click(page, at(7.5, 6)); // NOT at (6,5)
  await drag(page, at(2, 1), at(6, 1));
  await drag(page, at(2, 5), at(6, 3));
  await drag(page, at(10, 2), at(12, 2));
  await click(page, at(8, 2)); // the AND alone
  await expect(inspector).toContainText("1 part selected.");
  await inspector.getByRole("textbox", { name: "Name of the new component" }).fill("Gate");
  await inspector.getByRole("button", { name: "Make component" }).click();
  await expect(inspector.getByRole("textbox", { name: "Component name" })).toHaveValue("Gate");
  // The switches stay on the sheet, and the chip keeps clear of the NOT: each is picked where it is.
  await expect(readout(page, "Switch 1")).toHaveCount(1);
  await click(page, at(7.5, 6));
  await expect(inspector).toContainText("NOT");
  await click(page, at(8, 2));
  await expect(inspector.getByRole("textbox", { name: "Component name" })).toHaveValue("Gate");

  // Challenge 10's text is in paragraphs, its opcodes one to a line.
  await openTab(page, "Learn");
  await challenges(page).getByRole("button", { name: "10. CPU" }).click();
  const paragraphs = challenge(page).locator(".challenge-text");
  await expect(paragraphs.first()).toContainText("Build a CPU that runs programs");
  expect(await paragraphs.count()).toBeGreaterThan(4);
  await expect(challenge(page).getByText(/^The opcodes:/)).toContainText("0 NOP: nothing");
});

test("challenges 13 to 15, 17 and 19: each starter fails and each solution passes (ADRs 0041, 0046 and 0050)", async ({ page }) => {
  await page.goto("/simulator/");
  for (const [button, name, title, steps, failure] of [
    ["13. Instruction decoder", "13-decoder", "Instruction decoder", 256, /^Step 241 of 256 failed\. With hi = /],
    ["14. Shifter", "14-shifter", "Shifter", 512, /^Step 2 of 512 failed\. With A = 1, right = 0: /],
    ["15. Stack", "15-stack", "Stack", 115, /^Step 6 of 115 failed\. .*sp should be 1 but is 0\.$/],
    // Nothing is wired to the starter's q, which reads ground: 0, not Z.
    ["17. Register file", "17-register-file", "Register file", 66, /^Step 8 of 66 failed\. .*q should be 60 but is 0\.$/],
    ["19. 16-bit ALU", "19-alu16", "16-bit ALU", 61, /^Step 1 of 61 failed\. With A = 255, B = 1, sub = 0, high = 0: Y should be 256 but is 0\.$/],
  ] as const) {
    await openTab(page, "Learn");
    await challenges(page).getByRole("button", { name: button }).click();
    await challenge(page).getByRole("button", { name: "Check" }).click();
    await expect(checked(page)).toHaveText(failure);
    await page.locator('[data-testid="import-file"]').setInputFiles(solution(name));
    await expect(page.getByLabel("Project name")).toHaveValue(`${title}: solution`);
    await challenge(page).getByRole("button", { name: "Check" }).click();
    await expect(checked(page)).toHaveText(`Passed, ${steps} of ${steps} steps.`);
  }
});

test("challenge 17: a read decoder that enables two buffers shows its X in hex at the pin's width (ADR 0046)", async ({ page }) => {
  // Line 0 of the read decoder also enables R1's buffer: reading R0 (0x3C) and R1 (0xA5, written at step 5) together, both nibbles have bits that differ.
  const document = JSON.parse(readFileSync(solution("17-register-file"), "utf8")) as CircuitDocument;
  const file = document.definitions?.find((d) => d.id === "regfile");
  const wire = file?.circuit.wires.find((w) => "component" in w.to && w.to.component === "t1" && w.to.port === "en");
  if (!wire) throw new Error("the solution's register file has a wire to t1.en");
  wire.from = { component: "rd0", port: "out" };
  await page.goto("/simulator/");
  const buffer = Buffer.from(JSON.stringify(document));
  await page.locator('[data-testid="import-file"]').setInputFiles({ name: "17-two-buffers.clockyard.json", mimeType: "application/json", buffer });
  await expect(page.getByLabel("Project name")).toHaveValue("Register file: solution");
  await openTab(page, "Learn");
  await challenge(page).getByRole("button", { name: "Check" }).click();
  await expect(checked(page)).toHaveText("Step 8 of 66 failed. With clk = 1, we = 1, wsel = 2, rsel = 0, d = 90: q should be 60 but is 0xXX.");
});

test("challenge 16: the starter never halts, and the reference drawing passes every run on Reference CPU 2 (ADR 0041)", async ({ page }) => {
  test.slow();
  await page.goto("/simulator/");
  await openTab(page, "Learn");
  await challenges(page).getByRole("button", { name: "16. Drawing" }).click();
  await expect(challenge(page)).toContainText("Write a program for Reference CPU 2 that draws");
  await challenge(page).getByRole("button", { name: "Check" }).click();
  await expect(checked(page)).toHaveText("Run 1 pixel, step 2 of 3 failed. With key = 1: halt should be 1 but is 0; screen byte 0 should be 128 but is 0.", BENCH_CHECK);

  await page.locator('[data-testid="import-file"]').setInputFiles(solution("16-drawing"));
  await expect(page.getByLabel("Project name")).toHaveValue("Drawing: solution");
  await challenge(page).getByRole("button", { name: "Check" }).click();
  await expect(checked(page)).toHaveText("Passed all 5 runs, 15 steps: 1 pixel; 2 pixels; 7 pixels; 8 pixels; 16 pixels.", BENCH_CHECK);
});

test("challenge 18: the starter never halts, and the reference table passes every run on Reference CPU 3 (ADR 0046)", async ({ page }) => {
  test.slow();
  await page.goto("/simulator/");
  await openTab(page, "Learn");
  await challenges(page).getByRole("button", { name: "18. Table" }).click();
  await expect(challenge(page)).toContainText("Write a program for Reference CPU 3 that fills a table");
  await challenge(page).getByRole("button", { name: "Check" }).click();
  await expect(checked(page)).toHaveText("Run 1 term, step 2 of 3 failed. With key = 1: halt should be 1 but is 0; RAM byte 0 should be 1 but is 0.", BENCH_CHECK);

  await page.locator('[data-testid="import-file"]').setInputFiles(solution("18-table"));
  await expect(page.getByLabel("Project name")).toHaveValue("Table: solution");
  await challenge(page).getByRole("button", { name: "Check" }).click();
  await expect(checked(page)).toHaveText("Passed all 5 runs, 15 steps: 1 term; 2 terms; 3 terms; 13 terms; 32 terms.", BENCH_CHECK);
});

test("challenge 20: the starter never halts, and the reference sequence passes every run on Reference CPU 4 (ADR 0050)", async ({ page }) => {
  test.slow();
  await page.goto("/simulator/");
  await openTab(page, "Learn");
  await challenges(page).getByRole("button", { name: "20. Collatz" }).click();
  await expect(challenge(page)).toContainText("Write a program for Reference CPU 4 that writes a sequence");
  await challenge(page).getByRole("button", { name: "Check" }).click();
  await expect(checked(page)).toHaveText("Run from 1, step 2 of 3 failed. With key = 1: halt should be 1 but is 0; RAM word 0x0100 should be 1 but is 0.", BENCH_CHECK);

  await page.locator('[data-testid="import-file"]').setInputFiles(solution("20-collatz"));
  await expect(page.getByLabel("Project name")).toHaveValue("Collatz: solution");
  await challenge(page).getByRole("button", { name: "Check" }).click();
  await expect(checked(page)).toHaveText("Passed all 6 runs, 18 steps: from 1; from 2; from 7; from 39; from 135; from 255.", BENCH_CHECK);
});

/** A ROM of 2 words of 8 bits at (4,0), its address on switch A and its word on LED Q, with `props` on the ROM. */
const romBench = (props: Record<string, unknown> = {}, instructionSets?: unknown[]) => ({
  name: "rom.clockyard.json",
  mimeType: "application/json",
  buffer: Buffer.from(
    JSON.stringify({
      format: "clockyard",
      version: 16,
      metadata: { name: "ROM bench", createdAt: "2026-12-31T00:00:00Z", modifiedAt: "2026-12-31T00:00:00Z" },
      circuit: {
        components: [
          { id: "a", kind: "switch", position: { x: 0, y: 1 }, rotation: 0, props: { label: "A" } },
          { id: "rom", kind: "rom", position: { x: 6, y: 0 }, rotation: 0, props: { width: 8, addressWidth: 1, label: "Program", ...props } },
          { id: "q", kind: "led", position: { x: 14, y: 1 }, rotation: 0, props: { label: "Q", width: 8 } },
        ],
        junctions: [],
        wires: [
          { id: "w1", from: { component: "a", port: "out" }, to: { component: "rom", port: "addr" } },
          { id: "w2", from: { component: "rom", port: "out" }, to: { component: "q", port: "in" } },
        ],
      },
      definitions: [],
      ...(instructionSets && { instructionSets }),
    }),
  ),
});
const TINY = "NOP = 0000 ----\nLDI n = 0001 nnnn\nJMP n = 01nn nnnn";
const tinySet = { id: "tiny", name: "Tiny", width: 8, text: TINY };
/** The program part's inspector, once `file` is open and the ROM selected. */
async function openRom(page: Page, file: ReturnType<typeof romBench>) {
  await page.locator('[data-testid="import-file"]').setInputFiles(file);
  await expect(readout(page, "LED Q")).toHaveText(/0x/);
  const at = await grid(page);
  await click(page, at(8.5, 1.5));
  const inspector = page.getByRole("complementary", { name: "Inspector" });
  return {
    set: inspector.getByLabel("Instruction set", { exact: true }),
    source: inspector.getByLabel("Assembly", { exact: true }),
    listing: inspector.getByRole("region", { name: "Disassembly" }),
    contents: inspector.getByLabel("Contents", { exact: true }),
    hint: inspector.getByRole("status"),
    sets: inspector.getByRole("button", { name: "Instruction sets…" }),
    assemble: inspector.getByRole("button", { name: "Assemble", exact: true }),
    inspector,
    at,
    dialog: page.getByRole("dialog"),
  };
}

test("an instruction set of one's own: described by keyboard, its program runs from an 8-bit ROM, and both survive export and import (ADR 0053)", async ({ page }) => {
  await page.goto("/simulator/");
  const rom = await openRom(page, romBench());
  await expect(rom.set.locator("option")).toHaveText(["None"]);
  await expect(rom.source).toHaveCount(0);
  await rom.sets.press("Enter");
  await expect(rom.dialog).toContainText("What a word does is decided by your circuit.");
  await rom.dialog.getByRole("button", { name: "New instruction set" }).press("Enter");
  await page.keyboard.press("Tab");
  await page.keyboard.press("Control+A");
  await page.keyboard.type("Tiny");
  await page.keyboard.press("Tab");
  await expect(rom.dialog.getByLabel("Word width")).toBeFocused();
  await expect(rom.dialog.getByLabel("Word width")).toHaveValue("8");
  await page.keyboard.press("Tab");
  await page.keyboard.press("Control+A");
  // One mistake of form and one word that is two instructions: refused, and nothing is saved.
  await page.keyboard.type("NOP = 0000 ----\nLDI n = 0001 nnn\nHLT = 0000 1111");
  await page.keyboard.press("Tab");
  await page.keyboard.press("Enter");
  const alert = rom.dialog.getByRole("alert");
  await expect(alert).toContainText("Line 2: LDI has 7 bits, not 8");
  await expect(alert).toContainText("Line 3: HLT shares words with NOP on line 1: 0x0F would be both");
  await expect(rom.set.locator("option")).toHaveText(["None"]);
  await page.keyboard.press("Shift+Tab");
  await page.keyboard.press("Control+A");
  await page.keyboard.type(TINY);
  await expect(alert).toHaveCount(0);
  await page.keyboard.press("Tab");
  await page.keyboard.press("Enter");
  await expect(rom.dialog).toContainText("Tiny saved, and chosen for this ROM.");
  await page.keyboard.press("Escape");
  await expect(rom.dialog).toHaveCount(0);

  await expect(rom.set.locator("option:checked")).toHaveText("Tiny");
  await rom.source.fill("LDI 5\nend: JMP end\nNOP");
  await rom.assemble.press("Enter");
  await expect(rom.inspector.getByRole("alert")).toHaveText("Line 3: more than 2 instructions: the program ROM holds 2");
  await rom.source.fill("LDI 5\nend: JMP end");
  await rom.assemble.press("Enter");
  await expect(rom.hint).toHaveText("Assembled 2 words.");
  await expect(rom.listing).toContainText("1  JMP 1");
  await expect(readout(page, "LED Q")).toHaveText("LED Q: 21 (0x15)");
  await click(page, rom.at(1, 2)); // switch A
  await expect(readout(page, "LED Q")).toHaveText("LED Q: 65 (0x41)");

  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Export" }).click();
  const file = await (await download).path();
  await openTab(page, "Projects");
  await page.getByRole("button", { name: "New circuit" }).click();
  await expect(status(page)).toContainText("No circuit");
  const again = await openRom(page, { ...romBench(), buffer: readFileSync(file) });
  await expect(again.set.locator("option:checked")).toHaveText("Tiny");
  await expect(again.source).toHaveValue("LDI 5\nend: JMP end");
  await expect(again.contents).toHaveValue(/^0x15 0x41/);
  await expect(again.hint).toContainText("Assembly in Tiny, a set of your own");
  await again.assemble.click();
  await expect(again.hint).toHaveText("Assembled 2 words.");
  await expect(again.contents).toHaveValue(/^0x15 0x41/);
  await expect(readout(page, "LED Q")).toHaveText("LED Q: 21 (0x15)");
});

test("changing an instruction set changes no word: the listing, errors and note follow it at once, and a set in use stays (ADR 0053)", async ({ page }) => {
  await page.goto("/simulator/");
  const rom = await openRom(page, romBench({ isa: "set:tiny" }, [tinySet]));
  await rom.source.fill("LDI 5\nJMP 1");
  await rom.assemble.click();
  await expect(rom.hint).toHaveText("Assembled 2 words.");
  await expect(rom.listing).toContainText("0  LDI 5");
  // Edited straight after Assemble, with the ROM still selected: LDI moves to another opcode.
  const edit = async (from: string, to: string) => {
    await rom.dialog.getByRole("button", { name: "Edit Tiny" }).click();
    const table = rom.dialog.getByLabel("Instructions");
    await table.fill((await table.inputValue()).replace(from, to));
    await rom.dialog.getByRole("button", { name: "Save" }).click();
  };
  await rom.sets.click();
  await edit("LDI n = 0001", "LDI n = 0010");
  await expect(rom.dialog).toContainText("Tiny saved. No ROM's words were changed: assemble again the programs that use it, in the main circuit.");
  // In use, so it cannot go.
  await rom.dialog.getByRole("button", { name: "Delete Tiny" }).click();
  await expect(rom.dialog).toContainText("Tiny is still used by a ROM in the main circuit. Choose another instruction set there first.");
  await rom.dialog.getByRole("button", { name: "Close" }).click();
  await expect(rom.contents).toHaveValue(/^0x15 0x41/);
  await expect(rom.listing).toContainText("0  ; 0x15");
  await expect(rom.hint).toHaveText("The words no longer match this source: they were edited directly, or the instruction set was changed. Assemble to write them again.");
  await rom.assemble.click();
  await expect(rom.hint).toHaveText("Assembled 2 words.");
  await expect(rom.contents).toHaveValue(/^0x25 0x41/);

  // Errors from the old table go with it.
  await rom.source.fill("LDA 5");
  await rom.assemble.click();
  await expect(rom.inspector.getByRole("alert")).toHaveText("Line 1: unknown instruction LDA");
  await rom.sets.click();
  await edit("LDI n", "LDA n");
  await rom.dialog.getByRole("button", { name: "Close" }).click();
  await expect(rom.inspector.getByRole("alert")).toHaveCount(0);
  await expect(rom.listing).toContainText("0  LDA 5");

  // Closing with something typed asks first, by Escape as well.
  await rom.sets.click();
  await rom.dialog.getByRole("button", { name: "Edit Tiny" }).click();
  await rom.dialog.getByLabel("Name").fill("Other");
  // Asked every time: a browser lets a page refuse only its first own Escape.
  let asked = 0;
  const refuse = (d: Dialog) => {
    asked++;
    void d.dismiss();
  };
  page.on("dialog", refuse);
  for (let i = 0; i < 4; i++) await page.keyboard.press("Escape");
  page.off("dialog", refuse);
  expect(asked).toBe(4);
  await expect(rom.dialog.getByLabel("Name")).toHaveValue("Other");
  page.once("dialog", (d) => void d.accept());
  await rom.dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(rom.dialog.getByRole("button", { name: "Edit Tiny" })).toBeVisible();
  await rom.dialog.getByRole("button", { name: "Close" }).click();

  // Freed, it can be deleted, and undo does not bring the ROM's choice back.
  await rom.set.selectOption({ label: "None" });
  await rom.sets.click();
  page.once("dialog", (d) => void d.accept());
  await rom.dialog.getByRole("button", { name: "Delete Tiny" }).click();
  await expect(rom.dialog).toContainText("This project has none of its own.");
  await rom.dialog.getByRole("button", { name: "Close" }).click();
  await expect(rom.set.locator("option")).toHaveText(["None"]);
});

test("a ROM whose width is not its set's, and a faulty table from a file, are neither assembled nor listed, and say why (ADR 0053)", async ({ page }) => {
  await page.goto("/simulator/");
  const program = { data: [0x15], source: "LDI 5" };
  const rom = await openRom(page, romBench({ ...program, isa: "set:tiny" }, [tinySet, { ...tinySet, id: "two", text: "NOP = 0000 0000" }, { ...tinySet, id: "wide", name: "Wide", width: 12 }]));
  // Two sets with one name are told apart, and one for another width is not offered.
  await expect(rom.set.locator("option")).toHaveText(["None", "Tiny (1)", "Tiny (2)"]);
  await expect(rom.listing).toContainText("0  LDI 5");
  const width = rom.inspector.getByRole("textbox", { name: "Width", exact: true });
  await width.fill("16");
  await width.press("Enter");
  await expect(rom.inspector.getByText("Tiny (1) is for 8-bit ROMs, and this one is 16 bits wide: its program is kept, but neither assembled nor listed.")).toBeVisible();
  await expect(rom.set.locator("option")).toHaveText(["Reference CPU 1 and 2", "Reference CPU 3", "Reference CPU 4", "Tiny (1) (8-bit)"]);
  await expect(rom.source).toHaveCount(0);
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(rom.source).toHaveValue("LDI 5");

  const faulty = await openRom(page, romBench({ ...program, isa: "set:tiny" }, [{ ...tinySet, text: "LDI n = 0001 nnnn\nwhat?" }]));
  await expect(faulty.inspector.getByRole("alert")).toContainText("The table of Tiny has errors");
  await expect(faulty.inspector.getByRole("alert")).toContainText("Line 2: there is no =: write the instruction, =, then its bits");
  await expect(faulty.assemble).toHaveCount(0);
  await faulty.sets.click();
  await faulty.dialog.getByRole("button", { name: "Edit Tiny" }).click();
  await faulty.dialog.getByLabel("Instructions").fill("LDI n = 0001 nnnn");
  await faulty.dialog.getByRole("button", { name: "Save" }).click();
  await faulty.dialog.getByRole("button", { name: "Close" }).click();
  await expect(faulty.listing).toContainText("0  LDI 5");
  await expect(faulty.contents).toHaveValue(/^0x15/);
});

test("two files with different sets of one name: a component brings its own, and each ROM keeps its meaning (ADR 0053)", async ({ page }) => {
  await page.goto("/simulator/");
  const rom = await openRom(page, romBench({ data: [0x15], source: "LDI 5", isa: "set:tiny" }, [tinySet]));
  await expect(rom.listing).toContainText("0  LDI 5");
  // The other file: the same ID and name, but 0001 is another instruction there, in a component's ROM.
  const other = JSON.parse(romBench({ data: [0x15], source: "OUT 5", isa: "set:tiny" }, [{ ...tinySet, text: "OUT n = 0001 nnnn" }]).buffer.toString()) as CircuitDocument;
  other.definitions = [{ id: "prog", name: "Program", circuit: other.circuit }];
  other.circuit = { components: [], junctions: [], wires: [], notes: [] };
  const parts = page.getByRole("complementary", { name: "Parts" });
  await parts.getByRole("button", { name: "Add components…" }).click();
  const add = page.getByRole("dialog", { name: "Add components" });
  await add.locator('[data-testid="components-file"]').setInputFiles({ name: "other.clockyard.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(other)) });
  await add.getByRole("checkbox", { name: "Program" }).check();
  await add.getByRole("button", { name: "Add", exact: true }).click();
  await expect(add).toContainText("Added Program.");
  await add.getByRole("button", { name: "Close" }).click();
  // The ROM here reads as before, and the two sets are told apart.
  await expect(rom.set.locator("option")).toHaveText(["None", "Tiny", "Tiny 2"]);
  await expect(rom.set.locator("option:checked")).toHaveText("Tiny");
  await expect(rom.listing).toContainText("0  LDI 5");
  // The added one, on its own sheet, is read with the set it came with.
  await parts.locator(".chip-list").getByRole("button", { name: "Program", exact: true }).click();
  await click(page, rom.at(8, 14));
  await rom.inspector.getByRole("button", { name: "Edit component" }).click();
  await expect(readout(page, "LED Q")).toHaveText("LED Q: 21 (0x15)");
  await click(page, rom.at(8.5, 1.5));
  await expect(rom.set.locator("option:checked")).toHaveText("Tiny 2");
  await expect(rom.listing).toContainText("0  OUT 5");
});

test("an answer that comes after the ROM or the form changed writes nothing, and a typed program outlives a change of width (ADR 0053)", async ({ page }) => {
  // Holds back what is asked of the assembler, as a long check in the same worker would.
  await page.addInitScript(() => {
    const held: (() => void)[] = [];
    let holding = false;
    const post = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function (this: Worker, message: { type: string }) {
      if (holding && (message.type === "assemble" || message.type === "checkTable")) held.push(() => post.call(this, message));
      else post.call(this, message);
    };
    Object.assign(window, {
      hold: () => (holding = true),
      release: () => {
        holding = false;
        for (const send of held.splice(0)) send();
      },
    });
  });
  const hold = () => page.evaluate(() => (window as unknown as { hold: () => void }).hold());
  const release = () => page.evaluate(() => (window as unknown as { release: () => void }).release());
  await page.goto("/simulator/");
  const rom = await openRom(page, romBench({ data: [0x15], source: "LDI 5", isa: "set:tiny" }, [tinySet]));
  const width = rom.inspector.getByRole("textbox", { name: "Width", exact: true });
  const setWidth = async (bits: string) => {
    await width.fill(bits);
    await width.press("Enter");
  };
  // The width changes before the answer: the words were for the old one.
  await rom.source.fill("LDI 7\nLDI 8");
  await hold();
  await rom.assemble.click();
  await setWidth("16");
  await release();
  await expect(rom.inspector.getByText(/is for 8-bit ROMs/)).toBeVisible();
  await setWidth("8");
  // What was typed is still there, and its listing answers after anything held: the words are the old ones.
  await expect(rom.source).toHaveValue("LDI 7\nLDI 8");
  await expect(rom.listing).toContainText("0  LDI 5");
  await expect(rom.hint).toContainText("Assembly in Tiny");
  await expect(rom.contents).toHaveValue(/^0x15$/);

  // Save, then Cancel before the answer: not saved. While it is checked, the form cannot be changed.
  await rom.sets.click();
  await rom.dialog.getByRole("button", { name: "Edit Tiny" }).click();
  const table = rom.dialog.getByLabel("Instructions");
  await table.fill("OUT n = 0001 nnnn");
  await hold();
  await rom.dialog.getByRole("button", { name: "Save" }).click();
  await expect(rom.dialog.getByRole("button", { name: "Checking…" })).toBeVisible();
  await expect(table).not.toBeEditable();
  page.once("dialog", (d) => void d.accept());
  await rom.dialog.getByRole("button", { name: "Cancel" }).click();
  await release();
  await rom.dialog.getByRole("button", { name: "Edit Tiny" }).click();
  await expect(table).toHaveValue(TINY);
  await rom.dialog.getByRole("button", { name: "Save" }).click();
  await expect(rom.dialog).toContainText("Tiny saved.");
  await rom.dialog.getByRole("button", { name: "Close" }).click();
  await expect(rom.listing).toContainText("0  LDI 5");
});

test("with no engine, a program in one's own set can still be read, and saving a set says why it cannot be checked (ADR 0053)", async ({ page }) => {
  await page.route("**/*.wasm*", (route) => route.abort());
  await page.goto("/simulator/");
  await page.locator('[data-testid="import-file"]').setInputFiles(romBench({ data: [0x15], source: "LDI 5", isa: "set:tiny" }, [tinySet]));
  await expect(page.getByLabel("Project name")).toHaveValue("ROM bench");
  const at = await grid(page);
  await click(page, at(8.5, 1.5));
  const inspector = page.getByRole("complementary", { name: "Inspector" });
  await expect(inspector.getByLabel("Assembly", { exact: true })).toHaveValue("LDI 5");
  await expect(inspector.getByRole("region", { name: "Disassembly" })).toContainText("Not available: the engine is not running.");
  await inspector.getByRole("button", { name: "Instruction sets…" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "Edit Tiny" }).click();
  await dialog.getByLabel("Name").fill("Small");
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(dialog.getByRole("alert")).toContainText("Could not check the table");
  await expect(dialog.getByLabel("Name")).toHaveValue("Small");
});

/** The first computer, opened from the examples list. */
async function firstComputer(page: Page) {
  await page.goto("/simulator/");
  await openTab(page, "Learn");
  await page.getByRole("region", { name: "EXAMPLES" }).getByRole("button", { name: "First computer" }).click();
  await expect(readout(page, "LED Halted")).toHaveText("LED Halted: off");
  return JSON.parse(readFileSync(example("first-computer"), "utf8")) as CircuitDocument;
}
const nibble = (value: number) => `${value} (0x${value.toString(16).toUpperCase()})`;
async function runUntilHalted(page: Page, cycle: number, out: number) {
  await page.getByLabel("Speed").selectOption("1000");
  await page.getByLabel("Run until").selectOption({ label: "Until LED Halted lights" });
  await page.getByRole("button", { name: "Run", exact: true }).click();
  await expect(readout(page, "LED Halted")).toHaveText("LED Halted: on");
  // The rising edge lights it, and the run stops there.
  await expect(counter(page)).toHaveText(`Cycle ${cycle}, clock high`);
  await expect(readout(page, "LED OUT")).toHaveText(`LED OUT: ${nibble(out)}`);
}

test("the first computer counts to 15 and halts, and its five chips open as it runs, PC and A following each Step (ADR 0054)", async ({ page }) => {
  const { circuit } = await firstComputer(page);
  await runUntilHalted(page, 46, 15);
  await page.getByRole("button", { name: "Reset" }).click();
  const step = () => page.getByRole("button", { name: "Step", exact: true }).click();
  const open = async (id: string, name: string) => {
    await clickPart(page, circuit, id, 2);
    await expect(crumbs(page)).toContainText(`Main circuit›${name}Live`);
  };
  const leave = async () => {
    await crumbs(page).getByRole("button", { name: "Main circuit" }).click();
    await expect(crumbs(page)).toHaveCount(0);
  };
  // LDI 1, OUT, ADI 1, JNZ, then round again.
  await open("pc", "Program counter");
  for (const pc of [1, 2, 3, 1, 2, 3, 1]) {
    await step();
    await expect(readout(page, "LED pc")).toHaveText(`LED pc: ${nibble(pc)}`);
  }
  await leave();
  await open("acc", "Accumulator");
  await expect(readout(page, "LED a")).toHaveText(`LED a: ${nibble(3)}`);
  for (const a of [3, 4, 4, 4, 5]) {
    await step();
    await expect(readout(page, "LED a")).toHaveText(`LED a: ${nibble(a)}`);
  }
  await leave();
  // At the JNZ with A 5: Control jumps, the ALU passes the operand, and OUT still shows the 4 before.
  for (const [id, name, led, value] of [["ctl", "Control", "jump", "on"], ["alu", "ALU", "y", nibble(1)], ["out", "Output", "q", nibble(4)]] as const) {
    await open(id, name);
    await expect(readout(page, `LED ${led}`)).toHaveText(`LED ${led}: ${value}`);
    await leave();
  }
  await expect(counter(page)).toHaveText("Cycle 12, clock low");
});

test("the first computer's notes, followed: one control word and one line of the table add SBI, and it counts down to 0 (ADR 0054)", async ({ page }) => {
  const document = await firstComputer(page);
  const inspector = page.getByRole("complementary", { name: "Inspector" });
  await clickPart(page, document.circuit, "ctl");
  await inspector.getByRole("button", { name: "Edit component" }).click();
  await expect(crumbs(page)).toContainText("Control");
  await clickPart(page, sheetOf(document, "control"), "rom");
  const contents = inspector.getByLabel("Contents", { exact: true });
  await contents.fill(`${await contents.inputValue()} 0x07`);
  await contents.blur();
  await page.getByRole("button", { name: "Main circuit" }).click();
  await expect(crumbs(page)).toHaveCount(0);

  await clickPart(page, document.circuit, "rom");
  await inspector.getByRole("button", { name: "Instruction sets…" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "Edit First computer" }).click();
  const table = dialog.getByLabel("Instructions");
  await table.fill(`${(await table.inputValue()).trimEnd()}\nSBI n = 0111 nnnn`);
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(dialog).toContainText("First computer saved.");
  await dialog.getByRole("button", { name: "Close" }).click();
  await inspector.getByLabel("Assembly", { exact: true }).fill("LDI 9\nloop: OUT\nSBI 1\nJNZ loop\nOUT\nHLT");
  await inspector.getByRole("button", { name: "Assemble", exact: true }).click();
  await expect(inspector.getByRole("status")).toHaveText("Assembled 6 words.");
  await runUntilHalted(page, 29, 0);
});
