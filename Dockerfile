FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    ULTRALYTICS_OFFLINE=1 \
    YOLO_OFFLINE=1

RUN apt-get update && apt-get install -y --no-install-recommends \
    libgl1 libglib2.0-0 && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

COPY backend ./backend
COPY frontend ./frontend
COPY models ./models
COPY sample_data ./sample_data

EXPOSE 8020
CMD ["uvicorn", "backend.app.main:app", "--host", "0.0.0.0", "--port", "8020"]
