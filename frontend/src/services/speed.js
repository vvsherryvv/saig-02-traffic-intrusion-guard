import { state, $ } from "../core/context.js";
import { onSettingsInput, triggerRecalculate } from "../api/analysis.js";
import { loadImageToCanvas, setDrawMode } from "../components/canvas.js";
import { updateUI } from "../views/dashboard.js";
let sequence = [],
  generation = 0;

function resetSpeed() {
  generation++;
  session.revision++;
  sequence = [];
  session.position = 0;
  session.running = false;
  state.settings.ground_points = [];
  state.settings.scene_width_m = 0;
  $("deltaT").disabled = false;
  $("deltaT").value = "";
  $("speedCSV").disabled = true;
  $("speedFrames").replaceChildren();
  $("groundW").value = $("groundH").value = "";
  setDrawMode("view");
}

function readSpeed() {
  const s = state.settings;
  s.ground_width = Number($("groundW").value);
  s.ground_depth = Number($("groundH").value);
  s.scene_width_m = 0;
  s.frame_dt_s = $("deltaT").disabled ? 0.5 : Number($("deltaT").value);
  if (!Array.isArray(s.ground_points)) s.ground_points = [];
  if (
    !$("deltaT").validity.valid ||
    !$("cfgSpeedTh").value ||
    !$("cfgSpeedTh").validity.valid
  )
    s.frame_dt_s = 0;
}

const bikes = (d) =>
  d.detections
    .filter((v) => v.category === "non_motor_vehicle" && v.speed_kmh != null)
    .sort((a, b) => b.speed_kmh - a.speed_kmh);

const fast = (d) => d.weaving_events.find((e) => e.mode === "sequential_speed");

async function showFrame(i) {
  if (!sequence[i] || session.running) return;
  const entry = sequence[i],
    url = URL.createObjectURL(entry.file);
  try {
    await loadImageToCanvas(url);
  } finally {
    URL.revokeObjectURL(url);
  }
  session.position = i;
  state.currentUploadedFile = entry.file;
  state.currentSourceName = entry.file.name + " · 第 " + (i + 1) + " 帧";
  state.analysis = entry.data;
  updateUI();
}

async function estimateAll() {
  if (session.running) return;
  const request = ++session.revision;
  readSpeed();
  $("speedCSV").disabled = true;
  try {
    const res = await fetch("/api/speed-sequence", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        ids: sequence.map((f) => f.data.analysis_id),
        settings: state.settings,
        zones: state.zones,
        count_lines: state.countLines,
      }),
    });
    const data = await res.json();
    if (request !== session.revision) return;
    if (!res.ok) throw Error(data.detail);
    sequence.forEach((f, i) => {
      f.data = { ...data[i], timing: f.data.timing };
    });
    state.analysis = sequence[session.position].data;
    updateUI();
  } catch (e) {
    $("velocity").textContent = "—";
    $("speedText").textContent = e.message;
    $("speedBadge").textContent = "测速不可用";
    $("speedFrames").replaceChildren();
  }
}

function speedUI(d) {
  const vehicles = bikes(d),
    evt = fast(d);
  const best = vehicles.find((v) => v.id === evt?.det_id) || vehicles[0];
  $("velocity").textContent = best ? best.speed_kmh.toFixed(2) : "—";
  $("velocity").style.color = evt ? "#ff856b" : "#61d5ff";
  $("speedBadge").textContent = evt
    ? "疑似高速穿行"
    : best
      ? "两帧平均估速"
      : session.running
        ? "正在读取序列"
        : sequence.length < 2
          ? "需要连续帧"
          : !d.ground_valid
            ? "未标定"
            : "暂无有效速度";
  $("speedBadge").className =
    "tag-badge " + (evt ? "red" : best ? "pass" : "amber");
  if (sequence.length > 1 && $("speedCalibBox")) $("speedCalibBox").open = true;
  $("speedText").textContent = best
    ? vehicles
        .map(
          (v) =>
            v.id +
            " · " +
            v.distance_m +
            " m ÷ " +
            v.interval_s +
            " s × 3.6 = " +
            v.speed_kmh +
            " km/h · 周围 " +
            v.nearby_pedestrians +
            " 人" +
            (!v.has_rider ? " · 未检出骑手" : ""),
        )
        .join(" ｜ ")
    : sequence.length < 2
      ? "当前为单张照片（无法测速）。点右上角「▶ 一键测速演练」可看演示，或上传连续照片/短视频。"
      : !d.ground_valid
        ? "填写真实尺寸并点「点图四点标定」框出地面，即可自动算车速。"
        : !d.settings.frame_dt_s
          ? "请检查拍摄间隔和超速阈值。"
          : session.position === 0
            ? "第 1 张作位置起点，请点击后面的帧查看速度。"
            : "请检查车辆接地点是否在标定框内，匹配不确定时不估速。";
  $("speedGuide").textContent =
    sequence.length > 1
      ? "固定机位 · 按文件名排序或视频每 0.5 秒抽帧。需达到速度阈值、有骑手且附近至少 " +
        d.settings.weaving_ped_min +
        " 名行人。仅供复核。"
      : "先导入同一机位的连续照片或短视频，再标定。可点击测速演练查看计算过程。";
  const strip = $("speedFrames");
  strip.replaceChildren();
  if (sequence.length > 1 && !session.running) {
    sequence.forEach((f, i) => {
      let b = document.createElement("button"),
        v = bikes(f.data)[0],
        alert = fast(f.data);
      b.className = "btn sm" + (session.position === i ? " active" : "");
      b.textContent =
        i +
        1 +
        " 帧 · " +
        (v
          ? (alert ? "⚠ " : "") + (alert?.speed_kmh ?? v.speed_kmh) + " km/h"
          : "—");
      if (alert) b.style.color = "#ff9668";
      b.onclick = () => showFrame(i);
      strip.append(b);
    });
    strip.scrollLeft =
      strip.children[session.position].offsetLeft -
      strip.firstChild.offsetLeft -
      strip.clientWidth / 2;
    $("speedCSV").disabled = !sequence.some((f) => bikes(f.data).length);
  }
  if (evt) {
    $("alertTitle").textContent = evt.title;
    $("alertHint").textContent =
      "地面标定估速 · 车速阈值 " +
      d.settings.speed_threshold_kmh +
      " km/h · 仅作人工复核提示";
  }
}

function bindSpeed() {
  $("markGround").onclick = () => {
    if (!session.running) setDrawMode("ground");
  };
  $("clearGround").onclick = () => {
    state.settings.ground_points = [];
    setDrawMode("view");
    triggerRecalculate();
  };
  for (const id of ["groundW", "groundH", "deltaT"])
    $(id).oninput = onSettingsInput;
  $("speedCSV").onclick = () => {
    const lines = [
      "帧序,序列秒,帧内车号,位移米,间隔秒,估速km/h,附近行人,高速穿行提示,阈值km/h",
    ];
    sequence.forEach((f, i) =>
      bikes(f.data).forEach((v) =>
        lines.push(
          [
            i + 1,
            (i * v.interval_s).toFixed(3),
            v.id,
            v.distance_m,
            v.interval_s,
            v.speed_kmh,
            v.nearby_pedestrians,
            v.alerts?.includes("fast_weaving") ? "是" : "否",
            f.data.settings.speed_threshold_kmh,
          ].join(","),
        ),
      ),
    );
    const url = URL.createObjectURL(
      new Blob(["\ufeff" + lines.join("\n")], { type: "text/csv" }),
    );
    const a = document.createElement("a");
    a.href = url;
    a.download = "非机动车估速.csv";
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1500);
  };
  async function demo(dt) {
    $("demoResult").textContent = "演练中…";
    try {
      const r = await fetch(
        "/api/speed-demo?dt=" +
          dt +
          "&threshold=" +
          Number($("cfgSpeedTh").value) +
          "&minimum=" +
          Number($("cfgWeavePed").value),
      );
      if (!r.ok) throw Error("请检查阈值和本地服务");
      const data = await r.json();
      $("demoResult").textContent =
        "3 m ÷ " +
        dt +
        " s × 3.6 = " +
        data.vehicle.speed_kmh +
        " km/h　" +
        (data.events.length ? "触发高速穿行提示" : "未达到组合提示条件") +
        "（阈值 " +
        $("cfgSpeedTh").value +
        " km/h）";
    } catch (e) {
      $("demoResult").textContent = e.message;
    }
  }
  $("demoSpeed").onclick = () => {
    $("speedDialog").showModal();
    demo(0.5);
  };
  $("fastDemo").onclick = () => demo(0.5);
  $("slowDemo").onclick = () => demo(1.5);
}

const session = { position: 0, revision: 0, running: false };

export {
  sequence,
  session,
  generation,
  resetSpeed,
  readSpeed,
  estimateAll,
  speedUI,
  bindSpeed,
};
