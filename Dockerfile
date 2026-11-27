# Chạy app trong Docker (Linux/Windows, dùng CPU):
#   docker build -t ghi-am .   &&   docker run -p 8765:8765 -p 8766:8766 -v ghi-am-data:/app/sessions ghi-am
FROM python:3.11-slim
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg openssl && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY . .
RUN python download_models.py
ENV HF_HUB_OFFLINE=1 PYTHONUNBUFFERED=1
EXPOSE 8765 8766
CMD ["python", "server.py"]
