# Where the sound's energy is, scene by scene, and how much a phone speaker (nothing under 250 Hz) keeps of the drop.
import wave
from pathlib import Path
import numpy as np
w = wave.open(str(Path(__file__).parent / "../out/sound/film.wav"))
x = np.frombuffer(w.readframes(w.getnframes()), np.int16).reshape(-1, 2).astype(float) / 32768
m, n, h = x.mean(1), 2048, 1024
E = np.array([np.abs(np.fft.rfft(m[i : i + n] * np.hanning(n))) ** 2 for i in range(0, len(m) - n, h)]).T
f = np.fft.rfftfreq(n, 1 / 48000)
bands = [(20, 120), (120, 500), (500, 2000), (2000, 6000), (6000, 16000)]
print("beats".ljust(12), *(f"{a}-{b}".rjust(11) for a, b in bands), " (% of energy)")
for name, a, b in [("hook", 0, 4), ("box", 8, 12), ("dive", 12, 24), ("gate", 24, 32), ("build", 32, 40), ("program", 48, 54), ("drop", 56, 72), ("end", 72, 84)]:
    s = slice(int(a * 24000 / h), int(b * 24000 / h))
    total = E[:, s].sum()
    print(name.ljust(12), *(f"{100 * E[(f >= lo) & (f < hi)][:, s].sum() / total:11.0f}" for lo, hi in bands))
