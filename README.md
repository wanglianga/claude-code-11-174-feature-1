# 研究工作台（R17 笔记导出窗修复版）

访谈员导出"经本人许可的保留笔记"的工作台。本仓库交付**修复后的前端发布版**（`dist/`）、
样例环境服务端（`lab.py`）、Chromium 实测脚本（`tests/`）与实测记录（`实测记录.md`）。
所有数据均为虚构。

## 修复内容（仅改前端发布版，服务端逻辑未动）

附件原始发布版（留存于 `tests/original/` 作对照）存在两个缺陷，修复见 `dist/app.js`：

1. **关窗不释放下载对象**：旧版每次下载都新建 Blob 对象 URL 且从不回收
   （`if(false)blobUrl=url` 使缓存失效、`#close` 不调用回收），连续"生成→关窗"后
   浏览器累积多份完整 600 KiB 下载对象（实测旧版三轮后存活 1800 KiB）。
   修复后：同一时刻至多保留一份下载对象，替换前先回收旧的；**关闭导出窗、
   切换项目/参与者、撤回许可时立即回收**，关窗后占用为零，峰值 600 KiB ≤ 650 KiB。
2. **撤回竞态**：旧版捕获的 `epoch` 从不校验，准备期间收到撤回，迟到的旧响应
   仍生成下载并长期保留旧链接。修复后：响应到达时校验许可版本（`epoch !== version
   || withdrawn`），过期响应直接丢弃、不生成对象、不触发下载；撤回立即回收存活对象，
   旧下载链接全部失效，再打开导出窗点击不再继续下载。

预约、参加、笔记保留、导出许可四项状态在页面上分别显示；撤回后前三项仍可查看。
已保留笔记仅本项目经授权的访谈员可导出（前端拦截 + 服务端 403 双重把关）。

## 本地启动

```bash
python3 lab.py dist          # 打印 http://127.0.0.1:<随机端口>，用 Chromium 打开
LAB_PORT=8000 python3 lab.py dist   # 或固定端口 http://127.0.0.1:8000
```

仅依赖 Python 3 标准库（开发用 3.12.10 实测），无需安装任何包。

## Docker 一键启动

```bash
docker compose up --build    # → http://localhost:8000
# 或：docker build -t workbench . && docker run -p 8000:8000 workbench
```

## 本地开发

前端发布版在 `dist/`（无构建步骤，直接编辑刷新即可）；改完后重跑
`node tests/verify.mjs` 验收。`lab.py` 默认 `127.0.0.1` + 随机端口，
`LAB_HOST`/`LAB_PORT` 可覆盖，逻辑与附件原始环境一致。

## 测试账号（界面"项目"选择器即样例账号）

| 选择器项 | 角色 | 参与者 | 导出资格 |
| --- | --- | --- | --- |
| 研究甲 | 访谈员（alpha） | R17 | 可导出 R17 笔记，直到许可被撤回 |
| 研究乙 | 访谈员（beta） | R28 | 可导出 R28 笔记 |
| 研究甲（仅查看） | 只读（alpha-reader） | R17 | 无导出权限（前端拦截 + 服务端 403） |

界面可模拟"撤回 R17 导出许可"；下载窗内"重新准备当前文件"会发起一次新读取。

## 验证方式（本题）

```bash
node tests/verify.mjs        # 修复版验收：Chromium 全流程实测，30 项断言
node tests/repro-orig.mjs    # 对照：复现原始发布版的两个缺陷
```

依赖：Node + Playwright（Chromium）。无全局 Playwright 时 `npm i playwright && npx playwright install chromium`。
实测结论与原始输出见 `实测记录.md`、`tests/verify-output.txt`、`tests/results.json`。

## 目录结构

```
lab.py               样例环境服务端（会话/权限/延迟/撤回；仅新增 LAB_HOST/LAB_PORT 环境变量）
dist/                修复后的前端发布版（app.js / index.html / 数据文件）
tests/verify.mjs     修复版 Chromium 验收脚本（30 项断言）
tests/repro-orig.mjs 原始发布版缺陷对照复现脚本
tests/original/      附件原始发布版页面（对照基线）
Dockerfile / docker-compose.yml   一键启动
实测记录.md           Chromium 实测结论
```
