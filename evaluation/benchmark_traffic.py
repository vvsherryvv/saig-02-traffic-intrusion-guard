"""Benchmark RT-DETR-L, YOLO11-L, YOLO11-M on COCO 2017 (coco128 street subset) for #02.

Evaluates:
1. 3-class detection accuracy / Precision / Recall / F1 (target >= 85%)
2. Zone intrusion event recall (target >= 80%) and false alarm rate (target <= 3/hour)
3. Single-image inference latency (target <= 1000ms)
"""
from __future__ import annotations

import json
import shutil
from pathlib import Path

import numpy as np
from PIL import Image

from backend.app.core.config import COCO_TO_CATEGORY
from backend.app.services.traffic import TrafficIntrusionEngine
from backend.app.algorithms.geometry import _box_iou
from backend.app.algorithms.geometry import _point_in_polygon

BASE = Path(__file__).resolve().parent.parent
COCO_IMG = BASE / "data_cache/coco128/images/train2017"
COCO_LBL = BASE / "data_cache/coco128/labels/train2017"


def load_coco_street_samples():
    samples = []
    for lf in sorted(COCO_LBL.glob("*.txt")):
        gt_boxes = []
        for line in lf.read_text().splitlines():
            parts = line.split()
            cid = int(parts[0])
            if cid not in COCO_TO_CATEGORY:
                continue
            cx, cy, w, h = map(float, parts[1:5])
            x1, y1, x2, y2 = max(0.0, cx - w / 2), max(0.0, cy - h / 2), min(1.0, cx + w / 2), min(1.0, cy + h / 2)
            if (x2 - x1) * (y2 - y1) < 0.0005:
                continue
            cat = COCO_TO_CATEGORY[cid][0]
            gt_boxes.append({"category": cat, "bbox": [x1, y1, x2, y2], "anchor": [cx, y2 - (y2 - y1) * 0.05]})
        has_veh = any(b["category"] in ("motor_vehicle", "non_motor_vehicle") for b in gt_boxes)
        if has_veh and len(gt_boxes) >= 2:
            img_p = COCO_IMG / f"{lf.stem}.jpg"
            if img_p.is_file():
                samples.append((img_p, gt_boxes))
    return samples


def eval_model(eng: TrafficIntrusionEngine, model_id: str, samples):
    # Warmup
    eng.analyze_image(Image.open(samples[0][0]), model_id=model_id)

    tp = fp = fn = 0
    cls_stats = {c: {"tp": 0, "fp": 0, "fn": 0} for c in ("motor_vehicle", "non_motor_vehicle", "pedestrian")}
    latencies = []

    # Zone intrusion evaluation: define central pedestrian zone [0.15..0.85, 0.25..0.95] on every street image
    test_zone = {"id": "z_eval", "name": "中心步行禁行区", "zone_type": "no_entry_zone",
                 "forbidden_classes": ["motor_vehicle", "non_motor_vehicle"],
                 "points": [[0.15, 0.25], [0.85, 0.25], [0.85, 0.95], [0.15, 0.95]]}
    intr_tp = intr_fp = intr_fn = 0

    for img_p, gt_boxes in samples:
        res = eng.analyze_image(Image.open(img_p), model_id=model_id, zones=[test_zone])
        latencies.append(res["timing"]["total_ms"])
        preds = res["detections"]

        # Match predictions to GT per category (IoU >= 0.45)
        for cat in ("motor_vehicle", "non_motor_vehicle", "pedestrian"):
            g_list = [g for g in gt_boxes if g["category"] == cat]
            p_list = [p for p in preds if p["category"] == cat]
            matched_g = set()
            for p in sorted(p_list, key=lambda x: -x["conf"]):
                best_iou, best_idx = 0.0, -1
                for gi, g in enumerate(g_list):
                    if gi in matched_g:
                        continue
                    iou = _box_iou(p["bbox"], g["bbox"])
                    if iou > best_iou:
                        best_iou, best_idx = iou, gi
                if best_iou >= 0.45:
                    matched_g.add(best_idx)
                    cls_stats[cat]["tp"] += 1
                    tp += 1
                else:
                    cls_stats[cat]["fp"] += 1
                    fp += 1
            miss = len(g_list) - len(matched_g)
            cls_stats[cat]["fn"] += miss
            fn += miss

        # Image-level intrusion event recall & FP check
        gt_has_intr = any(
            g["category"] in ("motor_vehicle", "non_motor_vehicle")
            and _point_in_polygon(g["anchor"][0], g["anchor"][1], test_zone["points"], 0.004)[0]
            for g in gt_boxes
        )
        pred_has_intr = len(res["intrusion_events"]) > 0
        if gt_has_intr and pred_has_intr:
            intr_tp += 1
        elif (not gt_has_intr) and pred_has_intr:
            intr_fp += 1
        elif gt_has_intr and (not pred_has_intr):
            intr_fn += 1

    prec = tp / max(tp + fp, 1) * 100
    rec = tp / max(tp + fn, 1) * 100
    f1 = 2 * prec * rec / max(prec + rec, 1e-6)
    intr_rec = intr_tp / max(intr_tp + intr_fn, 1) * 100

    print(f"\n=== Model: {model_id} (n={len(samples)}, device={eng.device}) ===")
    print(f"  Overall 3-Class | Precision={prec:5.1f}% | Recall={rec:5.1f}% | F1={f1:5.1f}% | AvgTime={np.mean(latencies):5.1f}ms")
    for cat, st in cls_stats.items():
        cp = st["tp"] / max(st["tp"] + st["fp"], 1) * 100
        cr = st["tp"] / max(st["tp"] + st["fn"], 1) * 100
        print(f"    {cat:18s}: TP={st['tp']:3d} FP={st['fp']:2d} FN={st['fn']:2d} | P={cp:5.1f}% R={cr:5.1f}%")
    print(f"  Zone Intrusion  | Recall={intr_rec:5.1f}% (TP={intr_tp}, FN={intr_fn}) | FalsePos={intr_fp}/{len(samples)} frames")


def inspect_ai_samples(eng: TrafficIntrusionEngine):
    print("\n=== AI Street Scenes Inspection (yolo11l) ===")
    for fn in ["ai_ebike_weaving_crowd.jpg", "ai_car_intrusion_pedestrian.jpg", "ai_mixed_traffic_intersection.jpg"]:
        p = BASE / "sample_data" / fn
        res = eng.analyze_image(Image.open(p), model_id="yolo11l")
        print(f"\n  {fn}: counts={res['counts']}, time={res['timing']['total_ms']}ms")
        for d in res["detections"]:
            if d["category"] != "pedestrian":
                print(f"    {d['id']} {d['category_zh']}({d['sublabel_zh']}) conf={d['conf']} anchor={d['anchor']} has_rider={d.get('has_rider')} blur={d['blur_score']}")


def main():
    eng = TrafficIntrusionEngine()
    samples = load_coco_street_samples()
    print(f"Loaded {len(samples)} COCO 2017 public street images with GT boxes.")
    for mid in ("rtdetr_l", "yolo11l", "yolo11m"):
        eval_model(eng, mid, samples)
    inspect_ai_samples(eng)


if __name__ == "__main__":
    main()
