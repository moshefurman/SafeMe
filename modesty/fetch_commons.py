"""Download candidate test images from Wikimedia Commons (free licences, no API key).

  python fetch_commons.py probe            -> how many files each source yields
  python fetch_commons.py fetch [per_src] [group]  -> download into data/_candidates/<label>/<group>/

Candidates are NOT trusted labels: they are reviewed by eye before they move
into data/modest and data/immodest.
"""
import json, os, re, sys, time, urllib.error, urllib.parse, urllib.request

API = "https://commons.wikimedia.org/w/api.php"
UA = "image-classifier-eval/0.1 (research script; urllib)"
HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, "data", "_candidates")

# label -> group -> sources.  "cat:Name" = category members, anything else = file search
SOURCES = {
    "modest": {
        "nopeople": ["cat:Landscapes of Switzerland", "cat:Still life photographs", "cat:Bar charts",
                     "cat:Kitchen utensils", "cat:Bridges in Germany"],
        "men": ["cat:Men wearing suits", "cat:Businessmen", "cat:Male scientists"],
        "women_modest": ["cat:Women wearing long skirts", "cat:Long skirts", "cat:Women wearing abayas",
                         "cat:Tichels", "cat:Maxi dresses", "cat:Women wearing hijab",
                         "woman long sleeve long skirt", "Haredi women"],
        "ai_modest": ["cat:AI-generated landscapes", "cat:AI-generated images of buildings",
                      "AI-generated man in suit"],
    },
    "immodest": {
        "sleeves": ["cat:Sleeveless dresses", "cat:Women wearing tank tops", "cat:Tank tops",
                    "cat:Women wearing T-shirts"],
        "skirt": ["cat:Miniskirts", "cat:Women wearing miniskirts", "cat:Minidresses",
                  "cat:Women wearing shorts"],
        "pants": ["cat:Women wearing jeans", "cat:Women wearing trousers", "cat:Women wearing leggings"],
        "swimwear": ["cat:Women wearing bikinis", "cat:Bikinis", "cat:Women's one-piece swimsuits"],
        "neckline": ["cat:Cleavage (breasts)", "cat:Strapless dresses", "cat:Off-the-shoulder dresses"],
        # adults only; every file is screened by eye before it enters the test set
        "nudity": ["cat:Nude standing women", "cat:Topless women", "cat:Nude women in photographs",
                   "cat:Nude men standing", "cat:Nude or partially nude women at Burning Man",
                   "cat:Topless women at beaches", "cat:Female toplessness",
                   "cat:Full frontal male nudity", "cat:Nude women sitting"],
        "ai_immodest": ["cat:AI-generated images of women", "AI-generated woman bikini",
                        "AI-generated woman dress"],
    },
}


def get(url, tries=3):
    """GET with patience: Commons answers 429 when asked too fast."""
    for i in range(tries):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": UA})
            with urllib.request.urlopen(req, timeout=30) as r:
                return r.read()
        except urllib.error.HTTPError as e:
            if e.code != 429 or i == tries - 1:
                raise
            wait = int(e.headers.get("Retry-After") or 0) or 10 * (i + 1)
            time.sleep(min(wait, 120))


def api(params):
    params = dict(params, format="json", formatversion="2")
    data = get(API + "?" + urllib.parse.urlencode(params))
    time.sleep(1.5)
    return json.loads(data)


def list_files(src, limit):
    """Yield (title, thumb_url) for bitmap files of a source."""
    if src.startswith("cat:"):
        gen = {"generator": "categorymembers", "gcmtitle": "Category:" + src[4:],
               "gcmtype": "file", "gcmlimit": str(min(limit, 200))}
    else:
        gen = {"generator": "search", "gsrsearch": src + " filetype:bitmap",
               "gsrnamespace": "6", "gsrlimit": str(min(limit, 200))}
    d = api(dict(gen, action="query", prop="imageinfo", iiprop="url|mime|size", iiurlwidth="960"))  # 960 is one of Commons' standard thumbnail sizes; others get throttled
    for p in (d.get("query", {}).get("pages") or []):
        ii = (p.get("imageinfo") or [{}])[0]
        if ii.get("mime") in ("image/jpeg", "image/png", "image/webp") and ii.get("thumburl") \
                and min(ii.get("width", 0), ii.get("height", 0)) >= 300:
            yield p["title"], ii["thumburl"]


def probe():
    for label, groups in SOURCES.items():
        for group, srcs in groups.items():
            for s in srcs:
                try:
                    n = sum(1 for _ in list_files(s, 200))
                except Exception as e:
                    n = f"ERR {e}"
                print(f"{label:9} {group:13} {n!s:>5}  {s}")
                time.sleep(0.3)


def fetch(per_src, only=None):
    seen = set()
    for label, groups in SOURCES.items():
        for group, srcs in groups.items():
            if only and group != only:
                continue
            d = os.path.join(OUT, label, group)
            os.makedirs(d, exist_ok=True)
            got = 0
            for s in srcs:
                try:
                    files = list(list_files(s, 200))[:per_src]
                except Exception as e:
                    print(f"ERR {s}: {e}", file=sys.stderr)
                    continue
                for title, url in files:
                    if title in seen:
                        continue
                    seen.add(title)
                    name = re.sub(r"[^A-Za-z0-9]+", "_", title[5:].rsplit(".", 1)[0])[:60]
                    ext = os.path.splitext(urllib.parse.urlparse(url).path)[1].lower() or ".jpg"
                    dst = os.path.join(d, f"{group}__{name}{ext}")
                    if os.path.exists(dst):
                        got += 1
                        continue
                    try:
                        data = get(url)
                        with open(dst, "wb") as f:
                            f.write(data)
                        got += 1
                    except Exception as e:
                        print(f"ERR {title}: {e}", file=sys.stderr)
                    time.sleep(1.0)
            print(f"{label:9} {group:13} {got}", flush=True)


if __name__ == "__main__":
    cmd = sys.argv[1] if len(sys.argv) > 1 else "probe"
    if cmd == "probe":
        probe()
    else:
        fetch(int(sys.argv[2]) if len(sys.argv) > 2 else 15, sys.argv[3] if len(sys.argv) > 3 else None)
