// The film's scenes. Each takes the beat `b` and draws; what lands when is in timeline.ts, what it says in data.ts.
import type { CSSProperties, ReactNode } from "react";
import { AbsoluteFill } from "remotion";
import { PartGlyph } from "../../apps/web/src/app/icons";
import { ADD, ADDER, FULL_OFF, FULL_ON, RESET, WORDS, cpuEnd, cpuOpen, cpuPlay, digits, gameAt, listing, scoreAt, words } from "./data";
import { Cursor, Mark, Transport, useSafe } from "./look";
import { clamp, cut, easeIn, easeInOut, easeOut, lerp, punch, ramp, ring, spring, type P } from "./motion";
import { CPU, Part, Region, REGIONS, Segments, Sheet, routeOf, routesOf, sheetOf, type State } from "./Sheet";
import { FRAMES_PER_BEAT, HITS, HOOK_HIT, TYPED, onFrame } from "./timeline";
import { BOX, Lid, Slab, Walls, World, camAt, plate, project, type Cam } from "./World";

const U = 16;
type Props = { b: number };
const over: CSSProperties = { position: "absolute", left: 0, top: 0, overflow: "visible" };
/** Things drawn on the plane, in cells times 16. */
const Plane = ({ children }: { children: ReactNode }) => (
  <svg width={1} height={1} style={over}>
    {children}
  </svg>
);
const line = (points: P[]) => `M${points.map((p) => `${p.x * U} ${p.y * U}`).join("L")}`;

/** The pulse: the 1 the film follows. `px` is its size on screen whatever the zoom. */
function Pulse({ at, k, px = 15, glow = 1 }: { at: P; k: number; px?: number; glow?: number }) {
  const r = (px * U) / k;
  return (
    <g transform={`translate(${at.x * U} ${at.y * U})`}>
      <circle r={r * 4.2} fill="url(#pulse)" opacity={0.75 * glow} />
      <circle r={r} fill="var(--signal-high)" />
    </g>
  );
}
export const Defs = () => (
  <svg width={0} height={0} style={{ position: "absolute" }}>
    <defs>
      <radialGradient id="pulse">
        <stop offset="0" stopColor="#ffb224" stopOpacity={0.75} />
        <stop offset="0.4" stopColor="#ffb224" stopOpacity={0.22} />
        <stop offset="1" stopColor="#ffb224" stopOpacity={0} />
      </radialGradient>
      <linearGradient id="trail" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0" stopColor="#ffb224" stopOpacity={0} />
        <stop offset="1" stopColor="#ffb224" stopOpacity={0.36} />
      </linearGradient>
    </defs>
  </svg>
);

/** A seven-segment part standing on its own, `width` pixels wide. */
function Digit({ bits, x, y, width, turn = 0 }: { bits: number; x: number; y: number; width: number; turn?: number }) {
  return (
    <svg viewBox="-5 -1 54 66" width={(width * 54) / 48} style={{ position: "absolute", left: x - (width * 5) / 48, top: y - width / 48, transform: `rotate(${turn}deg)`, overflow: "visible" }}>
      <rect width={48} height={64} rx={3} fill="var(--panel-raised)" stroke="var(--line-strong)" strokeWidth={1.5} />
      <Segments bits={bits} />
      <circle cy={32} r={4} fill="var(--bench)" stroke="var(--ink-muted)" strokeWidth={1.5} />
    </svg>
  );
}

/** The bench shows again behind a headline, so a circuit never runs through words. */
function Scrim({ on, lines = 1 }: { on: number; lines?: number }) {
  const { top, height } = useSafe();
  const edge = ((top + 40 + 140 * lines) / height) * 100;
  return on > 0 && <AbsoluteFill style={{ opacity: on, background: `linear-gradient(var(--bench) ${edge}%, #12151800 ${edge + 6}%)` }} />;
}

// --- The screen's picture up close ----------------------------------------------------------------------------------
/** The CPU's screen part is at (19, 8); its picture starts 2 right and half a cell down, 4 pixels to a cell. */
const SCREEN = { x: 21, y: 8.5 };
const laneX = (lane: number) => SCREEN.x + lane * 2 + 1;
const rowY = (row: number) => SCREEN.y + row / 4;
/** The paddle and the block as the screen shows them, with the weight the film gives them: `hit` squashes. */
function Bars({ paddle, block, row, hit = 0, trail = 0, sink = 0 }: { paddle: number; block: number; row: number; hit?: number; trail?: number; sink?: number }) {
  const [wide, flat] = [1 + 0.3 * hit, 1 - 0.55 * hit];
  const dip = 0.1 * sink;
  const [bw, bh] = [wide * U, 0.25 * flat * U];
  const bottom = Math.min(rowY(row + 1), rowY(31)) + dip;
  return (
    <Plane>
      {block >= 0 && trail > 0 && <rect x={laneX(block) * U - 8} y={(bottom - trail) * U} width={16} height={trail * U - bh} fill="url(#trail)" />}
      <rect x={laneX(paddle) * U - 16 - 1.2 * hit} y={(rowY(31) + dip) * U + 1.2 * hit} width={32 + 2.4 * hit} height={4 - 1.2 * hit} fill="var(--signal-high)" />
      {block >= 0 && <rect x={laneX(block) * U - bw / 2} y={bottom * U - bh} width={bw} height={bh} fill="var(--signal-high)" />}
    </Plane>
  );
}
const DARK = Array<number>(256).fill(0);

// --- 0 to 18: hook, question, black box, open -----------------------------------------------------------------------
const back = (points: P[]) => [...points].reverse();
/** From the digit back to the register that holds the score. */
const SOURCE = [...back(routeOf(CPU, "hexlowrom.out", "hexlow.seg")), ...back(routeOf(CPU, "hexsplit.f0", "hexlowrom.addr")), ...back(routeOf(CPU, "hex.q", "hexsplit.in"))];

function machineCam(b: number, tall: boolean): Cam {
  const hook: Cam = { x: 28, y: 16.375, k: 251, ax: 734, ay: tall ? 1205 : 1040 };
  const devices: Cam = { x: 29.5, y: 18.5, k: tall ? 34 : 33, ax: 540, ay: tall ? 985 : 790 };
  const slab: Cam = { x: 68, y: 63, k: tall ? 6.1 : 5.4, ax: 530, ay: tall ? 1150 : 1000, rx: 52, rz: -30 };
  const open: Cam = { ...slab, k: tall ? 8.2 : 8.6, ay: tall ? 1240 : 960, rx: 48, rz: -24 };
  return camAt(b, [
    { at: 0, ...hook },
    { at: HOOK_HIT, ...hook, k: 262, ease: (u) => u },
    { at: 3.8, ...hook, k: 256 },
    { at: 5.2, ...devices },
    { at: 6, ...devices, k: devices.k * 1.04, ease: (u) => u },
    { at: 7.5, ...slab },
    { at: 11.8, ...slab, k: slab.k * 1.06, rz: -38, ease: (u) => u },
    { at: 12.7, ...open, ease: (u) => easeOut(u, 4) },
    { at: 16.2, ...open, k: open.k * 1.06, rz: -20, ease: (u) => u },
    { at: 18, ...diveCam(18, 0, tall), ease: (u) => easeIn(u, 2.6) },
  ]);
}

export function Machine({ b }: Props) {
  const { tall } = useSafe();
  const cam = machineCam(b, tall);
  const roll = b < 4 ? -2.4 * spring(b, HOOK_HIT, 4, 0.35) * (1 - easeInOut(ramp(b, 3.6, 4.6))) : 0;
  const state = cpuOpen(Math.max(12, b));
  // The block: falls ever faster, hits, is squashed into the paddle.
  const fall = ramp(b, -0.7, HOOK_HIT);
  const landed = b >= HOOK_HIT;
  const row = landed ? 30 : 30 - (tall ? 17 : 13.5) * (1 - fall ** 1.9);
  const near = b < 5.2;
  // The box: walls snap up, the lid falls on them; later it is knocked away.
  const wall = b < 12 ? easeOut(ramp(b, 7.3, 7.7), 4) : 1 - easeIn(ramp(b, 12, 12.35), 2);
  const drop = ramp(b, 7.05, 8);
  const off = easeOut(ramp(b, 12, 13.1), 4);
  const gone = easeIn(ramp(b, 14.6, 16.4), 2);
  const beat = Math.floor(b);
  return (
    <>
      <World cam={{ ...cam, roll }}>
        {/* Nothing inside the closed box can be seen, and it is slow to draw. */}
        {b >= 8 && b < 12 ? <div style={plate} /> : <Slab state={state} screen={near ? DARK : state.screen} look={near ? "dark" : state.look} hide={near ? ["hexhigh", "hexlow"] : undefined} bare={b < 4.4 ? ["screen"] : undefined} />}
        {near && <Bars paddle={3} block={b < 2.32 ? 3 : -1} row={row} hit={landed ? clamp(1 - 0.75 * spring(b, 2.06, 4, 0.4)) * punch(b, 2, 3) : 0} trail={b < 2.32 ? 3.2 * (landed ? punch(b, 2, 9) : 0.35 + 0.65 * fall) : 0} sink={2.4 * ring(b, HOOK_HIT, 7, 9)} />}
        {b > 4.7 && b < 7.6 && (
          <Plane>
            <Pulse at={cut(SOURCE, easeInOut(ramp(b, 4.8, 7.4))).head} k={cam.k} px={b < 6 ? 15 : 11} />
          </Plane>
        )}
        {b > 16 && (
          <Plane>
            <Pulse at={{ x: 51, y: 98 }} k={cam.k} px={11 + 6 * punch(b, beat, 5)} />
          </Plane>
        )}
        {b > 7.3 && b < 12.4 && (
          <div style={{ position: "absolute", transformStyle: "preserve-3d", transform: `scale3d(1, 1, ${Math.max(0.001, wall)})` }}>
            <Walls light={b < 12 ? 0.55 + 0.45 * punch(b, beat, 4) : 1} at={lerp(0.24, 0.72, ramp(b, 8, 12))} />
          </div>
        )}
        {b > 7.05 && b < 16.4 && (
          <Lid
            z={b < 12 ? BOX + 150 * (1 - drop ** 2) + 5 * Math.abs(ring(b, 8, 4, 8)) + (b >= 9 ? (2.5 + 2 * (beat - 9)) * Math.abs(ring(b, beat, 3, 9)) : 0) : BOX + 44 * off + 5 * ramp(b, 12, 16) + 60 * gone}
            x={26 * off + 60 * gone}
            y={-66 * off - 5 * ramp(b, 12, 16) - 90 * gone}
            turn={`rotateX(${14 * off + 3 * ramp(b, 12, 16)}deg) rotateY(${-14 * off}deg) rotateZ(${-15 * off - 5 * ramp(b, 12, 16)}deg)`}
          />
        )}
      </World>
      <Scrim on={easeInOut(ramp(b, 4.2, 5)) * (1 - ramp(b, 6.6, 7.3)) + easeInOut(ramp(b, 16.6, 17.6))} lines={b < 10 ? 2 : 1} />
    </>
  );
}

// --- 18 to 24: the dive ---------------------------------------------------------------------------------------------
const FULL = sheetOf("full-adder");
const EIGHT = sheetOf("adder8");
/** Each level at rest, and the chip the next one is inside. */
const LEVELS = [
  { at: 18, rest: (tall: boolean): Cam => ({ x: 70, y: 100.5, k: 23.5, ax: 540, ay: tall ? 900 : 800 }), chip: { x: 74, y: 94 } },
  { at: 20, rest: (tall: boolean): Cam => ({ x: 21.5, y: 20, k: tall ? 22.5 : 15.5, ax: 540, ay: tall ? 1010 : 770 }), chip: { x: 20, y: 0 } },
  { at: 22, rest: (tall: boolean): Cam => ({ x: 18, y: 11.5, k: 26.5, ax: 540, ay: tall ? 900 : 800 }), chip: null },
];
const CHIP = { w: 4, h: 6 };
/** A chip is drawn this many frame-widths wide when the next level takes over: enough to cover the frame's height too. */
const COVER = 1.2;
const [W, H] = [1080, (tall: boolean) => (tall ? 1920 : 1350)];
function diveCam(b: number, n: number, tall: boolean): Cam {
  const { at, rest, chip } = LEVELS[n]!;
  const cam = rest(tall);
  const u = (b - at) / 2;
  const settle = 0.8 + 0.2 * easeOut(ramp(u, 0, 0.4)) + 0.05 * ramp(u, 0.2, 1);
  if (!chip) return { ...cam, k: cam.k * settle };
  const into = ramp(u, 0.62, 1);
  const full = (COVER * W) / CHIP.w / (cam.k * 1.05);
  const k = cam.k * settle * full ** easeIn(into, 2.2);
  const w = easeInOut(ramp(u, 0.55, 1));
  const c = { x: chip.x + CHIP.w / 2, y: chip.y + CHIP.h / 2 };
  const p = { x: cam.ax + (c.x - cam.x) * cam.k * settle, y: cam.ay + (c.y - cam.y) * cam.k * settle };
  return { ...c, k, ax: lerp(p.x, W / 2, w), ay: lerp(p.y, H(tall) / 2, w) };
}
/** Into the ALU goes the instruction's 1: through the multiplexer and the XOR to B. */
const TO_ALU = [{ x: 51, y: 98 }, ...routeOf(CPU, "bmux.out", "x8.a"), ...routeOf(CPU, "x8.out", "alu.b")];
const TO_FA0 = routeOf(EIGHT, "sb.f0", "fa0.b");

function Level({ n, b, tall }: { n: number; b: number; tall: boolean }) {
  const cam = diveCam(b, n, tall);
  const { at } = LEVELS[n]!;
  if (n === 2) return <Adder b={b} cam={cam} />;
  const head = cut(n === 0 ? TO_ALU : TO_FA0, easeInOut(ramp(b, at + 0.1, at + 1.5))).head;
  return (
    <World cam={cam} dots>
      {n === 0 ? (
        <Slab state={ADD} screen={DARK} look="add" edge={false} />
      ) : (
        <div style={{ position: "absolute", left: -2 * U, top: -2 * U }}>
          <Sheet circuit={EIGHT} state={ADDER} view={{ x: -2, y: -2, w: 50, h: 60 }} width={50 * U} grid={false} />
        </div>
      )}
      <Plane>
        <Pulse at={head} k={cam.k} />
      </Plane>
    </World>
  );
}

export function Dive({ b }: Props) {
  const { tall } = useSafe();
  const n = b < 20 ? 0 : 1;
  const cam = diveCam(b, n, tall);
  const { at, chip } = LEVELS[n]!;
  const u = (b - at) / 2;
  const box = { x: cam.ax - (CHIP.w / 2) * cam.k, y: cam.ay - (CHIP.h / 2) * cam.k, w: CHIP.w * cam.k, h: CHIP.h * cam.k };
  const s = box.w / (COVER * W);
  // The chip's face slides open like two doors, and the level inside is already there.
  const doors = 50 * (1 - easeInOut(ramp(u, 0.6, 0.78)));
  return (
    <>
      <Level n={n} b={b} tall={tall} />
      {chip && u > 0.6 && (
        <div style={{ position: "absolute", left: box.x, top: box.y, width: box.w, height: box.h, overflow: "hidden", clipPath: `inset(0 ${doors}% 0 ${doors}% round ${3 * (cam.k / U)}px)`, background: "var(--bench)" }}>
          <div style={{ position: "absolute", left: box.w / 2, top: box.h / 2, width: W, height: H(tall), transformOrigin: "0 0", transform: `scale(${s}) translate(${-W / 2}px, ${-H(tall) / 2}px)` }}>
            <Level n={n + 1} b={at + 2} tall={tall} />
          </div>
        </div>
      )}
      <Scrim on={1 - ramp(b, 21.7, 22)} />
    </>
  );
}

// --- 22 to 42: the full adder: seen, reduced to one gate, built again -----------------------------------------------
const ROUTES = routesOf(FULL);
const OTHERS = ["cin", "x2", "n1", "n2", "o", "s", "cout"];
const LAND: Record<string, number> = { x1: 33, a: 34, b: 35, x2: 38, s: 38, n1: 38.25, n2: 38.25, cin: 38.5, o: 38.5, cout: 38.5 };
const WIRED: Record<string, number> = { "w-a-x1": 36, "w-b-x1": 37 };
/** When the 1 runs along each wire: first as the dive arrives, then when the switch the viewer built is turned on. */
const RUN1: Record<string, [number, number]> = { "w-b-x1": [22.7, 25.9], "w-b-n1": [23, 26.4], "w-x1-x2": [26, 27.4], "w-x1-n2": [26, 28], "w-x2-s": [27.8, 28.8] };
const RUN2: Record<string, [number, number]> = { "w-b-x1": [39, 39.35], "w-b-n1": [39, 39.5], "w-x1-x2": [39.4, 39.7], "w-x1-n2": [39.4, 39.8], "w-x2-s": [39.75, 40] };
// The times are the film's; which wires carry a 1 is the engine's.
for (const { id } of FULL.wires)
  for (const run of [RUN1, RUN2])
    if (id in run !== (FULL_ON.wires[id] === 1) || FULL_OFF.wires[id] !== 0) throw new Error(`${id}: the film does not show what the engine computed`);
const LEAD = ["w-b-x1", "w-x1-x2", "w-x2-s"];
/** The mouse, in cells: where it is at each beat, moving between. */
const MOUSE: [number, number, number][] = [
  [32.1, 22, 24],
  [32.5, 11.6, 7],
  [33, 10, 5],
  [33.3, 10, 5],
  [34, 1, 1],
  [34.3, 1, 1],
  [35, 1, 7],
  [35.5, 2, 1],
  [36, 8, 4],
  [36.5, 2, 7],
  [37, 8, 6],
  [37.8, 14, 12],
  [38.6, 5, 12],
  [39, 1.2, 7.2],
  [40, 1.6, 8.4],
];
function mouseAt(b: number): P {
  const i = MOUSE.findIndex(([at]) => b < at);
  if (i <= 0) return i === 0 ? { x: MOUSE[0]![1], y: MOUSE[0]![2] } : { x: MOUSE.at(-1)![1], y: MOUSE.at(-1)![2] };
  const [f, t] = [MOUSE[i - 1]!, MOUSE[i]!];
  const u = easeInOut(ramp(b, f[0], t[0]));
  return { x: lerp(f[1], t[1], u), y: lerp(f[2], t[2], u) };
}
const gateCam = (tall: boolean): Cam => ({ x: 10, y: 5, k: 49.1, ax: 618, ay: tall ? 972 : 830 });

export function adderCam(b: number, tall: boolean): Cam {
  const rest = LEVELS[2]!.rest(tall);
  const gate = gateCam(tall);
  if (b < 22.8) return diveCam(b, 2, tall);
  return camAt(b, [
    { at: 22.8, ...diveCam(22.8, 2, tall) },
    { at: 24, ...gate, ease: (u) => easeInOut(u) },
    { at: 31.5, ...gate, k: gate.k * 1.07, ease: (u) => u },
    { at: 32.6, ...gate },
    { at: 37.4, ...gate },
    { at: 38.4, ...rest },
    { at: 41, ...rest, k: rest.k * 1.03, ease: (u) => u },
  ]);
}

/** The full adder's sheet with every part and wire on its own, so parts can fall, be placed and carry the pulse. */
export function Adder({ b, cam }: Props & { cam: Cam }) {
  const building = b >= 32;
  const run = building ? RUN2 : RUN1;
  const done = (wire: string) => run[wire] !== undefined && b >= run[wire]![1];
  const on = building ? b >= 39 : true;
  const ports: State["ports"] = { ...(on ? FULL_ON : FULL_OFF).ports, s: (done("w-x2-s") ? FULL_ON : FULL_OFF).ports.s! };
  const state: State = { ports, wires: {}, widths: {} };
  const mouse = mouseAt(b);
  const all = b >= 38.5;
  const heads = LEAD.filter((w) => b >= run[w]![0] && b < run[w]![1] + 0.15);
  return (
    <World cam={cam} dots>
      <Plane>
        {FULL.wires.map((w) => {
          const points = ROUTES.get(w.id)!;
          const at = WIRED[w.id] ?? 38.55;
          const grown = building ? easeOut(ramp(b, at, at + (WIRED[w.id] ? 0.12 : 0.3))) : 1 - easeIn(ramp(b, 31.75, 32));
          if (grown === 0) return null;
          const lit = run[w.id] ? easeInOut(ramp(b, ...run[w.id]!)) : 0;
          return (
            <g key={w.id} fill="none" strokeLinecap="round" strokeLinejoin="round">
              <path d={line(cut(points, grown).points)} stroke="var(--signal-low)" strokeWidth={2} />
              {lit > 0 && <path d={line(cut(points, Math.min(lit, grown)).points)} stroke="var(--signal-high)" strokeWidth={3} />}
            </g>
          );
        })}
        {FULL.components.map((part, i) => {
          const w = part.kind === "switch" || part.kind === "led" ? 2 : 4;
          const c = { x: (part.position.x + w / 2) * U, y: (part.position.y + w / 2) * U };
          let [dx, dy, turn, alpha, squash] = [0, 0, 0, 1, 0];
          if (!building) squash = part.id === "x1" ? 0.22 * ring(b, 26, 5, 6) + 0.1 * ring(b, 28.75, 5, 7) + 0.1 * ring(b, 30.75, 5, 7) : 0;
          else {
            const land = LAND[part.id]!;
            if (b < land && part.id === "x1") {
              // Picked up again: half see-through under the pointer, as the editor shows a part about to be placed.
              if (b > 32.5) alpha = 0.5;
              if (b > 32.5) [dx, dy] = [mouse.x - 10, mouse.y - 5];
            } else if (b < land && OTHERS.includes(part.id)) {
              const t = (b - 32) * 0.5 - i * 0.012;
              const drop = ramp(b, land - 0.4, land);
              if (b < 34) [dy, turn] = [t > 0 ? 330 * t * t : 0, t > 0 ? (i % 2 ? 1 : -1) * 90 * t : 0];
              else [dy, alpha] = [-34 * (1 - drop ** 2), drop > 0 ? 1 : 0];
              if (dy > 45) alpha = 0;
            } else if (b < land) {
              const t = (b - 32) * 0.5 - i * 0.012;
              const held = b > land - 0.7;
              alpha = held ? 0.5 : dy > 45 ? 0 : 1;
              if (held) [dx, dy] = [mouse.x - part.position.x - 1, mouse.y - part.position.y - 1];
              else {
                [dy, turn] = [t > 0 ? 330 * t * t : 0, t > 0 ? (i % 2 ? 1 : -1) * 90 * t : 0];
                if (dy > 45) alpha = 0;
              }
            } else squash = 0.2 * ring(b, land, 6, 8) + (part.id === "b" ? 0.16 * ring(b, 39, 6, 9) : 0) + (part.id === "s" ? 0.3 * ring(b, 40, 5, 6) : 0);
          }
          if (alpha === 0) return null;
          return (
            <g key={part.id} opacity={alpha} transform={`translate(${c.x + dx * U} ${c.y + dy * U}) rotate(${turn}) scale(${1 + squash} ${1 - squash}) translate(${-c.x} ${-c.y})`}>
              <Part part={part} state={state} selected={all && b > 40.5 && b < 41.3} />
            </g>
          );
        })}
        {building && b > 35.5 && b < 37 && (b < 36 || b > 36.5) && (
          <>
            <path d={line([b < 36 ? { x: 2, y: 1 } : { x: 2, y: 7 }, mouse])} stroke="var(--accent)" strokeWidth={1.5} strokeLinecap="round" />
            {(b % 1 > 0.85 || (b > 35.85 && b < 36)) && <circle cx={8 * U} cy={(b < 36 ? 4 : 6) * U} r={8} fill="none" stroke="var(--accent)" strokeWidth={2} />}
          </>
        )}
        {b < 40.2 && heads.map((w) => <Pulse key={w} at={cut(ROUTES.get(w)!, easeInOut(ramp(b, ...run[w]!))).head} k={cam.k} px={building ? 14 : 17} />)}
        {[28, 30].map((at) => b >= at && b < at + 1.6 && <Pulse key={at} at={cut([...ROUTES.get("w-b-x1")!, ...ROUTES.get("w-x1-x2")!], easeInOut(ramp(b, at, at + 1.5))).head} k={cam.k} px={17} />)}
        {[26, 40].map((at) => {
          const u = ramp(b, at, at + 1.1);
          const c = at === 26 ? { x: 12, y: 5 } : { x: 33, y: 7 };
          return u > 0 && u < 1 && <circle key={at} cx={c.x * U} cy={c.y * U} r={(0.6 + 7 * easeOut(u)) * U} fill="none" stroke="var(--signal-high)" strokeWidth={3 * (1 - u)} />;
        })}
      </Plane>
    </World>
  );
}

const onScreen = (cam: Cam, p: P) => ({ x: cam.ax + (p.x - cam.x) * cam.k, y: cam.ay + (p.y - cam.y) * cam.k });
/** How far a click presses the pointer. */
const press = (b: number, ats: number[]) => 1 - 0.18 * Math.max(...ats.map((at) => (b < at - 0.12 ? 0 : b < at ? ramp(b, at - 0.12, at) : punch(b, at, 14))));

type Rect = { x: number; y: number; w: number; h: number };
const mix = (a: Rect, c: Rect, u: number): Rect => ({ x: lerp(a.x, c.x, u), y: lerp(a.y, c.y, u), w: a.w * (c.w / a.w) ** u, h: a.h * (c.h / a.h) ** u });
const rectOf = (cam: Cam, r: Rect): Rect => ({ ...onScreen(cam, r), w: r.w * cam.k, h: r.h * cam.k });
/** A drawing shrinking into a chip: its frame goes from `from` to `to`, and the chip's face closes over it. */
function Fold({ from, to, u, face, children }: { from: Rect; to: Rect; u: number; face: number; children: ReactNode }) {
  const r = mix(from, to, u);
  const s = Math.min(r.w / from.w, r.h / from.h);
  return (
    <div style={{ position: "absolute", left: r.x, top: r.y, width: r.w, height: r.h, overflow: "hidden", borderRadius: 6 }}>
      <div style={{ position: "absolute", left: r.w / 2, top: r.h / 2, transformOrigin: "0 0", transform: `scale(${s}) translate(${-from.x - from.w / 2}px, ${-from.y - from.h / 2}px)`, width: W, height: 1920 }}>{children}</div>
      <div style={{ position: "absolute", inset: 0, background: "var(--panel-raised)", opacity: face, borderRadius: 6 }} />
      <div style={{ position: "absolute", inset: 0, border: "4px solid var(--accent)", borderRadius: 6 }} />
    </div>
  );
}

const stackCam = (tall: boolean): Cam => ({ x: 21.5, y: 27.5, k: tall ? 17.5 : 14, ax: 540, ay: tall ? 1240 : 930 });
/** Close on the first chip, the lowest, then back as the others land on it. */
const pileCam = (b: number, tall: boolean): Cam =>
  camAt(b, [
    { at: 42, x: 22, y: 52, k: 74, ax: 540, ay: tall ? 1000 : 860 },
    { at: 42.3, x: 22, y: 52, k: 74, ax: 540, ay: tall ? 1000 : 860 },
    { at: 44, ...stackCam(tall) },
  ]);

export function Build({ b }: Props) {
  const { tall, side, height } = useSafe();
  const cam = adderCam(b, tall);
  const m = onScreen(cam, mouseAt(b));
  const button = { x: 540, y: tall ? 1175 : 1170 };
  const toButton = easeInOut(ramp(b, 40.3, 40.95));
  const pointer = { x: lerp(m.x, button.x + 40, toButton), y: lerp(m.y, button.y + 24, toButton) };
  const tiles = spring(b, 32.15, 2.4, 0.7) - easeIn(ramp(b, 35.2, 35.7));
  const armed = b < 33 ? "XOR" : null;
  const fold = ramp(b, 41.2, 42);
  const rest = <Adder b={b} cam={cam} />;
  return (
    <>
      {fold > 0 ? (
        <>
          <World cam={cam} dots>{null}</World>
          <Fold from={rectOf(cam, { x: -1.5, y: -1.5, w: 39.5, h: 26 })} to={rectOf(pileCam(42, tall), { x: 20, y: 49, w: 4, h: 6 })} u={easeIn(fold, 2.4)} face={easeIn(ramp(fold, 0.45, 0.95))}>
            {rest}
          </Fold>
        </>
      ) : (
        rest
      )}
      <Scrim on={ramp(b, 37.3, 37.6) - ramp(b, 39.7, 40)} lines={2} />
      {tiles > 0.001 && (
        <div style={{ position: "absolute", left: 1080 - (side + 208) * tiles + 20 * (1 - tiles), top: tall ? 716 : 560, transform: "scale(2.6)", transformOrigin: "0 0" }}>
          <div className="part-grid" style={{ width: 80, gridTemplateColumns: "1fr", gridAutoRows: 58 }}>
            {[["AND", "A"], ["OR", "O"], ["XOR", "X"]].map(([name, key]) => (
              <button key={name} type="button" className="part-tile type-label" aria-pressed={armed === name}>
                <PartGlyph name={name} />
                <span className="part-name">{name}</span>
                <kbd className="kbd">{key}</kbd>
              </button>
            ))}
          </div>
        </div>
      )}
      {b > 40.1 && b < 41.4 && (
        <div style={{ position: "absolute", left: button.x, top: lerp(height + 80, button.y, spring(b, 40.1, 2.6, 0.6)) + 400 * easeIn(ramp(b, 41.1, 41.4)), transform: `translate(-50%, -50%) scale(${3.4 * press(b, [41])})` }}>
          <button type="button" className="button type-label" style={b >= 41 ? { background: "var(--accent-soft)", borderColor: "var(--accent)" } : undefined}>
            Make component
          </button>
        </div>
      )}
      {b > 32.1 && b < 41.6 && (
        <div style={{ position: "absolute", left: pointer.x, top: pointer.y + 900 * easeIn(ramp(b, 41.15, 41.6)), transform: `scale(${press(b, [33, 34, 35, 36, 37, 39, 41])})`, transformOrigin: "0 0" }}>
          <Cursor x={0} y={0} size={92} />
        </div>
      )}
    </>
  );
}

// --- 42 to 48: chips into an adder, regions into a CPU --------------------------------------------------------------
const EIGHT_ROUTES = routesOf(EIGHT);
const chipLands = (n: number) => (n === 7 ? 42 : 42.25 + (7 - n) / 4);
function Stack({ b, cam }: Props & { cam: Cam }) {
  return (
    <World cam={cam} dots>
      <Plane>
        {EIGHT.wires.map((w) => {
          const grown = easeOut(ramp(b, 43.95, 44.35));
          if (grown === 0) return null;
          const bits = ADDER.widths[w.id] ?? 1;
          const lit = bits === 1 && ADDER.wires[w.id];
          return <path key={w.id} d={line(cut(EIGHT_ROUTES.get(w.id)!, grown).points)} fill="none" strokeLinecap="round" strokeLinejoin="round" stroke={bits > 1 ? "var(--signal-bus)" : lit ? "var(--signal-high)" : "var(--signal-low)"} strokeWidth={bits > 1 ? 5 : lit ? 3 : 2} />;
        })}
        {EIGHT.components.map((part) => {
          const n = part.id.startsWith("fa") ? Number(part.id.slice(2)) : null;
          const c = { x: (part.position.x + 2) * U, y: (part.position.y + (n === null ? 1 : 6)) * U };
          let [dx, dy, squash] = [0, 0, 0];
          if (n !== null) {
            const at = chipLands(n);
            if (b < at - 0.45) return null;
            dy = b < at ? -52 * (1 - ramp(b, at - 0.45, at) ** 2) : 0;
            squash = 0.16 * ring(b, at, 6, 8);
          } else {
            const u = easeOut(ramp(b, 43.5, 44), 4);
            if (u === 0) return null;
            dx = (part.position.x > 25 ? 34 : -34) * (1 - u);
          }
          return (
            <g key={part.id} transform={`translate(${c.x + dx * U} ${c.y + dy * U}) scale(${1 + squash} ${1 - squash}) translate(${-c.x} ${-c.y})`}>
              <Part part={part} state={ADDER} caption={n === null || n === 7 || b > 43.9} />
            </g>
          );
        })}
      </Plane>
    </World>
  );
}

/** Which regions land when. */
const TILES: [number, number][] = [[7, 45], [6, 45.5], [4, 45.5], [3, 46], [5, 46], [1, 46.5], [2, 46.5], [0, 47]];
export function Assemble({ b }: Props) {
  const { tall, width, height } = useSafe();
  const slab: Cam = { x: 68, y: 63, k: tall ? 7.3 : 7, ax: 545, ay: tall ? 1080 : 870, rx: 46, rz: -26 };
  const rom: Cam = { x: 104.5, y: 29, k: 250, ax: 540, ay: tall ? 960 : 675 };
  const cam = camAt(b, [
    { at: 44.4, ...slab, rz: -34 },
    { at: 47.1, ...slab, rz: -24, ease: (u) => u },
    { at: 48, ...rom, ease: (u) => easeIn(u, 2.4) },
  ]);
  const stack = stackCam(tall);
  const fold = ramp(b, 44.5, 45);
  const alu = project(cam, width, height, 74, 94);
  const rise = 1 - easeOut(ramp(b, 44.4, 45), 3);
  const knock = -3 * TILES.reduce((sum, [, at], i) => (i && TILES[i - 1]![1] === at ? sum : sum + ring(b, at, 6, 10)), 0);
  return (
    <>
      {b >= 44.4 && (
        <World cam={{ ...cam, ay: cam.ay + 1300 * rise }}>
          <div style={{ position: "absolute", transformStyle: "preserve-3d", transform: `translate3d(0, 0, ${knock * U}px)` }}>
            {b < 47.02 ? (
              <>
                <div style={{ ...plate, boxShadow: "-32px 44px 0 #07090a", background: "#0c0f11" }} />
                {TILES.map(([n, at]) => {
                  if (b < at - 0.6) return null;
                  const r = REGIONS[n]!;
                  const u = ramp(b, at - 0.6, at);
                  return (
                    <div key={n} style={{ position: "absolute", left: r.x * U, top: r.y * U, width: r.w * U, height: r.h * U, background: "var(--bench)", willChange: "transform", outline: `3px solid ${b < at + 0.1 ? "var(--line-strong)" : "var(--line)"}`, transform: `translate3d(0, 0, ${(b < at ? 190 * (1 - u ** 2) : 0) * U}px) rotateZ(${(n % 2 ? 1 : -1) * 16 * (1 - u) ** 1.5}deg)` }}>
                      <Region n={n} state={RESET} />
                    </div>
                  );
                })}
              </>
            ) : (
              <Slab state={RESET} screen={DARK} look="reset" />
            )}
          </div>
        </World>
      )}
      {b < 44.5 && <Stack b={b} cam={pileCam(b, tall)} />}
      
      {b >= 44.5 && fold < 1 && (
        <Fold from={rectOf(stack, { x: -1.5, y: -1.5, w: 48, h: 59 })} to={{ x: alu.x - 14, y: alu.y - 30, w: 32, h: 40 }} u={easeIn(fold, 2)} face={easeIn(ramp(fold, 0.4, 0.95))}>
          <Stack b={b} cam={stack} />
        </Fold>
      )}
      <Scrim on={1} lines={2} />
    </>
  );
}

// --- 48 to 56: the program, then the hush ---------------------------------------------------------------------------
const BEFORE = ["land:   LDA 0xFD        ; the paddle's byte there, or 0", "        JZ miss", "        LDA 4           ; caught: score"];
export function Program({ b }: Props) {
  const { tall, top } = useSafe();
  const now = onFrame(b);
  const typed = TYPED.flatMap(({ text, from, to }) => {
    if (now < from) return [];
    const word = text.trim();
    const n = Math.min(word.length, 1 + Math.floor(((now - from) / (to - from)) * (word.length - 1) + 1e-6));
    return [text.slice(0, text.length - word.length) + word.slice(0, n)];
  });
  const lines = [...BEFORE, ...typed];
  const caret = now % 1 < 0.6 || typed.some((_, i) => b < TYPED[i]!.to);
  const done = b >= 52;
  const scale = 2.9;
  const pop = 0.86 + 0.14 * spring(b, 47.98, 3, 0.55);
  const push = 1 + 0.05 * easeInOut(ramp(b, 51.4, 52.4));
  // The panel scrolls up to its button as the pointer goes for it.
  const pan = (tall ? 215 : 240) * easeInOut(ramp(b, 50.9, 51.8));
  const drop = easeIn(ramp(b, 54.35, 54.9), 2);
  const go = 1 - easeInOut(ramp(b, 50.9, 51.9));
  // Every word of the program runs past, and the listing stops on the last.
  const printed = done ? Math.round(WORDS * easeInOut(ramp(now, 51.95, 54))) : 0;
  const rows = listing.slice(0, printed).map((l, a) => [a, l] as const).slice(-10);
  return (
    <>
      <div style={{ position: "absolute", left: 540, top: top + 186 - pan + 1900 * drop, transformOrigin: "0 60%", transform: `scale(${pop * push}) rotate(${5 * drop}deg)` }}>
        <div className="panel" style={{ position: "absolute", width: 312, transform: `translateX(-50%) scale(${scale})`, transformOrigin: "50% 0", background: "var(--panel)", border: "1px solid var(--line-strong)", borderRadius: 6 }}>
          <p className="type-label inspector-kind" style={{ marginBottom: 10 }}>
            <PartGlyph name="ROM" />
            ROM
          </p>
          <div className="field">
            <span className="field-label">Instruction set</span>
            <span className="select">
              <select className="input" defaultValue="">
                <option value="">Reference CPU 1 and 2</option>
              </select>
            </span>
            <span className="field-label">Assembly</span>
            <div className="input memory-words" style={{ height: 8 * 16 + 18, overflow: "hidden" }}>
              {lines.map((l, i) => (
                <div key={i} style={{ height: 16 }}>
                  {l}
                  {i === lines.length - 1 && <span style={{ display: "inline-block", width: 1.5, height: 14, verticalAlign: "-2px", background: caret ? "var(--ink)" : "transparent" }} />}
                </div>
              ))}
            </div>
            <p className="field-hint" style={{ height: 48, overflow: "hidden" }}>
              {done ? <span style={{ font: "500 13px/16px var(--font-sans)", color: "var(--ink)" }}>{`Assembled ${WORDS} words.`}</span> : "Reference-CPU assembly (docs/reference-cpu.md, docs/reference-cpu-2.md). Assemble writes the program and resets the circuit."}
            </p>
            <button type="button" className="button type-label" style={{ position: "relative", overflow: "visible", zIndex: 1, transform: `scale(${0.7 + 0.3 * press(b, [52])})`, ...(done && b < 52.5 && { background: "var(--accent-soft)", borderColor: "var(--accent)" }) }}>
              Assemble
              {b > 50.9 && b < 54.4 && (
                <span style={{ position: "absolute", left: 44 + 250 * go, top: 18 + 190 * go, transform: `scale(${press(b, [52])})`, transformOrigin: "0 0" }}>
                  <Cursor x={0} y={0} size={30} />
                </span>
              )}
            </button>
            <p className="field-label">Disassembly</p>
            <div className="memory-words listing" style={{ height: 180, overflow: "hidden" }}>
              {rows.map(([a, l]) => <div key={a}>{`${a.toString(16).toUpperCase().padStart(2, "0")}  ${l}`}</div>)}
            </div>
          </div>
        </div>
      </div>
      <Scrim on={1 - ramp(b, 54.35, 54.5)} />
    </>
  );
}

// --- 54.4 to 72: Run, and the game ----------------------------------------------------------------------------------
const closeUp = (b: number) => (b >= 60 && b < 64) || b >= 68;
const lastHit = (b: number) => HITS.findLast((h) => b >= h.at)?.at ?? 0;
/** Everything falls away under the last block. */
const leaving = (b: number) => easeIn(ramp(b, 71, 71.95), 2);
/** The screen and the digits come in as Run is pressed. */
const arrived = (b: number) => spring(b, 54.95, 2.4, 0.82);

/** The score on its two digits, wherever the film has them. Its own layer, so it is never smeared as it changes. */
export function Score({ b }: Props) {
  const { tall, top, side, width, height } = useSafe();
  if (b < 5.2) {
    const cam = machineCam(b, tall);
    const move = easeInOut(ramp(b, 3.8, 5.2));
    const flip = 34 * ring(b, HOOK_HIT, 7, 8);
    return digits(b >= HOOK_HIT ? 1 : 0).map((bits, i) => {
      const from = { x: side + 12 + i * 256, y: top + 268 + flip, w: 214 };
      const to = project(cam, width, height, 33 + 5 * i, 23);
      return <Digit key={i} bits={bits} x={lerp(from.x, to.x, move)} y={lerp(from.y, to.y, move)} width={from.w * ((3 * cam.k) / from.w) ** move} turn={1.4 * (1 - move)} />;
    });
  }
  if (b < 55 || b >= 72) return null;
  const bump = 26 * ring(b, lastHit(b), 7, 8);
  // With words on screen the score is small and beside the toolbar.
  const small = b >= 64 && b < 68;
  const at = small ? { x: tall ? 742 : 744, step: tall ? 136 : 146, y: top + (tall ? 288 : 300) + bump / 2, w: tall ? 118 : 130 } : { x: side + 12, step: 278, y: top + 24 + bump, w: 236 };
  const away = -700 * (1 - arrived(b)) - 1200 * leaving(b);
  return digits(scoreAt(b)).map((bits, i) => <Digit key={i} bits={bits} x={at.x + i * at.step} y={at.y + away} width={at.w} turn={closeUp(b) ? -1.2 : 1.2} />);
}

export function Play({ b }: Props) {
  const { tall, top, side } = useSafe();
  const g = gameAt(b);
  const last = lastHit(b);
  const running = b >= 55;
  const hit = g.held ? 1 - ramp(b, last, last + 0.14) * 0.5 : 0;
  // With words on screen the toolbar is small, from the cut on.
  const words64 = b >= 64 ? 1 : 0;
  const bars = <Bars paddle={g.paddle} block={g.block} row={g.row} hit={hit} trail={1.5} sink={1.6 * ring(b, last, 7, 9)} />;
  // The close camera keeps the block and the paddle both in view: midway between them, nearer the closer they are,
  // following their last third of a beat with some weight.
  const seen = (from: number) => {
    let [mid, gap] = [0, 0];
    for (let i = 0; i < 12; i++) {
      const at = gameAt(Math.max(55, from - i / FRAMES_PER_BEAT));
      const [p, q] = [laneX(at.paddle), at.block < 0 ? laneX(at.paddle) : laneX(at.block)];
      mid += (p + q) / 24;
      gap += Math.abs(p - q) / 12;
    }
    return { mid, gap };
  };
  if (closeUp(b)) {
    const [f, next, u] = [seen(onFrame(b)), seen(onFrame(b) + 1 / FRAMES_PER_BEAT), (b - onFrame(b)) * FRAMES_PER_BEAT];
    const [follow, gap] = [lerp(f.mid, next.mid, u), lerp(f.gap, next.gap, u)];
    const punchIn = 1 + 0.05 * punch(b, last, 5);
    const cam: Cam = { x: follow, y: rowY(31), k: Math.min(b < 64 ? 118 : 140, 1010 / (gap + 2.4)) * punchIn, ax: 540, ay: tall ? 1180 : 1080, roll: (Math.round(last / 2) % 2 ? 1 : -1) * 1.8 * (0.4 + 0.6 * spring(b, last, 4, 0.4)) };
    const leave = leaving(b);
    return (
      <>
        <div style={{ position: "absolute", inset: 0, transform: `translateY(${3300 * leave}px) rotate(${-6 * leave}deg)` }}>
          <World cam={cam}>
            <Slab state={cpuPlay(b)} screen={DARK} look="dark play" bare={["screen"]} />
            {b < 71 && bars}
          </World>
        </div>
        {b >= 71 && <FlyingBar b={b} from={{ ...onScreen(cam, { x: laneX(g.paddle) - 1, y: rowY(31) }), w: 2 * cam.k, h: cam.k / 4 }} />}
      </>
    );
  }
  const show = arrived(b);
  const bg = b >= 56;
  const drift = ramp(b, 56, 68);
  const slab: Cam = { x: 66, y: 60, k: (tall ? 12.6 : 12.4) * (1 + 0.025 * punch(b, last, 5)), ax: 560 - 60 * drift, ay: tall ? 1330 : 1068, rx: 50, rz: -18 + 9 * drift };
  const screenW = 992;
  const screenY = tall ? lerp(772, 748, words64) : lerp(690, 780, words64);
  const barY = tall ? lerp(top + 372, top + 292, words64) : lerp(top + 350, top + 292, words64);
  const drop = spring(b, 54.4, 3, 0.7);
  const barScale = tall ? lerp(2.35, 1.72, words64) : lerp(2.35, 1.8, words64);
  // The bar drops in, takes the click, then makes room for the screen.
  const barTop = lerp(-200, barY + (tall ? 60 : 50) * (1 - easeInOut(ramp(b, 55.1, 55.6))), drop);
  const run = { x: side + 45 * barScale, y: barTop + 26 * barScale };
  const goTo = easeInOut(ramp(b, 54.5, 54.95));
  return (
    <>
      {bg && (
        <div style={{ position: "absolute", inset: 0 }}>
          <World cam={slab}>
            <Slab state={cpuPlay(b)} screen={cpuPlay(b).screen} look={cpuPlay(b).look} />
          </World>
        </div>
      )}
      {bg && <AbsoluteFill style={{ background: `linear-gradient(var(--bench) ${tall ? 26 : 20}%, #12151800 ${tall ? 44 : 46}%)` }} />}
      <div style={{ position: "absolute", left: side, top: barTop, transform: `scale(${barScale})`, transformOrigin: "0 0" }}>
        <Transport running={running} />
      </div>
      {b >= 55 && (
          <svg viewBox={`${18.75 * U} ${7.75 * U} ${19.5 * U} ${9.5 * U}`} width={screenW} style={{ position: "absolute", left: 44, top: screenY + 1300 * (1 - show), transform: `rotate(${-1.2 + 0.8 * ring(b, last, 5, 7)}deg)`, overflow: "visible", filter: "drop-shadow(0 50px 60px #000c)" }}>
            <Part part={CPU.components.find((c) => c.id === "screen")!} state={cpuPlay(b)} screen={DARK} caption={false} />
            {bars}
          </svg>
      )}
      {b < 56 && (
        <div style={{ position: "absolute", left: lerp(255, run.x, goTo) + 700 * easeIn(ramp(b, 55.2, 55.8)), top: lerp(tall ? 1290 : 1060, run.y, goTo) + 900 * easeIn(ramp(b, 55.2, 55.8)), transform: `scale(${press(b, [55])})`, transformOrigin: "0 0" }}>
          <Cursor x={0} y={0} size={92} />
        </div>
      )}
    </>
  );
}

// --- 71 to 84: the block becomes the mark ---------------------------------------------------------------------------
const MARK = 128;
const markAt = (side: number, top: number) => {
  const s = MARK / 46;
  return { s, x: side - 10 * s, y: top + 24 - 8 * s };
};
function FlyingBar({ b, from }: Props & { from: Rect }) {
  const { side, top } = useSafe();
  const m = markAt(side, top);
  const to = { x: m.x + 13 * m.s, y: m.y + 13 * m.s, w: 36 * m.s, h: 6 * m.s };
  const r = mix(from, to, easeIn(ramp(b, 71, 72), 2.2));
  return <div style={{ position: "absolute", left: r.x, top: r.y - 180 * Math.sin(Math.PI * ramp(b, 71, 72)) * (1 - ramp(b, 71, 72)), width: r.w, height: r.h, background: "var(--signal-high)", borderRadius: r.h / 2 * ramp(b, 71.4, 72) }} />;
}

export function End({ b }: Props) {
  const { tall, side, top, width } = useSafe();
  const m = markAt(side, top);
  const down = easeOut(ramp(b, 72, 72.45));
  const low = easeOut(ramp(b, 72.4, 72.8));
  const dot = spring(b, 72.4, 4, 0.4);
  const ringOut = spring(b, 72.75, 4, 0.4);
  const rise = spring(b, 72.1, 1.4, 0.8);
  const state = cpuEnd(b);
  const cam: Cam = { x: 68, y: 63, k: 7.9 + 0.5 * ramp(b, 72, 84), ax: 540, ay: tall ? 1650 : 1330, rx: 56, rz: -24 + 7 * ramp(b, 72, 84) };
  const beat = 1 + 0.12 * (b > 74 ? punch(b, Math.floor(b / 2) * 2, 4) : 0);
  return (
    <>
      <div style={{ position: "absolute", inset: 0, opacity: 0.85, transform: `translateY(${900 * (1 - rise)}px)` }}>
        <World cam={cam}>
          <Slab state={state} screen={state.screen} look={state.look} />
        </World>
      </div>
      <AbsoluteFill style={{ background: `linear-gradient(var(--bench) ${tall ? 62 : 72}%, #12151800 ${tall ? 76 : 92}%)` }} />
      <svg width={width} height={1} style={over}>
        <g transform={`translate(${m.x} ${m.y}) scale(${m.s})`} fill="none" strokeLinecap="round" strokeLinejoin="round">
          {low > 0 && <path d={`M16 48H${lerp(16, 44, low)}`} stroke="var(--signal-low)" strokeWidth={5} />}
          <path d={`M47 16H16V${lerp(16, 48, down)}`} stroke="var(--signal-high)" strokeWidth={6} />
          {ringOut > 0 && <circle cx={48} cy={48} r={4.5 * ringOut} fill="var(--bench)" stroke="var(--signal-low)" strokeWidth={3} />}
          <circle cx={48} cy={16} r={5.5 * dot * beat} fill="var(--signal-high)" />
        </g>
      </svg>
      <div style={{ position: "absolute", left: side + MARK + 34, top: top + 24, height: (MARK * 48) / 46, display: "flex", alignItems: "center", overflow: "hidden" }}>
        <span style={{ font: "600 84px/1.2 var(--font-mono)", letterSpacing: "-0.03em", display: "flex" }}>
          {[..."Clockyard"].map((c, i) => (
            <span key={i} style={{ display: "inline-block", transform: `translateY(${150 * (1 - spring(b, 72.3 + i * 0.05, 3.4, 0.62))}px)` }}>
              {c}
            </span>
          ))}
        </span>
      </div>
    </>
  );
}
export { Mark };
