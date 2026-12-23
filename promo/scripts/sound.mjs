// The film's music and effects, synthesized here from nothing: no samples, no loops. Reads the same timeline as the
// picture, so a hit seen is a hit heard. Writes out/sound/film.wav (48 kHz, stereo) and says how loud it is.
// Usage: node scripts/sound.mjs
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { BEATS, BPM, HITS, KEYS, SLAMS } from "../src/timeline.ts";

const RATE = 48000;
const TAU = 2 * Math.PI;
const SPB = 60 / BPM;
const length = Math.round(BEATS * SPB * RATE);
const at = (beat) => Math.round(beat * SPB * RATE);
const hz = (midi) => 440 * 2 ** ((midi - 69) / 12);

/** Two channels; `music` ducks under kicks, `hits` does not, `room` is what goes to the reverb. */
const bus = () => [new Float32Array(length), new Float32Array(length)];
const [music, hits, room] = [bus(), bus(), bus()];

// Noise from a fixed seed: the same film sounds the same every time.
let seed = 0x1ce4e5b9;
const noise = () => {
  seed ^= seed << 13;
  seed ^= seed >>> 17;
  seed ^= seed << 5;
  return (seed | 0) / 2 ** 31;
};
/** A state-variable filter, one for each sound: returns low, band and high of what is put in. */
function filter() {
  let [a, b] = [0, 0];
  return (x, cutoff, q = 0.7) => {
    const g = Math.tan((Math.PI * Math.min(cutoff, RATE * 0.45)) / RATE);
    const k = 1 / q;
    const h = (x - (g + k) * a - b) / (1 + g * (g + k));
    const band = g * h + a;
    const low = g * band + b;
    a = g * h + band;
    b = g * band + low;
    return { low, band, high: h };
  };
}
/** Adds `fn(seconds, index)` to a bus from `beat`, for `seconds`. Every sound starts and ends at zero, so none clicks. */
function play(out, beat, seconds, fn, { gain = 1, pan = 0, send = 0 } = {}) {
  const start = at(beat);
  const n = Math.min(Math.round(seconds * RATE), length - start);
  const [l, r] = [Math.cos(((pan + 1) * Math.PI) / 4), Math.sin(((pan + 1) * Math.PI) / 4)];
  for (let i = 0; i < n; i++) {
    if (start + i < 0) continue;
    const v = fn(i / RATE, i) * gain * Math.min(1, i / 24, (n - i) / 240);
    out[0][start + i] += v * l * Math.SQRT2;
    out[1][start + i] += v * r * Math.SQRT2;
    room[0][start + i] += v * l * send;
    room[1][start + i] += v * r * send;
  }
}
const drive = (x, k) => Math.tanh(x * k) / Math.tanh(k);

// --- Instruments ----------------------------------------------------------------------------------------------------
/** A falling sine with a knock on the front. */
function kick(beat, gain = 1, { from = 150, to = 46, long = 0.34 } = {}) {
  let phase = 0;
  const f = filter();
  play(hits, beat, long * 2.2, (t) => {
    phase += (TAU * (to + (from - to) * Math.exp(-t * 34))) / RATE;
    // The knock is what a phone plays of a kick: a second, higher drop and a tap.
    const knock = Math.sin(phase * 2.6) * Math.exp(-t * 26) * 0.5;
    return drive(Math.sin(phase) * Math.exp(-t / long), 2.4) * 0.8 + knock + 0.9 * f(noise(), 3200).band * Math.exp(-t * 150);
  }, { gain });
}
/** Metal struck: partials that do not line up, each dying at its own speed. */
function metal(beat, base, gain, { long = 0.5, pan = 0, send = 0.3, ratios = [1, 1.483, 2.12, 2.93, 4.07, 5.41] } = {}) {
  play(hits, beat, long * 3, (t) => ratios.reduce((s, r, i) => s + (Math.sin(TAU * base * r * t + i) * Math.exp((-t * (1 + i * 0.8)) / long)) / (1 + i * 0.7), 0) * 0.4, { gain, pan, send });
}
/** A thump of filtered noise. */
function thud(beat, cutoff, gain, { long = 0.12, send = 0.15, pan = 0 } = {}) {
  const f = filter();
  play(hits, beat, long * 5, (t) => f(noise(), cutoff * (0.4 + 0.6 * Math.exp(-t * 20)), 1.1).low * Math.exp(-t / long) * 2.4, { gain, send, pan });
}
/** A small switch: a click and its spring. */
function click(beat, gain = 0.5, pan = 0, pitch = 1) {
  const f = filter();
  play(hits, beat, 0.09, (t) => f(noise(), 3400 * pitch, 2).band * Math.exp(-t * 170) * 1.6 + Math.sin(TAU * 1850 * pitch * t) * Math.exp(-t * 95) * 0.35, { gain, pan, send: 0.12 });
}
function hat(beat, gain = 0.2, long = 0.035, pan = 0.15) {
  const f = filter();
  play(music, beat, long * 6, (t) => f(noise(), 8500, 0.9).high * Math.exp(-t / long), { gain, pan });
}
function snare(beat, gain = 0.6) {
  const f = filter();
  play(hits, beat, 0.4, (t) => f(noise(), 1900, 0.8).band * Math.exp(-t * 17) * 1.5 + Math.sin(TAU * (185 + 60 * Math.exp(-t * 50)) * t) * Math.exp(-t * 24) * 0.7, { gain, send: 0.22 });
}
/** Two saws a hair apart through a filter that closes: the bass. */
function bass(beat, midi, beats, gain = 0.34, open = 900) {
  const f = filter();
  const w = hz(midi);
  play(music, beat, beats * SPB, (t) => {
    const saw = (p) => 2 * (p - Math.floor(p + 0.5));
    const x = 0.6 * saw(w * t) + 0.6 * saw(w * 1.006 * t) + 0.9 * saw(2 * w * t) + 0.5 * saw(4.01 * w * t);
    return drive(f(x, 240 + 1.7 * open * Math.exp(-t * 7), 1.9).low * 0.7, 2.2) * Math.exp(-t * 1.6);
  }, { gain });
}
/** The pulse: a plain sine with an octave over it, the sound of a 1. */
function ping(beat, midi, gain = 0.3, { long = 0.28, pan = 0, send = 0.45, out = music } = {}) {
  const w = hz(midi);
  play(out, beat, long * 5, (t) => (Math.sin(TAU * w * t) + 0.35 * Math.sin(TAU * 2 * w * t) * Math.exp(-t * 14)) * Math.exp(-t / long), { gain, pan, send });
}
/** Held notes, slightly detuned between the ears, opening and closing slowly. */
function pad(from, to, notes, gain = 0.1, cut = [300, 900]) {
  const seconds = (to - from) * SPB;
  for (const side of [-1, 1]) {
    const f = filter();
    play(music, from, seconds, (t) => {
      const u = t / seconds;
      let x = 0;
      for (const n of notes) {
        const p = hz(n) * (1 + side * 0.0022) * t;
        x += 2 * (p - Math.floor(p + 0.5));
      }
      return (f(x / notes.length, cut[0] + (cut[1] - cut[0]) * u, 0.8).low) * Math.min(1, t * 2.5, (seconds - t) * 5);
    }, { gain, pan: side * 0.85, send: 0.35 });
  }
}
/** Air rushing up to a beat and cut off on it. */
function rise(from, to, gain = 0.25, [low, high] = [400, 6000], shape = 2.4) {
  const f = filter();
  const seconds = (to - from) * SPB;
  play(hits, from, seconds, (t) => f(noise(), low * (high / low) ** (t / seconds), 1.4).band * (t / seconds) ** shape, { gain, send: 0.1 });
}
/** Air let go: starts on the beat and falls away. */
function whoosh(beat, gain = 0.25, [high, low] = [3500, 250], long = 0.5) {
  const f = filter();
  play(hits, beat, long, (t) => f(noise(), high * (low / high) ** (t / long), 1).band * Math.sin(Math.PI * Math.min(1, (t / long) ** 0.5)) ** 1.5, { gain, send: 0.2 });
}
/** A note sliding, for falling and rising things. */
function slide(from, to, [a, c], gain = 0.12, shape = 1) {
  const seconds = (to - from) * SPB;
  let phase = 0;
  play(hits, from, seconds, (t) => {
    const u = (t / seconds) ** shape;
    phase += (TAU * a * (c / a) ** u) / RATE;
    return (Math.sin(phase) + 0.3 * Math.sin(2 * phase)) * (0.3 + 0.7 * u);
  }, { gain, send: 0.2 });
}

// --- What is seen to land -------------------------------------------------------------------------------------------
const D = 38; // the key: D minor
const LANDS = {
  block: (b) => (kick(b, 1, { from: 190, to: 41, long: 0.6 }), metal(b, 220, 0.5, { long: 0.5 }), thud(b, 900, 0.7), ping(b, D + 36, 0.4, { long: 0.6, out: hits })),
  lid: (b) => (kick(b, 1.05, { from: 130, to: 36, long: 0.7 }), thud(b, 420, 1.1, { long: 0.3, send: 0.5 }), metal(b, 98, 0.55, { long: 0.9, send: 0.6 })),
  // Something inside wants out: a heartbeat behind a wall, harder each time.
  knock: (b, i) => (kick(b, 0.45 + 0.1 * i, { from: 95, to: 48, long: 0.2 }), thud(b, 520, 0.4 + 0.12 * i, { long: 0.09, send: 0.5 })),
  open: (b) => (kick(b, 0.85, { long: 0.35 }), metal(b, 164, 0.55, { long: 0.8, send: 0.5 }), whoosh(b, 0.26, [4200, 400], 0.9)),
  level: (b) => (kick(b, 0.72), thud(b, 1500, 0.4), metal(b, 330, 0.16, { long: 0.2 })),
  gate: (b) => (kick(b, 0.6, { long: 0.3 }), ping(b, D + 36, 0.36, { long: 0.7, out: hits }), ping(b, D + 43, 0.26, { long: 0.8, out: hits })),
  fall: (b) => (click(b, 0.7, 0, 0.7), thud(b, 500, 0.7, { long: 0.22, send: 0.4 }), whoosh(b, 0.4, [2600, 160], 0.7)),
  place: (b) => (thud(b, 1300, 0.62, { long: 0.06 }), click(b, 0.5), kick(b, 0.32, { from: 120, to: 62, long: 0.12 })),
  snap: (b) => (click(b, 0.75, 0, 1.25), ping(b, D + 24, 0.2, { long: 0.12, out: hits })),
  click: (b) => (click(b, 0.95), click(b + 0.09, 0.4, 0, 0.8)),
  chip: (b, i) => (thud(b, 1100, 0.55, { long: 0.07 }), metal(b, 260 + 22 * i, 0.22, { long: 0.14, send: 0.2 }), kick(b, 0.3, { from: 130, to: 60, long: 0.12 })),
  tile: (b, i) => (kick(b, 0.7 + 0.06 * i, { from: 140, to: 44, long: 0.36 }), thud(b, 700, 0.8, { long: 0.14, send: 0.35 }), metal(b, 130 + 12 * i, 0.32, { long: 0.45, send: 0.4 })),
  // Each catch a step up: the score is heard to rise.
  catch: (b, i) => (kick(b, 1, { from: 175, to: 43, long: 0.42 }), snareless(b), metal(b, 294, 0.24, { long: 0.22 }), ping(b, D + 24 + [0, 3, 5, 7, 10, 12, 15, 19][i], 0.42, { long: 0.42, out: hits })),
  end: (b) => (kick(b, 1.1, { from: 190, to: 36, long: 0.95 }), metal(b, 147, 0.4, { long: 1.3, send: 0.7 }), thud(b, 600, 0.8, { long: 0.3, send: 0.6 })),
};
const snareless = (b) => thud(b, 2400, 0.42, { long: 0.05 });
const nth = {};
for (const { at: b, sound } of SLAMS) LANDS[sound](b, (nth[sound] = (nth[sound] ?? -1) + 1));
KEYS.forEach((b, i) => click(b, 0.42, i % 2 ? 0.25 : -0.25, 0.75 + 0.12 * ((i * 7) % 4)));

// --- Movement between ------------------------------------------------------------------------------------------------
slide(0, 2, [1150, 240], 0.12, 1.7); // the block falls
rise(0.4, 2, 0.16, [300, 2600]);
slide(4.8, 7.3, [294, 587], 0.05); // back along the wire
rise(7.05, 8, 0.34, [250, 3000], 3); // the lid comes down
rise(16.6, 18, 0.32, [300, 5200]);
for (const b of [20, 22]) rise(b - 0.8, b, 0.16, [500, 5200]);
rise(23, 24, 0.12, [300, 1800]);
rise(41.2, 42, 0.26, [500, 4200]);
rise(44.4, 45, 0.2, [400, 5000]); // quieter than the others: it must not cover the first tile landing
rise(47.1, 48, 0.42, [300, 8000]);
whoosh(54.35, 0.32, [1800, 120], 0.45); // the editor drops away
whoosh(55, 0.07, [1200, 300], 0.35); // the screen comes up
rise(71, 72, 0.34, [300, 6500], 2.6);

// --- Music ----------------------------------------------------------------------------------------------------------
// Quiet, then a machine: a tick, a low note, the kick; nothing in the hush; everything in the drop.
const minor = [0, 3, 7, 10, 12, 15];
pad(2, 8, [D + 12, D + 19, D + 24], 0.1, [250, 700]);
for (let b = 3; b < 8; b += 1) hat(b, 0.09, 0.02);
// Locked in the box.
pad(8, 12, [D, D + 7], 0.13, [120, 260]);
for (let b = 8; b < 12; b += 1) ping(b, D + 36, 0.07, { long: 0.12, send: 0.8 });
// It opens: the groove starts.
const CHORDS = [[D, D + 12, D + 15, D + 19], [D - 4, D + 8, D + 12, D + 15], [D - 2, D + 10, D + 14, D + 17], [D + 3, D + 10, D + 15, D + 19]];
const groove = (from, to, { full = false, arp = 0.12, kicks = true } = {}) => {
  for (let b = from; b < to; b += 4) {
    const chord = CHORDS[Math.floor((b - from) / 4) % 4];
    pad(b, Math.min(b + 4, to), chord.slice(1), full ? 0.17 : 0.1, full ? [900, 2600] : [350, 1100]);
    for (let i = 0; i < 8 && b + i / 2 < to; i++) bass(b + i / 2, chord[0] + (i === 7 ? 12 : 0), 0.46, full ? 0.4 : 0.28, full ? 1500 : 600);
    for (let i = 0; i < 16 && b + i / 4 < to; i++) {
      hat(b + i / 4, (full ? 0.15 : 0.09) * [1, 0.45, 1.5, 0.45][i % 4], i % 4 === 2 && full ? 0.09 : 0.028);
      if (arp) ping(b + i / 4, chord[1] + 12 + minor[(i * 5) % 6], arp * (i % 4 ? 0.7 : 1), { long: 0.13, pan: i % 2 ? 0.5 : -0.5, send: 0.3 });
    }
  }
  if (kicks) for (let b = from; b < to; b++) if (!SLAMS.some((s) => s.at === b && s.px > 6)) kick(b, full ? 0.8 : 0.55);
  if (full) for (let b = from + 1; b < to; b += 2) snare(b, 0.6);
};
groove(12, 24);
// One gate: the music thins to a tick, and the pulse is heard going through.
pad(24, 32, [D + 12, D + 19], 0.07, [220, 420]);
for (let b = 24; b < 32; b++) hat(b, 0.12, 0.018, 0);
for (const b of [28.75, 30.75]) ping(b, D + 36, 0.2, { long: 0.5 });
// Built by hand: only the bass under the clicks, then more with each step.
for (let b = 32; b < 40; b += 0.5) bass(b, D, 0.42, b < 36 ? 0.16 : 0.22, 350);
for (let b = 36; b < 40; b++) (kick(b, 0.42), hat(b + 0.5, 0.12));
groove(40, 48, { arp: 0.1 });
groove(48, 54, { arp: 0.05 });
// The hush, 54.5 to 56: one far-off tick a beat and the click on Run, then a breath.
rise(55.1, 55.75, 0.1, [200, 5000], 3);
groove(56, 72, { full: true, arp: 0.13 });
// The end: let it ring, with the pulse still beating.
pad(72, 84, [D, D + 12, D + 19, D + 24, D + 27], 0.17, [1800, 260]);
for (let b = 74; b < 83; b += 2) ping(b, D + 36, 0.16 * (1 - (b - 74) / 14), { long: 0.5, send: 0.7 });
[[73, 24], [76, 27], [78, 31]].forEach(([b, n]) => ping(b, D + n, 0.2, { long: 0.8, send: 0.6 }));

// --- Mix ------------------------------------------------------------------------------------------------------------
// A plain reverb: eight delays that feed each other (a Hadamard mix), damped.
const tails = [1433, 1601, 1867, 2053, 2251, 2399, 2617, 2797].map((n) => ({ line: new Float32Array(n), i: 0, low: 0 }));
const wet = bus();
for (let i = 0; i < length; i++) {
  const v = tails.map((t) => (t.low += 0.42 * (t.line[t.i] - t.low)));
  for (let step = 4; step; step >>= 1) for (let a = 0; a < 8; a++) if (!(a & step)) [v[a], v[a + step]] = [v[a] + v[a + step], v[a] - v[a + step]];
  tails.forEach((t, k) => {
    t.line[t.i] = room[k & 1][i] + v[k] * 0.3535 * 0.83;
    t.i = (t.i + 1) % t.line.length;
  });
  wet[0][i] = (v[0] + v[2] + v[4]) * 0.2;
  wet[1][i] = (v[1] + v[3] + v[5]) * 0.2;
}
// The music steps back for a moment at every kick, so the hits have room.
const duck = new Float32Array(length).fill(1);
const kicks = [...SLAMS.filter((s) => s.px >= 7).map((s) => s.at), ...Array.from({ length: 12 }, (_, i) => 12 + i), ...Array.from({ length: 14 }, (_, i) => 40 + i), ...Array.from({ length: 16 }, (_, i) => 56 + i)];
for (const b of kicks) for (let i = 0; i < 0.26 * RATE && at(b) + i < length; i++) duck[at(b) + i] = Math.min(duck[at(b) + i], 0.35 + 0.65 * (i / (0.26 * RATE)) ** 1.4);
function biquad(x, [b0, b1, b2, a1, a2]) {
  const y = new Float64Array(x.length);
  let [x1, x2, y1, y2] = [0, 0, 0, 0];
  for (let i = 0; i < x.length; i++) {
    y[i] = b0 * x[i] + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
    [x2, x1, y2, y1] = [x1, x[i], y1, y[i]];
  }
  return y;
}
/** A shelf (RBJ): everything beyond `f0` up or down by `db`. */
function shelf(x, kind, f0, db) {
  const A = 10 ** (db / 40);
  const w = (TAU * f0) / RATE;
  const c = Math.cos(w);
  const alpha = (Math.sin(w) / 2) * Math.SQRT2;
  const [s, k] = [kind === "low" ? 1 : -1, 2 * Math.sqrt(A) * alpha];
  const a0 = A + 1 + s * (A - 1) * c + k;
  return biquad(x, [(A * (A + 1 - s * (A - 1) * c + k)) / a0, (s * 2 * A * (A - 1 - s * (A + 1) * c)) / a0, (A * (A + 1 - s * (A - 1) * c - k)) / a0, (-s * 2 * (A - 1 + s * (A + 1) * c)) / a0, (A + 1 + s * (A - 1) * c - k) / a0]);
}
const mix = bus();
// After the last beat of the editor nothing of the music may ring on: silence is what makes the drop.
const hush = (i) => { const b = i / RATE / SPB; return b < 54.4 || b >= 56 ? 1 : Math.max(0.05, 1 - (b - 54.4) * 5); };
const fade = (i) => Math.min(1, (length - i) / (1.5 * RATE));
for (const c of [0, 1]) for (let i = 0; i < length; i++) mix[c][i] = ((music[c][i] * duck[i] + wet[c][i]) * hush(i) + hits[c][i] * 0.8) * fade(i);
// Tilted up: most people hear this from a phone, which plays next to nothing under 200 Hz.
for (const c of [0, 1]) mix[c] = shelf(shelf(shelf(mix[c], "low", 120, -7.5), "low", 34, -12), "high", 1800, 7);

/** Loudness as ITU-R BS.1770 has it: K-weighted, 400 ms blocks, gated. */
export function loudness(channels) {
  const k = channels.map((x) => biquad(biquad(x, [1.53512485958697, -2.69169618940638, 1.19839281085285, -1.69065929318241, 0.73248077421585]), [1, -2, 1, -1.99004745483398, 0.99007225036621]));
  const [block, hop] = [0.4 * RATE, 0.1 * RATE];
  const power = [];
  for (let s = 0; s + block <= channels[0].length; s += hop) power.push(k.reduce((sum, x) => { let p = 0; for (let i = s; i < s + block; i++) p += x[i] ** 2; return sum + p / block; }, 0));
  const db = (p) => -0.691 + 10 * Math.log10(p);
  const mean = (l) => l.reduce((a, b) => a + b, 0) / l.length;
  const loud = power.filter((p) => db(p) > -70);
  const gate = db(mean(loud)) - 10;
  return { integrated: db(mean(loud.filter((p) => db(p) > gate))), blocks: power.map(db) };
}
/** Turns peaks down before they come, 5 ms ahead, so nothing is cut off. */
function limit(channels, ceiling) {
  const ahead = 240;
  const need = new Float32Array(length);
  for (let i = 0; i < length; i++) need[i] = Math.min(1, ceiling / Math.max(1e-9, Math.abs(channels[0][i]), Math.abs(channels[1][i])));
  const out = bus();
  // The least gain of the next 5 ms, then smoothed over the same 5 ms: at the peak itself it is all there.
  const least = new Float32Array(length);
  const queue = [];
  for (let i = length - 1; i >= 0; i--) {
    while (queue.length && need[queue.at(-1)] >= need[i]) queue.pop();
    queue.push(i);
    if (queue[0] > i + ahead) queue.shift();
    least[i] = need[queue[0]];
  }
  let g = 1;
  const env = new Float32Array(length);
  for (let i = 0; i < length; i++) env[i] = g = Math.min(least[i], g + (1 - g) * 0.00035);
  let sum = ahead;
  for (let i = 0; i < length; i++) {
    sum += env[i] - (i >= ahead ? env[i - ahead] : 1);
    for (const c of [0, 1]) out[c][i] = channels[c][i] * Math.min(sum / ahead, need[i]);
  }
  return out;
}
const TARGET = -13;
let gain = 1;
let final = mix;
for (let pass = 0; pass < 6; pass++) {
  final = limit(mix.map((x) => x.map((v) => v * gain)), 10 ** (-3 / 20));
  gain *= 10 ** ((TARGET - loudness(final).integrated) / 20);
}
const { integrated, blocks } = loudness(final);
const peak = Math.max(...final.map((x) => x.reduce((m, v) => Math.max(m, Math.abs(v)), 0)));
const between = (a, b) => Math.max(...blocks.slice(Math.ceil(a * SPB * 10), Math.floor(b * SPB * 10) - 3));
const mean = (a, b) => { const l = blocks.slice(Math.ceil(a * SPB * 10), Math.floor(b * SPB * 10) - 3); return l.reduce((s, x) => s + x, 0) / l.length; };
console.log(`loudness ${integrated.toFixed(1)} LUFS, peak ${(20 * Math.log10(peak)).toFixed(1)} dBFS`);
for (const [name, a, b] of [["hook", 0, 4], ["question", 4, 8], ["box", 8, 12], ["opens+dive", 12, 24], ["gate", 24, 32], ["build", 32, 40], ["stack", 40, 48], ["program", 48, 54], ["hush", 54.6, 56], ["drop", 56, 72], ["end", 72, 84]]) console.log(`  ${name.padEnd(11)} mean ${mean(a, b).toFixed(1)}  loudest ${between(a, b).toFixed(1)}`);
assert.ok(Math.abs(integrated - TARGET) < 1, "loudness is off target");
assert.ok(peak < 0.9, "peaks too high");
assert.ok(mean(54.6, 56) < mean(56, 72) - 10, "no quiet before the drop");

const pcm = Buffer.alloc(44 + length * 4);
pcm.write("RIFF", 0), pcm.writeUInt32LE(36 + length * 4, 4), pcm.write("WAVEfmt ", 8), pcm.writeUInt32LE(16, 16), pcm.writeUInt16LE(1, 20), pcm.writeUInt16LE(2, 22), pcm.writeUInt32LE(RATE, 24), pcm.writeUInt32LE(RATE * 4, 28), pcm.writeUInt16LE(4, 32), pcm.writeUInt16LE(16, 34), pcm.write("data", 36), pcm.writeUInt32LE(length * 4, 40);
for (let i = 0; i < length; i++) for (const c of [0, 1]) pcm.writeInt16LE(Math.round(final[c][i] * 32767), 44 + i * 4 + c * 2);
const dir = fileURLToPath(new URL("../out/sound", import.meta.url));
mkdirSync(dir, { recursive: true });
writeFileSync(`${dir}/film.wav`, pcm);
