"""The backup provider: a doubt still gets answered when every Gemini model is busy."""
import json

import pytest

from app.api import router as rag_router
from app.services import gemini_service as gemini_service_module
from app.services.groq_service import GroqService, GroqServiceError


class BusyProviderError(Exception):
    """Stands in for a google.genai ClientError with an HTTP status."""

    def __init__(self, status=503):
        super().__init__(f"provider status {status}")
        self.code = status


class BusyModels:
    def __init__(self):
        self.models_tried = []

    def generate_content(self, model, contents):
        self.models_tried.append(model)
        raise BusyProviderError(503)


class BusyClient:
    def __init__(self):
        self.models = BusyModels()


class FakeGroq:
    """A working backup provider."""

    configured = True

    def __init__(self):
        self.prompts = []

    def complete_json(self, prompt, **kwargs):
        self.prompts.append(prompt)
        return json.dumps(
            {
                "answer": "OSMOSIS\nOsmosis is the movement of water across a semi-permeable membrane.",
                "key_takeaways": ["Water moves to the higher solute concentration."],
                "suggested_followups": ["What is reverse osmosis?"],
                "confidence": 0.86,
            }
        )


@pytest.fixture
def busy_gemini(monkeypatch):
    """Every Gemini model fails, and sleeps are skipped."""
    client = BusyClient()
    rag_router.gemini_service._client = client
    monkeypatch.setattr(gemini_service_module.time, "sleep", lambda *_: None)
    return client


def test_doubt_is_answered_by_the_backup_provider_when_gemini_is_busy(monkeypatch, busy_gemini):
    fake_groq = FakeGroq()
    monkeypatch.setattr(gemini_service_module, "GroqService", lambda: fake_groq)
    monkeypatch.setattr(rag_router.rag_pipeline, "retrieve", lambda **kwargs: [])

    response = rag_router_client().post(
        "/rag/ask-doubt",
        json={"user_id": "student-1", "query": "Define osmosis"},
    )

    assert response.status_code == 200
    body = response.json()
    assert "Osmosis is the movement of water" in body["answer"]
    assert body["answer_source"] == "ai"
    assert body["key_takeaways"] == ["Water moves to the higher solute concentration."]
    # Every Gemini model was tried before the backup was asked.
    assert len(set(busy_gemini.models.models_tried)) == len(rag_router.gemini_service._get_models_to_try())
    assert fake_groq.prompts and "Define osmosis" in fake_groq.prompts[0]


def test_an_image_doubt_is_not_sent_to_the_backup_provider(monkeypatch, busy_gemini):
    fake_groq = FakeGroq()
    monkeypatch.setattr(gemini_service_module, "GroqService", lambda: fake_groq)
    monkeypatch.setattr(rag_router.rag_pipeline, "retrieve", lambda **kwargs: [])

    response = rag_router_client().post(
        "/rag/ask-doubt",
        json={
            "user_id": "student-1",
            "query": "Solve this",
            "file_content": "aGVsbG8=",
            "file_name": "question.png",
            "file_type": "image/png",
        },
    )

    assert response.status_code == 503
    assert response.json()["detail"]["code"] == "AI_PROVIDER_UNAVAILABLE"
    assert fake_groq.prompts == []


def test_the_backup_provider_is_used_for_a_pdf_doubt(monkeypatch, busy_gemini):
    fake_groq = FakeGroq()
    monkeypatch.setattr(gemini_service_module, "GroqService", lambda: fake_groq)
    monkeypatch.setattr(rag_router.rag_pipeline, "retrieve", lambda **kwargs: [])
    monkeypatch.setattr(
        rag_router.rag_pipeline.loader,
        "load_pdf",
        lambda _: [{"page": 1, "text": "Osmosis is the movement of water."}],
    )

    response = rag_router_client().post(
        "/rag/ask-doubt",
        json={
            "user_id": "student-1",
            "query": "Summarize this page",
            "file_content": "JVBERi0xLjQ=",
            "file_name": "notes.pdf",
            "file_type": "application/pdf",
        },
    )

    assert response.status_code == 200
    assert "Osmosis is the movement of water" in response.json()["answer"]
    assert fake_groq.prompts, "the extracted PDF text is in the prompt"
    assert "Osmosis is the movement of water." in fake_groq.prompts[0]


def test_a_failing_backup_keeps_the_gemini_error(monkeypatch, busy_gemini):
    class BrokenGroq:
        configured = True

        def complete_json(self, prompt, **kwargs):
            raise GroqServiceError("AI_PROVIDER_UNAVAILABLE", "The backup AI service is temporarily unavailable.")

    monkeypatch.setattr(gemini_service_module, "GroqService", lambda: BrokenGroq())
    monkeypatch.setattr(rag_router.rag_pipeline, "retrieve", lambda **kwargs: [])

    response = rag_router_client().post(
        "/rag/ask-doubt",
        json={"user_id": "student-1", "query": "Define osmosis"},
    )

    assert response.status_code == 503
    assert response.json()["detail"]["code"] == "AI_PROVIDER_UNAVAILABLE"


def test_an_unconfigured_backup_is_skipped(monkeypatch, busy_gemini):
    class NotConfigured:
        configured = False

        def complete_json(self, prompt, **kwargs):  # pragma: no cover - must not run
            raise AssertionError("the backup provider must not be called without a key")

    monkeypatch.setattr(gemini_service_module, "GroqService", lambda: NotConfigured())
    monkeypatch.setattr(rag_router.rag_pipeline, "retrieve", lambda **kwargs: [])

    response = rag_router_client().post(
        "/rag/ask-doubt",
        json={"user_id": "student-1", "query": "Define osmosis"},
    )

    assert response.status_code == 503


def test_groq_service_walks_its_models_and_reports_a_failure(monkeypatch):
    calls = []

    class FakeResponse:
        def __init__(self, status, payload=None):
            self.status_code = status
            self._payload = payload or {}

        def json(self):
            return self._payload

    def fake_post(url, headers=None, json=None, timeout=None):
        calls.append(json["model"])
        if json["model"] == "busy-model":
            return FakeResponse(429)
        return FakeResponse(200, {"choices": [{"message": {"content": '{"answer": "ok"}'}}]})

    monkeypatch.setattr("app.services.groq_service.httpx.post", fake_post)
    monkeypatch.setattr(
        "app.services.groq_service.settings.GROQ_MODEL",
        "busy-model",
    )
    monkeypatch.setattr(
        "app.services.groq_service.settings.GROQ_FALLBACK_MODELS",
        "working-model",
    )

    service = GroqService(api_key="test-key")
    assert service.complete_json("prompt") == '{"answer": "ok"}'
    assert calls == ["busy-model", "working-model"]


def test_groq_service_raises_when_every_model_is_busy(monkeypatch):
    class FakeResponse:
        status_code = 429

        def json(self):
            return {}

    monkeypatch.setattr("app.services.groq_service.httpx.post", lambda *a, **k: FakeResponse())
    service = GroqService(api_key="test-key")

    with pytest.raises(GroqServiceError):
        service.complete_json("prompt")


def test_groq_service_raises_without_a_key():
    service = GroqService(api_key="")
    assert service.configured is False
    with pytest.raises(GroqServiceError):
        service.complete_json("prompt")


def rag_router_client():
    from fastapi.testclient import TestClient

    from app.main import app
    from tests.conftest import SERVICE_HEADERS

    client = TestClient(app)
    client.headers.update(SERVICE_HEADERS)
    return client
