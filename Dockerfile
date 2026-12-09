# 访谈工作台 · 一键启动镜像（仅需 Python 标准库）
FROM python:3.12-slim

WORKDIR /app
COPY lab.py ./
COPY dist ./dist

ENV LAB_HOST=0.0.0.0 LAB_PORT=8000
EXPOSE 8000
CMD ["python", "lab.py"]
