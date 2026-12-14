import type { Diagnostic } from "./protocol";

/** A bus conflict's message without the " at tick N" the engine adds once it has ended: one per bus (ADR 0044). */
const bus = (d: Diagnostic) => d.message.replace(/ at tick \d+$/, "");

/**
 * The report of a frame's chunks of ticks, merged as the engine merges a call's ticks (ADR 0044 items 3 and 4): the
 * last chunk's report, then each bus seen in conflict in an earlier chunk and not in the last, as first seen. An error
 * comes alone, as the last chunk then has it. `time` is the engine's time after each chunk. A conflict that lasted to
 * the end of a chunk comes from the engine without its tick, so if it ends later it carries that chunk's last tick,
 * the latest the worker knows it at.
 */
export function mergeChunks(chunks: { diagnostics: Diagnostic[]; time: number }[]): Diagnostic[] {
  const last = chunks.at(-1);
  if (!last) return [];
  if (last.diagnostics.some((d) => d.severity === "error")) return last.diagnostics;
  const now = new Set(last.diagnostics.filter((d) => d.code === "busConflict").map(bus));
  const ended = new Map<string, Diagnostic>();
  for (const { diagnostics, time } of chunks.slice(0, -1)) {
    for (const d of diagnostics) {
      const key = bus(d);
      if (d.code !== "busConflict" || now.has(key) || ended.has(key)) continue;
      ended.set(key, d.message === key ? { ...d, message: `${key} at tick ${time}` } : d);
    }
  }
  return [...last.diagnostics, ...ended.values()];
}
