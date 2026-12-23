// The virtual camera: a plane of cells seen flat or tilted, and what stands on it.
import type { CSSProperties, ReactNode } from "react";
import { AbsoluteFill } from "remotion";
import { CPU_VIEW, CpuSheet, type State } from "./Sheet";
import { clamp, easeInOut, lerp, ramp, type P } from "./motion";

/** Cell (x, y) sits at screen point (ax, ay), `k` pixels to a cell; the plane leans back by `rx` and turns by `rz`. */
export type Cam = { x: number; y: number; k: number; ax: number; ay: number; rx?: number; rz?: number; roll?: number };
export const PERSPECTIVE = 2400;
const U = 16;

/** Moves through cameras at given beats. Zooms are even to the eye, and pan with the zoom so the path stays straight. */
export function camAt(b: number, keys: readonly (Cam & { at: number; ease?: (u: number) => number })[]): Cam {
  const i = keys.findIndex((key) => b < key.at);
  if (i === 0) return keys[0]!;
  if (i < 0) return keys.at(-1)!;
  const [from, to] = [keys[i - 1]!, keys[i]!];
  const u = (to.ease ?? easeInOut)(ramp(b, from.at, to.at));
  const k = from.k * (to.k / from.k) ** u;
  const same = Math.abs(to.k / from.k - 1) < 0.02;
  const w = same ? u : (1 / k - 1 / from.k) / (1 / to.k - 1 / from.k);
  return { x: lerp(from.x, to.x, w), y: lerp(from.y, to.y, w), k, ax: lerp(from.ax, to.ax, u), ay: lerp(from.ay, to.ay, u), rx: lerp(from.rx ?? 0, to.rx ?? 0, u), rz: lerp(from.rz ?? 0, to.rz ?? 0, u), roll: lerp(from.roll ?? 0, to.roll ?? 0, u) };
}

/** Where a point of the plane, `z` cells above it, is on screen: the same sums as the CSS below. */
export function project(cam: Cam, width: number, height: number, x: number, y: number, z = 0): P {
  const [rx, rz] = [((cam.rx ?? 0) * Math.PI) / 180, ((cam.rz ?? 0) * Math.PI) / 180];
  const [px, py, pz] = [(x - cam.x) * cam.k, (y - cam.y) * cam.k, z * cam.k];
  const [x1, y1] = [px * Math.cos(rz) - py * Math.sin(rz), px * Math.sin(rz) + py * Math.cos(rz)];
  const [y2, z2] = [y1 * Math.cos(rx) - pz * Math.sin(rx), y1 * Math.sin(rx) + pz * Math.cos(rx)];
  const s = PERSPECTIVE / (PERSPECTIVE - z2);
  const o = { x: width / 2, y: height * 0.2 };
  return { x: o.x + (cam.ax + x1 - o.x) * s, y: o.y + (cam.ay + y2 - o.y) * s };
}

/** `children` are placed in cells times 16 from the plane's origin. */
export function World({ cam, dots = false, children }: { cam: Cam; dots?: boolean; children: ReactNode }) {
  const flat = !cam.rx && !cam.rz;
  const step = cam.k * (cam.k < 9 ? 4 : 1);
  const r = Math.max(1, cam.k / 16);
  return (
    <>
      {dots && flat && (
        <AbsoluteFill style={{ backgroundImage: `radial-gradient(circle, var(--bench-grid) ${r}px, transparent ${r + 0.6}px)`, backgroundSize: `${step}px ${step}px`, backgroundPosition: `${cam.ax - cam.x * cam.k - step / 2}px ${cam.ay - cam.y * cam.k - step / 2}px` }} />
      )}
      <AbsoluteFill style={flat ? {} : { perspective: PERSPECTIVE, perspectiveOrigin: "50% 20%" }}>
        <div
          style={{
            position: "absolute",
            left: 0,
            top: 0,
            width: 0,
            height: 0,
            transformOrigin: "0 0",
            // From afar wires are drawn thicker than the app's, or the machine is lost on a phone. Close up they are the app's.
            ["--bold" as string]: clamp(15 / cam.k, 1, 1.8).toFixed(3),
            transformStyle: flat ? "flat" : "preserve-3d",
            transform: flat
              ? `translate(${cam.ax}px, ${cam.ay}px) rotate(${cam.roll ?? 0}deg) scale(${cam.k / U}) translate(${-cam.x * U}px, ${-cam.y * U}px)`
              : `translate3d(${cam.ax}px, ${cam.ay}px, 0) rotate(${cam.roll ?? 0}deg) rotateX(${cam.rx ?? 0}deg) rotateZ(${cam.rz ?? 0}deg) scale3d(${cam.k / U}, ${cam.k / U}, ${cam.k / U}) translate3d(${-cam.x * U}px, ${-cam.y * U}px, 0)`,
          }}
        >
          {children}
        </div>
      </AbsoluteFill>
    </>
  );
}

const V = CPU_VIEW;
export const plate: CSSProperties = { position: "absolute", left: V.x * U, top: V.y * U, width: V.w * U, height: V.h * U, borderRadius: 24, outline: "6px solid var(--line-strong)", background: "var(--bench)" };

/** The CPU as a slab: its sheet on a plate, with an edge you can see. */
export function Slab({ state, screen, look, edge = true, hide, bare }: { state: State; screen: number[]; look: string; edge?: boolean; hide?: string[]; bare?: string[] }) {
  return (
    <div style={{ ...plate, ...(edge ? { boxShadow: "-32px 44px 0 #07090a" } : { outline: "none", background: "none" }) }}>
      <CpuSheet state={state} screen={screen} look={look} hide={hide} bare={bare} />
    </div>
  );
}

/** Height of the closed box, in cells. */
export const BOX = 34;
/** The box's walls, standing round the slab. `light` is how bright the seam under the lid is, `at` where along it. */
export function Walls({ light, at }: { light: number; at: number }) {
  const [w, h, z] = [V.w * U, V.h * U, BOX * U];
  const face: CSSProperties = { position: "absolute", border: "5px solid var(--line-strong)" };
  return (
    <>
      <div style={{ ...face, left: V.x * U, top: V.y * U, width: z, height: h, transformOrigin: "0 0", transform: "rotateY(-90deg)", background: "#0a0c0e" }} />
      <div style={{ ...face, left: V.x * U, top: (V.y + V.h) * U, width: w, height: z, transformOrigin: "0 0", transform: "rotateX(90deg)", background: "linear-gradient(#0c0f11, #14181c)", overflow: "hidden" }}>
        <div style={{ position: "absolute", left: 0, right: 0, bottom: 30, height: 40, background: "#050607" }} />
        <div style={{ position: "absolute", left: `${at * 100}%`, bottom: 30, width: 900, height: 40, marginLeft: -450, opacity: light, background: "linear-gradient(90deg, transparent, var(--signal-high) 30%, var(--signal-high) 70%, transparent)", boxShadow: "0 0 140px 50px #ffb22440" }} />
      </div>
    </>
  );
}

/** The lid, `z` cells up, shifted and turned. */
export function Lid({ x = 0, y = 0, z, turn = "" }: { x?: number; y?: number; z: number; turn?: string }) {
  return (
    <div
      style={{
        ...plate,
        outline: "6px solid var(--line-strong)",
        background: "linear-gradient(200deg, #2b333c, #14181c 75%)",
        boxShadow: "-20px 28px 0 #07090a",
        transform: `translate3d(${x * U}px, ${y * U}px, ${z * U}px) ${turn}`,
      }}
    />
  );
}
