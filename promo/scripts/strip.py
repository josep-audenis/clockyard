# Frames of the rendered pieces side by side, to look at a transition. Usage: strip.py <9x16-0.4-1> <from beat> <to beat> <step> [columns] [out]
import subprocess, sys
from pathlib import Path
import numpy as np
from PIL import Image, ImageDraw
here = Path(__file__).parent
folder, start, end, step = here / "../out/pieces" / sys.argv[1], *map(float, sys.argv[2:5])
columns = int(sys.argv[5]) if len(sys.argv) > 5 else 10
tools = next((here / "../node_modules/.pnpm").resolve().glob("@remotion+compositor-win32*/node_modules/@remotion/*/ffmpeg.exe")).parent
newest = {}
for f in sorted((f for f in folder.glob("*.mp4") if ".part" not in f.name), key=lambda f: f.stat().st_mtime):
    newest[int(f.name[:4])] = f.resolve()
w, h = 288, 512 if "9x16" in sys.argv[1] else 360
wanted = [round((start + i * step) * 30) for i in range(int((end - start) / step + 1.001))]
frames = {}
for first in sorted({max((k for k in newest if k <= f), default=0) for f in wanted}):
    raw = subprocess.run([tools / "ffmpeg.exe", "-v", "error", "-i", newest[first], "-vf", f"scale={w}:{h}", "-pix_fmt", "rgb24", "-c:v", "rawvideo", "-f", "image2pipe", "-"], capture_output=True, check=True, cwd=tools).stdout
    for i, im in enumerate(np.frombuffer(raw, np.uint8).reshape(-1, h, w, 3)):
        frames[first + i] = im
wanted = [f for f in wanted if f in frames]
sheet = Image.new("RGB", (columns * (w + 4), -(-len(wanted) // columns) * (h + 14)), "#444")
draw = ImageDraw.Draw(sheet)
for i, f in enumerate(wanted):
    x, y = i % columns * (w + 4), i // columns * (h + 14)
    sheet.paste(Image.fromarray(frames[f]), (x, y + 12))
    draw.text((x + 2, y), f"{f / 30:.2f}", fill="white")
sheet.save(sys.argv[6] if len(sys.argv) > 6 else here / "../out/tmp/strip.png")
