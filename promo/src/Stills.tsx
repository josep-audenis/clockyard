// Six frames of the storyboard, for approval before the film is built. Every value comes from data/catch.json.
import { AbsoluteFill } from "remotion";
import data from "../data/catch.json";
import { PartGlyph } from "../../apps/web/src/app/icons";
import { At, Cursor, Headline, Mark, Stage, Transport, useSafe } from "./look";
import { CPU, Part, Sheet, sheetOf, type State } from "./Sheet";

const cpu = data.cpu as unknown as Record<string, State & { cycle: number }>;
const FULL = sheetOf("full-adder");
const part = (id: string) => CPU.components.find((c) => c.id === id)!;

/** The screen's words at a moment of the game: a block is 0x3C, the paddle 0xFF in row 31. */
const words = ({ block, row, paddle }: { block: number; row: number; paddle: number }) => {
  const w = Array<number>(256).fill(0);
  w[row * 8 + block] = 0x3c;
  w[248 + paddle] = 0xff;
  return w;
};

/** One part of the CPU's sheet on its own, `width` pixels wide with `pad` cells round it. */
function Crop({ id, w, h, width, state, screen, pad = 0.25, caption = false }: { id: string; w: number; h: number; width: number; state: State; screen?: number[]; pad?: number; caption?: boolean }) {
  const p = part(id);
  const view = { x: p.position.x - pad, y: p.position.y - pad, w: w + 2 * pad, h: h + 2 * pad };
  return (
    <svg viewBox={`${view.x * 16} ${view.y * 16} ${view.w * 16} ${view.h * 16}`} width={width} height={(width * view.h) / view.w} style={{ display: "block", overflow: "visible" }}>
      <Part part={p} state={state} screen={screen} caption={caption} />
    </svg>
  );
}

function Hook() {
  const { top, side } = useSafe();
  const last = data.steps.filter((s) => s.score === 0).at(-1)!;
  const state = cpu.score1!;
  return (
    <Stage>
      {/* The camera is down at the paddle, tilted by the hit: the last rows of the screen, the block on the paddle. */}
      <AbsoluteFill style={{ transform: "rotate(-2.4deg)", transformOrigin: "70% 62%" }}>
        <At x={-1590} y={-960}>
          <Crop id="screen" w={19} h={9} width={4900} state={state} screen={words(last)} />
        </At>
        <div style={{ position: "absolute", left: 609, top: 330, width: 251, height: 785, background: "linear-gradient(transparent, #ffb22459)" }} />
      </AbsoluteFill>
      <Headline size={190}>One point.</Headline>
      <div style={{ position: "absolute", top: top + 268, left: side, display: "flex", gap: 18, transform: "rotate(1.4deg)" }}>
        <Crop id="hexhigh" w={3} h={4} width={238} state={state} />
        <Crop id="hexlow" w={3} h={4} width={238} state={state} />
      </div>
    </Stage>
  );
}

/** The CPU's sheet as a slab on the bench. */
function Slab({ state, width }: { state: State; width: number }) {
  return (
    <div style={{ width, background: "var(--bench)", border: "3px solid var(--line-strong)", borderRadius: 12, overflow: "hidden", boxShadow: "-16px 22px 0 #07090a" }}>
      <Sheet circuit={CPU} state={state} view={{ x: -3, y: -3, w: 142, h: 132 }} width={width} />
    </div>
  );
}

function Opens() {
  const w = 1120;
  return (
    <Stage>
      <AbsoluteFill style={{ perspective: 2400, perspectiveOrigin: "50% 20%" }}>
        <div style={{ position: "absolute", left: -10, top: 700, transform: "rotateX(48deg) rotateZ(-24deg)" }}>
          <Slab state={cpu.score1!} width={w} />
        </div>
        <div style={{ position: "absolute", left: 210, top: 190, width: w, height: (w * 132) / 142, transform: "rotateX(66deg) rotateY(-16deg) rotateZ(-38deg)", background: "linear-gradient(200deg, #2b333c, #14181c 75%)", border: "3px solid var(--line-strong)", borderRadius: 12, boxShadow: "-16px 26px 0 #07090a, -40px 260px 140px #000a" }} />
      </AbsoluteFill>
      <Headline size={170}>
        This one
        <br />
        opens.
      </Headline>
    </Stage>
  );
}

/** Both the gate scene and the build scene look through this, so the gate stays where it is when the sheet empties. */
const GATE_VIEW = { x: -2.6, y: -14.8, w: 22, h: (22 * 1920) / 1080 };
const cell = 1080 / GATE_VIEW.w;
const onStage = (x: number, y: number) => ({ x: (x - GATE_VIEW.x) * cell, y: (y - GATE_VIEW.y) * cell });

function Gate() {
  const { side, top } = useSafe();
  const pulse = onStage(13.6, 5);
  return (
    <Stage>
      <Sheet circuit={FULL} state={data.full as unknown as State} view={GATE_VIEW} width={1080} />
      <div style={{ position: "absolute", left: pulse.x - 17, top: pulse.y - 17, width: 34, height: 34, borderRadius: 99, background: "var(--signal-high)", boxShadow: "0 0 60px 18px #ffb22466" }} />
      <Headline size={150}>
        Your point.
        <br />
        One gate.
      </Headline>
      <div style={{ position: "absolute", left: side, top: top + 318, font: "600 54px/1 var(--font-mono)", letterSpacing: "-0.02em", color: "var(--ink-muted)" }}>0 XOR 1 = 1</div>
    </Stage>
  );
}

function Build() {
  const { side } = useSafe();
  const from = onStage(2, 7);
  const to = onStage(8, 6);
  const placed = new Set(["a", "b", "x1"]);
  return (
    <Stage>
      <Sheet circuit={FULL} state={data.fullOff as unknown as State} view={GATE_VIEW} width={1080} parts={(id) => placed.has(id)} wires={(id) => id === "w-a-x1"} />
      <svg width={1080} height={1920} style={{ position: "absolute", inset: 0 }}>
        <path d={`M${from.x} ${from.y}L${to.x} ${to.y}`} stroke="var(--accent)" strokeWidth={5} strokeLinecap="round" />
        <circle cx={to.x} cy={to.y} r={25} fill="none" stroke="var(--accent)" strokeWidth={6} />
      </svg>
      <Cursor x={to.x + 6} y={to.y + 8} size={92} />
      <Headline size={150}>
        So start with
        <br />
        one gate.
      </Headline>
      <At x={1080 - side - 208} y={716} scale={2.6}>
        <div className="part-grid" style={{ width: 80, gridTemplateColumns: "1fr", gridAutoRows: 58 }}>
          {[["AND", "A"], ["OR", "O"], ["XOR", "X"]].map(([name, key]) => (
            <button key={name} type="button" className="part-tile type-label">
              <PartGlyph name={name} />
              <span className="part-name">{name}</span>
              <kbd className="kbd">{key}</kbd>
            </button>
          ))}
        </div>
      </At>
    </Stage>
  );
}

function Play() {
  const { side, top } = useSafe();
  const fall = data.steps.filter((s) => s.score === 5 && s.block === s.paddle);
  const step = fall.find((s) => s.row === 25)!;
  const screen = words(step);
  const state = { ...cpu.score5!, screen };
  return (
    <Stage>
      <AbsoluteFill style={{ perspective: 1800, perspectiveOrigin: "50% 20%" }}>
        <div style={{ position: "absolute", left: -330, top: 250, transform: "rotateX(50deg) rotateZ(-14deg)", opacity: 0.8 }}>
          <Sheet circuit={CPU} state={state} view={{ x: -3, y: -3, w: 142, h: 132 }} width={1760} />
        </div>
      </AbsoluteFill>
      <AbsoluteFill style={{ background: "linear-gradient(var(--bench) 18%, #12151800 45%)" }} />
      <Headline size={128}>
        Every pixel goes
        <br />
        through the gates.
      </Headline>
      <At x={side} y={top + 290} scale={2.35}>
        <Transport running />
      </At>
      <div style={{ position: "absolute", right: side - 8, top: top + 420, display: "flex", gap: 12, transform: "rotate(1.5deg)" }}>
        <Crop id="hexhigh" w={3} h={4} width={170} state={state} />
        <Crop id="hexlow" w={3} h={4} width={170} state={state} />
      </div>
      <div style={{ position: "absolute", left: 44, top: 760, transform: "rotate(-1.5deg)", filter: "drop-shadow(0 50px 60px #000c)" }}>
        <Crop id="screen" w={19} h={9} width={992} state={state} screen={screen} />
      </div>
    </Stage>
  );
}

function End() {
  const { side, top } = useSafe();
  return (
    <Stage>
      {/* The machine stays on the bench, with the score it ended on. */}
      <AbsoluteFill style={{ perspective: 2400, perspectiveOrigin: "50% 40%", opacity: 0.55 }}>
        <div style={{ position: "absolute", left: -20, top: 1130, transform: "rotateX(56deg) rotateZ(-24deg)" }}>
          <Slab state={cpu.score8!} width={1120} />
        </div>
      </AbsoluteFill>
      <AbsoluteFill style={{ background: "linear-gradient(var(--bench) 64%, #12151800 78%)" }} />
      <div style={{ position: "absolute", left: side, top: top + 24, display: "flex", alignItems: "center", gap: 34 }}>
        <Mark size={128} />
        <span style={{ font: "600 84px/1 var(--font-mono)", letterSpacing: "-0.03em" }}>Clockyard</span>
      </div>
      <Headline size={138} style={{ top: top + 226 }}>
        Build computers from their very first pulse.
      </Headline>
      <div style={{ position: "absolute", left: side, right: side, top: top + 676, font: "500 42px/1.3 var(--font-sans)", color: "var(--ink-muted)" }}>Free. Open source. In your desktop browser.</div>
      <div style={{ position: "absolute", left: side, top: top + 764, font: "600 60px/1 var(--font-mono)", letterSpacing: "-0.03em", color: "var(--accent)" }}>clockyard.josepaudenis.com</div>
    </Stage>
  );
}

export const STILLS = [
  { id: "1-hook", component: Hook, height: 1920 },
  { id: "2-opens", component: Opens, height: 1920 },
  { id: "3-gate", component: Gate, height: 1920 },
  { id: "4-build", component: Build, height: 1920 },
  { id: "5-play", component: Play, height: 1350 },
  { id: "6-end", component: End, height: 1920 },
];

/** Not a frame of the film: the ALU region flat, at 200%, to hold against the editor's own drawing. */
export const Check = () => (
  <Stage>
    <Sheet circuit={CPU} state={cpu.score5!} view={{ x: 47, y: 87, w: 48, h: 27 }} width={1536} />
  </Stage>
);
