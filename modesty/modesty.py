"""CLI:
  python modesty.py check img1.jpg img2.png        # verdict per image
  python modesty.py scan  ./photos --csv out.csv   # scan a whole folder
  python modesty.py bench ./photos                 # measure run times
"""
import argparse, csv, json, os, statistics, sys, time

EXT = (".jpg", ".jpeg", ".png", ".webp", ".bmp", ".gif")


def files_in(paths):
    for p in paths:
        if os.path.isdir(p):
            for root, _, fs in os.walk(p):
                for f in sorted(fs):
                    if f.lower().endswith(EXT):
                        yield os.path.join(root, f)
        else:
            yield p


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("cmd", choices=["check", "scan", "bench"])
    ap.add_argument("paths", nargs="+")
    ap.add_argument("--config", default=os.path.join(os.path.dirname(__file__), "config.yaml"))
    ap.add_argument("--csv")
    ap.add_argument("--json", action="store_true")
    a = ap.parse_args()

    from engine import ModestyEngine
    t = time.perf_counter()
    eng = ModestyEngine(a.config)
    print(f"[load {time.perf_counter() - t:.1f}s]", file=sys.stderr)

    rows, times = [], []
    for f in files_in(a.paths):
        try:
            r = eng.check(f)
        except Exception as e:  # corrupt image, etc.
            print(f"ERROR {f}: {e}", file=sys.stderr)
            continue
        if not r.cached:
            times.append(r.timings_ms["total"])
        rows.append(r)
        if a.json:
            print(json.dumps(r.to_dict(), ensure_ascii=False))
        elif a.cmd != "bench":
            why = ", ".join(f"{x['category']}={x['score']}" for x in r.reasons[:3])
            print(f"{r.verdict.upper():6} {r.score:.2f}  {f}  {why}")
    eng.save_cache()

    if a.csv:
        with open(a.csv, "w", newline="", encoding="utf-8") as fh:
            w = csv.writer(fh)
            w.writerow(["path", "verdict", "score", "reasons", "ms"])
            for r in rows:
                w.writerow([r.path, r.verdict, r.score,
                            ";".join(f"{x['category']}={x['score']}" for x in r.reasons),
                            r.timings_ms.get("total")])
    if times:
        times.sort()
        print(f"\n{len(rows)} images | median {statistics.median(times):.0f} ms | "
              f"p95 {times[int(len(times) * .95) - 1 if len(times) > 1 else 0]:.0f} ms | "
              f"pass {sum(r.verdict == 'pass' for r in rows)} "
              f"review {sum(r.verdict == 'review' for r in rows)} "
              f"block {sum(r.verdict == 'block' for r in rows)}", file=sys.stderr)


if __name__ == "__main__":
    main()
