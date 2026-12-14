import type { Diagnostic } from "./protocol";

/**
 * The report of a frame's chunks of ticks, merged as the engine merges a call's ticks (ADR 0044 items 3 and 4): an
 * error alone, as the last chunk then has it; else the last chunk's warnings, then each bus in conflict in an earlier
 * chunk and not in the last, as first seen, with the buses in the engine's order. `time` is the engine's time after
 * each chunk. A conflict that lasted to the end of a chunk comes from the engine without its tick, so if it ends later
 * it carries that chunk's last tick, the latest the worker knows it at, and the values it had then.
 */
export function mergeChunks(chunks: { diagnostics: Diagnostic[]; time: number }[]): Diagnostic[] {
  const last = chunks.at(-1);
  if (!last) return [];
  if (last.diagnostics.some((d) => d.severity === "error")) return last.diagnostics;
  const buses = new Map<number, Diagnostic>();
  for (const d of last.diagnostics) if (d.bus !== undefined) buses.set(d.bus, d);
  for (const { diagnostics, time } of chunks.slice(0, -1)) {
    for (const d of diagnostics) {
      if (d.bus === undefined || buses.has(d.bus)) continue;
      buses.set(d.bus, / at tick \d+$/.test(d.message) ? d : { ...d, message: `${d.message} at tick ${time}` });
    }
  }
  return [...last.diagnostics.filter((d) => d.bus === undefined), ...[...buses.values()].sort((a, b) => (a.bus ?? 0) - (b.bus ?? 0))];
}
