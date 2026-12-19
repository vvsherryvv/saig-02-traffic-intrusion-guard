import { state, $ } from "../core/context.js";
import { runAnalyze } from "../api/analysis.js";
import { loadImageToCanvas } from "../components/canvas.js";
import { resetSpeed } from "../services/speed.js";

// --- Scenarios ---
function renderScenarioTabs() {
  const wrap = $("scenarioTabs");
  wrap.innerHTML = "";
  state.scenarios.forEach((sc) => {
    const btn = document.createElement("button");
    btn.className =
      "btn sm" +
      (state.currentScenario && state.currentScenario.id === sc.id
        ? " active"
        : "");
    btn.textContent = sc.name;
    btn.addEventListener("click", () => selectScenario(sc.id));
    wrap.appendChild(btn);
  });
}

async function selectScenario(scId) {
  const sc = state.scenarios.find((s) => s.id === scId);
  if (!sc) return;
  $("weather").checked = ["weather", "snow"].includes(sc.id);
  $("saveFrames").hidden = true;
  state.currentScenario = sc;
  state.currentFrameIdx = 0;
  state.zones = JSON.parse(JSON.stringify(sc.default_zones || []));
  state.countLines = JSON.parse(JSON.stringify(sc.default_count_lines || []));
  state.prevDetections = null;
  state.cumulativeFlow = { motor: 0, non_motor: 0, frames: 0 };
  $("sourceLicenseLabel").textContent = sc.source_license
    ? `· 素材来源：${sc.source_license}`
    : "";
  renderScenarioTabs();
  renderFrameStrip();
  if (sc.frames && sc.frames.length > 0) {
    await loadScenarioFrame(0);
  }
}

function renderFrameStrip() {
  const strip = $("frameStrip");
  strip.innerHTML = "";
  if (!state.currentScenario) return;
  state.currentScenario.frames.forEach((fr, idx) => {
    const el = document.createElement("button");
    el.className =
      "frame-chip" + (idx === state.currentFrameIdx ? " active" : "");
    el.innerHTML = `${fr.title}<small>${fr.source || ""}</small>`;
    el.addEventListener("click", () => loadScenarioFrame(idx));
    strip.appendChild(el);
  });
}

async function loadScenarioFrame(idx) {
  const sc = state.currentScenario;
  if (!sc || !sc.frames[idx]) return;
  resetSpeed();
  state.currentFrameIdx = idx;
  const fr = sc.frames[idx];
  state.currentSampleFile = fr.file;
  state.currentUploadedFile = null;
  state.currentSourceName = fr.title;
  state.prevDetections = null;
  renderFrameStrip();
  await loadImageToCanvas(`/samples/${fr.file}`);
  await runAnalyze({ sampleFile: fr.file });
}

export { renderScenarioTabs, selectScenario };
