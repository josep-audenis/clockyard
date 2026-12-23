// The one timeline (picture and sound both read it). Every time is in beats from the start of the film.
export const BPM = 120;
export const FPS = 60;
/** 120 BPM at 60 fps: a beat is exactly 30 frames, so every cut lands on a whole frame. */
export const FRAMES_PER_BEAT = (60 / BPM) * FPS;
export const BEATS = 84;
export const frame = (beat: number) => Math.round(beat * FRAMES_PER_BEAT);
/** The beat of the frame that `beat` falls in: what counts or is typed changes between frames, never inside one. */
export const onFrame = (beat: number) => Math.floor(beat * FRAMES_PER_BEAT + 1e-6) / FRAMES_PER_BEAT;

/** Scenes, each from its beat to the next one's. */
export const SCENES = [
  { id: "hook", at: 0 },
  { id: "question", at: 4 },
  { id: "black-box", at: 8 },
  { id: "opens", at: 12 },
  { id: "dive", at: 16 },
  { id: "gate", at: 24 },
  { id: "build", at: 32 },
  { id: "stack", at: 40 },
  { id: "program", at: 48 },
  { id: "hush", at: 54.5 },
  { id: "play", at: 56 },
  { id: "end", at: 72 },
] as const;

/** Where the picture cuts. Everywhere else a scene grows out of the one before it. */
export const CUTS = [48, 60, 64, 68];

/** Levels of the dive: one level every two beats, on 1 and 3. */
export const DIVE = [
  { at: 16, name: "Reference CPU" },
  { at: 18, name: "ALU" },
  { at: 20, name: "8-bit adder" },
  { at: 22, name: "Full adder" },
] as const;

/** The block lands on the paddle: the first point, then one on every 1 and 3 of the four bars of play. */
export const HOOK_HIT = 2;
export const HITS = [56, 58, 60, 62, 64, 66, 68, 70].map((at, i) => ({ at, score: i + 1 }));

/** The editor's top speed, 10,000 cycles a second, on the film's clock. */
export const CYCLES_PER_BEAT = 10_000 * (60 / BPM);
/** The game's cycle at a beat of the play section: real speed up to each hit, `shown` being the cycle of each; the start of each fall is cut. */
export function cycleAt(beat: number, shown: readonly number[]): number {
  const next = HITS.findIndex((h) => beat <= h.at);
  if (next < 0) return shown.at(-1)! + Math.round((beat - HITS.at(-1)!.at) * CYCLES_PER_BEAT);
  return shown[next]! - Math.round((HITS[next]!.at - beat) * CYCLES_PER_BEAT);
}

/** What is on screen to be read: `at` is when it has fully appeared, `until` when it starts to leave. */
export const TEXTS: { text: string; at: number; until: number }[] = [
  { text: "One point.", at: 2.2, until: 4 },
  { text: "Where did it come from?", at: 4.25, until: 7.75 },
  { text: "Computers are black boxes.", at: 8.25, until: 12 },
  { text: "This one opens.", at: 12.25, until: 15.75 },
  // The last level stays named until its gate answers.
  ...DIVE.map(({ at, name }) => ({ text: name, at: at + 0.25, until: at === 22 ? 26 : at + 2 })),
  { text: "0 XOR 1", at: 24.25, until: 31.5 },
  { text: "= 1", at: 26.1, until: 31.5 },
  { text: "Your point. One gate.", at: 26.25, until: 31.5 },
  { text: "So start with one gate.", at: 32.25, until: 39.75 },
  { text: "Stack them into a CPU.", at: 42.25, until: 47.75 },
  { text: "Write its program.", at: 48.25, until: 52 },
  { text: "Assembled 89 words.", at: 52.25, until: 54.5 },
  { text: "Every pixel goes through the gates.", at: 64.25, until: 68 },
  { text: "Build computers from their very first pulse.", at: 73, until: 84 },
  { text: "Free. Open source. In your desktop browser.", at: 76.25, until: 84 },
  { text: "clockyard.josepaudenis.com", at: 78, until: 84 },
];

/** Things that land. `px` is how far the camera is knocked; `sound` names what is heard, at the same beat. */
export const SLAMS: { at: number; px: number; sound: string }[] = [
  { at: HOOK_HIT, px: 30, sound: "block" },
  { at: 8, px: 36, sound: "lid" },
  { at: 9, px: 4, sound: "knock" },
  { at: 10, px: 5, sound: "knock" },
  { at: 11, px: 6, sound: "knock" },
  { at: 12, px: 26, sound: "open" },
  ...DIVE.slice(1).map(({ at }) => ({ at, px: 9, sound: "level" })),
  { at: 24, px: 9, sound: "level" },
  { at: 26, px: 10, sound: "gate" },
  { at: 32, px: 12, sound: "fall" },
  { at: 33, px: 5, sound: "place" },
  { at: 34, px: 5, sound: "place" },
  { at: 35, px: 5, sound: "place" },
  { at: 36, px: 3, sound: "snap" },
  { at: 37, px: 3, sound: "snap" },
  { at: 38, px: 7, sound: "place" },
  { at: 38.25, px: 7, sound: "place" },
  { at: 38.5, px: 7, sound: "place" },
  { at: 39, px: 2, sound: "click" },
  { at: 40, px: 7, sound: "gate" },
  { at: 41, px: 2, sound: "click" },
  { at: 42, px: 12, sound: "chip" },
  ...Array.from({ length: 7 }, (_, i) => ({ at: 42.5 + i / 4, px: 6, sound: "chip" })),
  { at: 45, px: 14, sound: "tile" },
  { at: 45.5, px: 16, sound: "tile" },
  { at: 46, px: 18, sound: "tile" },
  { at: 46.5, px: 20, sound: "tile" },
  { at: 47, px: 32, sound: "lid" },
  { at: 48, px: 8, sound: "level" },
  { at: 52, px: 4, sound: "click" },
  { at: 54.75, px: 4, sound: "place" },
  { at: 55, px: 2, sound: "click" },
  ...HITS.map(({ at }) => ({ at, px: 24, sound: "catch" })),
  { at: 72, px: 30, sound: "end" },
];

/** The lines typed into the program editor, a key at a time, each from its beat to its last. */
export const TYPED = [
  { text: "        ADI 1", from: 49, to: 49.75 },
  { text: "        STA 4", from: 50, to: 50.75 },
  { text: "        STA 0xFC", from: 51, to: 51.75 },
];
/** When each key is struck. */
export const KEYS = TYPED.flatMap(({ text, from, to }) => {
  const n = text.trim().length;
  return Array.from({ length: n }, (_, i) => from + ((to - from) * i) / (n - 1));
});
