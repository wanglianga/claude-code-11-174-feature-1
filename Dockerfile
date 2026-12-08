# 研究工作台（访谈笔记导出）一键启动镜像
# 仅依赖 Python 标准库，无需安装任何包。
FROM python:3.12-slim

WORKDIR /app
COPY lab.py ./
COPY dist ./dist

# 容器内监听固定端口；本地直跑默认仍是 127.0.0.1 + 随机端口（见 README）
ENV LAB_HOST=0.0.0.0 LAB_PORT=8000
EXPOSE 8000

CMD ["python", "lab.py", "dist"]
