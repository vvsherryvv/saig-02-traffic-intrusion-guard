import { state, $ } from "../core/context.js";
import { triggerRecalculate } from "../api/analysis.js";
import { renderCanvas } from "../components/canvas.js";
import { speedUI } from "../services/speed.js";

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
  $("alertTitle").textContent =
    evN > 0
      ? `${al.label}  ·  检出 ${evN} 项待复核事件（闯入 ${d.intrusion_events.length} / 穿行 ${d.weaving_events.length}）`
      : `通行态势正常 · 机动车 ${d.counts.motor_vehicle} 辆 / 非机动车 ${d.counts.non_motor_vehicle} 辆 / 行人 ${d.counts.pedestrian} 人`;
  $("alertHint").textContent =
    evN > 0
      ? d.events[0].hint
      : "划定步行区/禁行区内无异常车辆驶入，维持常态监测（人工复核制）";

  $("canvasMeta").textContent =
    `${state.currentSourceName || d.source_name} · ${d.image_size.width}×${d.image_size.height} · ${d.model_name}`;

  speedUI(d);
  // KPIs
  $("kpiMotor").textContent = `${d.counts.motor_vehicle} 辆`;
  $("kpiMotorSub").textContent =
    `累计统计 ${state.cumulativeFlow.motor} 辆（共 ${state.cumulativeFlow.frames} 张）`;
  $("kpiNonMotor").textContent = `${d.counts.non_motor_vehicle} 辆`;
  $("kpiNonMotorSub").textContent =
    `骑行中 ${d.counts.non_motor_vehicle - d.counts.parked_non_motor} 辆 · 空车停放 ${d.counts.parked_non_motor} 辆（不误报）`;
  $("kpiPed").textContent = `${d.counts.pedestrian} 人`;
  $("kpiPedSub").textContent =
    `步行行人 ${d.counts.walking_pedestrian} 人 · 骑乘人员 ${d.counts.rider_count} 人`;

  const t = d.timing || {};
  $("kpiLatency").textContent = `${t.total_ms ?? t.inference_ms ?? "--"} ms`;
  $("kpiLatencySub").textContent =
    `本帧总车流 ${d.counts.total_vehicles} 辆 · 推理 ${t.inference_ms ?? "--"} ms`;
  $("kpiSpeedBadge").className =
    `tag-badge ${t.under_1s !== false ? "pass" : "red"}`;
  $("kpiSpeedBadge").textContent = t.under_1s !== false ? "≤1s 达标" : "超时";

  // Events List
  const evBox = $("eventList");
  evBox.innerHTML = "";
  $("eventCountBadge").textContent = `${evN} 条提示`;
  $("eventCountBadge").className =
    `tag-badge tabular ${evN > 0 ? (al.code === "high" ? "red" : "orange") : "pass"}`;
  if (!evN) {
    evBox.innerHTML = `<div class="event-row safe"><div class="event-head">✅ 当前画面无禁行区闯入或非机动车穿行风险</div><div class="event-sub">停放空车与区外正常车辆已自动过滤</div></div>`;
  } else {
    d.events.forEach((ev) => {
      const row = document.createElement("div");
      row.className = `event-row ${ev.severity}`;
      const badge =
        ev.event_type === "fast_weaving"
          ? "疑似高速穿行"
          : ev.event_type === "crowd_proximity"
            ? "接近人群 · 未测速"
            : "车辆驶入禁行区";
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
        const cur = state.zones[idx].forbidden_classes || [
          "motor_vehicle",
          "non_motor_vehicle",
        ];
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

export { updateUI };
