"""Cross-validated measurement with the private photo set added as modest examples.

Folds: labelled images grouped by perceptual hash, private photos grouped by folder
(a whole folder is either trained on or tested, never both).
"""
import csv, os, sys
from collections import defaultdict
import numpy as np
from sklearn.linear_model import LogisticRegression
from sklearn.model_selection import StratifiedGroupKFold

d = np.load("feats.npz")
pr = list(csv.DictReader(open("private_pictures.csv", encoding="utf-8")))
pd_ = np.load("private_pictures.npz")
zs = {os.path.basename(r["path"]): r for f in ("eval_results.csv", "c2_results.csv")
      for r in csv.DictReader(open(f, encoding="utf-8"))}
nL, nP = len(d["labels"]), len(pr)
N = nL + nP
y = np.concatenate([d["labels"], np.zeros(nP, int)])
priv = np.arange(N) >= nL
base = [os.path.basename(p) for p in d["paths"]]
rows = [zs[b] for b in base] + pr
zblk = np.array([r["verdict"] == "block" for r in rows])
nude = np.array([r["verdict"] == "block" and "nudity:" in r["reasons"] for r in rows])
hasp = np.array([int(r["persons"]) > 0 for r in rows])
X = np.vstack([d["pemb"], pd_["pemb"]])
ximg = np.concatenate([d["pimg"], pd_["pimg"] + nL])
_, hg = np.unique(d["hashes"], return_inverse=True)
_, fg = np.unique([os.path.dirname(r["path"]) for r in pr], return_inverse=True)
groups = np.concatenate([hg, fg + hg.max() + 1])
first = np.zeros(len(ximg), bool)
seen = set()
for k, i in enumerate(ximg):
    if i not in seen:
        seen.add(i); first[k] = True
women = np.array([b.split("__")[0] in ("c1women", "g2women", "gmodest") for b in base] + [False] * nP)


def run(train_private, C=2.0):
    score = np.zeros(N)
    for tr, te in StratifiedGroupKFold(5, shuffle=True, random_state=0).split(np.zeros(N), y, groups):
        if not train_private:
            tr = tr[tr < nL]
        use = np.isin(ximg, tr) & ((y[ximg] == 0) | first)
        clf = LogisticRegression(max_iter=4000, class_weight="balanced", C=C).fit(X[use], y[ximg][use])
        tem = np.isin(ximg, te)
        for i, v in zip(ximg[tem], clf.predict_proba(X[tem])[:, 1]):
            score[i] = max(score[i], v)
    return score


def rep(name, blk):
    im, mo, pp = y == 1, (y == 0) & ~priv, priv & hasp
    print(f"{name:34} missed {(~blk & im).sum():3}/{im.sum()}   labelled modest {(blk & mo).sum():3}/{mo.sum()} = {(blk & mo).mean() / mo.mean():5.1%}"
          f"  (women {(blk & mo & women).sum()}/{(mo & women).sum()})   private w/ people {(blk & pp).sum():3}/{pp.sum()} = {(blk & pp).sum() / pp.sum():5.1%}")


rep("current engine", zblk)
for tp in (False, True):
    s = run(tp)
    np.save(f"cv2_scores_{int(tp)}.npy", s)
    print("\n-- classifier trained", "WITH" if tp else "WITHOUT", "private photos")
    for th in (0.2, 0.3, 0.4, 0.5):
        rep(f"classifier only, th {th}", nude | (s >= th))
    for th in (0.1, 0.2, 0.3, 0.4, 0.5):
        rep(f"engine block AND classifier>={th}", nude | (zblk & (s >= th)))
print("\nprivate photos hard-blocked by NudeNet:", (nude & priv).sum())
