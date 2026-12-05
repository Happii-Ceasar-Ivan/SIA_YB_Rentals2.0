FROM python:3.12-slim
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 PIP_NO_CACHE_DIR=1
WORKDIR /app
COPY requirements.txt .
RUN pip install -r requirements.txt
COPY shared ./shared
COPY rules ./rules
COPY db ./db
COPY services/booking ./booking
COPY services/billing ./billing
COPY services/mock_gateway ./mock_gateway
COPY services/notification ./notification
COPY services/gateway ./gateway
COPY services/customer ./customer
COPY services/fleet ./fleet
COPY services/rental ./rental
COPY services/reporting ./reporting
# Run as an unprivileged user, never root.
RUN useradd --system --uid 10001 --no-create-home app
USER app
