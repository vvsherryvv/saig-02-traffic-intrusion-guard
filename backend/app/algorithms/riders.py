from __future__ import annotations

from typing import Any

from backend.app.algorithms.geometry import _box_iou


def associate_riders(dets: list[dict[str, Any]]) -> None:
    """Link riders to their own bicycle/motorcycle so parked bikes vs ridden e-bikes are distinguished.

    Crucially prevents false crowd-weaving alerts caused by a rider being close to their own bike.
    """
    bikes = [d for d in dets if d["category"] == "non_motor_vehicle"]
    peds = [d for d in dets if d["category"] == "pedestrian"]

    for b in bikes:
        b["has_rider"] = False
        b["rider_ids"] = []
    for p in peds:
        p["is_rider"] = False

    for b in bikes:
        bx1, by1, bx2, by2 = b["bbox"]
        bw = max(bx2 - bx1, 1e-4)
        bh = max(by2 - by1, 1e-4)
        # Expanded rider envelope above/overlapping the two-wheeler
        ex1, ex2 = bx1 - bw * 0.25, bx2 + bw * 0.25
        ey1, ey2 = max(0.0, by1 - bh * 0.85), by2 + bh * 0.15

        for p in peds:
            px1, py1, px2, py2 = p["bbox"]
            pcx = (px1 + px2) * 0.5
            pcy = (py1 + py2) * 0.5
            p_foot_y = py2
            iou = _box_iou(b["bbox"], p["bbox"])
            in_envelope = (
                (ex1 <= pcx <= ex2)
                and (ey1 <= pcy <= ey2)
                and (p_foot_y >= by1 - bh * 0.1)
                and (p_foot_y <= by2 + bh * 0.22)
            )
            # Rider box height should be comparable to bike height (not a distant tiny pedestrian)
            size_ok = (py2 - py1) >= bh * 0.45 and (py2 - py1) <= bh * 2.8
            if (iou >= 0.12 or in_envelope) and size_ok:
                b["has_rider"] = True
                b["rider_ids"].append(p["id"])
                p["is_rider"] = True
