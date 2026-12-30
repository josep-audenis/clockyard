import type { Diagnostic } from "./protocol";

/**
 * The engine names a part by its full path: the IDs of the chips that hold it, then its own, joined by `/` (ADR 0052).
 * These turn such a path into what the sheet at `prefix` calls it: `""` for the simulated sheet, else the path of the
 * chip looked into with a `/` after it. Names only, never values.
 */

/** The part itself, or the chip on that sheet that holds it; null for one elsewhere. */
export function cut(prefix: string, path: string): string | null {
  if (!path.startsWith(prefix)) return null;
  const end = path.indexOf("/", prefix.length);
  return path.slice(prefix.length, end < 0 ? undefined : end);
}

/** Each path cut, those elsewhere left out, without repeats, in the order first seen: a diagnostic's IDs. */
export const cutAll = (prefix: string, paths: string[]): string[] => [...new Set(paths.flatMap((path) => cut(prefix, path) ?? []))];

/** `cutAll` in ID order: a bus's drivers and a held settle's parts. Sorted after the cut, since `a-2/x` sorts before `a/x`. */
export const cutSorted = (prefix: string, paths: string[]): string[] => cutAll(prefix, paths).sort();

/** The diagnostics with their IDs cut. */
export const cutDiagnostics = (prefix: string, diagnostics: Diagnostic[]): Diagnostic[] =>
  diagnostics.map((d) => ({ ...d, ids: cutAll(prefix, d.ids) }));
