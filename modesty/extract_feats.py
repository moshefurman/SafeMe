"""Extract, once, everything a trained classifier needs, so variants can be compared offline.

  python extract_feats.py data   -> feats.npz

Per image: label, NudeNet hard-block flag, CLIP embedding of the whole image,
and CLIP embeddings of each person crop (largest first), same detection rules as engine.check.
"""
import os, sys
import imagehash
import numpy as np
from PIL import Image, ImageOps

from engine import ModestyEngine
from modesty import files_in


def main(root):
    eng = ModestyEngine()
    rt, nn = eng.cfg["runtime"], eng.cfg["nudenet"]
    paths, labels, hashes, nude, whole, pemb, pimg, pfem = [], [], [], [], [], [], [], []
    for label, sub in ((0, "modest"), (1, "immodest")):
        for p in files_in([os.path.join(root, sub)]):
            try:
                img = ImageOps.exif_transpose(Image.open(p)).convert("RGB")
            except Exception as e:
                print("ERROR", p, e, file=sys.stderr); continue
            W, H = img.size
            dets = eng.nude.detect(np.array(img)[:, :, ::-1].copy())
            nb = any(nn["block"].get(d["class"]) is not None and d["score"] >= nn["block"][d["class"]] for d in dets)
            yr = eng.yolo.predict(img, imgsz=rt["yolo_imgsz"], conf=rt["person_conf"], classes=[0], verbose=False)[0]
            boxes = [b for b in yr.boxes.xyxy.tolist()
                     if (b[2] - b[0]) * (b[3] - b[1]) / (W * H) >= rt["min_person_frac"]]
            boxes.sort(key=lambda b: -(b[2] - b[0]) * (b[3] - b[1]))
            boxes = boxes[: rt["max_persons"]]
            if not boxes and any(x["class"].startswith(("FACE_FEMALE", "FEMALE_")) for x in dets):
                boxes = [[0, 0, W, H]]
            crops = [img]
            for x1, y1, x2, y2 in boxes:
                px, py = (x2 - x1) * 0.05, (y2 - y1) * 0.05
                crops.append(img.crop((max(0, x1 - px), max(0, y1 - py), min(W, x2 + px), min(H, y2 + py))))
            E = eng.embed_images(crops)
            pf = eng._binary(E, eng.t_female, eng.t_male).tolist()
            i = len(paths)
            paths.append(p); labels.append(label); hashes.append(str(imagehash.phash(img))); nude.append(nb)
            whole.append(E[0].numpy())
            for k in range(1, len(crops)):
                pemb.append(E[k].numpy()); pimg.append(i); pfem.append(pf[k])
            if i % 50 == 0:
                print(i, flush=True)
    np.savez(os.path.join(os.path.dirname(os.path.abspath(__file__)), "feats.npz"),
             paths=np.array(paths), labels=np.array(labels), hashes=np.array(hashes), nude=np.array(nude),
             whole=np.array(whole), pemb=np.array(pemb).reshape(-1, whole[0].shape[0]),
             pimg=np.array(pimg), pfem=np.array(pfem))
    print("images", len(paths), "persons", len(pimg))


if __name__ == "__main__":
    main(sys.argv[1] if len(sys.argv) > 1 else "data")
