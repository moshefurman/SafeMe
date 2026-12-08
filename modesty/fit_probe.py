"""Fit the final classifier on every labelled person embedding and save probe.joblib.

Inputs: feats.npz (extract_feats.py) and, if present, private_pictures.npz (run_folder.py; all modest).
Negatives: every person in modest images. Positives: the largest person of each immodest image.
"""
import os
import joblib
import numpy as np
from sklearn.linear_model import LogisticRegression

d = np.load("feats.npz")
X, yi = d["pemb"], d["labels"][d["pimg"]]
first = np.r_[True, d["pimg"][1:] != d["pimg"][:-1]]
use = (yi == 0) | first
X, yi = X[use], yi[use]
if os.path.exists("private_pictures.npz"):
    p = np.load("private_pictures.npz")["pemb"]
    X, yi = np.vstack([X, p]), np.r_[yi, np.zeros(len(p), int)]
clf = LogisticRegression(max_iter=4000, class_weight="balanced", C=2.0).fit(X, yi)
joblib.dump(clf, "probe.joblib")
print("saved probe.joblib: positives", int(yi.sum()), "negatives", int((yi == 0).sum()))
