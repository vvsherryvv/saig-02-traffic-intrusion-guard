from PIL import Image
import numpy as np
from evaluation.benchmark_traffic import (
    load_coco_street_samples,
    TrafficIntrusionEngine,
    _box_iou,
)

engine = TrafficIntrusionEngine()
samples = load_coco_street_samples()
model = "rtdetr_l"
assert samples
for veil in (0, 0.65):
    for weather in (False, True):
        tp = fp = fn = 0
        times = []
        for path, gt in samples:
            img = Image.open(path).convert("RGB")
            if veil:
                img = Image.blend(
                    img, Image.new("RGB", img.size, (230, 230, 230)), veil
                )
            r = engine.analyze_image(img, model_id=model, weather=weather)
            times.append(r["timing"]["total_ms"])
            left = gt.copy()
            for det in sorted(r["detections"], key=lambda x: -x["conf"]):
                matches = [
                    (_box_iou(g["bbox"], det["bbox"]), i)
                    for i, g in enumerate(left)
                    if g["category"] == det["category"]
                ]
                score, i = max(matches, default=(0, None))
                if score >= 0.45:
                    tp += 1
                    left.pop(i)
                else:
                    fp += 1
            fn += len(left)
        print(
            model,
            len(samples),
            "veil",
            veil,
            "boost",
            weather,
            "F1",
            round(100 * (2 * tp / (2 * tp + fp + fn)), 2),
            "median ms",
            round(np.median(times)),
            "tp fp fn",
            tp,
            fp,
            fn,
            flush=True,
        )
