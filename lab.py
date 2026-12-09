"""访谈工作台样例服务器（仅依赖 Python 标准库）。

以 `dist/` 目录为站点根，提供：
  * 静态文件（index.html / app.js / 紧凑回放索引 / 会次元数据）；
  * 可选的“画面稳定”响应延迟（lab.json 的 settleMs，毫秒），用于模拟真实网络；
  * HTTP 响应日志（`LAB_LOG=1` 时打印到 stderr），便于实测脚本核对取得的资料字节。

启动：
  python3 lab.py            # 127.0.0.1 + 随机端口，打印访问地址
  LAB_PORT=8000 python3 lab.py
  LAB_HOST=0.0.0.0 LAB_PORT=8000 python3 lab.py   # 容器内使用

未启动服务器时也可直接用任意静态服务器托管 dist/，页面只需相对路径资源。
"""

from __future__ import annotations

import argparse
import json
import os
import sys
from contextlib import contextmanager
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Thread

HERE = Path(__file__).resolve().parent


@contextmanager
def hosting(root, host="127.0.0.1", port=0):
    root = Path(root).resolve()
    # 可选“画面稳定”延迟：lab.json 的 settleMs（毫秒）按路径配置
    settle = {}
    config = root / "lab.json"
    if config.exists():
        try:
            settle = json.loads(config.read_text(encoding="utf-8")).get("settleMs") or {}
        except (ValueError, OSError):
            settle = {}

    log_enabled = os.environ.get("LAB_LOG") == "1"

    class Handler(SimpleHTTPRequestHandler):
        def __init__(self, *args, **kwargs):
            super().__init__(*args, directory=str(root), **kwargs)

        def log_message(self, fmt, *args):  # 静默默认日志
            pass

        def do_GET(self):
            path = self.path.split("?", 1)[0]
            delay = settle.get(path, 0) / 1000 if settle else 0
            try:
                if delay:
                    import time

                    time.sleep(delay)
                super().do_GET()
            except (BrokenPipeError, ConnectionAbortedError, ConnectionResetError):
                return
            finally:
                if log_enabled:
                    print(f"GET {path}", file=sys.stderr, flush=True)

        def end_headers(self):
            self.send_header("Cache-Control", "no-store")
            super().end_headers()

    with ThreadingHTTPServer((host, int(port)), Handler) as server:
        thread = Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            yield f"http://{host}:{server.server_port}"
        finally:
            server.shutdown()
            thread.join()


def main() -> None:
    parser = argparse.ArgumentParser(description="访谈工作台样例服务器")
    parser.add_argument("site", nargs="?", default="dist", help="站点根目录（默认 dist）")
    parser.add_argument("--host", default=os.environ.get("LAB_HOST", "127.0.0.1"))
    parser.add_argument("--port", type=int, default=int(os.environ.get("LAB_PORT", "0")))
    args = parser.parse_args()
    with hosting(args.site, args.host, args.port) as url:
        print(url, flush=True)
        try:
            while True:
                import time

                time.sleep(3600)
        except KeyboardInterrupt:
            pass


if __name__ == "__main__":
    main()
