"""
Rebuilds EMBLEM_SRC in index.html: the round Best Gas emblem at 720x720.

Why: LOGO_B64 holds the emblem at only 240x240 (x 153-392, y 50-289 of the
555x457 lockup), which looks soft on the sign-in page of 2-3x phone screens.
The mark is flat cream on transparent, so it can be upscaled cleanly: resample
the alpha 3x, blur it a little and re-threshold it to a ~1.5px anti-aliased
edge, then replace the stair-stepped outer rim with a true circle. Same shape,
same colour, no redrawing.

Needs Python 3 with numpy, opencv-python and Pillow.
    python tools/make-emblem.py            # dry run, prints the size
    python tools/make-emblem.py --write    # also patches EMBLEM_SRC in index.html
"""
import base64, io, os, re, sys

import cv2
import numpy as np
from PIL import Image

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
HTML = os.path.join(ROOT, 'index.html')
N = 720
CREAM = (236, 233, 223)

src = open(HTML, encoding='utf-8', newline='').read()
logo = base64.b64decode(re.search(r"var LOGO_B64 = '([^']+)'", src).group(1))
im = np.array(Image.open(io.BytesIO(logo)).convert('RGBA')).astype(np.float32)
a = im[50:290, 153:393, 3] / 255.0

up = cv2.resize(a, (N, N), interpolation=cv2.INTER_LANCZOS4)
up = cv2.GaussianBlur(up, (0, 0), 2.3)
t = np.clip((up - 0.5) / 0.08 + 0.5, 0, 1)
t = t * t * (3 - 2 * t)

yy, xx = np.mgrid[0:N, 0:N] + 0.5
d = np.hypot(xx - N / 2, yy - N / 2)
R = N / 2 - 1.0
disc = np.clip(R - d + 0.5, 0, 1)
t = np.where(d > R - 6, np.minimum(disc, np.maximum(t, (d > R - 6) * (up > 0.35))), t)
t = np.minimum(t, disc)

out = np.zeros((N, N, 4), np.uint8)
out[..., :3] = CREAM
out[..., 3] = np.round(t * 255)
buf = io.BytesIO()
Image.fromarray(out, 'RGBA').save(buf, 'PNG', optimize=True)
png = buf.getvalue()
print('emblem', N, 'x', N, len(png), 'bytes')

if '--write' in sys.argv:
    b64 = base64.b64encode(png).decode('ascii')
    new, n = re.subn(r"var EMBLEM_SRC = 'data:image/png;base64,[^']+';",
                     "var EMBLEM_SRC = 'data:image/png;base64," + b64 + "';", src)
    if n != 1:
        sys.exit('EMBLEM_SRC not found')
    open(HTML, 'w', encoding='utf-8', newline='').write(new)
    print('index.html patched')
