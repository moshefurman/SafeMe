"""Modesty image engine — staged cascade, CPU-first.

Stage 0  perceptual-hash cache          (~1 ms)
Stage 1  NudeNet on the whole image      (ONNX, 320px)  -> outright nudity = block
Stage 2  YOLOv8n person detection        -> no people = pass
Stage 3  CLIP on each person crop (batched): gender + zero-shot categories (+ optional probe)
"""
from __future__ import annotations

import json
import os
import time
from dataclasses import dataclass, field, asdict

import numpy as np
import torch
import yaml
from PIL import Image, ImageOps

HERE = os.path.dirname(os.path.abspath(__file__))


@dataclass
class Reason:
    category: str
    score: float
    action: str
    person: int | None = None   # index of the person crop; None = whole image
    decided: bool = False       # already passed its own per-class threshold (NudeNet): the action applies as is


@dataclass
class Result:
    path: str
    verdict: str                  # pass | review | block
    score: float
    reasons: list = field(default_factory=list)
    persons: list = field(default_factory=list)
    timings_ms: dict = field(default_factory=dict)
    cached: bool = False

    def to_dict(self):
        return asdict(self)


# COCO keypoint indices (YOLO pose) that prove a body region is in the frame
REGIONS = {
    "shoulders": (5, 6),
    "arms": (7, 8, 9, 10),      # elbows, wrists
    "hips": (11, 12),
    "legs": (13, 14, 15, 16),   # knees, ankles
}


# keypoints that frame the crop of each region
CROP_KPTS = {
    "shoulders": (0, 5, 6),
    "arms": (5, 6, 7, 8, 9, 10),
    "hips": (5, 6, 11, 12, 13, 14),
    "legs": (11, 12, 13, 14, 15, 16),
}


def _contains(box, pt):
    x1, y1, x2, y2 = box
    return x1 <= pt[0] <= x2 and y1 <= pt[1] <= y2


class ModestyEngine:
    def __init__(self, config_path: str = os.path.join(HERE, "config.yaml")):
        with open(config_path, encoding="utf-8") as f:
            self.cfg = yaml.safe_load(f)
        rt = self.cfg["runtime"]
        torch.set_num_threads(rt.get("threads", 2))
        self._base = os.path.dirname(os.path.abspath(config_path))

        from ultralytics import YOLO
        from nudenet import NudeDetector
        import open_clip

        self.yolo = YOLO(self._p(rt["yolo_weights"]))
        self.nude = NudeDetector()
        self.clip, _, self.prep = open_clip.create_model_and_transforms(
            rt["clip_model"], pretrained=rt.get("clip_pretrained") or None)
        self.clip.eval()
        self.tok = open_clip.get_tokenizer(rt["clip_model"])
        self._build_text_bank()

        self.probe = None
        pp = rt.get("probe_path")
        if pp and os.path.exists(self._p(pp)):
            import joblib
            self.probe = joblib.load(self._p(pp))

        self.cache_path = self._p(rt["cache_path"]) if rt.get("cache_path") else None
        self.cache = {}
        if self.cache_path and os.path.exists(self.cache_path):
            with open(self.cache_path, encoding="utf-8") as f:
                self.cache = json.load(f)

    def _visible(self, kconf):
        th = self.cfg["runtime"].get("kpt_conf", 0.5)
        return {name for name, idx in REGIONS.items() if any(kconf[k] >= th for k in idx)}

    def _region_box(self, reg, box, kp, W, H):
        """Crop box around one body region, from the keypoints that are confidently seen."""
        xy, conf = kp
        th = self.cfg["runtime"].get("kpt_conf", 0.5)
        pts = [xy[k] for k in CROP_KPTS[reg] if conf[k] >= th]
        if len(pts) < 2:
            return None
        bw, bh = box[2] - box[0], box[3] - box[1]
        px, py = 0.15 * bw, 0.10 * bh
        x1, x2 = min(p[0] for p in pts) - px, max(p[0] for p in pts) + px
        y1, y2 = min(p[1] for p in pts) - py, max(p[1] for p in pts) + py
        if reg == "shoulders":           # neckline lies below the shoulder line
            y2 += 0.5 * (x2 - x1)
        x1, y1 = max(0, box[0] - px, x1), max(0, y1)
        x2, y2 = min(W, box[2] + px, x2), min(H, y2)
        if x2 - x1 < 40 or y2 - y1 < 40:
            return None
        return (x1, y1, x2, y2)

    def _p(self, p):
        return p if os.path.isabs(p) else os.path.join(self._base, p)

    # ---------- text embeddings (computed once at load) ----------
    @torch.inference_mode()
    def _encode_text(self, prompts):
        t = self.clip.encode_text(self.tok(prompts))
        t = t / t.norm(dim=-1, keepdim=True)
        m = t.mean(0)
        return m / m.norm()

    def _build_text_bank(self):
        g = self.cfg["gender_prompts"]
        self.t_female = self._encode_text(g["female"])
        self.t_male = self._encode_text(g["male"])
        self.cats = {}
        for name, c in self.cfg["categories"].items():
            if c.get("enabled", True):
                self.cats[name] = (c, self._encode_text(c["pos"]), self._encode_text(c["neg"]))

    @torch.inference_mode()
    def embed_images(self, imgs):
        x = torch.stack([self.prep(im) for im in imgs])
        e = self.clip.encode_image(x)
        return e / e.norm(dim=-1, keepdim=True)

    @staticmethod
    def _binary(e, pos, neg, scale=100.0):
        logits = scale * torch.stack([e @ pos, e @ neg], dim=-1)
        return logits.softmax(-1)[..., 0]

    # ---------- main ----------
    def check(self, path: str) -> Result:
        import imagehash
        T = {}
        t0 = time.perf_counter()
        img = ImageOps.exif_transpose(Image.open(path)).convert("RGB")
        h = str(imagehash.phash(img))
        T["hash"] = (time.perf_counter() - t0) * 1000
        if h in self.cache:
            r = Result(**self.cache[h]); r.path = path; r.cached = True
            r.timings_ms = T
            return r

        d = self.cfg["decision"]
        reasons: list[Reason] = []
        W, H = img.size

        # Stage 1 — NudeNet
        t = time.perf_counter()
        dets = self.nude.detect(np.array(img)[:, :, ::-1].copy())  # BGR array
        T["nudenet"] = (time.perf_counter() - t) * 1000
        nn = self.cfg["nudenet"]
        for det in dets:
            th = nn["block"].get(det["class"])
            if th is not None and det["score"] >= th:
                reasons.append(Reason("nudity:" + det["class"], float(det["score"]), "block", None, True))
        if any(r.action == "block" for r in reasons):
            return self._finish(path, h, reasons, [], T, early=True)

        # Stage 2 — people
        t = time.perf_counter()
        rt = self.cfg["runtime"]
        yr = self.yolo.predict(img, imgsz=rt["yolo_imgsz"], conf=rt["person_conf"],
                               classes=[0], verbose=False)[0]
        kp = getattr(yr, "keypoints", None)
        kc = kp.conf.tolist() if kp is not None and kp.conf is not None else None
        kxy = kp.xy.tolist() if kc else None
        found = []
        for j, b in enumerate(yr.boxes.xyxy.tolist()):
            x1, y1, x2, y2 = b
            if (x2 - x1) * (y2 - y1) / (W * H) >= rt["min_person_frac"]:
                found.append((b, self._visible(kc[j]) if kc else None,
                              (kxy[j], kc[j]) if kc else None))
        found.sort(key=lambda f: -(f[0][2] - f[0][0]) * (f[0][3] - f[0][1]))
        found = found[: rt["max_persons"]]
        boxes = [f[0] for f in found]
        vis = [f[1] for f in found]      # None = unknown: every region counts as visible
        kpts = [f[2] for f in found]
        T["persons"] = (time.perf_counter() - t) * 1000

        # If no person was found but NudeNet saw a female face/body — check the whole image as a single "person"
        if not boxes:
            if any(x["class"].startswith(("FACE_FEMALE", "FEMALE_")) for x in dets):
                boxes, vis, kpts = [[0, 0, W, H]], [None], [None]
            else:
                return self._finish(path, h, reasons, [], T)

        # Stage 3 — CLIP per person
        t = time.perf_counter()
        crops = []
        for x1, y1, x2, y2 in boxes:
            px, py = (x2 - x1) * 0.05, (y2 - y1) * 0.05
            crops.append(img.crop((max(0, x1 - px), max(0, y1 - py),
                                   min(W, x2 + px), min(H, y2 + py))))
        # one extra crop per visible body region, so a garment is judged on the part it covers
        rmap = {}
        if rt.get("region_crops", True):
            for i, box in enumerate(boxes):
                for reg in (vis[i] or ()):
                    rb = self._region_box(reg, box, kpts[i], W, H)
                    if rb:
                        rmap[(i, reg)] = len(crops)
                        crops.append(img.crop(rb))
        E = self.embed_images(crops)
        p_fem = self._binary(E, self.t_female, self.t_male).tolist()
        probe_p = (self.probe.predict_proba(E[: len(boxes)].numpy())[:, 1].tolist()
                   if self.probe is not None else None)
        T["clip"] = (time.perf_counter() - t) * 1000

        persons = []
        for i, box in enumerate(boxes):
            # NudeNet facial cues refine the gender estimate
            faces = [x for x in dets if x["class"] in ("FACE_FEMALE", "FACE_MALE")
                     and _contains(box, (x["box"][0] + x["box"][2] / 2, x["box"][1] + x["box"][3] / 2))]
            pf = p_fem[i]
            # NudeNet's face label is unreliable (measured: it marks many men as female), off by default
            if d.get("use_nudenet_face", False):
                for fc in faces:
                    pf = max(pf, fc["score"]) if fc["class"] == "FACE_FEMALE" else min(pf, 1 - fc["score"])
            female = pf >= d["female_threshold"]
            persons.append({"box": [round(v) for v in box], "p_female": round(pf, 3),
                            "visible": sorted(vis[i]) if vis[i] is not None else None})

            baw = self.cfg.get("block_any_woman", {})
            if baw.get("enabled") and pf >= baw["threshold"]:
                reasons.append(Reason("woman_present", pf, baw["action"], i))

            # body-area cues from NudeNet inside this crop
            sig = nn["female_signals"] if female else nn["male_signals"]
            for x in dets:
                th = sig.get(x["class"])
                cx, cy = x["box"][0] + x["box"][2] / 2, x["box"][1] + x["box"][3] / 2
                if th is not None and x["score"] >= th and _contains(box, (cx, cy)):
                    # a covered area is a hint, never a block on its own (measured: it only added false blocks)
                    soft = not female or x["class"] in nn.get("review_only", ())
                    reasons.append(Reason("body:" + x["class"], float(x["score"]),
                                          "review" if soft else "block", i, True))

            for name, (c, tp, tn) in self.cats.items():
                ap = c["applies_to"]
                if (ap == "female" and not female) or (ap == "male" and female):
                    continue
                # judge a garment only when the body region it covers is in the frame
                need = c.get("needs")
                if need and vis[i] is not None and not all(n in vis[i] for n in need):
                    continue
                e = E[rmap.get((i, need[0]), i)] if need else E[i]
                s = float(self._binary(e, tp, tn))
                reasons.append(Reason(name, s, c["action"], i))

            if probe_p is not None and female and rt.get("probe_mode", "blend") == "blend":
                w = rt["probe_weight"]
                zs = max([r.score for r in reasons if r.person == i and r.category in self.cats] or [0])
                reasons.append(Reason("probe", w * probe_p[i] + (1 - w) * zs, "block", i))

        # veto: the trained classifier must agree before clothing rules block an image.
        # Outright nudity (NudeNet) is never vetoed.
        if probe_p is not None and rt.get("probe_mode", "blend") == "veto":
            top = max(probe_p)
            for i, p in enumerate(persons):
                p["probe"] = round(probe_p[i], 3)
            if top < rt.get("probe_veto_threshold", 0.2):
                for r in reasons:
                    if r.action == "block" and not r.category.startswith("nudity:"):
                        r.action = "review"
        return self._finish(path, h, reasons, persons, T)

    def _finish(self, path, h, reasons, persons, T, early=False):
        d = self.cfg["decision"]
        verdict, score = "pass", 0.0
        for r in reasons:
            score = max(score, r.score)
            if r.action == "block" and (r.decided or r.score >= d["block_threshold"]):
                verdict = "block"
            elif (r.decided or r.score >= d["review_threshold"]) and verdict != "block":
                verdict = "review"
        keep = sorted([r for r in reasons if r.decided or r.score >= d["review_threshold"]],
                      key=lambda r: -r.score)
        T["total"] = sum(T.values())
        res = Result(path, verdict, round(score, 4),
                     [asdict(r) | {"score": round(r.score, 3)} for r in keep],
                     persons, {k: round(v, 1) for k, v in T.items()})
        self.cache[h] = {k: v for k, v in res.to_dict().items() if k not in ("timings_ms", "cached")}
        return res

    def save_cache(self):
        if self.cache_path:
            with open(self.cache_path, "w", encoding="utf-8") as f:
                json.dump(self.cache, f)
