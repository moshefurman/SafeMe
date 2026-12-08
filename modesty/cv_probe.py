"""Cross-validated measurement of a trained classifier on feats.npz (image-level verdicts).

Image is blocked if NudeNet hard-blocks it, or any person's probability >= threshold.
Images with no person pass, as in the engine. Folds are grouped by perceptual hash.
"""
import os
from collections import Counter, defaultdict
import numpy as np
from sklearn.linear_model import LogisticRegression
from sklearn.model_selection import StratifiedGroupKFold

d = np.load("feats.npz", allow_pickle=False)
paths, y, nude, whole, pemb, pimg = d["paths"], d["labels"], d["nude"], d["whole"], d["pemb"], d["pimg"]
N = len(y)
grp = np.array([os.path.basename(p).split("__")[0] if "__" in os.path.basename(p) else "-" for p in paths])
_, hg = np.unique(d["hashes"], return_inverse=True)
persons = defaultdict(list)
for k, i in enumerate(pimg):
    persons[int(i)].append(k)          # largest first


def feats(variant):
    """rows, image index of each row, is-largest flag"""
    if variant == "whole":
        return whole, np.arange(N), np.ones(N, bool)
    X = pemb if variant == "person" else np.hstack([pemb, whole[pimg]])
    first = np.zeros(len(pimg), bool)
    for i, ks in persons.items():
        first[ks[0]] = True
    return X, pimg, first


def run(variant, C=2.0):
    X, ximg, first = feats(variant)
    score = np.zeros(N)                # max probability over the image's rows; 0 = no person
    for tr, te in StratifiedGroupKFold(5, shuffle=True, random_state=0).split(np.zeros(N), y, hg):
        trm = np.isin(ximg, tr)
        # negatives: every person of modest images; positives: the largest person of immodest images
        use = trm & ((y[ximg] == 0) | first)
        clf = LogisticRegression(max_iter=3000, class_weight="balanced", C=C).fit(X[use], y[ximg][use])
        tem = np.isin(ximg, te)
        p = clf.predict_proba(X[tem])[:, 1]
        for i, v in zip(ximg[tem], p):
            score[i] = max(score[i], v)
    return score


def report(name, score, ths=(0.3, 0.4, 0.5, 0.6, 0.7)):
    print(f"\n== {name}")
    for th in ths:
        blk = nude | (score >= th)
        miss = (~blk & (y == 1)).sum(); fb = (blk & (y == 0)).sum()
        print(f"  th {th:.1f}: missed {miss:3}/{(y == 1).sum()} = {miss / (y == 1).sum():5.1%}   "
              f"false block {fb:3}/{(y == 0).sum()} = {fb / (y == 0).sum():5.1%}")
    return score


if __name__ == "__main__":
    import sys
    res = {}
    for v in ("person", "whole", "person+whole"):
        res[v] = report(v, run(v))
    best = sys.argv[1] if len(sys.argv) > 1 else "person"
    th = float(sys.argv[2]) if len(sys.argv) > 2 else 0.5
    blk = nude | (res[best] >= th)
    print(f"\nPer group, variant {best}, th {th}:")
    for lab, nm in ((0, "modest"), (1, "immodest")):
        for g in sorted(set(grp[y == lab])):
            m = (y == lab) & (grp == g)
            print(f"  {nm:9} {g:12} n {m.sum():4}  blocked {blk[m].sum():4}")
    np.save("cv_scores.npy", res[best])
    print("\nNudeNet alone on modest:", (nude & (y == 0)).sum(), " no-person immodest not nude-blocked:",
          sum(1 for i in range(N) if y[i] == 1 and not nude[i] and i not in persons))
