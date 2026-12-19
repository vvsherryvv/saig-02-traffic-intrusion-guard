from __future__ import annotations

import cv2
import numpy as np


def ground_map(cfg):
    """Normalized image coordinates to a measured rectangular patch of road."""
    try:
        pts = np.asarray(cfg.get("ground_points"), dtype=np.float32)
        w, h = float(cfg.get("ground_width", 0)), float(cfg.get("ground_depth", 0))
        if not (
            0.1 <= w <= 500
            and 0.1 <= h <= 500
            and pts.shape == (4, 2)
            and np.all((pts >= 0) & (pts <= 1))
            and cv2.isContourConvex(pts)
            and cv2.contourArea(pts) >= 0.005
        ):
            return None
        matrix = cv2.getPerspectiveTransform(
            pts, np.float32([[0, 0], [w, 0], [w, h], [0, h]])
        )
        return pts, matrix
    except (TypeError, ValueError, cv2.error):
        return None
