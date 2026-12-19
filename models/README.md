# 模型资产清单 (`models/`)

| 文件 | 说明 | 大小 | 许可证 |
| :--- | :--- | :---: | :--- |
| `models/yolo26m.pt` | YOLO26m (NMS-Free) 端侧多视角主力检测权重（默认） | ~44.3 MB | AGPL-3.0 |
| `models/yolo26s.pt` | YOLO26s (NMS-Free) 纯 CPU / 多路并发轻量权重 | ~20.4 MB | AGPL-3.0 |
| `models/rtdetr-l.pt` | RT-DETR-L 商用友好对照权重 | ~66.5 MB | Apache-2.0 |

> 大体积权重文件由 `.gitignore` 排除，本地离线运行时放置于本目录即可零外网加载。
