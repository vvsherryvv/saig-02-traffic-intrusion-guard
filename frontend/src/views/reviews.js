import { state, $ } from "../core/context.js";

async function loadReviews() {
  const res = await fetch("/api/reviews");
  const data = await res.json();
  renderReviews(data.items || []);
}

// --- Human-in-the-Loop Review ---
async function submitReview(decision) {
  if (!state.analysis) return;
  const d = state.analysis;
  const summary =
    d.events.length > 0
      ? d.events
          .map((e) => e.title)
          .slice(0, 2)
          .join("；")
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
  box.innerHTML = items
    .slice(0, 12)
    .map(
      (it) => `
      <div class="review-item">
        <div><strong>${it.decision_label}</strong> · ${it.event_summary}</div>
        <div class="muted">${it.time} · 复核人：${it.reviewer} · ${it.source_name}${it.note ? " · 备注：" + it.note : ""}</div>
      </div>
    `,
    )
    .join("");
}

export { loadReviews, submitReview };
