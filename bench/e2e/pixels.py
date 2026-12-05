#!/usr/bin/env python3
"""Pixel checks on a screenshot. Reads {file, scale, checks:[{name, rect:[x,y,w,h], color?:[r,g,b], tol?}]}
on stdin (rect in CSS pixels) and prints, per check, the share of pixels close to the colour, the
share of dark pixels (drawn text or strokes) and the number of distinct colours."""
import json
import sys
from PIL import Image

job = json.load(sys.stdin)
img = Image.open(job['file']).convert('RGB')
scale = job.get('scale', 1)
out = {'size': img.size}
for c in job['checks']:
    x, y, w, h = [int(round(v * scale)) for v in c['rect']]
    x, y = max(0, x), max(0, y)
    x2, y2 = min(img.size[0], x + max(1, w)), min(img.size[1], y + max(1, h))
    if x2 <= x or y2 <= y:  # outside the picture: nothing was looked at, and the check says so
        out[c['name']] = {'n': 0, 'share': 0, 'dark': 0, 'light': 0, 'distinct': 0, 'mean': [0, 0, 0], 'outside': True}
        continue
    box = img.crop((x, y, x2, y2))
    px = list(box.get_flattened_data() if hasattr(box, 'get_flattened_data') else box.getdata())
    n = max(1, len(px))
    res = {'n': len(px)}
    if 'color' in c:
        r0, g0, b0 = c['color']
        tol = c.get('tol', 40)
        res['share'] = round(sum(1 for (r, g, b) in px if abs(r - r0) <= tol and abs(g - g0) <= tol and abs(b - b0) <= tol) / n, 4)
    lum = [(0.2126 * r + 0.7152 * g + 0.0722 * b) for (r, g, b) in px]
    res['dark'] = round(sum(1 for v in lum if v < 110) / n, 4)
    res['light'] = round(sum(1 for v in lum if v > 200) / n, 4)
    res['distinct'] = len(set(px))
    res['mean'] = [round(sum(p[i] for p in px) / n) for i in range(3)]
    out[c['name']] = res
print(json.dumps(out))
