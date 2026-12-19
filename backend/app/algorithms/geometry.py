from __future__ import annotations

import cv2
import numpy as np


def _point_in_polygon(
    px: float, py: float, poly_pts: list[list[float]], margin: float = 0.0
) -> tuple[bool, float]:
    """Return (is_inside_with_margin, signed_distance) using OpenCV pointPolygonTest in normalized coords."""
    if len(poly_pts) < 3:
        return False, -1.0
    contour = np.array(poly_pts, dtype=np.float32).reshape((-1, 1, 2))
    dist = float(cv2.pointPolygonTest(contour, (float(px), float(py)), True))
    return dist >= margin, dist


def _segments_intersect(
    a1: list[float], a2: list[float], b1: list[float], b2: list[float]
) -> bool:
    def ccw(p, q, r):
        return (r[1] - p[1]) * (q[0] - p[0]) > (q[1] - p[1]) * (r[0] - p[0])

    return (ccw(a1, b1, b2) != ccw(a2, b1, b2)) and (ccw(a1, a2, b1) != ccw(a1, a2, b2))


def _box_iou(a: list[float], b: list[float]) -> float:
    ix1, iy1 = max(a[0], b[0]), max(a[1], b[1])
    ix2, iy2 = min(a[2], b[2]), min(a[3], b[3])
    iw, ih = max(0.0, ix2 - ix1), max(0.0, iy2 - iy1)
    inter = iw * ih
    if inter <= 0:
        return 0.0
    area_a = max(0.0, (a[2] - a[0]) * (a[3] - a[1]))
    area_b = max(0.0, (b[2] - b[0]) * (b[3] - b[1]))
    return inter / max(area_a + area_b - inter, 1e-6)
