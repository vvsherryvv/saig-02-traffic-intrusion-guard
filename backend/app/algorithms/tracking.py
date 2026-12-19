from __future__ import annotations

import math
from typing import Any

import cv2
import numpy as np
from scipy.optimize import linear_sum_assignment

from backend.app.algorithms.geometry import _box_iou


def match_prev_vehicles(
    curr_dets: list[dict[str, Any]],
    prev_dets: list[dict[str, Any]] | None,
    scene_width_m: float,
    frame_dt_s: float,
    ground=None,
    aspect=1.0,
) -> list[dict[str, Any]]:
    """Pure coordinate + IoU matching across consecutive frames (zero ReID/identity features)."""
    if not prev_dets:
        return []

    dt = float(frame_dt_s)
    trajectories: list[dict[str, Any]] = []

    for cat in ("motor_vehicle", "non_motor_vehicle"):
        c_list = [d for d in curr_dets if d["category"] == cat]
        p_list = [d for d in prev_dets if d["category"] == cat]
        if not c_list or not p_list:
            continue

        cost = np.zeros((len(p_list), len(c_list)), dtype=np.float32)
        for i, pd in enumerate(p_list):
            for j, cd in enumerate(c_list):
                dist = math.hypot(
                    cd["anchor"][0] - pd["anchor"][0], cd["anchor"][1] - pd["anchor"][1]
                )
                iou = _box_iou(pd["bbox"], cd["bbox"])
                # Lower cost for closer ground anchor and higher box overlap
                cost[i, j] = dist - 0.12 * iou

        rows, cols = linear_sum_assignment(cost)
        for r, c in zip(rows, cols):
            pd, cd = p_list[r], c_list[c]
            dist = math.hypot(
                cd["anchor"][0] - pd["anchor"][0], cd["anchor"][1] - pd["anchor"][1]
            )
            if dist <= 0.28:
                cd["prev_anchor"] = pd["anchor"]
                cd["displacement"] = round(dist, 4)
                speed = None
                distance = None
                if 0.01 <= dt <= 60:
                    if ground is not None:
                        pts, matrix = ground
                        anchors = np.float32([pd["anchor"], cd["anchor"]])
                        if all(
                            cv2.pointPolygonTest(pts, tuple(map(float, p)), False) >= 0
                            for p in anchors
                        ):
                            a, b = cv2.perspectiveTransform(anchors[None], matrix)[0]
                            distance = float(np.linalg.norm(a - b))
                    elif scene_width_m > 0:
                        # Compatibility for clients explicitly supplying an orthographic scale.
                        distance = scene_width_m * math.hypot(
                            cd["anchor"][0] - pd["anchor"][0],
                            aspect * (cd["anchor"][1] - pd["anchor"][1]),
                        )
                # Reject near-ties between two possible matches.
                alternatives = np.concatenate(
                    [np.delete(cost[r, :], c), np.delete(cost[:, c], r)]
                )
                if len(alternatives) and alternatives.min() - cost[r, c] < 0.015:
                    distance = None
                if distance is not None:
                    speed = distance * 3.6 / dt
                    cd.update(
                        speed_kmh=round(speed, 2),
                        distance_m=round(distance, 3),
                        interval_s=round(dt, 4),
                        above_threshold=False,
                    )
                    cd["_speed"] = speed
                trajectories.append(
                    {
                        "det_id": cd["id"],
                        "category": cat,
                        "p1": pd["anchor"],
                        "p2": cd["anchor"],
                        "speed_kmh": cd.get("speed_kmh"),
                    }
                )
    return trajectories
