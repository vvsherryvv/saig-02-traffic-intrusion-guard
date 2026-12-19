# #02 车流统计、禁行区闯入与非机动车高速穿行测速平台（端侧 YOLO26 工程版）

> 统一平台总控与多视角评测仓库：[saig-workbench](https://github.com/vvsherryvv/saig-workbench) ｜ 已接入 **YOLO26m / YOLO26s（NMS-Free）** 为默认端侧引擎，支持 12 路全天候监控视频（含雨雪天气）实时抽帧与四点透视测速。

## 工程研发路线：场景 → YOLO26 选型 → 多视角评测 → 实测指标

### 1. 公安端侧与多视角场景建模
- **业务场景**：历史步行街与混合路口高空斜俯拍枪机（俯角 30°–60°），画面中远景非机动车与行人占比常 `<1%`，需同时完成三类分类计数、步行/禁行区防贴边误报闯入检测、以及**连续帧四点透视标定测速（默认 ≥15 km/h 且有骑手+周围 ≥2 行人触发穿行提示）**。
- **视频流与抽帧**：支持统一工作台「📹 监控视频墙」一键选择 **C02（Intel IoT DevKit 人+自行车+汽车监控视频）/ C04（路口车流监控）** 按 `0.5s / 1s` 连续抽帧直灌测速，也支持本地短视频自动每 0.5 秒抽帧与内网 RTSP 接入。

### 2. 技术栈选型依据（为何升级为 YOLO26m / YOLO26s 替代 YOLO11）
针对高空小目标漏检与端侧无卡工控机延迟痛点，在 **VisDrone2019-DET-val（60 张高空斜俯拍多视角监控）** 与 **COCO128 街景** 上真机横向评测 6 款候选模型（Apple M1 Max, MPS + 纯 CPU）：

| 候选模型 | 权重体积 | NMS-Free | VisDrone F1 | **小目标召回(<1%)** | COCO 街景 F1 | MPS P50 / P95 | **纯 CPU P50** | 8路并发 P95 |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **YOLO26m（主力默认）** | 44.3 MB | 是 | **52.1%** | **37.1%** | **72.4%** | 24.6 / 28.4 ms | 79.1 ms | 236.6 ms（~20路@2FPS） |
| **YOLO26s（纯CPU优选）** | 20.4 MB | 是 | **49.4%** | **34.1%** | 68.5% | 17.7 / 26.4 ms | **45.2 ms** | 157.8 ms（~28路@2FPS） |
| YOLO11m（基线对照） | 40.7 MB | 否 | 47.7% | 31.2% | 71.7% | 23.4 / 26.0 ms | 76.9 ms | — |
| YOLO11l（基线对照） | 51.4 MB | 否 | 49.3% | 33.3% | 67.8% | 24.0 / 26.5 ms | 105.1 ms | — |
| RT-DETR-L（Apache-2.0） | 66.5 MB | 是 | 52.3% | 57.7% | 56.2%（Prec 41.7%） | 50.6 / 63.6 ms | 176.0 ms | — |

- **选型结论**：**YOLO26** 原生 End-to-End **NMS-Free** + 移除 **DFL** + **STAL 小目标标签分配**，使 `YOLO26m` 在高空俯拍 F1（+2.8%~4.4%）、小目标召回（+3.8%~5.9%）及街景 F1（72.4% 全场第一）全面胜过 `YOLO11m/l`；20.4 MB 的 `YOLO26s` 在纯 CPU 上比 `YOLO11l` **快 2.3 倍**且精度持平。系统默认使用 `YOLO26m`，界面右上角保留 `YOLO26s / RT-DETR-L / YOLO11l / YOLO11m` 一键切换对照。
- **复现命令**：`cd workbench && make eval`（自动生成 [多视角评测报告](https://github.com/vvsherryvv/saig-workbench/blob/main/docs/03-multiview-benchmark-report.md)）；本仓库回归测试执行 `pytest -v`（5/5 全部通过，含四点透视测速验算）。


### 4. 工程目录结构与自动化验证
- **声明式配置**：[`configs/edge_config.yaml`](configs/edge_config.yaml)（集中管理模型、阈值与合规红线）
- **架构与选型文档**：[`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md)（含 Mermaid 架构图、ADR 选型记录与端侧实测指标）
- **自动化测试与 CI**：[`tests/`](tests/) + [`.github/workflows/ci.yml`](.github/workflows/ci.yml) + [`Makefile`](Makefile) + [`pyproject.toml`](pyproject.toml)，执行 `make check` 一键完成语法检查、合规红线校验与端侧接口测试
- **全天候监控流**：已接入总控工作台 **12 路 3 秒循环监控流**（`C01–C09` 对应 `#01–#09` 阳性样例流 + `C10–C12` 雨雾/大雪恶劣天气流），支持内网 `rtsp://` 零代码替换

```text
traffic-intrusion-guard/
├── .github/workflows/ci.yml   # GitHub Actions 语法与合规红线 CI
├── app/                       # FastAPI 端侧服务、YOLO26 检测与四点透视测速引擎
├── configs/edge_config.yaml   # YOLO26m/s、车速阈值与合规红线配置
├── docs/ARCHITECTURE.md       # 端侧架构图、YOLO26 选型 ADR 与实测指标
├── models/README.md           # YOLO26m / YOLO26s / RT-DETR-L 权重清单
├── sample_data/               # 合规穿行/闯入/雨雪演练样图
├── scripts/                   # 离线检测与场景压测脚本
├── static/                    # 零外部 CDN 值班界面（含逐帧估速与 CSV 导出）
├── tests/                     # 测速精度、API 端到端与合规测试
├── Dockerfile                 # 端侧容器镜像定义
├── Makefile                   # make run / lint / test / check
└── pyproject.toml             # 项目元数据与 pytest 配置
```

---

## 第 7 项 · 非机动车测速

1. 从固定机位导入 2–100 张等时间隔的照片，文件名按先后编号，填写实际秒数。短视频在本机每 0.5 秒抽帧，最多取前 30 秒。
2. 找到路面上已知尺寸的矩形，填入宽度和纵深（米）。点「四点标定」，按左上、右上、右下、左下点选四角，第一条边为宽度。新导入的机位要重新标定。
3. 选后续帧查看位移、时间、估算速度和附近行人数。修改阈值会重算整组，可导出测速 CSV。默认在估速达到 15 km/h、检测到骑手且附近至少有 2 名行人时提示人工复核。阈值可调。
4. 「测速演练」使用模拟坐标，3 米用时 0.5 秒或 1.5 秒，分别为 21.6 和 7.2 km/h。演练只验证公式及规则，不计入检测准确率。

透视变换将相邻帧车轮接地点映射到地面，以两点距离除以时间再乘 3.6 估算区间平均速度。两点都须落在标定区内。单图、匹配不明确或缺少标定时不报速度。机位移动、地面不平、遮挡、检测框抖动和采样间隔都会影响结果。接近人群仅为图像中的空间线索，需人工核实是否实际穿行。

## 大雪演练

选择「大雪路口 · 骑行入区」，自动启用双模型检测。左侧积雪步行区与右侧机动车道分别划区和设置计数线。单图只能提示车辆位于步行区，无法确认运动方向或实测速度。雪景为 AI 生成，无人工标注，不能据此计算准确率。

[查看雪景截图](deliverables/雪景演练.png)

## 雨雾增强与视频测试

选择「低能见度测试」自动开启增强，顶部可对照两次识别。清晰图建议关闭。演示图为 AI 合成，没有人工真值。现场换图请重新校准区域和门线。上传本地视频后，浏览器从前 30 秒每隔 0.5 秒提取一张图片，长边最多 1920 像素。只向本机服务提交图片，结束后可导出逐帧 CSV。抽帧可能漏掉快速事件。

默认 RT-DETR-L。增强时恢复对比度，再用 RT-DETR-L 和 YOLO11-L 检测，同类重叠框按 IoU ≥ 0.35 合并。
COCO128 train2017 街景子集 18 张、100 个标注目标，类别内匹配 IoU ≥ 0.45。三类合计 F1 越高越好。清晰图 74.32% → 73.12%，模拟雾化图 68.57% → 75.53%。雾化增强后引擎耗时中位数 121 ms。该数据来自训练集子集，可能与模型训练数据重叠。速度依赖场景宽度校准，只作参考。

在项目目录激活环境，准备好 data_cache 中对应公开数据后运行 `PYTHONPATH=. python scripts/weather_test.py`。同一批图按原图 35% 加 RGB(230,230,230) 65% 模拟均匀雾化，比较增强关闭和开启。结果只反映此项对比度测试，不能代表真实雨雪、遮挡或未知视频。耗时为本机 MPS 测量，不含浏览器解码和网络。

[查看雨雾演示截图](deliverables/雨雾增强.png)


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
