"""Run the engine in place over image folders (nothing is copied) and keep the person embeddings.

  python run_folder.py OUT_PREFIX DIR_OR_FILE [...]   -> OUT_PREFIX.csv + OUT_PREFIX.npz
"""
import csv, os, sys
import numpy as np
from engine import ModestyEngine

EXT = (".jpg", ".jpeg", ".png", ".webp")


def walk(args):
    for a in args:
        if os.path.isfile(a):
            yield a
        for d, _, fs in os.walk(a):
            for f in sorted(fs):
                if f.lower().endswith(EXT):
                    yield os.path.join(d, f)


def main(out, args):
    eng = ModestyEngine(); eng.cache_path = None
    last = {}
    orig = eng.embed_images
    def grab(imgs):
        last["E"] = orig(imgs); return last["E"]
    eng.embed_images = grab
    rows, pemb, pimg = [], [], []
    for n, p in enumerate(walk(args)):
        eng.cache.clear(); last.clear()
        try:
            r = eng.check(p)
        except Exception as e:
            print("ERROR", p, e, file=sys.stderr); continue
        i = len(rows)
        rows.append([r.verdict, r.score, len(r.persons),
                     ";".join(f"{x['category']}={x['score']}" for x in r.reasons), r.timings_ms.get("total"), p])
        if "E" in last:
            for k in range(len(r.persons)):
                pemb.append(last["E"][k].numpy()); pimg.append(i)
        if n % 50 == 0:
            print(n, flush=True)
            save(out, rows, pemb, pimg)
    save(out, rows, pemb, pimg)
    print("done", len(rows))


def save(out, rows, pemb, pimg):
    with open(out + ".csv", "w", newline="", encoding="utf-8") as fh:
        w = csv.writer(fh); w.writerow(["verdict", "score", "persons", "reasons", "ms", "path"]); w.writerows(rows)
    np.savez(out + ".npz", pemb=np.array(pemb), pimg=np.array(pimg))


if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2:])
