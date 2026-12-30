import { expect, test } from "vitest";
import { isButton, notePresses } from "./presses";

test("a release at the tick of its press is short while running; later, paused, or a held 1 sent again is not (ADR 0038)", () => {
  const at = new Map<string, number>();
  const buttons = new Set(["p", "q"]);
  // A switch is not a button.
  expect(notePresses(at, buttons, { s: 1, p: 1 }, 10, true)).toEqual([]);
  expect(notePresses(at, buttons, { s: 0, p: 0 }, 10, true)).toEqual(["p"]);
  // Held across a tick.
  notePresses(at, buttons, { p: 1 }, 10, true);
  expect(notePresses(at, buttons, { p: 0 }, 11, true)).toEqual([]);
  // Paused: no tick could have fallen, so nothing is missed by running.
  notePresses(at, buttons, { q: 1 }, 20, false);
  expect(notePresses(at, buttons, { q: 0 }, 20, false)).toEqual([]);
  // A reload sending a held 1 again keeps the first tick.
  notePresses(at, buttons, { p: 1 }, 30, true);
  notePresses(at, buttons, { p: 1 }, 31, true);
  expect(notePresses(at, buttons, { p: 0 }, 31, true)).toEqual([]);
});

test("a push button is known by its path at any depth, and nothing else is one (ADR 0052)", () => {
  const button = { id: "b", kind: "button" };
  const circuit = {
    components: [button, { id: "s", kind: "switch" }, { id: "u", kind: "custom", definition: "outer" }],
    definitions: [
      { id: "outer", components: [{ id: "v", kind: "custom", definition: "inner" }, { id: "s", kind: "switch" }] },
      { id: "inner", components: [button] },
    ],
  };
  expect(["b", "u/v/b", "s", "u/s", "u/b", "u/v", "x/b", ""].map((path) => isButton(circuit, path))).toEqual([true, true, false, false, false, false, false, false]);
});
