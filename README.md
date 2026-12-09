# 访谈工作台 · 可操作本地原型 + 只读回放

主持人回放参与者「寻找 M17 并改送达偏好」过程的工作台。本仓库交付：

- **可操作的本地产品原型**：参与者真实点选（进入目录 → 误入配件页 → 返回 → 选择 M17 →
  上午改晚间），每轮记为**一个独立会次**（动作日志 + 另记的主持提示 / 本人解释）。
- **只读回放**：从紧凑索引（动作日志 + 每 10 步检查点）还原画面，**不再下载整场重复
  界面数据**；回放中的旧按钮（改期 / 完成等）经二次确认后**仍被只读拦截**，原订单与
  会次历史保持原样。
- 附件里的长会次（180 动作）已压缩为 SSR 无关的 `dist/replay-index.json`（4 KiB），
  任意跳转只取这份小索引，不再取 3.75 MB 的 `session.json`。

所有订单与资料均为虚构。

## 为什么这样做（对齐旧回放页的两个缺陷）

附件原始回放页（留存于 `tests/original/` 作对照）有两处问题，复现脚本
`node tests/repro-orig.mjs` 实测：

| 缺陷 | 原始表现（实测） | 本版做法 |
| --- | --- | --- |
| 打开一个时点即下载整场重复界面数据 | 单次跳转取 **3 757 828 B（3.67 MB）**；三次冷开(142/143/144)合计 **11 273 484 B（11 MB）** | 只取 4 KiB 索引；三次冷开（含文档+脚本）合计 **95 949 B ≤ 140 KiB** |
| 回放中点击旧按钮再次改单 | 点击「回放中改为上午」→ 订单被改成「上午」并新增日志 | 二次确认后仍**只读拦截**，订单与会次不变，留痕「未施加」 |

## 本地启动

```bash
python3 lab.py                 # 127.0.0.1 + 随机端口，打印 http://… 用 Chromium 打开
LAB_PORT=8000 python3 lab.py   # 固定端口 http://127.0.0.1:8000
```

仅依赖 Python 3 标准库（实测 3.12.10），无需安装任何包。`http://…/?mode=replay&session=long-archive&step=142`
可直接冷开并跳到第 142 个动作。

## Docker 一键启动

```bash
docker compose up --build      # → http://localhost:8000
# 或 docker build -t workbench . && docker run -p 8000:8000 workbench
```

## 本地开发

前端发布版在 `dist/`（无构建步骤，直接编辑刷新即可）：

- `dist/app.js`：原型 reducer、独立会次记录、只读回放（最近检查点 + 逐个动作）。
- `dist/index.html`：页面与样式。
- `dist/replay-index.json`：长会次紧凑索引（由 `tools/build-data.py` 生成）。
- 数据重建：`python3 tools/build-data.py`（读取附件 `session.json` / `actions.json`，
  校验 180 个状态与 reducer 完全一致后写出索引）。

改完重跑 `node tests/verify.mjs` 验收。

## 测试账号（页面“会次”选择器与模式页签）

本原型为本地前端，无登录；页面提供两个模式页签与下列预置会次：

| 选择项 | 来源 | 内容 |
| --- | --- | --- |
| 本轮新会次：目录 → 误入配件 → 返回 → M17 → 晚间 | 附件 `new-round.json` | 7 动作，可回放 |
| 附件长会次（180 动作） | 附件 `session.json` 压缩索引 | 180 动作，第 142/143/144 即题目流程 |
| 本地新会次（round-N） | 你在原型页签实际做的一轮 | 退出采集时自动保存，可回放 |

## 验证方式（本题）

```bash
node tests/verify.mjs       # 本版验收：Chromium 全流程实测，29 项断言
node tests/repro-orig.mjs   # 对照：复现旧回放页两个缺陷
```

依赖 Node + Playwright（Chromium）；无全局 Playwright 时
`npm i playwright && npx playwright install chromium`。实测结论与原始输出见
`实测记录.md`、`tests/verify-output.txt`、`tests/results.json`；截图在 `tests/shots/`。

## 目录结构

```
lab.py                    样例服务器（静态托管 dist + 可选“画面稳定”延迟 + 可选请求日志）
dist/                     前端发布版（index.html / app.js / 紧凑索引 / 会次元数据）
tools/build-data.py       从附件长会次压缩索引并校验 reducer（附原 session.json）
tests/verify.mjs          本版验收脚本（29 项，含 142/143/144 冷开字节预算）
tests/repro-orig.mjs      旧回放页缺陷对照复现
tests/original/           附件原始回放页（对照基线）
Dockerfile / docker-compose.yml   一键启动
实测记录.md               Chromium 实测结论
```
