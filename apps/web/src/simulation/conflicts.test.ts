import { expect, test } from "vitest";
import { mergeChunks } from "./conflicts";
import type { Diagnostic } from "./protocol";

const conflict = (message: string): Diagnostic => ({ severity: "warning", code: "busConflict", message, ids: ["ta", "tb"] });
const AB = "tri-state buffers ta (0x5A) and tb (0x0F) drive one bus at once; it reads X where they differ";
const CD = "tri-state buffers tc (0x1) and td (0x0) drive one bus at once; it reads X where they differ";
const unsettled: Diagnostic = { severity: "warning", code: "unsettled", message: "a loop did not settle", ids: ["n"] };
const unstable: Diagnostic = { severity: "error", code: "unstable", message: "did not settle", ids: ["n"] };

test("a frame's chunks keep every bus seen in conflict, once, as the engine keeps a call's ticks (ADR 0044)", () => {
  expect(mergeChunks([])).toEqual([]);
  // Lasting to the last chunk: as that chunk found it, however earlier chunks reported it.
  expect(mergeChunks([{ diagnostics: [conflict(`${AB} at tick 3`)], time: 64 }, { diagnostics: [conflict(AB)], time: 128 }])).toEqual([conflict(AB)]);
  // Ended in an earlier chunk: as first seen, its tick kept.
  expect(
    mergeChunks([
      { diagnostics: [conflict(`${AB} at tick 3`)], time: 64 },
      { diagnostics: [conflict(`${AB} at tick 70`)], time: 128 },
      { diagnostics: [unsettled], time: 192 },
    ]),
  ).toEqual([unsettled, conflict(`${AB} at tick 3`)]);
  // Lasted to the end of a chunk, then ended: that chunk's last tick, the latest known.
  expect(
    mergeChunks([
      { diagnostics: [conflict(AB)], time: 64 },
      { diagnostics: [conflict(CD)], time: 128 },
    ]),
  ).toEqual([conflict(CD), conflict(`${AB} at tick 64`)]);
  // An error comes alone.
  expect(mergeChunks([{ diagnostics: [conflict(AB)], time: 64 }, { diagnostics: [unstable], time: 70 }])).toEqual([unstable]);
});
