import { state, $ } from "../core/context.js";
import { runAnalyze } from "../api/analysis.js";
import { loadImageToCanvas } from "../components/canvas.js";
import { updateUI } from "../views/dashboard.js";
import {
  sequence,
  session,
  generation,
  resetSpeed,
  estimateAll,
} from "./speed.js";

// --- Local Upload (Single Image, Multi-Frame Sequence, or Local Video Frame-Extraction) ---
let rows = [];

async function extractFramesFromVideo(file) {
  const video = document.createElement("video");
  const url = URL.createObjectURL(file);
  video.muted = true;
  video.playsInline = true;
  function waitFor(event, start) {
    return new Promise((resolve, reject) => {
      const fail = () => {
        clearTimeout(timer);
        reject(new Error("视频解码失败，请尝试 H.264 MP4"));
      };
      const timer = setTimeout(fail, 15000);
      video.onerror = fail;
      video[event] = () => {
        clearTimeout(timer);
        resolve();
      };
      start();
    });
  }
  try {
    await waitFor("onloadedmetadata", () => {
      video.src = url;
    });
    if (!Number.isFinite(video.duration) || !video.videoWidth)
      throw new Error("无法读取视频时长或尺寸");
    const canvas = document.createElement("canvas");
    const scale = Math.min(
      1,
      1920 / Math.max(video.videoWidth, video.videoHeight),
    );
    canvas.width = Math.round(video.videoWidth * scale);
    canvas.height = Math.round(video.videoHeight * scale);
    const frames = [];
    for (let t = 0; t < Math.min(30, video.duration); t += 0.5) {
      await waitFor("onseeked", () => {
        video.currentTime = t;
      });
      canvas
        .getContext("2d")
        .drawImage(video, 0, 0, canvas.width, canvas.height);
      const blob = await new Promise((resolve) =>
        canvas.toBlob(resolve, "image/jpeg", 0.92),
      );
      if (!blob) throw new Error("无法生成视频帧");
      const frame = new File([blob], file.name + "_" + t.toFixed(1) + "s.jpg", {
        type: "image/jpeg",
      });
      frame.videoTime = t;
      frames.push(frame);
    }
    if (!frames.length) throw new Error("视频为空");
    return frames;
  } finally {
    URL.revokeObjectURL(url);
  }
}

async function handleUploadedFiles(files) {
  if (!files.length || session.running) return;
  if (files.length > 100) return alert("每组最多 100 张");
  resetSpeed();
  session.running = true;
  const ticket = generation;
  try {
    rows = [];
    $("saveFrames").hidden = true;
    if (files[0].videoTime != null) {
      $("deltaT").disabled = true;
      $("deltaT").value = 0.5;
    }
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
    if (videoFile) {
      $("deltaT").disabled = true;
      $("deltaT").value = 0.5;
    }
    if (!videoFile)
      files.sort((a, b) =>
        a.name.localeCompare(b.name, undefined, { numeric: true }),
      );
    state.prevDetections = null;
    state.cumulativeFlow = { motor: 0, non_motor: 0, frames: 0 };

    for (let i = 0; i < files.length; i++) {
      if (ticket !== generation) return;
      const f = files[i];
      state.currentUploadedFile = f;
      state.currentSampleFile = null;
      state.currentSourceName =
        files.length > 1 ? `${f.name} (${i + 1}/${files.length})` : f.name;
      const url = URL.createObjectURL(f);
      await loadImageToCanvas(url);
      URL.revokeObjectURL(url);
      if (ticket !== generation) return;
      if (!(await runAnalyze({ file: f, isSequence: files.length > 1 }))) break;
      if (ticket !== generation) return;
      sequence.push({ file: f, data: state.analysis });
      session.position = sequence.length - 1;
      if (i < files.length - 1)
        await new Promise((r) => setTimeout(r, videoFile ? 0 : 350));
    }
  } finally {
    if (ticket === generation) {
      session.running = false;
      if (sequence.length > 1) await estimateAll();
      else if (state.analysis) updateUI();
    }
  }
}

export { rows, handleUploadedFiles };
