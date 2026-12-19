from __future__ import annotations

from typing import Any

from pydantic import BaseModel, Field


class RecalculateReq(BaseModel):
    analysis_id: str
    zones: list[dict[str, Any]] = Field(default_factory=list)
    count_lines: list[dict[str, Any]] = Field(default_factory=list)
    settings: dict[str, Any] = Field(default_factory=dict)
    prev_detections: list[dict[str, Any]] | None = None


class ZonePreset(BaseModel):
    name: str
    zones: list[dict[str, Any]] = Field(default_factory=list)
    count_lines: list[dict[str, Any]] = Field(default_factory=list)
    settings: dict[str, Any] = Field(default_factory=dict)


class ReviewReq(BaseModel):
    analysis_id: str
    source_name: str
    event_summary: str
    decision: str
    reviewer: str = "值守民警01"
    note: str = ""


class SpeedSequence(BaseModel):
    ids: list[str]
    settings: dict[str, Any]
    zones: list[dict[str, Any]]
    count_lines: list[dict[str, Any]]
