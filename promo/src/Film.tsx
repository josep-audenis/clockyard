// The whole film: which scene is on at a beat, the camera's knocks, and the words.
import { type CSSProperties } from "react";
import { AbsoluteFill, useCurrentFrame } from "remotion";
import { Sized, Stage, useSafe } from "./look";
import blur from "../data/blur.json";
import { clamp, easeIn, lerp, shake } from "./motion";
import { Assemble, Build, Defs, Dive, End, Machine, Play, Program, Score } from "./scenes";
import { DIVE, FRAMES_PER_BEAT, HITS, HOOK_HIT, SLAMS, TEXTS } from "./timeline";

const KNOCKS = SLAMS.map(({ at, px }) => [at, px] as const);

type Look = { lines: string[]; size: number; top: number; left?: number; lead?: number; font?: string; color?: string; stamp?: boolean; cut?: boolean };
/** How each text of the timeline is set. Sizes and places are per format where they differ. */
function looks(tall: boolean): Record<string, Look> {
  const two = (a: string, b: string, size = 150): Look => ({ lines: [a, b], size, top: 12 });
  return {
    "One point.": { lines: ["One point."], size: 190, top: 12, lead: 0.2, stamp: true },
    "Where did it come from?": two("Where did it", "come from?"),
    "Computers are black boxes.": two("Computers are", "black boxes."),
    "This one opens.": two("This one", "opens.", 170),
    ...Object.fromEntries(DIVE.map(({ name }) => [name, { lines: [name], size: 140, top: 12 }])),
    "0 XOR 1": { lines: ["0 XOR 1"], size: 64, top: 318, font: "600 64px/1.1 var(--font-mono)" },
    "= 1": { lines: ["= 1"], size: 64, top: 318, left: 292, lead: 0.1, font: "600 64px/1.1 var(--font-mono)" },
    "Your point. One gate.": two("Your point.", "One gate."),
    "So start with one gate.": two("So start with", "one gate."),
    "Stack them into a CPU.": two("Stack them", "into a CPU."),
    "Write its program.": { lines: ["Write its program."], size: 122, top: 12 },
    "Every pixel goes through the gates.": { ...two("Every pixel goes", "through the gates.", 128), cut: true },
    "Build computers from their very first pulse.": { lines: ["Build computers", "from their very", "first pulse."], size: 138, top: tall ? 226 : 250, lead: 0.6 },
    "Free. Open source. In your desktop browser.": { lines: ["Free. Open source. In your desktop browser."], size: 42, top: tall ? 672 : 710, lead: 0.5, font: "500 42px/1.3 var(--font-sans)", color: "var(--ink-muted)" },
    "clockyard.josepaudenis.com": { lines: ["clockyard.josepaudenis.com"], size: 60, top: tall ? 758 : 806, lead: 0.5, font: "600 60px/1.2 var(--font-mono)", color: "var(--accent)" },
  };
}
/** Said by the interface itself, inside its scene. */
const IN_SCENE = new Set(["Assembled 89 words."]);

/** How long words take to leave. The next ones start when they are gone, so two texts are never on one another. */
const OUT = 0.1;

/** Up past its place and back on it, there at u = 1. */
const settle = (u: number) => (u >= 1 ? 1 : 1 + 2.2 * (u - 1) ** 3 + 1.2 * (u - 1) ** 2);

/** Each word is pushed up from behind an edge, all in place at `at`, and pushed on out from `until`. */
function Words({ b, at, until, look }: { b: number; at: number; until: number; look: Look }) {
  const { side, top } = useSafe();
  const lead = look.lead ?? 0.25 - OUT;
  if (b < at - lead || b >= until + (look.cut ? 0 : OUT)) return null;
  const count = look.lines.join(" ").split(" ").length;
  let n = 0;
  const style: CSSProperties = { position: "absolute", left: side + (look.left ?? 0), top: top + look.top, font: look.font ?? `700 ${look.size}px/0.94 var(--font-display)`, letterSpacing: look.font?.includes("mono") ? "-0.03em" : look.font ? 0 : "-0.025em", color: look.color ?? "var(--ink)", whiteSpace: "pre" };
  if (look.stamp && b < until) {
    const u = clamp((b - at + lead) / lead);
    return <div style={{ ...style, transformOrigin: "20% 60%", transform: `scale(${1 + 0.3 * (1 - u) ** 2}) rotate(${-3 * (1 - u) ** 2}deg)` }}>{look.lines[0]}</div>;
  }
  const out = easeIn(clamp((b - until) / OUT), 2);
  return (
    <div style={style}>
      {look.lines.map((l) => (
        <div key={l}>
          {l.split(" ").map((word, i) => {
            const from = at - lead + (count > 1 ? (0.45 * lead * n++) / (count - 1) : 0);
            const u = settle(clamp((b - from) / (at - from)));
            return (
              <span key={i} style={{ display: "inline-block", overflow: "clip", padding: "0.06em 0.05em 0.2em", margin: "-0.06em -0.05em -0.2em" }}>
                <span style={{ display: "inline-block", transform: `translateY(${lerp(1.25, 0, u) - 1.25 * out}em)` }}>{i ? ` ${word}` : word}</span>
              </span>
            );
          })}
        </div>
      ))}
    </div>
  );
}

/** The frame knocked by what has just landed. */
const knocked = (b: number, k: number): CSSProperties => {
  const s = shake(b, KNOCKS);
  return { transform: `translate(${s.x * k}px, ${s.y * k}px) rotate(${s.r * k}deg)` };
};

function Picture({ b, score }: { b: number; score: boolean }) {
  const { tall } = useSafe();
  const set = looks(tall);
  return (
    <>
      <Defs />
      <AbsoluteFill style={knocked(b, 1)}>
        {b < 18 && <Machine b={b} />}
        {b >= 18 && b < 22 && <Dive b={b} />}
        {b >= 22 && b < 42 && <Build b={b} />}
        {b >= 42 && b < 48 && <Assemble b={b} />}
        {b >= 48 && b < 55 && <Program b={b} />}
        {b >= 54.4 && b < 72 && <Play b={b} />}
        {b >= 72 && <End b={b} />}
        {score && <Score b={b} />}
      </AbsoluteFill>
      <AbsoluteFill style={knocked(b, 0.3)}>
        {TEXTS.filter(({ text }) => !IN_SCENE.has(text)).map(({ text, at, until }) => (
          <Words key={text} b={b} at={at} until={until} look={set[text]!} />
        ))}
      </AbsoluteFill>
    </>
  );
}

/** The shutter is open for half of each frame. */
const SHUTTER = 0.5 / FRAMES_PER_BEAT;
/** For half a beat after it changes the score is not blurred. */
const changing = (b: number) => [HOOK_HIT, ...HITS.map((h) => h.at)].some((at) => b >= at && b < at + 0.5);

/**
 * What one frame is made of. A frame is the average of `n` moments while the shutter is open, each rendered as a picture
 * of its own and averaged by scripts/average.py. data/blur.json says how many each frame needs (scripts/motion.py): one
 * where nothing moves.
 */
export const MOMENTS = blur.flatMap((n, f) => Array.from({ length: n }, (_, i) => ({ f, i, n })));

export function Moment({ f, i, n }: { f: number; i: number; n: number }) {
  const b = f / FRAMES_PER_BEAT;
  const sharp = n > 1 && changing(b);
  return (
    <>
      <Picture b={b + (i / n) * SHUTTER} score={!sharp} />
      {sharp && (
        <AbsoluteFill style={knocked(b, 1)}>
          <Score b={b} />
        </AbsoluteFill>
      )}
    </>
  );
}

/** The film, a frame a frame; or, `blurred`, a moment a frame. */
export function Film({ blurred = false }: { blurred?: boolean }) {
  const f = useCurrentFrame();
  return (
    <Sized>
      <Stage>
        <Moment {...(blurred ? MOMENTS[f]! : { f, i: 0, n: 1 })} />
      </Stage>
    </Sized>
  );
}
