"""Train a classifier tailored to your own standard.

Data layout:
  data/modest/     images that are fine
  data/immodest/   images that should be rejected
(Best: images with one main person. The script crops the largest person automatically.)

  python train_probe.py data            -> creates probe.joblib + recommended thresholds
"""
import os, sys
import joblib
import numpy as np
from PIL import Image, ImageOps
from sklearn.linear_model import LogisticRegression
from sklearn.model_selection import cross_val_predict
from sklearn.metrics import classification_report

from engine import ModestyEngine
from modesty import files_in


def largest_person(eng, img):
    rt = eng.cfg["runtime"]
    r = eng.yolo.predict(img, imgsz=rt["yolo_imgsz"], conf=rt["person_conf"], classes=[0], verbose=False)[0]
    b = sorted(r.boxes.xyxy.tolist(), key=lambda b: -(b[2] - b[0]) * (b[3] - b[1]))
    return img.crop(b[0]) if b else img


def main(root):
    eng = ModestyEngine()
    X, y = [], []
    for label, sub in ((0, "modest"), (1, "immodest")):
        paths = list(files_in([os.path.join(root, sub)]))
        print(f"{sub}: {len(paths)}")
        for i in range(0, len(paths), 16):
            crops = [largest_person(eng, ImageOps.exif_transpose(Image.open(p)).convert("RGB"))
                     for p in paths[i:i + 16]]
            X.append(eng.embed_images(crops).numpy()); y += [label] * len(crops)
    X = np.concatenate(X); y = np.array(y)

    clf = LogisticRegression(max_iter=2000, class_weight="balanced", C=2.0)
    p = cross_val_predict(clf, X, y, cv=5, method="predict_proba")[:, 1]
    print(classification_report(y, p >= 0.5, target_names=["modest", "immodest"]))
    # threshold that catches 98% of the problematic images
    pos = np.sort(p[y == 1])
    th = float(pos[int(len(pos) * 0.02)])
    fp = float((p[y == 0] >= th).mean())
    print(f"Recommended threshold for 98% catch: {th:.2f}  (false-alarm rate on modest images: {fp:.1%})")

    clf.fit(X, y)
    joblib.dump(clf, os.path.join(os.path.dirname(__file__), "probe.joblib"))
    print("saved probe.joblib")


if __name__ == "__main__":
    main(sys.argv[1] if len(sys.argv) > 1 else "data")
