# #02 车流统计与机动车、非机动车穿行识别辅助平台（本地离线版）

面向江岸区步行街区安全治理的**纯图片、100% 本地离线**三类目标检测、步行区/禁行区闯入提示与非机动车高速穿行人群识别原型系统。

## 合规红线保障

1. **零人脸识别 / 零号牌与身份比对**：模型仅检测 COCO 通用车辆与行人外框（`car/bus/truck/bicycle/motorcycle/person`），不做任何人脸识别、车牌 OCR、ReID 或人员/车辆身份信息输出。
2. **仅作辅助提示 · 人工复核制**：所有闯入与穿行告警均明确标注“辅助提示 · 待人工复核”，内置人工复核确认台账（确认提示 / 转人工现场核查 / 标注误报），系统不自动定性、不自动处置。
3. **100% 本地离线运行**：所有模型权重（`models/`）与前端静态文件（`static/`，无外部 CDN）本地打包，强制 `ULTRALYTICS_OFFLINE=1`，不向任何第三方云端上传图片。

---

## 核心功能

- **三类目标识别与车流统计**：实时区分 **机动车（小客车/公交/货车）**、**非机动车（电动车/摩托车/自行车）**、**行人（区分步行行人与骑乘人员）**，支持单帧车流与多帧/断面累计车流统计。
- **步行区 / 禁行区界面可画、可保存**：支持在画布上交互绘制多个步行区、禁行区与车流统计线，支持自定义每区禁行车型（`仅禁机动车` / `禁机动车+非机动车`），并可将区域方案持久化保存至本地（`runtime_data/saved_zones.json`）、一键重载、删除及导出 JSON。
- **低误报禁行闯入检测**：采用车辆**接地底边中心锚点**（而非易受俯拍透视偏移的框中心）配合可调入区内缩裕量（`inward_margin`）判定入区，大幅抑制区外车道车辆贴边误报。
- **非机动车高速穿行人群识别**：
  - 自动关联骑手与两轮车，过滤路边**空车停放**；
  - 连续帧/本地视频抽帧模式下通过纯坐标匈牙利匹配测算估算车速（`km/h`）并结合近距行人数触发高速穿行提示；
  - 单帧盲测模式下综合骑行状态、近距步行人群包围度、步行区位置与局部运动模糊特征输出穿行风险提示。
- **导师现场换图即测**：支持一键上传或直接拖拽单张图片、多帧图片序列或短测试视频（浏览器本地抽帧为图片序列）实时推理。

---

## 硬件与运行环境要求

| 档位 | 硬件配置 | 单图平均处理耗时 | 说明 |
| :--- | :--- | :---: | :--- |
| **推荐配置（实测环境）** | Apple Silicon（M1/M2/M3/M4，MPS 加速）或 NVIDIA GPU（≥4GB 显存，CUDA） | **~45–75 ms** | 默认 RT-DETR-L（Apache-2.0），远优于 1 秒要求 |
| **最低配置（纯 CPU）** | x86_64 / ARM64 4 核 CPU，8GB 内存 | ~250–650 ms | 切换至 `YOLO11-M` 或 `RT-DETR-L` 均可在 1 秒内完成 |
| **磁盘空间** | 约 1.2 GB（含 Python 依赖与本地模型权重 `models/` 151 MB） | — | 全程离线无外网下载 |

---

## 快速启动

### 方式一：本地一键启动（默认端口 `8020`）

```bash
cd traffic-intrusion-guard
./start.sh
```

浏览器访问：**`http://127.0.0.1:8020`**（可通过 `PORT=8081 ./start.sh` 指定端口）。

> 注：`start.sh` 优先使用当前目录 `.venv`，若未单独创建则自动复用同级 `../crowd-risk-guard/.venv`；如需独立迁移单目录部署，执行 `python3 -m venv .venv && .venv/bin/pip install -r requirements.txt` 即可。

### 方式二：Docker 本地离线镜像部署

```bash
cd traffic-intrusion-guard
docker build -t traffic-intrusion-guard:local .
docker run --rm -p 8020:8020 traffic-intrusion-guard:local
```

---

## 自动化验证与基准复现

```bash
cd traffic-intrusion-guard
# 1. 端到端自动化验收测试
../crowd-risk-guard/.venv/bin/pytest -v

# 2. COCO 2017 街景公开集三类精度、禁行区召回率与耗时基准评测
PYTHONPATH=. ../crowd-risk-guard/.venv/bin/python scripts/benchmark_traffic.py
```

---

## 一页交付说明与 5 张关键截图

- 📄 **一页说明（模型、许可证、准确率/召回率自测与 5 分钟演示脚本）**：[`deliverables/一页说明_模型许可证与准确率自测.md`](deliverables/一页说明_模型许可证与准确率自测.md)
- 📦 **首次拉取本仓库下载本地离线权重**：`./scripts/download_models.sh`（完成后即可断网 100% 离线运行）

### 关键界面截图

| 1. 步行街电动车穿行人群 + 空车停放零误报（63.8ms） | 2. 禁行区车辆闯入召回 + 外侧车道零误报（78.5ms） |
| :---: | :---: |
| ![图1](deliverables/screenshots/01_ebike_weaving_crowd_alert.png) | ![图2](deliverables/screenshots/02_car_intrusion_no_entry_zone.png) |

| 3. 街口机动车/非机动车/行人三类车流统计（74.1ms） | 4. COCO 2017 公开集实测与区域方案持久化保存 |
| :---: | :---: |
| ![图3](deliverables/screenshots/03_mixed_traffic_3class_counting.png) | ![图4](deliverables/screenshots/04_coco_public_dataset_saved_zones.png) |

**5. 置信度与防误报参数实时调优 + 人工复核台账**：

![图5](deliverables/screenshots/05_human_review_and_antifp_controls.png)
