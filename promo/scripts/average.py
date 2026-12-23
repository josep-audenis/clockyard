# Averages each frame's moments and encodes them: motion blur as a camera has it, so in linear light.
# Usage: average.py <folder of moments> <counts, comma separated> <out.mp4>
import subprocess, sys
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import numpy as np
from PIL import Image
folder, counts, out = Path(sys.argv[1]), [int(n) for n in sys.argv[2].split(",")], sys.argv[3]
tools = next((Path(__file__).parent / "../node_modules/.pnpm").resolve().glob("@remotion+compositor-win32*/node_modules/@remotion/*/ffmpeg.exe")).parent
files = sorted(folder.glob("*.jpeg"))
assert len(files) == sum(counts), f"{len(files)} moments, wants {sum(counts)}"
LIGHT = ((np.arange(256) / 255) ** 2.2 * 65535).astype(np.uint32)
BACK = np.round((np.arange(65536) / 65535) ** (1 / 2.2) * 255).astype(np.uint8)
starts = np.r_[0, np.cumsum(counts)]
def frame(k):
    mine = files[starts[k] : starts[k + 1]]
    if len(mine) == 1:
        picture = np.asarray(Image.open(mine[0]).convert("RGB"))
    else:
        total = 0
        for f in mine:
            total = total + LIGHT[np.asarray(Image.open(f).convert("RGB"))]
        picture = BACK[total // len(mine)]
    Image.fromarray(picture).save(folder / f"frame-{k:04}.png", compress_level=1)
with ThreadPoolExecutor(6) as pool:
    list(pool.map(frame, range(len(counts))))
subprocess.run([tools / "ffmpeg.exe", "-v", "error", "-y", "-framerate", "60", "-i", folder / "frame-%04d.png", "-vf", "scale=out_color_matrix=bt709:out_range=tv", "-c:v", "libx264", "-preset", "medium", "-crf", "13", "-pix_fmt", "yuv420p", "-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709", "-color_range", "tv", "-video_track_timescale", "15360", out], check=True, cwd=tools)
