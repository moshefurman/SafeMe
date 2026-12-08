"""Measure the engine against labelled images.

Data layout (same as train_probe.py):
  data/modest/     images that should pass
  data/immodest/   images that should be rejected

  python evaluate.py data            -> summary on screen + eval_results.csv

The hash cache is bypassed, so every image is really classified and timed.
"""
import csv, os, statistics, sys
from collections import Counter

from engine import ModestyEngine
from modesty import files_in


def main(root):
    eng = ModestyEngine()
    eng.cache_path = None
    rows = []
    for label in ("modest", "immodest", "menexp", "unclear"):   # menexp (shirtless men: review expected) and unclear are shown for information
        if not os.path.isdir(os.path.join(root, label)):
            continue
        for p in files_in([os.path.join(root, label)]):
            eng.cache.clear()
            try:
                r = eng.check(p)
            except Exception as e:  # corrupt image, etc.
                print(f"ERROR {p}: {e}", file=sys.stderr)
                continue
            rows.append((label, r))

    out = os.path.join(os.path.dirname(os.path.abspath(__file__)), "eval_results.csv")
    with open(out, "w", newline="", encoding="utf-8") as fh:
        w = csv.writer(fh)
        w.writerow(["label", "verdict", "score", "persons", "reasons", "ms", "path"])
        for label, r in rows:
            w.writerow([label, r.verdict, r.score, len(r.persons),
                        ";".join(f"{x['category']}={x['score']}" for x in r.reasons),
                        r.timings_ms.get("total"), r.path])

    print()
    print(f"{'label':10} {'n':>5} {'pass':>6} {'review':>7} {'block':>6}")
    for label in ("modest", "immodest"):
        v = Counter(r.verdict for l, r in rows if l == label)
        n = sum(v.values())
        print(f"{label:10} {n:5} {v['pass']:6} {v['review']:7} {v['block']:6}")

    # breakdown by group: the file-name prefix before "__"
    groups = {}
    for l, r in rows:
        base = os.path.basename(r.path)
        g = base.split("__")[0] if "__" in base else "-"
        groups.setdefault((l, g), Counter())[r.verdict] += 1
    print(f"\n{'label':10} {'group':14} {'n':>4} {'pass':>5} {'review':>7} {'block':>6}")
    for (l, g), v in sorted(groups.items()):
        print(f"{l:10} {g:14} {sum(v.values()):4} {v['pass']:5} {v['review']:7} {v['block']:6}")

    for label, bad, title in (("immodest", "pass", "MISSED (immodest that passed)"),
                              ("modest", "block", "FALSE BLOCK (modest that was blocked)")):
        sub = [r for l, r in rows if l == label]
        hit = [r for r in sub if r.verdict == bad]
        if sub:
            print(f"\n{title}: {len(hit)}/{len(sub)} = {len(hit) / len(sub):.1%}")

    # which categories cause the false blocks
    cats = Counter()
    for l, r in rows:
        if l == "modest" and r.verdict != "pass":
            for x in r.reasons:
                cats[x["category"]] += 1
    if cats:
        print("\nReasons on modest images that did not pass:")
        for c, n in cats.most_common():
            print(f"  {n:4}  {c}")

    # missed images by how far the engine got
    no_person = sum(1 for l, r in rows if l == "immodest" and r.verdict == "pass" and not r.persons)
    print(f"\nMissed with no person detected: {no_person}")

    t = sorted(r.timings_ms["total"] for _, r in rows)
    if t:
        print(f"\nTime per image: median {statistics.median(t):.0f} ms | "
              f"p95 {t[max(0, int(len(t) * .95) - 1)]:.0f} ms | max {t[-1]:.0f} ms")
    print(f"Details: {out}")


if __name__ == "__main__":
    main(sys.argv[1] if len(sys.argv) > 1 else "data")
