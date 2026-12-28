"""Shared test setup.

The RAG service fails closed without RAG_SERVICE_TOKEN, so the test suite
configures a token and sends it on every request, exactly like the Node backend.
"""
import os

os.environ.setdefault("RAG_SERVICE_TOKEN", "test-service-token")
os.environ.setdefault("ALLOW_DEGRADED_FALLBACK", "false")

from app.core.config import settings  # noqa: E402

settings.RAG_SERVICE_TOKEN = os.environ["RAG_SERVICE_TOKEN"]

SERVICE_TOKEN = settings.RAG_SERVICE_TOKEN
SERVICE_HEADERS = {"x-service-token": SERVICE_TOKEN}
