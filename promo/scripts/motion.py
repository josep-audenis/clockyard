# How many moments each frame must average to blur without gaps, from how far the fastest thing in the draft moves.
# Both formats share one table. Writes data/blur.json. Usage: motion.py <draft 9x16.mp4> <draft 4x5.mp4>
import json, subprocess, sys
from pathlib import Path
import numpy as np
here = Path(__file__).parent
tools = next((here / "../node_modules/.pnpm").resolve().glob("@remotion+compositor-win32*/node_modules/@remotion/*/ffmpeg.exe")).parent

def speed(film):
    """Pixels a frame, at 1080 wide: change in time over change in space, block by block, at the finest scale that can
    tell (a step longer than a line is wide looks the same as any longer one)."""
    out = None
    for width, block in ((432, 12), (108, 6), (36, 4)):
        h = {"9x16": width * 16 // 9, "4x5": width * 5 // 4}["9x16" if "9x16" in film else "4x5"]
        h = h // 2 * 2
        raw = subprocess.run([tools / "ffmpeg.exe", "-v", "error", "-i", Path(film).resolve(), "-vf", f"scale={width}:{h}:flags=area", "-pix_fmt", "gray", "-c:v", "rawvideo", "-f", "image2pipe", "-"], capture_output=True, check=True, cwd=tools).stdout
        f = np.frombuffer(raw, np.uint8).reshape(-1, h, width)
        r = np.zeros(len(f))
        rows, cols = h // block, width // block
        tiles = lambda x: x[: rows * block, : cols * block].reshape(rows, block, cols, block).mean((1, 3))
        for i in range(len(f) - 1):
            a, b = f[i].astype(np.float32), f[i + 1].astype(np.float32)
            space = np.zeros_like(a)
            space[:, 1:] += np.abs(np.diff((a + b) / 2, axis=1))
            space[1:] += np.abs(np.diff((a + b) / 2, axis=0))
            s, t = tiles(space), tiles(np.abs(b - a))
            seen = s > 1.5
            if seen.any(): r[i] = np.sort((t / (s + 0.3))[seen])[-max(1, seen.sum() // 50) :].mean()
        px = r * 1080 / width
        out = px if out is None else np.where(rough < 0.45, out, np.maximum(out, px))
        rough = r if width == 432 else np.where(rough < 0.45, rough, r)
    return out

v = np.maximum(*map(speed, sys.argv[1:3]))
v = np.array([v[max(0, i - 1) : i + 2].max() for i in range(len(v))])
# The shutter is half a frame: something at 4 pixels a frame leaves a trail of 2, too short to see.
n = np.select([v < 4, v < 10, v < 20, v < 60], [1, 4, 8, 12], 16)
if __name__ == "__main__":
    (here / "../data/blur.json").write_text(json.dumps(n.tolist(), separators=(",", ":")))
    print({int(k): int((n == k).sum()) for k in np.unique(n)}, "moments:", int(n.sum()), "for", len(n), "frames")
    for a in range(0, 84, 4):
        print(f"{a:3}", "".join({1: ".", 4: "-", 8: "+", 12: "x", 16: "#"}[int(x)] for x in n[a * 30 : (a + 4) * 30 : 2]), " ".join(f"{x:.1f}" for x in v[a * 30 : (a + 4) * 30 : 15]))
