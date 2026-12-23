// data/catch.json, read as the film needs it: what the CPU carries at a beat, and where the game is.
import json from "../data/catch.json";
import type { State } from "./Sheet";
import { HITS, cycleAt, onFrame } from "./timeline";

type Sample = { cycle: number; nets: number[]; screen: number[] };
type Step = { cycle: number; block: number; row: number; paddle: number; score: number; key: number };
const nets = json.nets as { wires: Record<string, number>; ports: Record<string, Record<string, number>>; widths: Record<string, number> };
const run = json.run as { open: Sample[]; play: Sample[]; end: Sample[] };
export const shown = json.shown;
export const listing = json.listing;
export const WORDS = json.words;
/** The full adder with only B on, and with every input off. */
export const FULL_ON = json.full as unknown as State;
export const FULL_OFF = json.fullOff as unknown as State;
export const ADDER = json.adder as unknown as State;
export const ADD = (json.cpu as unknown as Record<string, State>).add!;
export const RESET = (json.cpu as unknown as Record<string, State>).reset!;

const states = new Map<Sample, State & { screen: number[]; look: string }>();
function stateOf(sample: Sample) {
  let s = states.get(sample);
  if (!s) {
    const value = (n: number) => sample.nets[n]!;
    s = {
      wires: Object.fromEntries(Object.entries(nets.wires).map(([w, n]) => [w, value(n)])),
      ports: Object.fromEntries(Object.entries(nets.ports).map(([c, ps]) => [c, Object.fromEntries(Object.entries(ps).map(([p, n]) => [p, value(n)]))])),
      widths: nets.widths,
      screen: sample.screen,
      look: `cycle ${sample.cycle}`,
    };
    states.set(sample, s);
  }
  return s;
}
const pick = (list: Sample[], from: number, b: number) => stateOf(list[Math.min(list.length - 1, Math.max(0, Math.floor((b - from) * 2 + 1e-6)))]!);
/** The CPU just after the first point, a clock cycle every half beat. */
export const cpuOpen = (b: number) => pick(run.open, 12, b);
/** The CPU during the drop, looked at every half beat, at real speed. */
export const cpuPlay = (b: number) => pick(run.play, 55, b);
export const cpuEnd = (b: number) => pick(run.end, 72, b);

const steps = json.steps as Step[];
/** Where the game is at a beat of the drop. For a moment after a hit the block is held on the paddle, so the hit is seen. */
export const HOLD = 0.14;
export function gameAt(beat: number): Step & { held: boolean } {
  const b = onFrame(beat);
  // After the last catch the game is over for the film: the paddle stays where it caught.
  if (b >= HITS.at(-1)!.at + HOLD) return { ...gameAt(HITS.at(-1)!.at), block: -1, held: false };
  const hit = HITS.find((h) => b >= h.at && b < h.at + HOLD);
  const cycle = hit ? shown[hit.score - 1]! - 40 : cycleAt(b, shown);
  let lo = 0;
  let hi = steps.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (steps[mid]!.cycle <= cycle) lo = mid;
    else hi = mid - 1;
  }
  return { ...steps[lo]!, held: hit !== undefined };
}
/** The score on HEX: a hit's own from its frame on. */
export const scoreAt = (b: number) => HITS.filter((h) => b >= h.at).length;
const DIGITS = [0x3f, 0x06, 0x5b, 0x4f, 0x66, 0x6d, 0x7d, 0x07, 0x7f, 0x6f];
export const digits = (score: number) => [DIGITS[Math.floor(score / 10)]!, DIGITS[score % 10]!] as const;
/** The screen's words: a block is 0x3C, the paddle 0xFF in row 31. */
export function words(g: { block: number; row: number; paddle: number }) {
  const w = Array<number>(256).fill(0);
  if (g.block >= 0) w[g.row * 8 + g.block] = 0x3c;
  w[248 + g.paddle] = 0xff;
  return w;
}
