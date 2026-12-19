# 车辆穿行识别与非机动车测速 · 运行与复测

## HTTP 入口

| 方法 | 路径 | 代码 |
| --- | --- | --- |
| GET | `/` | [routes](../backend/app/api/routes.py) |
| GET | `/api/status` | [routes](../backend/app/api/routes.py) |
| GET | `/api/scenarios` | [routes](../backend/app/api/routes.py) |
| POST | `/api/analyze` | [routes](../backend/app/api/routes.py) |
| POST | `/api/recalculate` | [routes](../backend/app/api/routes.py) |
| GET | `/api/zones/presets` | [routes](../backend/app/api/routes.py) |
| POST | `/api/zones/presets` | [routes](../backend/app/api/routes.py) |
| DELETE | `/api/zones/presets/{preset_id}` | [routes](../backend/app/api/routes.py) |
| GET | `/api/reviews` | [routes](../backend/app/api/routes.py) |
| POST | `/api/reviews` | [routes](../backend/app/api/routes.py) |
| GET | `/api/speed-demo` | [routes](../backend/app/api/routes.py) |
| POST | `/api/speed-sequence` | [routes](../backend/app/api/routes.py) |

[请求与断言示例](../tests/test_traffic_api.py) · [全部测试](../tests/)

## 评测条件

完整基准需要 data_cache/coco128。速度样例和标定测试见 tests/test_speed.py。

测速依赖真实时间差和地面尺度标定，画面位移不能直接当作实际车速。

## 部署

本地端口为 `8020`。先按 [启动指南](../README.md) 准备模型。镜像从仓库根目录构建，`docker compose -f deploy/compose.yaml up --build` 仅将端口映射到本机。镜像包含构建时放入的本地模型，请按许可管理。

在已配置模型和依赖的环境中运行 `make check`。只有轻量测试通过时，不能据此认定完整推理可用。
