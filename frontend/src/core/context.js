const state = {
  scenarios: [],
  currentScenario: null,
  currentFrameIdx: 0,
  modelId: "rtdetr_l",
  zones: [],
  countLines: [],
  presets: [],
  settings: {
    conf_motor: 0.48,
    conf_non_motor: 0.42,
    conf_pedestrian: 0.48,
    inward_margin: 0.004,
    speed_threshold_kmh: 15.0,
    scene_width_m: 0,
    frame_dt_s: 0,
    weaving_ped_min: 2,
  },
  defaultSettings: null,
  analysis: null,
  baseImage: null,
  prevDetections: null,
  cumulativeFlow: { motor: 0, non_motor: 0, frames: 0 },
  drawMode: "view", // "view" | "pedestrian_zone" | "no_entry_zone" | "count_line"
  draftPoints: [],
  currentSourceName: "",
  currentSampleFile: null,
  currentUploadedFile: null,
};

const $ = (id) => document.getElementById(id);

const canvas = $("sceneCanvas");

const ctx = canvas.getContext("2d");

export { state, $, canvas, ctx };
