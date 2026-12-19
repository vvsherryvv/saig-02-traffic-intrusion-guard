import { state, $ } from "../core/context.js";
import { rows, handleUploadedFiles } from "../services/media.js";
import { updateUI } from "../views/dashboard.js";
import {
  sequence,
  generation,
  session,
  readSpeed,
  estimateAll,
} from "../services/speed.js";

async function rerunCurrent() {
  if (sequence.length > 1) {
    const batch = sequence.map((f) => f.file);
    await handleUploadedFiles(batch);
    return;
  }
  if (state.currentUploadedFile)
    await runAnalyze({ file: state.currentUploadedFile });
  else if (state.currentSampleFile)
    await runAnalyze({ sampleFile: state.currentSampleFile });
}

// --- API Calls ---
async function runAnalyze({
  file = null,
  sampleFile = null,
  isSequence = false,
}) {
  $("loadingOverlay").classList.add("visible");
  try {
    readSpeed();
    const original = generation;
    const fd = new FormData();
    if (file) fd.append("file", file);
    if (sampleFile) fd.append("sample_file", sampleFile);
    fd.append("model_id", state.modelId);
    fd.append("weather", String($("weather").checked));
    fd.append("zones_json", JSON.stringify(state.zones));
    fd.append("count_lines_json", JSON.stringify(state.countLines));
    fd.append("settings_json", JSON.stringify(state.settings));
    if (isSequence && state.prevDetections) {
      fd.append("prev_detections_json", JSON.stringify(state.prevDetections));
    }

    const res = await fetch("/api/analyze", { method: "POST", body: fd });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ detail: "推理失败" }));
      throw new Error(err.detail || "推理失败");
    }
    const data = await res.json();
    if (original !== generation) return false;
    const compare = $("weather").checked;
    const counts = (c) => [c.motor_vehicle, c.non_motor_vehicle, c.pedestrian];
    const before = counts(data.baseline || data.counts),
      after = counts(data.counts);
    const result = compare
      ? `机动车 / 两轮车 / 行人　原图 ${before.join("/")} → 增强 ${after.join("/")}`
      : "清晰图建议关闭增强";
    $("comparison").textContent = result + " · " + data.timing.total_ms + " ms";
    if (file && file.videoTime != null && rows.length === file.videoTime * 2) {
      rows.push(
        [file.videoTime, ...before, ...after, data.timing.total_ms].join(","),
      );
      $("saveFrames").hidden = false;
      $("comparison").textContent += " · " + file.videoTime + " 秒";
    }

    state.analysis = data;
    state.prevDetections = isSequence ? data.detections : null;
    state.cumulativeFlow.frames += 1;
    if (
      isSequence &&
      data.count_lines &&
      data.count_lines.length > 0 &&
      state.cumulativeFlow.frames > 1
    ) {
      state.cumulativeFlow.motor += data.count_lines.reduce(
        (s, l) => s + l.motor_crossed,
        0,
      );
      state.cumulativeFlow.non_motor += data.count_lines.reduce(
        (s, l) => s + l.non_motor_crossed,
        0,
      );
    } else {
      state.cumulativeFlow.motor += data.counts.motor_vehicle;
      state.cumulativeFlow.non_motor += data.counts.non_motor_vehicle;
    }
    updateUI();
    return true;
  } catch (err) {
    alert("离线检测出错：" + err.message);
  } finally {
    $("loadingOverlay").classList.remove("visible");
  }
}

let recalcTimer = null;

function onSettingsInput() {
  state.settings.conf_motor = parseFloat($("cfgConfMotor").value) || 0.45;
  state.settings.conf_non_motor = parseFloat($("cfgConfNonMotor").value) || 0.4;
  state.settings.conf_pedestrian = parseFloat($("cfgConfPed").value) || 0.45;
  state.settings.speed_threshold_kmh = parseFloat($("cfgSpeedTh").value) || 15;
  state.settings.weaving_ped_min = parseInt($("cfgWeavePed").value, 10) || 2;
  state.settings.inward_margin = parseFloat($("cfgMargin").value) || 0.004;
  clearTimeout(recalcTimer);
  recalcTimer = setTimeout(triggerRecalculate, 60);
}

function syncSettingsInputs() {
  $("cfgConfMotor").value = state.settings.conf_motor;
  $("cfgConfNonMotor").value = state.settings.conf_non_motor;
  $("cfgConfPed").value = state.settings.conf_pedestrian;
  $("groundW").value = state.settings.ground_width || "";
  $("groundH").value = state.settings.ground_depth || "";
  $("cfgSpeedTh").value = state.settings.speed_threshold_kmh;
  $("cfgWeavePed").value = state.settings.weaving_ped_min;
  $("cfgMargin").value = state.settings.inward_margin;
}

async function triggerRecalculate() {
  if (!state.analysis || !state.analysis.analysis_id) return;
  if (sequence.length > 1) return estimateAll();
  readSpeed();
  const ticket = ++session.revision;
  const res = await fetch("/api/recalculate", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      analysis_id: state.analysis.analysis_id,
      zones: state.zones,
      count_lines: state.countLines,
      settings: state.settings,
    }),
  });
  if (!res.ok) return;
  const updated = await res.json();
  if (ticket !== session.revision) return;
  updated.timing = {
    ...state.analysis.timing,
    recalc_ms: updated.timing.recalc_ms,
  };
  state.analysis = updated;
  updateUI();
}

export {
  rerunCurrent,
  runAnalyze,
  onSettingsInput,
  syncSettingsInputs,
  triggerRecalculate,
};
