import { expect, test } from "vitest";
import { cut, cutAll, cutDiagnostics, cutSorted } from "./paths";

test("a path is cut to what the sheet shown calls it, at each level (ADR 0052)", () => {
  const path = "bench/cpu/alu/sum";
  expect(cut("", path)).toBe("bench");
  expect(cut("bench/", path)).toBe("cpu");
  expect(cut("bench/cpu/", path)).toBe("alu");
  expect(cut("bench/cpu/alu/", path)).toBe("sum");
  // Elsewhere: another chip, the chip itself, and one whose ID only starts the same.
  expect(cut("bench/cpu/", "bench/ram/cell")).toBeNull();
  expect(cut("bench/cpu/", "bench/cpu")).toBeNull();
  expect(cut("bench/cpu/", "bench/cpu-2/alu")).toBeNull();
});

test("cut lists drop repeats and what is elsewhere; a diagnostic's keep their order, the others are sorted after the cut", () => {
  // `cpu-2/t` sorts before `cpu/t`, as "-" does before "/", but `cpu` before `cpu-2`.
  const paths = ["cpu-2/t", "cpu/t", "cpu/u", "x"];
  expect(cutAll("", paths)).toEqual(["cpu-2", "cpu", "x"]);
  expect(cutSorted("", paths)).toEqual(["cpu", "cpu-2", "x"]);
  expect(cutAll("cpu/", paths)).toEqual(["t", "u"]);
  const d = { severity: "error" as const, code: "unstable" as const, message: "m", ids: paths };
  expect(cutDiagnostics("", [d])).toEqual([{ ...d, ids: ["cpu-2", "cpu", "x"] }]);
});
