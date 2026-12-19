import { state, $, canvas, ctx } from "../core/context.js";
import { triggerRecalculate } from "../api/analysis.js";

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
  if (mode === "ground") {
    tip.classList.add("visible");
    $("drawTipText").textContent =
      "沿地面矩形依次点 左上 → 右上 → 右下 → 左下，前两点为宽边";
    $("finishDrawBtn").style.display = "none";
  } else if (mode === "pedestrian_zone" || mode === "no_entry_zone") {
    tip.classList.add("visible");
    $("drawTipText").textContent =
      mode === "pedestrian_zone"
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

  if (state.drawMode === "ground" && state.draftPoints.length === 4) {
    state.settings.ground_points = state.draftPoints.slice();
    setDrawMode("view");
    await triggerRecalculate();
    return;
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
    name: isPed
      ? `自定义步行区 ${state.zones.length + 1}`
      : `自定义禁行区 ${state.zones.length + 1}`,
    zone_type: state.drawMode,
    forbidden_classes: ["motor_vehicle", "non_motor_vehicle"],
    points: [...state.draftPoints],
  });
  setDrawMode("view");
  await triggerRecalculate();
}

function renderCanvas() {
  const W = canvas.width,
    H = canvas.height;
  ctx.clearRect(0, 0, W, H);
  if (state.baseImage) ctx.drawImage(state.baseImage, 0, 0, W, H);
  else {
    ctx.fillStyle = "#08101d";
    ctx.fillRect(0, 0, W, H);
  }

  const d = state.analysis;

  // 1. Zones (步行区 / 禁行区)
  if ($("toggleZones").checked) {
    const zList = d && d.zones ? d.zones : state.zones;
    zList.forEach((z) => {
      if (!z.points || z.points.length < 3) return;
      const isNoEntry = z.zone_type === "no_entry_zone";
      const color = z.triggered ? "#ef4444" : isNoEntry ? "#f97316" : "#10b981";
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
    const lList = d && d.count_lines ? d.count_lines : state.countLines;
    lList.forEach((cl) => {
      const x1 = cl.p1[0] * W,
        y1 = cl.p1[1] * H,
        x2 = cl.p2[0] * W,
        y2 = cl.p2[1] * H;
      ctx.save();
      ctx.strokeStyle = "#38bdf8";
      ctx.lineWidth = 2.5;
      ctx.setLineDash([7, 5]);
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.stroke();
      ctx.setLineDash([]);
      drawTag(
        ctx,
        `📏 ${cl.name}`,
        (x1 + x2) / 2,
        (y1 + y2) / 2 - 12,
        "#0ea5e9",
      );
      ctx.restore();
    });
  }

  const corners = state.settings.ground_points;
  if (corners?.length === 4 && state.drawMode !== "ground") {
    ctx.save();
    ctx.strokeStyle = "#4be1ff";
    ctx.lineWidth = 3;
    ctx.beginPath();
    corners.forEach(([x, y], i) => {
      ctx.lineTo(x * W, y * H);
      ctx.fillStyle = "#4be1ff";
      ctx.font = "bold 17px sans-serif";
      ctx.fillText(String(i + 1), x * W, y * H);
    });
    ctx.closePath();
    ctx.stroke();
    ctx.restore();
  }
  // 2. Trajectories (speed vectors)
  if ($("toggleTraj").checked && d && d.trajectories) {
    d.trajectories.forEach((tr) => {
      ctx.save();
      ctx.strokeStyle = "#facc15";
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.moveTo(tr.p1[0] * W, tr.p1[1] * H);
      ctx.lineTo(tr.p2[0] * W, tr.p2[1] * H);
      ctx.stroke();
      ctx.restore();
    });
  }

  // 3. 3-Class Detections + Risk Highlights + Ground Anchors
  if ($("toggleBoxes").checked && d && d.detections) {
    const catColor = {
      motor_vehicle: "#38bdf8",
      non_motor_vehicle: "#f59e0b",
      pedestrian: "#34d399",
    };
    d.detections.forEach((det) => {
      const [x1, y1, x2, y2] = det.bbox;
      const bx = x1 * W,
        by = y1 * H,
        bw = (x2 - x1) * W,
        bh = (y2 - y1) * H;
      const alerts = det.alerts || [];
      const hasAlert = alerts.length > 0;
      const color = hasAlert ? "#ef4444" : catColor[det.category] || "#38bdf8";

      ctx.save();
      ctx.lineWidth = hasAlert
        ? 3.2
        : det.category === "pedestrian"
          ? 1.5
          : 2.3;
      ctx.strokeStyle = color;
      ctx.strokeRect(bx, by, bw, bh);
      if (hasAlert) {
        ctx.fillStyle = "rgba(239, 68, 68, 0.14)";
        ctx.fillRect(bx, by, bw, bh);
      }

      // Ground contact anchor point
      if ($("toggleAnchors").checked && det.category !== "pedestrian") {
        const ax = det.anchor[0] * W,
          ay = det.anchor[1] * H;
        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.arc(ax, ay, hasAlert ? 5.5 : 4, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = "#fff";
        ctx.lineWidth = 1.5;
        ctx.stroke();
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
        if (det.category === "non_motor_vehicle" && det.speed_kmh != null)
          lbl =
            (alerts.includes("fast_weaving") ? "疑似高速穿行 " : "估速 ") +
            det.speed_kmh +
            " km/h";
        drawMiniLabel(ctx, lbl, bx, Math.max(16, by - 4), color);
      }
      ctx.restore();
    });
  }

  // 4. Active Drawing Draft
  if (state.draftPoints.length > 0) {
    ctx.save();
    ctx.strokeStyle = "#facc15";
    ctx.lineWidth = 2.5;
    ctx.setLineDash([5, 4]);
    ctx.beginPath();
    state.draftPoints.forEach(([nx, ny], i) => {
      if (i === 0) ctx.moveTo(nx * W, ny * H);
      else ctx.lineTo(nx * W, ny * H);
    });
    ctx.stroke();
    ctx.setLineDash([]);
    state.draftPoints.forEach(([nx, ny]) => {
      ctx.fillStyle = "#facc15";
      ctx.beginPath();
      ctx.arc(nx * W, ny * H, 4.5, 0, Math.PI * 2);
      ctx.fill();
    });
    ctx.restore();
  }
}

function drawTag(ctx, text, cx, cy, accentColor) {
  ctx.font =
    "700 12px -apple-system, BlinkMacSystemFont, 'PingFang SC', sans-serif";
  const padX = 8;
  const tw = ctx.measureText(text).width + padX * 2;
  const th = 22;
  const rx = Math.max(6, Math.min(canvas.width - tw - 6, cx - tw / 2));
  const ry = Math.max(6, Math.min(canvas.height - th - 6, cy - th / 2));
  ctx.fillStyle = "rgba(8, 16, 29, 0.88)";
  ctx.beginPath();
  ctx.roundRect(rx, ry, tw, th, 5);
  ctx.fill();
  ctx.strokeStyle = accentColor;
  ctx.lineWidth = 1.5;
  ctx.stroke();
  ctx.fillStyle = "#f8fafc";
  ctx.textBaseline = "middle";
  ctx.fillText(text, rx + padX, ry + th / 2);
}

function drawMiniLabel(ctx, text, x, y, bgColor) {
  ctx.font =
    "700 11px -apple-system, BlinkMacSystemFont, 'PingFang SC', sans-serif";
  const tw = ctx.measureText(text).width + 10;
  const th = 18;
  const rx = Math.max(2, Math.min(canvas.width - tw - 2, x));
  const ry = Math.max(2, y - th);
  ctx.fillStyle = bgColor;
  ctx.beginPath();
  ctx.roundRect(rx, ry, tw, th, 4);
  ctx.fill();
  ctx.fillStyle = "#06101f";
  ctx.textBaseline = "middle";
  ctx.fillText(text, rx + 5, ry + th / 2);
}

function hexToRgba(hex, alpha) {
  const m = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(hex);
  if (!m) return `rgba(56,189,248,${alpha})`;
  return `rgba(${parseInt(m[1], 16)},${parseInt(m[2], 16)},${parseInt(m[3], 16)},${alpha})`;
}

export {
  loadImageToCanvas,
  setDrawMode,
  onCanvasClick,
  finishDraftZone,
  renderCanvas,
};
