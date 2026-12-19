import { state, $ } from "../core/context.js";
import { syncSettingsInputs, triggerRecalculate } from "../api/analysis.js";

// --- Savable Zone Presets ---
async function saveCurrentPreset() {
  const name =
    ($("presetNameInput").value || "").trim() ||
    `${state.currentScenario ? state.currentScenario.name.slice(0, 12) : "自定义"}_方案`;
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
    [
      JSON.stringify(
        {
          zones: state.zones,
          count_lines: state.countLines,
          settings: state.settings,
        },
        null,
        2,
      ),
    ],
    { type: "application/json" },
  );
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = "pedestrian_zones_config.json";
  a.click();
  URL.revokeObjectURL(a.href);
}

export { saveCurrentPreset, renderPresets, exportZonesJson };
