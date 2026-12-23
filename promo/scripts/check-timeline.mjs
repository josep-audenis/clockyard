// Reading time: at least 0.35 s plus 0.25 s a word, from when a text has fully appeared. Cuts and hits on whole beats.
import assert from "node:assert/strict";
import { BEATS, BPM, DIVE, HITS, HOOK_HIT, SCENES, TEXTS, frame } from "../src/timeline.ts";
const seconds = (beats) => (beats * 60) / BPM;
let bad = 0;
for (const { text, at, until } of TEXTS) {
  const has = seconds(until - at);
  const needs = 0.35 + 0.25 * text.split(/\s+/).length;
  const ok = has >= needs - 1e-9;
  if (!ok) bad++;
  console.log(`${ok ? "ok  " : "FAIL"} ${seconds(at).toFixed(2)}-${seconds(until).toFixed(2)} s  has ${has.toFixed(2)}  needs ${needs.toFixed(2)}  ${text}`);
}
assert.equal(bad, 0, `${bad} text(s) too short to read`);
for (const { at } of [...HITS, ...DIVE]) assert.equal(at % 2, 0, `beat ${at} is not a 1 or a 3`);
assert.equal((HITS.at(-1).at + 2 - HITS[0].at) % 16, 0, "the play section is not whole 4-bar phrases");
assert.equal(HOOK_HIT % 1, 0);
for (const { id, at } of SCENES) if (id !== "hush") assert.equal(at % 4, 0, `${id} does not start on a bar`);
console.log(`${seconds(BEATS)} s, ${frame(BEATS)} frames`);
