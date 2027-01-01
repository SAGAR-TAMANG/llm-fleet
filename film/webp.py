# /// script
# dependencies = ["pillow"]
# ///
"""webp.py FILM.mp4 OUT.webp light|dark: a small looping picture with exactly the film's ink colours."""
import subprocess, sys
from PIL import Image

src, out, theme = sys.argv[1:4]
W, H, FPS = 1000, 625, 15
INK = {"light": ("ffffff", "111111", "f1f1ef", "e2e2df", "d92b1c"), "dark": ("0d1117", "ececec", "171d25", "252c36", "ff5a45")}
paper, ink, shade, rule, signal = (tuple(bytes.fromhex(c)) for c in INK[theme])
mix = lambda a, b, k: tuple(round(x + (y - x) * k) for x, y in zip(a, b))
# An automatic palette loses the red, because there is so little of it.
colours = [paper, shade, rule, signal] + [mix(paper, ink, k / 7) for k in range(1, 8)] + [mix(paper, signal, k / 4) for k in range(1, 4)] + [mix(ink, signal, .5)]
pal = Image.new("P", (1, 1))
pal.putpalette([v for c in colours + [paper] * (256 - len(colours)) for v in c])
raw = subprocess.run(["ffmpeg", "-v", "error", "-i", src, "-vf", f"fps={FPS},scale={W}:{H}:flags=lanczos", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"], capture_output=True, check=True).stdout
n = W * H * 3
frames = [Image.frombytes("RGB", (W, H), raw[i:i + n]).quantize(palette=pal, dither=0).convert("RGB") for i in range(0, len(raw), n)]
frames[0].save(out, save_all=True, append_images=frames[1:], duration=round(1000 / FPS), loop=0, lossless=True, quality=70, method=4)
