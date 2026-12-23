// Motion as pure functions of the beat. No clock, no random: the same frame is the same picture every time.
import { BPM } from "./timeline";

const SPB = 60 / BPM;
export const clamp = (x: number, lo = 0, hi = 1) => Math.min(hi, Math.max(lo, x));
export const lerp = (a: number, b: number, u: number) => a + (b - a) * u;
export const ramp = (b: number, from: number, to: number) => clamp((b - from) / (to - from));
export const easeOut = (u: number, p = 3) => 1 - (1 - u) ** p;
export const easeIn = (u: number, p = 3) => u ** p;
export const easeInOut = (u: number) => (u < 0.5 ? 4 * u ** 3 : 1 - (2 - 2 * u) ** 3 / 2);

/** A damped spring let go at beat `at`: 0 before, settles on 1, overshooting when `z` is under 1. */
export function spring(b: number, at: number, hz = 3, z = 0.45): number {
  const t = (b - at) * SPB;
  if (t <= 0) return 0;
  const w = 2 * Math.PI * hz;
  const d = w * Math.sqrt(1 - z * z);
  return 1 - Math.exp(-z * w * t) * (Math.cos(d * t) + ((z * w) / d) * Math.sin(d * t));
}
/** What a hit at beat `at` leaves behind: a ringing that starts at full speed and dies. */
export function ring(b: number, at: number, hz = 9, decay = 10): number {
  const t = (b - at) * SPB;
  return t < 0 ? 0 : Math.exp(-decay * t) * Math.sin(2 * Math.PI * hz * t);
}
/** 1 at the hit, gone soon after. */
export const punch = (b: number, at: number, decay = 9) => (b < at ? 0 : Math.exp(-decay * (b - at) * SPB));

/** The camera's shake: every hit pushes it down and a little aside, each in its own direction. */
export function shake(b: number, hits: readonly (readonly [at: number, px: number])[]) {
  let [x, y, r] = [0, 0, 0];
  hits.forEach(([at, px], i) => {
    const side = i % 2 ? 1 : -1;
    y += px * ring(b, at, 8, 11);
    x += side * 0.45 * px * ring(b, at, 11, 12);
    r += side * 0.02 * px * ring(b, at, 6, 10);
  });
  // A knock that can no longer be seen is none: a changed hit must not change every frame after it.
  const seen = (v: number, by: number) => Math.round(v * by) / by || 0;
  return { x: seen(x, 100), y: seen(y, 100), r: seen(r, 5000) };
}

export type P = { x: number; y: number };
/** The part of a polyline up to `u` of its length, and where it ends. */
export function cut(points: P[], u: number): { points: P[]; head: P } {
  const total = points.slice(1).reduce((sum, p, i) => sum + Math.hypot(p.x - points[i]!.x, p.y - points[i]!.y), 0);
  let left = total * clamp(u);
  const out = [points[0]!];
  for (let i = 1; i < points.length; i++) {
    const [a, c] = [points[i - 1]!, points[i]!];
    const len = Math.hypot(c.x - a.x, c.y - a.y);
    if (len >= left) {
      const f = len ? left / len : 0;
      out.push({ x: lerp(a.x, c.x, f), y: lerp(a.y, c.y, f) });
      break;
    }
    out.push(c);
    left -= len;
  }
  return { points: out, head: out.at(-1)! };
}
