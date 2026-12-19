import { state, $, canvas } from "./core/context.js";
import { loadReviews, submitReview } from "./views/reviews.js";
import { renderScenarioTabs, selectScenario } from "./views/scenarios.js";
import { rows, handleUploadedFiles } from "./services/media.js";
import {
  rerunCurrent,
  onSettingsInput,
  syncSettingsInputs,
  triggerRecalculate,
} from "./api/analysis.js";
import {
  saveCurrentPreset,
  renderPresets,
  exportZonesJson,
} from "./views/presets.js";
import {
  setDrawMode,
  onCanvasClick,
  finishDraftZone,
  renderCanvas,
} from "./components/canvas.js";
import { updateUI } from "./views/dashboard.js";
import { session, bindSpeed } from "./services/speed.js";

async function init() {
  state.defaultSettings = { ...state.settings };
  bindEvents();
  await Promise.all([
    loadStatus(),
    loadScenarios(),
    loadPresets(),
    loadReviews(),
  ]);
  if (state.scenarios.length > 0) {
    await selectScenario(state.scenarios[0].id);
  }
}

async function loadStatus() {
  try {
    const res = await fetch("/api/status");
    const data = await res.json();
    $("devicePill").textContent =
      `⚡ ${data.device.toUpperCase()} · ${data.platform}`;
    if (data.default_model) {
      state.modelId = data.default_model;
      $("modelSelect").value = data.default_model;
    }
    if (data.default_settings) {
      state.defaultSettings = { ...data.default_settings };
      state.settings = { ...data.default_settings };
      if (state.modelId !== "rtdetr_l") {
        state.settings.conf_motor = 0.3;
        state.settings.conf_non_motor = 0.25;
        state.settings.conf_pedestrian = 0.3;
      }
      syncSettingsInputs();
    }
  } catch (e) {
    $("devicePill").textContent = "本地服务未连接";
  }
}

async function loadScenarios() {
  const res = await fetch("/api/scenarios");
  const data = await res.json();
  state.scenarios = data.scenarios || [];
  renderScenarioTabs();
}

async function loadPresets() {
  const res = await fetch("/api/zones/presets");
  const data = await res.json();
  state.presets = data.presets || [];
  renderPresets();
}

function bindEvents() {
  $("uploadBtn").addEventListener("click", () => $("mediaUpload").click());
  $("mediaUpload").addEventListener("change", (e) => {
    if (e.target.files && e.target.files.length > 0) {
      handleUploadedFiles(Array.from(e.target.files));
      e.target.value = "";
    }
  });

  const stage = $("stageWrap");
  stage.addEventListener("dragover", (e) => {
    e.preventDefault();
    stage.classList.add("dragover");
  });
  stage.addEventListener("dragleave", () => stage.classList.remove("dragover"));
  stage.addEventListener("drop", (e) => {
    e.preventDefault();
    stage.classList.remove("dragover");
    const files = Array.from(e.dataTransfer.files || []).filter(
      (f) => f.type.startsWith("image/") || f.type.startsWith("video/"),
    );
    if (files.length > 0) handleUploadedFiles(files);
  });

  $("saveFrames").onclick = () => {
    const csv = [
      "秒,原图机动车,原图非机动车,原图行人,输出机动车,输出非机动车,输出行人,耗时ms",
      ...rows,
    ].join("\n");
    const a = document.createElement("a");
    a.href = URL.createObjectURL(
      new Blob(["\uFEFF", csv], { type: "text/csv" }),
    );
    a.download = "frames.csv";
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  };
  $("weather").onchange = async () => {
    $("saveFrames").hidden = true;
    state.prevDetections = null;
    state.cumulativeFlow = { motor: 0, non_motor: 0, frames: 0 };
    await rerunCurrent();
  };
  $("modelSelect").addEventListener("change", async (e) => {
    $("saveFrames").hidden = true;
    state.modelId = e.target.value;
    // Calibrate sensible default confidence when switching between RT-DETR and YOLO11
    if (state.modelId === "rtdetr_l") {
      state.settings.conf_motor = 0.48;
      state.settings.conf_non_motor = 0.42;
      state.settings.conf_pedestrian = 0.48;
    } else {
      state.settings.conf_motor = 0.3;
      state.settings.conf_non_motor = 0.25;
      state.settings.conf_pedestrian = 0.3;
    }
    syncSettingsInputs();
    await rerunCurrent();
  });

  ["toggleBoxes", "toggleAnchors", "toggleZones", "toggleTraj"].forEach(
    (id) => {
      $(id).addEventListener("input", renderCanvas);
    },
  );

  $("modeViewBtn").addEventListener("click", () => setDrawMode("view"));
  $("modePedZoneBtn").addEventListener("click", () =>
    setDrawMode("pedestrian_zone"),
  );
  $("modeNoEntryBtn").addEventListener("click", () =>
    setDrawMode("no_entry_zone"),
  );
  $("modeLineBtn").addEventListener("click", () => setDrawMode("count_line"));
  $("finishDrawBtn").addEventListener("click", finishDraftZone);
  $("cancelDrawBtn").addEventListener("click", () => setDrawMode("view"));

  $("resetZonesBtn").addEventListener("click", async () => {
    if (state.currentScenario) {
      state.zones = JSON.parse(
        JSON.stringify(state.currentScenario.default_zones || []),
      );
      state.countLines = JSON.parse(
        JSON.stringify(state.currentScenario.default_count_lines || []),
      );
    }
    await triggerRecalculate();
  });

  $("clearFlowBtn").addEventListener("click", () => {
    state.cumulativeFlow = { motor: 0, non_motor: 0, frames: 0 };
    state.prevDetections = null;
    updateUI();
  });

  $("savePresetBtn").addEventListener("click", saveCurrentPreset);
  $("exportZonesBtn").addEventListener("click", exportZonesJson);

  [
    "cfgConfMotor",
    "cfgConfNonMotor",
    "cfgConfPed",
    "cfgSpeedTh",
    "cfgWeavePed",
    "cfgMargin",
  ].forEach((id) => {
    $(id).addEventListener("input", onSettingsInput);
  });
  $("resetCfgBtn").addEventListener("click", async () => {
    state.settings = { ...state.defaultSettings };
    syncSettingsInputs();
    await triggerRecalculate();
  });

  canvas.addEventListener("click", onCanvasClick);
  canvas.addEventListener("dblclick", () => {
    if (
      state.drawMode === "pedestrian_zone" ||
      state.drawMode === "no_entry_zone"
    )
      finishDraftZone();
  });

  document.querySelectorAll(".review-btns button").forEach((btn) => {
    btn.addEventListener("click", () => submitReview(btn.dataset.decision));
  });
}

bindSpeed();

init();
