// What a frame is made of: since a frame is a pure function of its beat, equal markup is an equal picture.
import { createHash } from "node:crypto";
import { renderToStaticMarkup } from "react-dom/server";
import { MOMENTS, Moment } from "../src/Film";
import { Size } from "../src/look";
const FIRST: number[] = [];
MOMENTS.forEach(({ f, i }, at) => i === 0 && (FIRST[f] = at));
/** The moments that frames `from` to `to` are averaged from: where they start, and how many each frame has. */
export const moments = (from: number, to: number) => ({ first: FIRST[from]!, counts: Array.from({ length: to - from }, (_, k) => MOMENTS[FIRST[from + k]!]!.n) });
export function fingerprint(width: number, height: number, from: number, to: number, blurred: boolean, salt: string) {
  const hash = createHash("sha256").update(salt);
  for (let f = from; f < to; f++) {
    const n = blurred ? MOMENTS[FIRST[f]!]!.n : 1;
    hash.update(`${n}`);
    // The shutter's first and last moment stand for those between.
    for (const i of n > 1 ? [0, n - 1] : [0])
      hash.update(
        renderToStaticMarkup(
          <Size.Provider value={{ width, height }}>
            <Moment f={f} i={i} n={n} />
          </Size.Provider>,
        ),
      );
  }
  return hash.digest("hex").slice(0, 12);
}
