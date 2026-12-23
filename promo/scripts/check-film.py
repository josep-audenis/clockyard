# Measures a finished film against the timeline: length, size, frame rate, sound offset, cuts and hits against beats,
# still or stray frames, flashes. Also lays every nth frame out as a contact sheet.
# Usage: check-film.py <film.mp4> [sheet every n frames, 0 for none]
import json, subprocess, sys
from pathlib import Path
import numpy as np
from PIL import Image, ImageDraw
here = Path(__file__).parent
film = Path(sys.argv[1]).resolve()
every = int(sys.argv[2]) if len(sys.argv) > 2 else 0
tools = next((here / "../node_modules/.pnpm").resolve().glob("@remotion+compositor-win32*/node_modules/@remotion/*/ffmpeg.exe")).parent
run = lambda *a: subprocess.run([str(a[0]), *map(str, a[1:])], capture_output=True, check=True, cwd=tools).stdout
timeline = json.loads(run("node", "--input-type=module", "-e", f"import * as t from {json.dumps((here / '../src/timeline.ts').resolve().as_uri())}; console.log(JSON.stringify({{...t, frames: t.frame(t.BEATS)}}))"))
trace = json.loads((here / "../data/catch.json").read_text())
probe = json.loads(run(tools / "ffprobe.exe", "-v", "error", "-show_streams", "-show_format", "-of", "json", film))
video = next(s for s in probe["streams"] if s["codec_type"] == "video")
audio = next(s for s in probe["streams"] if s["codec_type"] == "audio")
W, H = video["width"], video["height"]
bad = []
def check(ok, text):
    print(("ok   " if ok else "FAIL ") + text)
    if not ok: bad.append(text)

w, h = 216, round(H * 216 / W / 2) * 2
raw = run(tools / "ffmpeg.exe", "-v", "error", "-i", film, "-vf", f"scale={w}:{h}", "-pix_fmt", "rgb24", "-c:v", "rawvideo", "-f", "image2pipe", "-")
frames = np.frombuffer(raw, np.uint8).reshape(-1, h, w, 3)
check(len(frames) == timeline["frames"], f"{len(frames)} frames, wants {timeline['frames']}")
check(video["r_frame_rate"] == "60/1", f"{video['r_frame_rate']} fps")
print(f"     {W}x{H}, {float(probe['format']['duration']):.3f} s, {film.stat().st_size / 1e6:.1f} MB, {video['codec_name']} {video['pix_fmt']}, {audio['codec_name']} {audio['sample_rate']} Hz")
check(abs(float(video["start_time"]) - float(audio["start_time"])) < 0.002, f"picture starts at {video['start_time']}, sound at {audio['start_time']}")

# Picture: a cut is a frame unlike the one before, while its neighbours are alike. Words coming and going are left out.
grey = frames.astype(np.float32).mean(3)
change = np.r_[0, np.abs(np.diff(grey, axis=0)).mean((1, 2))]
near = np.array([np.median(np.r_[change[max(1, i - 4) : i], change[i + 1 : i + 5]]) for i in range(len(change))])
jump = change / (near + 0.25)
words = {i for t in timeline["TEXTS"] for i in [*range(round(t["at"] * 30) - 20, round(t["at"] * 30) + 1), *range(round(t["until"] * 30), round(t["until"] * 30) + 5)]}
for beat in timeline["CUTS"]:
    f = round(beat * 30)
    peak = f - 5 + int(np.argmax(change[f - 5 : f + 6]))
    check(peak == f, f"cut at beat {beat} is on its frame ({(peak - f) / 60 * 1000:+.0f} ms)")
joints = [18, 20, 22, 24, 32, 42, 44.5, 45, 47, 72]
print("     joints (1 is as smooth as the frames round it):", ", ".join(f"{b}: {jump[round(b * 30)]:.1f}" for b in joints))
odd = [i for i in range(1, len(change)) if change[i] > 2 and jump[i] > 4 and i not in words and i / 30 not in timeline["CUTS"]]
print("     other jumps, at beats:", ", ".join(f"{i / 30:.2f}" for i in odd) or "none")
# In the drop the game moves by whole lanes and rows when its own clock says so, not on our beats.
game = {round((56 + 2 * n - (shown - s["cycle"]) / 5000) * 30) + d for n, shown in enumerate(trace["shown"]) for s in trace["steps"] if 0 <= shown - s["cycle"] < 10000 for d in (0, 1)}
check(all(i in game or any(abs(i / 30 - h["at"]) < 0.11 for h in timeline["SLAMS"]) for i in odd), "every other jump is a hit on the beat, or a step of the game")
stray = [i for i in range(1, len(grey) - 1) if change[i] > 4 and change[i + 1] > 4 and np.abs(grey[i + 1] - grey[i - 1]).mean() < 0.35 * min(change[i], change[i + 1])]
check(not stray, f"no single stray frame {[round(i / 30, 2) for i in stray]}")
light = grey.mean((1, 2)) / 255
jumps = [i for i in range(3, len(light)) if light[i] - light[i - 3] > 0.1]
check(not jumps, f"no bright flash (frame brightness {light.min():.2f} to {light.max():.2f})")
still = [i for i in range(1, len(change)) if change[i] == 0]
runs, start = [], None
for i in range(1, len(change) + 1):
    if i < len(change) and change[i] < 0.02: start = start or i
    elif start:
        if i - start > 45: runs.append((round(start / 30, 1), round(i / 30, 1)))
        start = None
print("     still for more than 0.75 s, in beats:", runs or "never")

# Sound: where its energy jumps, against what lands in the picture.
sound = run(tools / "ffmpeg.exe", "-v", "error", "-i", film, "-vn", "-ac", "2", "-ar", "48000", "-c:a", "pcm_s16le", "-f", "wav", "-")
pcm = np.frombuffer(sound[sound.index(b"data") + 8 :], np.int16).astype(np.float32).reshape(-1, 2) / 32768
top, clipped = np.abs(pcm).max(), int((np.abs(pcm) >= 0.999).sum())
pcm = pcm.mean(1)
hop = 48
# The attack of a hit is above 1.5 kHz; below it a single wave of the bass is longer than what is measured.
spectrum = np.fft.rfft(pcm)
spectrum[np.fft.rfftfreq(len(pcm), 1 / 48000) < 1500] = 0
attack = np.fft.irfft(spectrum, len(pcm))
rms = np.sqrt(np.convolve(attack ** 2, np.ones(96) / 96, "same")[::hop] + 1e-9)
rise = rms[3:] - rms[:-3]
print(f"     sound {len(pcm) / 48000:.3f} s, loudest sample {20 * np.log10(top):.1f} dBFS, {clipped} clipped")
check(clipped == 0, "nothing clips, in either channel")
heard = subprocess.run([tools / "ffmpeg.exe", "-hide_banner", "-i", film, "-vn", "-af", "loudnorm=print_format=json", "-f", "null", "-"], capture_output=True, text=True, check=True, cwd=tools).stderr
heard = json.loads(heard[heard.rindex("{") : heard.rindex("}") + 1])
check(-14.2 <= float(heard["input_i"]) <= -11.8 and float(heard["input_tp"]) < 0, f"{heard['input_i']} LUFS, true peak {heard['input_tp']} dBTP")
late = []
for hit in timeline["SLAMS"]:
    if hit["px"] < 7: continue
    t = int(hit["at"] * 0.5 * 1000)
    part = rise[max(0, t - 46): t + 40]
    late.append((hit["at"], int(np.argmax(part)) + 3 + max(0, t - 46) - t))
worst = max(late, key=lambda x: abs(x[1]))
check(abs(worst[1]) <= 17, f"{len(late)} hits heard within a frame of the beat they are seen on (mean {np.mean([l for _, l in late]):.1f} ms, worst {worst[1]} ms at beat {worst[0]})")

if every:
    pick = list(range(0, len(frames), every))
    cols = 20
    sheet = Image.new("RGB", (cols * (w + 4), -(-len(pick) // cols) * (h + 14)), "#444")
    draw = ImageDraw.Draw(sheet)
    for i, f in enumerate(pick):
        x, y = i % cols * (w + 4), i // cols * (h + 14)
        sheet.paste(Image.fromarray(frames[f]), (x, y + 12))
        draw.text((x + 2, y), f"{f / 30:.2f}", fill="white")
    out = film.with_suffix(".sheet.png")
    sheet.save(out)
    print("    ", out)
sys.exit(1 if bad else 0)
