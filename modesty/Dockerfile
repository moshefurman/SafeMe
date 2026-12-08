# Filter+ modesty engine: Python service, CPU only.
#
# Model weights are downloaded while the image is built, so the running
# container needs no outbound network and starts in a predictable time.

FROM python:3.12-slim

# OpenCV (pulled in by ultralytics and nudenet) needs these two at import time
RUN apt-get update \
 && apt-get install -y --no-install-recommends libgl1 libglib2.0-0 \
 && rm -rf /var/lib/apt/lists/*

WORKDIR /app

ENV PIP_NO_CACHE_DIR=1 \
    HF_HOME=/app/.hf \
    YOLO_CONFIG_DIR=/app/.yolo \
    PYTHONUNBUFFERED=1

RUN pip install torch==2.15.0 torchvision==0.29.2 --index-url https://download.pytorch.org/whl/cpu

COPY requirements-service.txt .
RUN pip install -r requirements-service.txt

COPY engine.py config.yaml probe.joblib yolov8n-pose.pt ./
COPY service ./service

# Fetch the CLIP weights now (and fail the build if anything is missing)
RUN python -c "from engine import ModestyEngine; e = ModestyEngine(); assert e.probe is not None"

RUN useradd --create-home runner && chown -R runner /app
USER runner

ENV HF_HUB_OFFLINE=1 PORT=8000
EXPOSE 8000

CMD ["sh", "-c", "uvicorn service.app:app --host 0.0.0.0 --port ${PORT}"]
