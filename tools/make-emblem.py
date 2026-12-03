"""
Rebuilds EMBLEM_BASE_SRC in index.html: the round Best Gas
emblem as a VECTOR (SVG) outline, so it is sharp at any size or zoom.

Why: LOGO_B64 holds the emblem at only 240x240 (x 153-392, y 50-289 of the
555x457 lockup) and no larger original exists in the workspace. The mark is
flat cream on transparent, so its outline can be traced: resample the alpha
12x, re-threshold it, follow every edge, smooth out the pixel stair-steps and
write the outlines as one even-odd SVG path, clipped to a true circle. Same
shape, no redrawing. If the designer's original vector logo turns up, use that.

The traced BEST GAS. letters (and the closing dot) are left out: they were ~7px
tall on a phone, so the sign-in page sets BEST GAS as real type over the band.

Needs Python 3 with numpy, opencv-python and Pillow.
    python tools/make-emblem.py            # dry run, prints sizes and letter boxes
    python tools/make-emblem.py --write    # also patches index.html
"""
import base64, io, re, os, sys

import cv2
import numpy as np
from PIL import Image

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
HTML = os.path.join(ROOT, 'index.html')
K = 12              # trace at 12x the source pixels
N = 240 * K
S = 720             # SVG viewBox size
SMOOTH = 1.0        # contour smoothing, in source pixels

src = open(HTML, encoding='utf-8', newline='').read()
logo = base64.b64decode(re.search(r"var LOGO_B64 = '([^']+)'", src).group(1))
a = np.array(Image.open(io.BytesIO(logo)).convert('RGBA'))[50:290, 153:393, 3].astype(np.float32) / 255.0

up = cv2.resize(a, (N, N), interpolation=cv2.INTER_CUBIC)
up = cv2.GaussianBlur(up, (0, 0), 0.55 * K)
contours, _ = cv2.findContours((up > 0.5).astype(np.uint8), cv2.RETR_CCOMP, cv2.CHAIN_APPROX_NONE)


def smooth(c, sig):
    p = c[:, 0, :].astype(np.float64)
    r = int(3 * sig)
    if len(p) < 2 * r + 2:
        return p
    k = np.exp(-0.5 * (np.arange(-r, r + 1) / sig) ** 2)
    k /= k.sum()
    q = np.vstack([p[-r:], p, p[:r]])
    return np.stack([np.convolve(q[:, 0], k, 'valid'), np.convolve(q[:, 1], k, 'valid')], 1)


f = S / N
shapes = []
for c in contours:
    x, y, w, h = cv2.boundingRect(c)
    sp = smooth(c, SMOOTH * K).astype(np.float32).reshape(-1, 1, 2)
    pts = cv2.approxPolyDP(sp, 0.06 * K, True)[:, 0, :] * f
    shapes.append(('M' + ' '.join('%.1f %.1f' % (px, py) for px, py in pts) + 'Z', (x * f, y * f, w * f, h * f)))

# the letters are the outer cream islands on the green band (y ~381-424 of 720)
letters = sorted([b for d, b in shapes if 330 < b[1] < 480 and b[3] < 120 and 10 < b[2] < 120], key=lambda b: b[0])
# drop the letters' inner holes (the B and A counters): boxes inside another box
letters = [b for b in letters if not any(o is not b and o[0] <= b[0] and o[1] <= b[1] and o[0] + o[2] >= b[0] + b[2] and o[1] + o[3] >= b[1] + b[3] for o in letters)]
boxes = [[int(round(v)) for v in b] for b in letters]


def in_letter(b):
    return any(b[0] >= L[0] - 4 and b[1] >= L[1] - 4 and b[0] + b[2] <= L[0] + L[2] + 4 and b[1] + b[3] <= L[1] + L[3] + 4 for L in boxes)


def svg(ds):
    return ('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 %d %d"><clipPath id="c"><circle cx="%g" cy="%g" r="%g"/></clipPath>'
            '<path clip-path="url(#c)" fill="#fff" fill-rule="evenodd" d="%s"/></svg>') % (S, S, S / 2, S / 2, S / 2 - 0.5, ''.join(ds))


full = svg([d for d, b in shapes])
base = svg([d for d, b in shapes if not in_letter(b)])
print('full', len(full), 'bytes; base', len(base), 'bytes')
print('letter boxes (left out):', boxes)


# --- the cylinder on its own (2026-12-03, the owner: "only the cylinder without the frame" flies in) ---
# The emblem is a cream disc (the frame) with the cylinder cut into it as green. Three masks:
#   FRAME  the disc's two cream halves, solid (no cylinder hole), so the cylinder can land on it
#   CYL    the cylinder's green silhouette, across the band too (edges joined straight through it)
#   CYLD   the cream details inside the cylinder (flame, valve, base line)
cream = up > 0.5
yy, xx = np.mgrid[0:N, 0:N]
c = (N - 1) / 2.0
disc = (xx - c) ** 2 + (yy - c) ** 2 <= (N / 2.0 - 3 * K) ** 2
green = disc & ~cream
chord = disc.sum(1)
cr = (cream & disc).sum(1)
# the band is the gap between the two big cream halves (the traced letters sit in it, so not a row count)
n2, lab2, st2, _ = cv2.connectedComponentsWithStats((cream & disc).astype(np.uint8), 8)
big = sorted(range(1, n2), key=lambda i: -st2[i, cv2.CC_STAT_AREA])[:2]
top, bot = sorted(big, key=lambda i: st2[i, cv2.CC_STAT_TOP])
b0 = st2[top, cv2.CC_STAT_TOP] + st2[top, cv2.CC_STAT_HEIGHT]
b1 = st2[bot, cv2.CC_STAT_TOP] - 1
cyl = green.copy()
cyl[b0:b1 + 1] = False
def edges(y):
    xs = np.where(green[y] & (np.abs(np.arange(N) - c) < N * .3))[0]
    return xs.min(), xs.max()
(l0, r0), (l1, r1) = edges(b0 - 1), edges(b1 + 1)
for y in range(b0, b1 + 1):
    a = (y - b0) / float(max(1, b1 - b0))
    x0, x1 = int(round(l0 + (l1 - l0) * a)), int(round(r0 + (r1 - r0) * a)) + 1
    cyl[y, x0:x1] = ~cream[y, x0:x1]   # the flame stays cream
# every green piece of the cylinder (the flame splits it into head and body); rim slivers dropped
n, lab, st, _ = cv2.connectedComponentsWithStats(cyl.astype(np.uint8), 8)
keep = [i for i in range(1, n) if st[i, cv2.CC_STAT_AREA] > (6 * K) ** 2 and abs(st[i, cv2.CC_STAT_LEFT] + st[i, cv2.CC_STAT_WIDTH] / 2.0 - c) < N * .2]
cyl = np.isin(lab, keep)
# the cream details: every cream island that is neither one of the two halves nor a traced letter
det = np.zeros_like(cyl)
for i in range(1, n2):
    if i in big:
        continue
    bx = [st2[i, cv2.CC_STAT_LEFT] * f, st2[i, cv2.CC_STAT_TOP] * f, st2[i, cv2.CC_STAT_WIDTH] * f, st2[i, cv2.CC_STAT_HEIGHT] * f]
    if st2[i, cv2.CC_STAT_AREA] > (2 * K) ** 2 and not in_letter(bx):
        det |= lab2 == i
sil = cyl | det
flood = sil.astype(np.uint8).copy()
cv2.floodFill(flood, np.zeros((N + 2, N + 2), np.uint8), (0, 0), 2)
sil = flood != 2


def layer(mask, mode):
    cs, _ = cv2.findContours(mask.astype(np.uint8), mode, cv2.CHAIN_APPROX_NONE)
    out = []
    for cc in cs:
        if cv2.contourArea(cc) < (2 * K) ** 2:
            continue
        sp = smooth(cc, SMOOTH * K).astype(np.float32).reshape(-1, 1, 2)
        pts = cv2.approxPolyDP(sp, 0.06 * K, True)[:, 0, :] * f
        out.append('M' + ' '.join('%.1f %.1f' % (px, py) for px, py in pts) + 'Z')
    return out


B0, B1 = b0 * f, (b1 + 1) * f
frame = svg(['M0 0H720V%.1fH0Z' % B0, 'M0 %.1fH720V720H0Z' % B1])
cylsvg = svg(layer(sil, cv2.RETR_EXTERNAL))
detsvg = svg(layer(det, cv2.RETR_CCOMP))
print('band rows %.1f-%.1f; frame %d, cylinder %d, details %d bytes' % (B0, B1, len(frame), len(cylsvg), len(detsvg)))

if '--write' in sys.argv:
    new = src
    for name, body in (('EMBLEM_BASE_SRC', base), ('EMBLEM_FRAME_SRC', frame), ('EMBLEM_CYL_SRC', cylsvg), ('EMBLEM_CYLD_SRC', detsvg)):
        url = 'data:image/svg+xml;base64,' + base64.b64encode(body.encode('ascii')).decode('ascii')
        new, n = re.subn(r"var %s = '[^']+';" % name, lambda m: "var %s = '%s';" % (name, url), new)
        if n == 0 and name != 'EMBLEM_BASE_SRC':
            # first run: add it right after EMBLEM_BASE_SRC
            new, n = re.subn(r"(var EMBLEM_BASE_SRC = '[^']+';)", lambda m: m.group(1) + "\r\nvar %s = '%s';" % (name, url), new)
        if n != 1:
            sys.exit(name + ' not found')
    open(HTML, 'w', encoding='utf-8', newline='').write(new)
    print('index.html patched')
