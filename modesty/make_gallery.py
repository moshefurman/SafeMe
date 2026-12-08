"""HTML gallery of the images a results csv marks with a given verdict.

  python make_gallery.py RESULTS.csv OUT.html [verdict=block]
"""
import csv, html, os, sys
from pathlib import Path

src, out = sys.argv[1], sys.argv[2]
want = sys.argv[3] if len(sys.argv) > 3 else "block"
rows = [r for r in csv.DictReader(open(src, encoding="utf-8")) if r["verdict"] == want]
rows.sort(key=lambda r: (os.path.dirname(r["path"]), r["path"]))
o = ['<!doctype html><meta charset="utf-8"><title>gallery</title>',
     '<style>body{font:14px Segoe UI,Arial;background:#111;color:#eee;margin:16px;direction:rtl}'
     'h2{margin:28px 0 8px}.g{display:grid;grid-template-columns:repeat(auto-fill,minmax(260px,1fr));gap:10px}'
     '.c{background:#1d1d1d;padding:6px;border-radius:4px}.c img{width:100%;height:300px;object-fit:contain;background:#000}'
     '.r{direction:ltr;font:12px Consolas,monospace;color:#f9a;word-break:break-word}'
     '.n{direction:ltr;font-size:11px;color:#888;word-break:break-all}</style>',
     f'<h1>{html.escape(want)}: {len(rows)}</h1>']
cur = None
for r in rows:
    d = os.path.basename(os.path.dirname(r["path"]))
    if d != cur:
        if cur is not None: o.append('</div>')
        o.append(f'<h2>{html.escape(d)} ({sum(1 for x in rows if os.path.basename(os.path.dirname(x["path"])) == d)})</h2><div class="g">'); cur = d
    u = Path(os.path.abspath(r["path"])).as_uri()
    o.append(f'<div class="c"><a href="{u}"><img loading="lazy" src="{u}"></a>'
             f'<div class="r">{html.escape(r["reasons"].replace(";", " | "))}</div>'
             f'<div class="n">{html.escape(os.path.basename(r["path"]))}</div></div>')
o.append('</div>')
open(out, "w", encoding="utf-8").write("\n".join(o))
print(len(rows))
