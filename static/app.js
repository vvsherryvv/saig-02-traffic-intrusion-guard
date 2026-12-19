(() => {
  "use strict";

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

  async function init() {
    state.defaultSettings = { ...state.settings };
    bindEvents();
    await Promise.all([loadStatus(), loadScenarios(), loadPresets(), loadReviews()]);
    if (state.scenarios.length > 0) {
      await selectScenario(state.scenarios[0].id);
    }
  }

  async function loadStatus() {
    try {
      const res = await fetch("/api/status");
      const data = await res.json();
      $("devicePill").textContent = `⚡ ${data.device.toUpperCase()} · ${data.platform}`;
      if (data.default_model) {
        state.modelId = data.default_model;
        $("modelSelect").value = data.default_model;
      }
      if (data.default_settings) {
        state.defaultSettings = { ...data.default_settings };
        state.settings = { ...data.default_settings };
        if (state.modelId !== "rtdetr_l") {
          state.settings.conf_motor = 0.30;
          state.settings.conf_non_motor = 0.25;
          state.settings.conf_pedestrian = 0.30;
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

  async function loadReviews() {
    const res = await fetch("/api/reviews");
    const data = await res.json();
    renderReviews(data.items || []);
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
    stage.addEventListener("dragover", (e) => { e.preventDefault(); stage.classList.add("dragover"); });
    stage.addEventListener("dragleave", () => stage.classList.remove("dragover"));
    stage.addEventListener("drop", (e) => {
      e.preventDefault();
      stage.classList.remove("dragover");
      const files = Array.from(e.dataTransfer.files || []).filter(
        (f) => f.type.startsWith("image/") || f.type.startsWith("video/")
      );
      if (files.length > 0) handleUploadedFiles(files);
    });

    $("saveFrames").onclick = () => {
      const csv = ["秒,原图机动车,原图非机动车,原图行人,输出机动车,输出非机动车,输出行人,耗时ms", ...rows].join("\n");
      const a = document.createElement("a");
      a.href = URL.createObjectURL(new Blob(["\uFEFF", csv], {type:"text/csv"}));
      a.download = "frames.csv";
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    };
    $("weather").onchange = async () => {
      $("saveFrames").hidden = true;
      state.prevDetections = null;
      state.cumulativeFlow = {motor:0, non_motor:0, frames:0};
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
        state.settings.conf_motor = 0.30;
        state.settings.conf_non_motor = 0.25;
        state.settings.conf_pedestrian = 0.30;
      }
      syncSettingsInputs();
      await rerunCurrent();
    });

    ["toggleBoxes", "toggleAnchors", "toggleZones", "toggleTraj"].forEach((id) => {
      $(id).addEventListener("input", renderCanvas);
    });

    $("modeViewBtn").addEventListener("click", () => setDrawMode("view"));
    $("modePedZoneBtn").addEventListener("click", () => setDrawMode("pedestrian_zone"));
    $("modeNoEntryBtn").addEventListener("click", () => setDrawMode("no_entry_zone"));
    $("modeLineBtn").addEventListener("click", () => setDrawMode("count_line"));
    $("finishDrawBtn").addEventListener("click", finishDraftZone);
    $("cancelDrawBtn").addEventListener("click", () => setDrawMode("view"));

    $("resetZonesBtn").addEventListener("click", async () => {
      if (state.currentScenario) {
        state.zones = JSON.parse(JSON.stringify(state.currentScenario.default_zones || []));
        state.countLines = JSON.parse(JSON.stringify(state.currentScenario.default_count_lines || []));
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

    ["cfgConfMotor", "cfgConfNonMotor", "cfgConfPed", "cfgSpeedTh", "cfgWeavePed", "cfgMargin"].forEach((id) => {
      $(id).addEventListener("input", onSettingsInput);
    });
    $("resetCfgBtn").addEventListener("click", async () => {
      state.settings = { ...state.defaultSettings };
      syncSettingsInputs();
      await triggerRecalculate();
    });

    canvas.addEventListener("click", onCanvasClick);
    canvas.addEventListener("dblclick", () => {
      if (state.drawMode === "pedestrian_zone" || state.drawMode === "no_entry_zone") finishDraftZone();
    });

    document.querySelectorAll(".review-btns button").forEach((btn) => {
      btn.addEventListener("click", () => submitReview(btn.dataset.decision));
    });
  }

  // --- Scenarios ---
  function renderScenarioTabs() {
    const wrap = $("scenarioTabs");
    wrap.innerHTML = "";
    state.scenarios.forEach((sc) => {
      const btn = document.createElement("button");
      btn.className = "btn sm" + (state.currentScenario && state.currentScenario.id === sc.id ? " active" : "");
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
    $("sourceLicenseLabel").textContent = sc.source_license ? `· 素材来源：${sc.source_license}` : "";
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
      el.className = "frame-chip" + (idx === state.currentFrameIdx ? " active" : "");
      el.innerHTML = `${fr.title}<small>${fr.source || ""}</small>`;
      el.addEventListener("click", () => loadScenarioFrame(idx));
      strip.appendChild(el);
    });
  }

  async function loadScenarioFrame(idx) {
    const sc = state.currentScenario;
    if (!sc || !sc.frames[idx]) return;
    resetSpeed(); state.currentFrameIdx = idx;
    const fr = sc.frames[idx];
    state.currentSampleFile = fr.file;
    state.currentUploadedFile = null;
    state.currentSourceName = fr.title;
    state.prevDetections = null;
    renderFrameStrip();
    await loadImageToCanvas(`/samples/${fr.file}`);
    await runAnalyze({ sampleFile: fr.file });
  }

  // --- Local Upload (Single Image, Multi-Frame Sequence, or Local Video Frame-Extraction) ---
  let rows = [];
  async function extractFramesFromVideo(file) {
    const video = document.createElement("video");
    const url = URL.createObjectURL(file);
    video.muted = true;
    video.playsInline = true;
    function waitFor(event, start) {
      return new Promise((resolve, reject) => {
        const fail = () => { clearTimeout(timer); reject(new Error("视频解码失败，请尝试 H.264 MP4")); };
        const timer = setTimeout(fail, 15000);
        video.onerror = fail;
        video[event] = () => { clearTimeout(timer); resolve(); };
        start();
      });
    }
    try {
      await waitFor("onloadedmetadata", () => { video.src = url; });
      if (!Number.isFinite(video.duration) || !video.videoWidth) throw new Error("无法读取视频时长或尺寸");
      const canvas = document.createElement("canvas");
      const scale = Math.min(1, 1920 / Math.max(video.videoWidth, video.videoHeight));
      canvas.width = Math.round(video.videoWidth * scale);
      canvas.height = Math.round(video.videoHeight * scale);
      const frames = [];
      for (let t = 0; t < Math.min(30, video.duration); t += 0.5) {
        await waitFor("onseeked", () => { video.currentTime = t; });
        canvas.getContext("2d").drawImage(video, 0, 0, canvas.width, canvas.height);
        const blob = await new Promise(resolve => canvas.toBlob(resolve, "image/jpeg", 0.92));
        if (!blob) throw new Error("无法生成视频帧");
        const frame = new File([blob], file.name + "_" + t.toFixed(1) + "s.jpg", {type:"image/jpeg"});
        frame.videoTime = t;
        frames.push(frame);
      }
      if (!frames.length) throw new Error("视频为空");
      return frames;
    } finally { URL.revokeObjectURL(url); }
  }

  async function handleUploadedFiles(files) {
    if(!files.length||running)return;
    if(files.length>100)return alert("每组最多 100 张");
    resetSpeed();running=true;
    const ticket=generation;
    try {
    rows = [];
    $("saveFrames").hidden = true;
    if(files[0].videoTime!=null){$("deltaT").disabled=true;$("deltaT").value=.5}
    const videoFile = files.find((f) => f.type.startsWith("video/"));
    if (videoFile) {
      $("comparison").textContent = "正在读取本地视频…";
      $("loadingOverlay").textContent = "🎞️ 正在本地离线抽帧为图片序列...";
      $("loadingOverlay").classList.add("visible");
      try {
        files = await extractFramesFromVideo(videoFile);
      } catch (err) {
        alert(err.message);
        $("loadingOverlay").classList.remove("visible");
        $("loadingOverlay").textContent = "⚡ 本地模型离线识别中...";
        return;
      }
      $("loadingOverlay").textContent = "⚡ 本地模型离线识别中...";
    }
    if(videoFile){$("deltaT").disabled=true;$("deltaT").value=.5}
    if (!videoFile) files.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
    state.prevDetections = null;
    state.cumulativeFlow = { motor: 0, non_motor: 0, frames: 0 };

    for (let i = 0; i < files.length; i++) {
      if(ticket!==generation)return;
      const f = files[i];
      state.currentUploadedFile = f;
      state.currentSampleFile = null;
      state.currentSourceName = files.length > 1 ? `${f.name} (${i + 1}/${files.length})` : f.name;
      const url = URL.createObjectURL(f);
      await loadImageToCanvas(url);
      URL.revokeObjectURL(url);
      if(ticket!==generation)return;
      if(!await runAnalyze({ file: f, isSequence: files.length > 1 }))break;
      if(ticket!==generation)return;
      sequence.push({file:f,data:state.analysis});position=sequence.length-1;
      if (i < files.length - 1) await new Promise((r) => setTimeout(r, videoFile ? 0 : 350));
    }
    }finally{
      if(ticket===generation){
        running=false;
        if(sequence.length>1)await estimateAll();
        else if(state.analysis)updateUI();
      }
    }
  }

  async function rerunCurrent() {
    if(sequence.length>1){const batch=sequence.map(f=>f.file);await handleUploadedFiles(batch);return}
    if (state.currentUploadedFile) await runAnalyze({ file: state.currentUploadedFile });
    else if (state.currentSampleFile) await runAnalyze({ sampleFile: state.currentSampleFile });
  }

  // --- API Calls ---
  async function runAnalyze({ file = null, sampleFile = null, isSequence = false }) {
    $("loadingOverlay").classList.add("visible");
    try {
      readSpeed();const original=generation;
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
      if(original!==generation)return false;
      const compare = $("weather").checked;
      const counts = c => [c.motor_vehicle, c.non_motor_vehicle, c.pedestrian];
      const before = counts(data.baseline || data.counts), after = counts(data.counts);
      const result = compare ? `机动车 / 两轮车 / 行人　原图 ${before.join("/")} → 增强 ${after.join("/")}` : "清晰图建议关闭增强";
      $("comparison").textContent = result + " · " + data.timing.total_ms + " ms";
      if (file && file.videoTime != null && rows.length === file.videoTime * 2) {
        rows.push([file.videoTime, ...before, ...after, data.timing.total_ms].join(","));
        $("saveFrames").hidden = false;
        $("comparison").textContent += " · " + file.videoTime + " 秒";
      }

      state.analysis = data;
      state.prevDetections = isSequence ? data.detections : null;
      state.cumulativeFlow.frames += 1;
      if (isSequence && data.count_lines && data.count_lines.length > 0 && state.cumulativeFlow.frames > 1) {
        state.cumulativeFlow.motor += data.count_lines.reduce((s, l) => s + l.motor_crossed, 0);
        state.cumulativeFlow.non_motor += data.count_lines.reduce((s, l) => s + l.non_motor_crossed, 0);
      } else {
        state.cumulativeFlow.motor += data.counts.motor_vehicle;
        state.cumulativeFlow.non_motor += data.counts.non_motor_vehicle;
      }
      updateUI();return true;
    } catch (err) {
      alert("离线检测出错：" + err.message);
    } finally {
      $("loadingOverlay").classList.remove("visible");
    }
  }

  let recalcTimer = null;
  function onSettingsInput() {
    state.settings.conf_motor = parseFloat($("cfgConfMotor").value) || 0.45;
    state.settings.conf_non_motor = parseFloat($("cfgConfNonMotor").value) || 0.40;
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
    $("groundW").value=state.settings.ground_width||"";$("groundH").value=state.settings.ground_depth||"";
    $("cfgSpeedTh").value = state.settings.speed_threshold_kmh;
    $("cfgWeavePed").value = state.settings.weaving_ped_min;
    $("cfgMargin").value = state.settings.inward_margin;
  }

  async function triggerRecalculate() {
    if (!state.analysis || !state.analysis.analysis_id) return;
    if(sequence.length>1)return estimateAll();
    readSpeed();const ticket=++revision;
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
    if(ticket!==revision)return;
    updated.timing = { ...state.analysis.timing, recalc_ms: updated.timing.recalc_ms };
    state.analysis = updated;
    updateUI();
  }

  // --- Savable Zone Presets ---
  async function saveCurrentPreset() {
    const name = ($("presetNameInput").value || "").trim() || `${state.currentScenario ? state.currentScenario.name.slice(0, 12) : "自定义"}_方案`;
    const res = await fetch("/api/zones/presets", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name,
        zones: state.zones,
        count_lines: state.countLines,
        settings: state.settings,
      }),
    });
    if (!res.ok) {
      alert("保存区域方案失败");
      return;
    }
    const data = await res.json();
    state.presets = data.presets || [];
    $("presetNameInput").value = "";
    renderPresets();
  }

  function renderPresets() {
    const box = $("presetStrip");
    box.innerHTML = "";
    if (!state.presets.length) {
      box.innerHTML = `<span class="muted" style="font-size:11px;">尚未保存自定义区域方案，输入名称后点击“保存方案”即可本地持久化。</span>`;
      return;
    }
    state.presets.forEach((p) => {
      const chip = document.createElement("span");
      chip.className = "preset-chip";
      chip.innerHTML = `<button class="load-p" title="保存于 ${p.saved_at}">📂 ${p.name} (${p.zones.length}区)</button><button class="del-x" title="删除方案">✕</button>`;
      chip.querySelector(".load-p").addEventListener("click", async () => {
        state.zones = JSON.parse(JSON.stringify(p.zones || []));
        state.countLines = JSON.parse(JSON.stringify(p.count_lines || []));
        if (p.settings) {
          state.settings = { ...state.settings, ...p.settings };
          syncSettingsInputs();
        }
        await triggerRecalculate();
      });
      chip.querySelector(".del-x").addEventListener("click", async () => {
        const r = await fetch(`/api/zones/presets/${p.id}`, { method: "DELETE" });
        if (r.ok) {
          state.presets = (await r.json()).presets || [];
          renderPresets();
        }
      });
      box.appendChild(chip);
    });
  }

  function exportZonesJson() {
    const blob = new Blob(
      [JSON.stringify({ zones: state.zones, count_lines: state.countLines, settings: state.settings }, null, 2)],
      { type: "application/json" }
    );
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = "pedestrian_zones_config.json";
    a.click();
    URL.revokeObjectURL(a.href);
  }

  // --- Canvas Drawing & Rendering ---
  function loadImageToCanvas(src) {
    return new Promise((resolve) => {
      const img = new Image();
      img.onload = () => {
        state.baseImage = img;
        const maxW = 960;
        const scale = Math.min(1, maxW / img.naturalWidth);
        canvas.width = Math.round(img.naturalWidth * scale);
        canvas.height = Math.round(img.naturalHeight * scale);
        renderCanvas();
        resolve();
      };
      img.src = src;
    });
  }

  function setDrawMode(mode) {
    state.drawMode = mode;
    state.draftPoints = [];
    $("modeViewBtn").classList.toggle("active", mode === "view");
    $("modePedZoneBtn").classList.toggle("active", mode === "pedestrian_zone");
    $("modeNoEntryBtn").classList.toggle("active", mode === "no_entry_zone");
    $("modeLineBtn").classList.toggle("active", mode === "count_line");

    const tip = $("drawTip");
    if(mode==="ground"){
      tip.classList.add("visible");$("drawTipText").textContent="沿地面矩形依次点 左上 → 右上 → 右下 → 左下，前两点为宽边";$("finishDrawBtn").style.display="none";
    }else if (mode === "pedestrian_zone" || mode === "no_entry_zone") {
      tip.classList.add("visible");
      $("drawTipText").textContent = mode === "pedestrian_zone"
        ? "在画面点击至少 3 个顶点划定【步行区】，双击或点击“完成闭合”生效"
        : "在画面点击至少 3 个顶点划定【禁行区】，双击或点击“完成闭合”生效";
      $("finishDrawBtn").style.display = "inline-flex";
    } else if (mode === "count_line") {
      tip.classList.add("visible");
      $("drawTipText").textContent = "点击 2 个端点划定【车流统计断面线】";
      $("finishDrawBtn").style.display = "none";
    } else {
      tip.classList.remove("visible");
    }
    renderCanvas();
  }

  async function onCanvasClick(e) {
    if (state.drawMode === "view") return;
    const rect = canvas.getBoundingClientRect();
    const nx = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    const ny = Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height));
    state.draftPoints.push([Number(nx.toFixed(4)), Number(ny.toFixed(4))]);

    if(state.drawMode==="ground"&&state.draftPoints.length===4){
      state.settings.ground_points=state.draftPoints.slice();setDrawMode("view");await triggerRecalculate();return;
    }
    if (state.drawMode === "count_line" && state.draftPoints.length === 2) {
      state.countLines.push({
        id: `c_${Date.now()}`,
        name: `车流断面 ${state.countLines.length + 1}`,
        p1: state.draftPoints[0],
        p2: state.draftPoints[1],
      });
      setDrawMode("view");
      await triggerRecalculate();
      return;
    }
    renderCanvas();
  }

  async function finishDraftZone() {
    if (state.draftPoints.length < 3) {
      alert("请至少点击 3 个顶点以闭合区域");
      return;
    }
    const isPed = state.drawMode === "pedestrian_zone";
    state.zones.push({
      id: `z_${Date.now()}`,
      name: isPed ? `自定义步行区 ${state.zones.length + 1}` : `自定义禁行区 ${state.zones.length + 1}`,
      zone_type: state.drawMode,
      forbidden_classes: ["motor_vehicle", "non_motor_vehicle"],
      points: [...state.draftPoints],
    });
    setDrawMode("view");
    await triggerRecalculate();
  }

  function renderCanvas() {
    const W = canvas.width, H = canvas.height;
    ctx.clearRect(0, 0, W, H);
    if (state.baseImage) ctx.drawImage(state.baseImage, 0, 0, W, H);
    else { ctx.fillStyle = "#08101d"; ctx.fillRect(0, 0, W, H); }

    const d = state.analysis;

    // 1. Zones (步行区 / 禁行区)
    if ($("toggleZones").checked) {
      const zList = (d && d.zones) ? d.zones : state.zones;
      zList.forEach((z) => {
        if (!z.points || z.points.length < 3) return;
        const isNoEntry = z.zone_type === "no_entry_zone";
        const color = z.triggered ? "#ef4444" : (isNoEntry ? "#f97316" : "#10b981");
        ctx.save();
        ctx.beginPath();
        z.points.forEach(([nx, ny], i) => {
          if (i === 0) ctx.moveTo(nx * W, ny * H);
          else ctx.lineTo(nx * W, ny * H);
        });
        ctx.closePath();
        ctx.fillStyle = hexToRgba(color, z.triggered ? 0.19 : 0.12);
        ctx.fill();
        ctx.lineWidth = z.triggered ? 3.2 : 2.2;
        ctx.setLineDash(isNoEntry ? [10, 5] : []);
        ctx.strokeStyle = color;
        ctx.stroke();
        ctx.setLineDash([]);

        const cx = (z.points.reduce((s, p) => s + p[0], 0) / z.points.length) * W;
        const minY = Math.min(...z.points.map((p) => p[1])) * H;
        const prefix = isNoEntry ? "禁行区" : "步行区";
        const tagText = z.triggered
          ? `⚠️ ${z.name}（${prefix}）· 闯入 ${z.intrusion_count} 辆`
          : `${z.name}（${prefix}）· 正常`;
        drawTag(ctx, tagText, cx, Math.max(20, minY + 18), color);
        ctx.restore();
      });

      // Count lines
      const lList = (d && d.count_lines) ? d.count_lines : state.countLines;
      lList.forEach((cl) => {
        const x1 = cl.p1[0] * W, y1 = cl.p1[1] * H, x2 = cl.p2[0] * W, y2 = cl.p2[1] * H;
        ctx.save();
        ctx.strokeStyle = "#38bdf8"; ctx.lineWidth = 2.5; ctx.setLineDash([7, 5]);
        ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke();
        ctx.setLineDash([]);
        drawTag(ctx, `📏 ${cl.name}`, (x1 + x2) / 2, (y1 + y2) / 2 - 12, "#0ea5e9");
        ctx.restore();
      });
    }

    const corners=state.settings.ground_points;
    if(corners?.length===4&&state.drawMode!=="ground"){
      ctx.save();ctx.strokeStyle="#4be1ff";ctx.lineWidth=3;ctx.beginPath();
      corners.forEach(([x,y],i)=>{ctx.lineTo(x*W,y*H);ctx.fillStyle="#4be1ff";ctx.font="bold 17px sans-serif";ctx.fillText(String(i+1),x*W,y*H)});
      ctx.closePath();ctx.stroke();ctx.restore()
    }
    // 2. Trajectories (speed vectors)
    if ($("toggleTraj").checked && d && d.trajectories) {
      d.trajectories.forEach((tr) => {
        ctx.save();
        ctx.strokeStyle = "#facc15"; ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.moveTo(tr.p1[0] * W, tr.p1[1] * H);
        ctx.lineTo(tr.p2[0] * W, tr.p2[1] * H);
        ctx.stroke();
        ctx.restore();
      });
    }

    // 3. 3-Class Detections + Risk Highlights + Ground Anchors
    if ($("toggleBoxes").checked && d && d.detections) {
      const catColor = { motor_vehicle: "#38bdf8", non_motor_vehicle: "#f59e0b", pedestrian: "#34d399" };
      d.detections.forEach((det) => {
        const [x1, y1, x2, y2] = det.bbox;
        const bx = x1 * W, by = y1 * H, bw = (x2 - x1) * W, bh = (y2 - y1) * H;
        const alerts = det.alerts || [];
        const hasAlert = alerts.length > 0;
        const color = hasAlert ? "#ef4444" : (catColor[det.category] || "#38bdf8");

        ctx.save();
        ctx.lineWidth = hasAlert ? 3.2 : (det.category === "pedestrian" ? 1.5 : 2.3);
        ctx.strokeStyle = color;
        ctx.strokeRect(bx, by, bw, bh);
        if (hasAlert) {
          ctx.fillStyle = "rgba(239, 68, 68, 0.14)";
          ctx.fillRect(bx, by, bw, bh);
        }

        // Ground contact anchor point
        if ($("toggleAnchors").checked && det.category !== "pedestrian") {
          const ax = det.anchor[0] * W, ay = det.anchor[1] * H;
          ctx.fillStyle = color;
          ctx.beginPath(); ctx.arc(ax, ay, hasAlert ? 5.5 : 4, 0, Math.PI * 2); ctx.fill();
          ctx.strokeStyle = "#fff"; ctx.lineWidth = 1.5; ctx.stroke();
        }

        // Label (avoid cluttering every tiny pedestrian unless alerted or clear)
        if (det.category !== "pedestrian" || hasAlert) {
          let lbl = `${det.sublabel_zh} ${Math.round(det.conf * 100)}%`;
          if (det.category === "non_motor_vehicle" && !det.has_rider) {
            lbl = `${det.sublabel_zh}·空车停放`;
          }
          if (alerts.includes("crowd_proximity")) {
            lbl = `⚡疑似穿行人群(${det.nearby_pedestrians}人)`;
          } else if (alerts.includes("zone_intrusion")) {
            lbl = `⚠️闯入:${det.sublabel_zh}`;
          }
          if(det.category==="non_motor_vehicle"&&det.speed_kmh!=null)lbl=(alerts.includes("fast_weaving")?"疑似高速穿行 ":"估速 ")+det.speed_kmh+" km/h";
          drawMiniLabel(ctx, lbl, bx, Math.max(16, by - 4), color);
        }
        ctx.restore();
      });
    }

    // 4. Active Drawing Draft
    if (state.draftPoints.length > 0) {
      ctx.save();
      ctx.strokeStyle = "#facc15"; ctx.lineWidth = 2.5; ctx.setLineDash([5, 4]);
      ctx.beginPath();
      state.draftPoints.forEach(([nx, ny], i) => {
        if (i === 0) ctx.moveTo(nx * W, ny * H);
        else ctx.lineTo(nx * W, ny * H);
      });
      ctx.stroke();
      ctx.setLineDash([]);
      state.draftPoints.forEach(([nx, ny]) => {
        ctx.fillStyle = "#facc15";
        ctx.beginPath(); ctx.arc(nx * W, ny * H, 4.5, 0, Math.PI * 2); ctx.fill();
      });
      ctx.restore();
    }
  }

  function drawTag(ctx, text, cx, cy, accentColor) {
    ctx.font = "700 12px -apple-system, BlinkMacSystemFont, 'PingFang SC', sans-serif";
    const padX = 8;
    const tw = ctx.measureText(text).width + padX * 2;
    const th = 22;
    const rx = Math.max(6, Math.min(canvas.width - tw - 6, cx - tw / 2));
    const ry = Math.max(6, Math.min(canvas.height - th - 6, cy - th / 2));
    ctx.fillStyle = "rgba(8, 16, 29, 0.88)";
    ctx.beginPath(); ctx.roundRect(rx, ry, tw, th, 5); ctx.fill();
    ctx.strokeStyle = accentColor; ctx.lineWidth = 1.5; ctx.stroke();
    ctx.fillStyle = "#f8fafc"; ctx.textBaseline = "middle";
    ctx.fillText(text, rx + padX, ry + th / 2);
  }

  function drawMiniLabel(ctx, text, x, y, bgColor) {
    ctx.font = "700 11px -apple-system, BlinkMacSystemFont, 'PingFang SC', sans-serif";
    const tw = ctx.measureText(text).width + 10;
    const th = 18;
    const rx = Math.max(2, Math.min(canvas.width - tw - 2, x));
    const ry = Math.max(2, y - th);
    ctx.fillStyle = bgColor;
    ctx.beginPath(); ctx.roundRect(rx, ry, tw, th, 4); ctx.fill();
    ctx.fillStyle = "#06101f";
    ctx.textBaseline = "middle";
    ctx.fillText(text, rx + 5, ry + th / 2);
  }

  function hexToRgba(hex, alpha) {
    const m = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(hex);
    if (!m) return `rgba(56,189,248,${alpha})`;
    return `rgba(${parseInt(m[1], 16)},${parseInt(m[2], 16)},${parseInt(m[3], 16)},${alpha})`;
  }

  // --- UI Sync ---
  function updateUI() {
    const d = state.analysis;
    if (!d) return;

    // Banner
    const al = d.alert_level;
    $("alertBanner").className = `alert-banner level-${al.code}`;
    $("alertDot").style.background = al.color;
    $("alertDot").style.color = al.color;
    const evN = d.events.length;
    $("alertTitle").textContent = evN > 0
      ? `${al.label}  ·  检出 ${evN} 项待复核事件（闯入 ${d.intrusion_events.length} / 穿行 ${d.weaving_events.length}）`
      : `通行态势正常 · 机动车 ${d.counts.motor_vehicle} 辆 / 非机动车 ${d.counts.non_motor_vehicle} 辆 / 行人 ${d.counts.pedestrian} 人`;
    $("alertHint").textContent = evN > 0 ? d.events[0].hint : "划定步行区/禁行区内无异常车辆驶入，维持常态监测（人工复核制）";

    $("canvasMeta").textContent = `${state.currentSourceName || d.source_name} · ${d.image_size.width}×${d.image_size.height} · ${d.model_name}`;

    speedUI(d);
    // KPIs
    $("kpiMotor").textContent = `${d.counts.motor_vehicle} 辆`;
    $("kpiMotorSub").textContent = `累计统计 ${state.cumulativeFlow.motor} 辆（共 ${state.cumulativeFlow.frames} 张）`;
    $("kpiNonMotor").textContent = `${d.counts.non_motor_vehicle} 辆`;
    $("kpiNonMotorSub").textContent = `骑行中 ${d.counts.non_motor_vehicle - d.counts.parked_non_motor} 辆 · 空车停放 ${d.counts.parked_non_motor} 辆（不误报）`;
    $("kpiPed").textContent = `${d.counts.pedestrian} 人`;
    $("kpiPedSub").textContent = `步行行人 ${d.counts.walking_pedestrian} 人 · 骑乘人员 ${d.counts.rider_count} 人`;

    const t = d.timing || {};
    $("kpiLatency").textContent = `${t.total_ms ?? t.inference_ms ?? "--"} ms`;
    $("kpiLatencySub").textContent = `本帧总车流 ${d.counts.total_vehicles} 辆 · 推理 ${t.inference_ms ?? "--"} ms`;
    $("kpiSpeedBadge").className = `tag-badge ${t.under_1s !== false ? "pass" : "red"}`;
    $("kpiSpeedBadge").textContent = t.under_1s !== false ? "≤1s 达标" : "超时";

    // Events List
    const evBox = $("eventList");
    evBox.innerHTML = "";
    $("eventCountBadge").textContent = `${evN} 条提示`;
    $("eventCountBadge").className = `tag-badge tabular ${evN > 0 ? (al.code === "high" ? "red" : "orange") : "pass"}`;
    if (!evN) {
      evBox.innerHTML = `<div class="event-row safe"><div class="event-head">✅ 当前画面无禁行区闯入或非机动车穿行风险</div><div class="event-sub">停放空车与区外正常车辆已自动过滤</div></div>`;
    } else {
      d.events.forEach((ev) => {
        const row = document.createElement("div");
        row.className = `event-row ${ev.severity}`;
        const badge = ev.event_type === "fast_weaving" ? "疑似高速穿行" : ev.event_type === "crowd_proximity" ? "接近人群 · 未测速" : "车辆驶入禁行区";
        row.innerHTML = `
          <div class="event-head">
            <span>${ev.title}</span>
            <span class="tag-badge ${ev.severity === "high" ? "red" : "orange"}">${badge}</span>
          </div>
          <div class="event-sub">${ev.hint}（待人工复核）</div>
        `;
        evBox.appendChild(row);
      });
    }

    // Zones List
    renderZoneList(d.zones || []);
    renderCanvas();
  }

  function renderZoneList(zones) {
    const box = $("zoneList");
    box.innerHTML = "";
    if (!zones.length) {
      box.innerHTML = `<div class="muted" style="font-size:11.5px;">暂无划定区域，点击画布上方“划定步行区”或“划定禁行区”开始绘制。</div>`;
      return;
    }
    zones.forEach((z, idx) => {
      const isNoEntry = z.zone_type === "no_entry_zone";
      const forb = z.forbidden_classes || [];
      const row = document.createElement("div");
      row.className = `zone-row ${isNoEntry ? "no-entry" : ""}`;
      row.innerHTML = `
        <div style="min-width:0;flex:1;">
          <div style="font-weight:700;font-size:12px;">
            ${isNoEntry ? "🔴" : "🟢"} ${z.name}
            <span class="tag-badge ${z.triggered ? "red" : "pass"}" style="margin-left:5px;">
              ${z.triggered ? `闯入 ${z.intrusion_count} 辆` : "正常"}
            </span>
          </div>
          <div class="muted tabular" style="font-size:11px;margin-top:2px;">
            区内：机动车 ${z.motor_count} · 非机动车 ${z.non_motor_count} · 行人 ${z.pedestrian_count}
          </div>
        </div>
        <div style="display:flex;align-items:center;gap:4px;">
          <button class="btn sm rule-btn" title="切换禁行车型">${forb.includes("non_motor_vehicle") ? "禁机+非" : "仅禁机动"}</button>
          <button class="btn sm danger del-btn" title="删除区域">✕</button>
        </div>
      `;
      row.querySelector(".rule-btn").addEventListener("click", async () => {
        if (state.zones[idx]) {
          const cur = state.zones[idx].forbidden_classes || ["motor_vehicle", "non_motor_vehicle"];
          state.zones[idx].forbidden_classes = cur.includes("non_motor_vehicle")
            ? ["motor_vehicle"]
            : ["motor_vehicle", "non_motor_vehicle"];
          await triggerRecalculate();
        }
      });
      row.querySelector(".del-btn").addEventListener("click", async () => {
        state.zones.splice(idx, 1);
        await triggerRecalculate();
      });
      box.appendChild(row);
    });
  }

  // --- Human-in-the-Loop Review ---
  async function submitReview(decision) {
    if (!state.analysis) return;
    const d = state.analysis;
    const summary = d.events.length > 0
      ? d.events.map((e) => e.title).slice(0, 2).join("；")
      : `常态通行（机${d.counts.motor_vehicle}/非${d.counts.non_motor_vehicle}/人${d.counts.pedestrian}）`;
    const res = await fetch("/api/reviews", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        analysis_id: d.analysis_id,
        source_name: state.currentSourceName || d.source_name || "当前画面",
        event_summary: summary,
        decision,
        reviewer: $("reviewerInput").value || "值守民警01",
        note: $("reviewNoteInput").value || "",
      }),
    });
    if (res.ok) {
      $("reviewNoteInput").value = "";
      await loadReviews();
    }
  }

  function renderReviews(items) {
    $("reviewCountLabel").textContent = `${items.length} 条记录`;
    const box = $("reviewLog");
    if (!items.length) {
      box.innerHTML = `<div class="review-item muted">暂无人工复核记录。点击上方按钮提交复核结论（系统不做自动处置）。</div>`;
      return;
    }
    box.innerHTML = items.slice(0, 12).map((it) => `
      <div class="review-item">
        <div><strong>${it.decision_label}</strong> · ${it.event_summary}</div>
        <div class="muted">${it.time} · 复核人：${it.reviewer} · ${it.source_name}${it.note ? " · 备注：" + it.note : ""}</div>
      </div>
    `).join("");
  }

  let sequence=[], position=0, generation=0, revision=0, running=false;
  function resetSpeed(){
    generation++; revision++;sequence=[];position=0;running=false;
    state.settings.ground_points=[];state.settings.scene_width_m=0;
    $("deltaT").disabled=false;$("deltaT").value="";$("speedCSV").disabled=true;$("speedFrames").replaceChildren();
    $("groundW").value=$("groundH").value="";
    setDrawMode("view");
  }
  function readSpeed(){
    const s=state.settings;
    s.ground_width=Number($("groundW").value);
    s.ground_depth=Number($("groundH").value);
    s.scene_width_m=0;
    s.frame_dt_s=$("deltaT").disabled ? .5 : Number($("deltaT").value);
    if(!Array.isArray(s.ground_points))s.ground_points=[];
    if(!$("deltaT").validity.valid||!$("cfgSpeedTh").value||!$("cfgSpeedTh").validity.valid)s.frame_dt_s=0;
  }
  const bikes=d=>d.detections.filter(v=>v.category==="non_motor_vehicle"&&v.speed_kmh!=null).sort((a,b)=>b.speed_kmh-a.speed_kmh);
  const fast=d=>d.weaving_events.find(e=>e.mode==="sequential_speed");
  async function showFrame(i){
    if(!sequence[i]||running)return;
    const entry=sequence[i],url=URL.createObjectURL(entry.file);
    try{await loadImageToCanvas(url)}finally{URL.revokeObjectURL(url)}
    position=i;state.currentUploadedFile=entry.file;
    state.currentSourceName=entry.file.name+' · 第 '+(i+1)+' 帧';
    state.analysis=entry.data;updateUI();
  }
  async function estimateAll(){
    if(running)return;
    const request=++revision;
    readSpeed();
    $("speedCSV").disabled=true;
    try{
      const res=await fetch('/api/speed-sequence',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({ids:sequence.map(f=>f.data.analysis_id),settings:state.settings,zones:state.zones,count_lines:state.countLines})});
      const data=await res.json();
      if(request!==revision)return;
      if(!res.ok)throw Error(data.detail);
      sequence.forEach((f,i)=>{f.data={...data[i],timing:f.data.timing}});
      state.analysis=sequence[position].data;
      updateUI();
    }catch(e){$("velocity").textContent="—";$("speedText").textContent=e.message;$("speedBadge").textContent="测速不可用";$("speedFrames").replaceChildren()}
  }
  function speedUI(d){
    const vehicles=bikes(d),evt=fast(d);
    const best=vehicles.find(v=>v.id===evt?.det_id)||vehicles[0];
    $("velocity").textContent=best?best.speed_kmh.toFixed(2):"—";
    $("velocity").style.color=evt?"#ff856b":"#61d5ff";
    $("speedBadge").textContent=evt?"疑似高速穿行":best?"两帧平均估速":running?"正在读取序列":sequence.length<2?"需要连续帧":!d.ground_valid?"未标定":"暂无有效速度";
    $("speedBadge").className="tag-badge "+(evt?"red":best?"pass":"amber");
    if(sequence.length>1&&$("speedCalibBox"))$("speedCalibBox").open=true;
    $("speedText").textContent=best?vehicles.map(v=>v.id+" · "+v.distance_m+" m ÷ "+v.interval_s+" s × 3.6 = "+v.speed_kmh+" km/h · 周围 "+v.nearby_pedestrians+" 人"+(!v.has_rider?" · 未检出骑手":"")).join(" ｜ "):
      sequence.length<2?"当前为单张照片（无法测速）。点右上角「▶ 一键测速演练」可看演示，或上传连续照片/短视频。":!d.ground_valid?"填写真实尺寸并点「点图四点标定」框出地面，即可自动算车速。":!d.settings.frame_dt_s?"请检查拍摄间隔和超速阈值。":position===0?"第 1 张作位置起点，请点击后面的帧查看速度。":"请检查车辆接地点是否在标定框内，匹配不确定时不估速。";
    $("speedGuide").textContent=sequence.length>1?"固定机位 · 按文件名排序或视频每 0.5 秒抽帧。需达到速度阈值、有骑手且附近至少 "+d.settings.weaving_ped_min+" 名行人。仅供复核。":"先导入同一机位的连续照片或短视频，再标定。可点击测速演练查看计算过程。";
    const strip=$("speedFrames");strip.replaceChildren();
    if(sequence.length>1&&!running){
      sequence.forEach((f,i)=>{
        let b=document.createElement("button"),v=bikes(f.data)[0],alert=fast(f.data);
        b.className="btn sm"+(position===i?" active":"");
        b.textContent=(i+1)+" 帧 · "+(v?(alert?"⚠ ":"")+ (alert?.speed_kmh??v.speed_kmh)+" km/h":"—");
        if(alert)b.style.color="#ff9668";
        b.onclick=()=>showFrame(i);strip.append(b)
      });
      strip.scrollLeft=strip.children[position].offsetLeft-strip.firstChild.offsetLeft-strip.clientWidth/2;
      $("speedCSV").disabled=!sequence.some(f=>bikes(f.data).length);
    }
    if(evt){$("alertTitle").textContent=evt.title;$("alertHint").textContent="地面标定估速 · 车速阈值 "+d.settings.speed_threshold_kmh+" km/h · 仅作人工复核提示"}
  }
  function bindSpeed(){
    $("markGround").onclick=()=>{if(!running)setDrawMode("ground")};
    $("clearGround").onclick=()=>{state.settings.ground_points=[];setDrawMode("view");triggerRecalculate()};
    for(const id of ["groundW","groundH","deltaT"])$(id).oninput=onSettingsInput;
    $("speedCSV").onclick=()=>{
      const lines=["帧序,序列秒,帧内车号,位移米,间隔秒,估速km/h,附近行人,高速穿行提示,阈值km/h"];
      sequence.forEach((f,i)=>bikes(f.data).forEach(v=>lines.push([i+1,(i*v.interval_s).toFixed(3),v.id,v.distance_m,v.interval_s,v.speed_kmh,v.nearby_pedestrians,v.alerts?.includes("fast_weaving")?"是":"否",f.data.settings.speed_threshold_kmh].join(","))));
      const url=URL.createObjectURL(new Blob(["\ufeff"+lines.join("\n")],{type:"text/csv"}));
      const a=document.createElement("a");a.href=url;a.download="非机动车估速.csv";a.click();setTimeout(()=>URL.revokeObjectURL(url),1500)
    };
    async function demo(dt){
      $("demoResult").textContent="演练中…";
      try{
        const r=await fetch("/api/speed-demo?dt="+dt+"&threshold="+Number($("cfgSpeedTh").value)+"&minimum="+Number($("cfgWeavePed").value));
        if(!r.ok)throw Error("请检查阈值和本地服务");
        const data=await r.json();
        $("demoResult").textContent="3 m ÷ "+dt+" s × 3.6 = "+data.vehicle.speed_kmh+" km/h　"+(data.events.length?"触发高速穿行提示":"未达到组合提示条件")+"（阈值 "+$("cfgSpeedTh").value+" km/h）";
      }catch(e){$("demoResult").textContent=e.message}
    }
    $("demoSpeed").onclick=()=>{$("speedDialog").showModal();demo(.5)};
    $("fastDemo").onclick=()=>demo(.5);$("slowDemo").onclick=()=>demo(1.5);
  }

  bindSpeed();
  init();
})();
