# The browser now and then takes its picture before the graphics chip has drawn a layer: a circuit is gone for one
# moment. This finds moments that differ from the one before by more than the movement round them explains. Not all are
# faults (a cut is one too): render.mjs renders them again to know. Prints their places in the folder, as JSON.
# Usage: lost.py <folder of moments> <counts, comma separated>
#        lost.py --differ <folder> <folder of the same moments again>   their places in it that are not the same picture
#        lost.py --test
import json, sys
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import numpy as np
from PIL import Image

def grids(picture):
    """Mean brightness by small blocks, by large ones and of the whole: movement shifts light between small blocks, but
    hardly changes the whole."""
    h, w = picture.shape
    return [picture[: h // r * r, : w // c * c].reshape(r, h // r, c, w // c).mean((1, 3)).ravel() for r, c in ((12, 8), (3, 2), (1, 1))]

def suspects(pictures, counts):
    # When each moment is, in frames: the shutter is open for half of each.
    at = np.concatenate([k + np.arange(n) / n / 2 for k, n in enumerate(counts)])
    gap = np.diff(at)
    odd = np.zeros(len(gap), bool)
    for scale, floor in zip(zip(*map(grids, pictures)), (1.2, 0.5, 0.25)):
        step = np.abs(np.diff(np.array(scale), axis=0))
        speed = step / gap[:, None]
        for i in range(len(gap)):
            near = [k for k in range(max(0, i - 4), min(len(gap), i + 5)) if k != i]
            odd[i] |= (step[i] > 3 * np.median(speed[near], axis=0) * gap[i] + floor).any()
    return sorted({int(m) for i in np.flatnonzero(odd) for m in (i, i + 1)})

def read(file):
    image = Image.open(file)
    image.draft("L", (image.width // 8, image.height // 8))
    return np.asarray(image.convert("L"), np.float32)

if sys.argv[1] == "--test":
    rng = np.random.default_rng(1)
    world = (rng.random((240, 1200)) > 0.92) * 90.0 + 14  # thin bright lines on a dark bench
    counts = [8] * 6 + [1] * 6
    at = np.concatenate([k + np.arange(n) / n / 2 for k, n in enumerate(counts)])
    def view(x):
        i, part = int(x), x - int(x)
        return (world[:, i : i + 135] * (1 - part) + world[:, i + 1 : i + 136] * part).astype(np.float32)
    film = [view(8 * t) for t in at]
    calm = suspects([film[0]] * len(at), counts), suspects(film, counts)
    assert not calm[0] and len(calm[1]) < len(at) / 3, f"too much is suspect: {calm}"
    for lost in ([20], [30, 31], [51]):
        broken = [np.full_like(p, 14) if i in lost else p for i, p in enumerate(film)]
        assert set(lost) <= set(suspects(broken, counts)), f"missed {lost}"
    print("ok")
elif sys.argv[1] == "--differ":
    # Two renders of one moment are never equal to the last bit. A lost layer changes some block by far more than this.
    old, new = Path(sys.argv[2]), Path(sys.argv[3])
    pairs = json.loads(sys.stdin.read())
    print(json.dumps([m for m, a, b in pairs if any(np.abs(x - y).max() > 0.3 for x, y in zip(grids(read(old / a)), grids(read(new / b))))]))
else:
    files = sorted(Path(sys.argv[1]).glob("*.jpeg"))
    with ThreadPoolExecutor(6) as pool:
        print(json.dumps(suspects(list(pool.map(read, files)), [int(n) for n in sys.argv[2].split(",")])))
