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


# --------------------------------------------------------------------------
# Practice generation and mistake diagnosis use the same second provider.
# --------------------------------------------------------------------------


class QuizGroq:
    """A backup provider that builds a test with the same JSON contract."""

    configured = True

    def __init__(self, per_call=3):
        self.prompts = []
        self.calls = 0
        self.per_call = per_call

    def complete_json(self, prompt, **kwargs):
        self.calls += 1
        self.prompts.append(prompt)
        return json.dumps(
            {
                "questions": [
                    {
                        "question_text": f"Backup question {self.calls}.{index} on osmosis?",
                        "options": ["A", "B", "C", "D"],
                        "correct_answer": "B",
                        "explanation": "Water moves down its water-potential gradient.",
                        "subject": "Biology",
                        "chapter": "Transport in Plants",
                    }
                    for index in range(self.per_call)
                ]
            }
        )


class DiagnosisGroq:
    """A backup provider that writes a complete diagnosis."""

    configured = True

    def __init__(self):
        self.prompts = []

    def complete_json(self, prompt, **kwargs):
        self.prompts.append(prompt)
        return json.dumps(
            {
                "category": "careless",
                "confidence": 0.71,
                "reason": "Read the unit of potential difference as the unit of current.",
                "explanation": "Current is charge per second; volts measure potential difference.",
                "recommended_action": "Re-read the definitions of current and potential difference.",
                "practice_questions": [
                    {
                        "question_text": "Which formula defines electric current?",
                        "options": ["I = Q / t", "I = V / R"],
                        "correct_answer": "I = Q / t",
                        "explanation": "Current is the rate of flow of charge.",
                    }
                ],
            }
        )


def test_a_test_is_built_by_the_backup_provider_when_gemini_is_busy(monkeypatch, busy_gemini):
    fake_groq = QuizGroq(per_call=2)
    monkeypatch.setattr(gemini_service_module, "GroqService", lambda: fake_groq)

    response = rag_router_client().post(
        "/rag/generate-questions",
        json={
            "user_id": "student-1",
            "exam": "NEET",
            "class_level": "Class 12th",
            "subjects": ["Biology"],
            "chapters": {"Biology": "Transport in Plants"},
            "difficulty": "medium",
            "count": 5,
        },
    )

    assert response.status_code == 200
    questions = response.json()["questions"]
    # A short backup answer is topped up in another batch, not dropped.
    assert len(questions) == 5
    assert len({q["question_text"] for q in questions}) == 5
    assert all(len(q["options"]) == 4 for q in questions)
    assert all(q["correct_answer"] in q["options"] for q in questions)
    # The backup got the same prompt Gemini did: chapter boundary, exclusions.
    assert "Transport in Plants" in fake_groq.prompts[0]
    assert "PREVIOUSLY USED QUESTIONS TO AVOID" in fake_groq.prompts[0]
    # Every Gemini model was tried first.
    assert len(set(busy_gemini.models.models_tried)) == len(
        rag_router.gemini_service._get_models_to_try()
    )


def test_practice_questions_are_built_by_the_backup_provider(monkeypatch, busy_gemini):
    fake_groq = QuizGroq(per_call=3)
    monkeypatch.setattr(gemini_service_module, "GroqService", lambda: fake_groq)

    response = rag_router_client().post(
        "/rag/generate-practice",
        json={"user_id": "student-1", "topic": "Osmosis", "difficulty": "medium", "count": 3},
    )

    assert response.status_code == 200
    assert len(response.json()["practice_questions"]) == 3
    assert "Osmosis" in fake_groq.prompts[0]


def test_a_failed_backup_keeps_the_gemini_error_for_a_test(monkeypatch, busy_gemini):
    class BrokenGroq:
        configured = True

        def complete_json(self, prompt, **kwargs):
            raise GroqServiceError("AI_PROVIDER_UNAVAILABLE", "The backup AI service is temporarily unavailable.")

    monkeypatch.setattr(gemini_service_module, "GroqService", lambda: BrokenGroq())

    response = rag_router_client().post(
        "/rag/generate-questions",
        json={"user_id": "student-1", "subjects": ["Biology"], "chapters": {"Biology": "Cell"}, "count": 5},
    )

    assert response.status_code == 503
    assert response.json()["detail"]["code"] == "AI_PROVIDER_UNAVAILABLE"


def test_an_unusable_backup_answer_does_not_become_a_test(monkeypatch, busy_gemini):
    class ChattyGroq:
        configured = True

        def complete_json(self, prompt, **kwargs):
            return "Here are some questions I wrote instead of JSON."

    monkeypatch.setattr(gemini_service_module, "GroqService", lambda: ChattyGroq())

    response = rag_router_client().post(
        "/rag/generate-questions",
        json={"user_id": "student-1", "subjects": ["Biology"], "chapters": {"Biology": "Cell"}, "count": 5},
    )

    assert response.status_code == 503
    assert "questions" not in response.json()


def test_a_test_is_not_asked_of_an_unconfigured_backup(monkeypatch, busy_gemini):
    class NotConfigured:
        configured = False

        def complete_json(self, prompt, **kwargs):  # pragma: no cover - must not run
            raise AssertionError("the backup provider must not be called without a key")

    monkeypatch.setattr(gemini_service_module, "GroqService", lambda: NotConfigured())

    response = rag_router_client().post(
        "/rag/generate-questions",
        json={"user_id": "student-1", "subjects": ["Biology"], "chapters": {"Biology": "Cell"}, "count": 5},
    )

    assert response.status_code == 503


def test_a_mistake_is_diagnosed_by_the_backup_provider(monkeypatch, busy_gemini):
    fake_groq = DiagnosisGroq()
    monkeypatch.setattr(gemini_service_module, "GroqService", lambda: fake_groq)
    monkeypatch.setattr(rag_router.rag_pipeline, "retrieve", lambda **kwargs: [])

    response = rag_router_client().post(
        "/rag/analyze-mistake",
        json={
            "user_id": "student-1",
            "mistake": {
                "question": "What is the unit of electric current?",
                "student_answer": "Volt",
                "correct_answer": "Ampere",
                "topic": "Current Electricity",
                "subject": "Physics",
                "chapter": "Current Electricity",
            },
        },
    )

    assert response.status_code == 200
    body = response.json()
    assert body["category"] == "careless"
    assert body["reason"].startswith("Read the unit of potential difference")
    assert body["practice_questions"][0]["correct_answer"] == "I = Q / t"
    assert "What is the unit of electric current?" in fake_groq.prompts[0]


def test_a_failing_backup_leaves_the_mistake_failed(monkeypatch, busy_gemini):
    class BrokenGroq:
        configured = True

        def complete_json(self, prompt, **kwargs):
            raise GroqServiceError("AI_PROVIDER_UNAVAILABLE", "The backup AI service is temporarily unavailable.")

    monkeypatch.setattr(gemini_service_module, "GroqService", lambda: BrokenGroq())
    monkeypatch.setattr(rag_router.rag_pipeline, "retrieve", lambda **kwargs: [])

    response = rag_router_client().post(
        "/rag/analyze-mistake",
        json={
            "user_id": "student-1",
            "mistake": {
                "question": "What is the unit of electric current?",
                "student_answer": "Volt",
                "correct_answer": "Ampere",
            },
        },
    )

    assert response.status_code == 503
    assert response.json()["detail"]["code"] == "AI_PROVIDER_UNAVAILABLE"


def test_an_incomplete_backup_diagnosis_is_not_stored(monkeypatch, busy_gemini):
    class HalfGroq:
        configured = True

        def complete_json(self, prompt, **kwargs):
            # No reason, no explanation, no action: an invented diagnosis would
            # be worse than none, so this must not pass validation.
            return json.dumps({"category": "careless", "confidence": 0.6})

    monkeypatch.setattr(gemini_service_module, "GroqService", lambda: HalfGroq())
    monkeypatch.setattr(rag_router.rag_pipeline, "retrieve", lambda **kwargs: [])

    response = rag_router_client().post(
        "/rag/analyze-mistake",
        json={
            "user_id": "student-1",
            "mistake": {
                "question": "What is the unit of electric current?",
                "student_answer": "Volt",
                "correct_answer": "Ampere",
            },
        },
    )

    assert response.status_code == 503
    assert "reason" not in response.json()


def test_the_backup_call_is_bounded_by_what_is_left_of_the_request(monkeypatch, busy_gemini):
    seen = {}

    class RecordingGroq:
        configured = True

        def complete_json(self, prompt, **kwargs):
            seen.update(kwargs)
            return json.dumps({"questions": []})

    monkeypatch.setattr(gemini_service_module, "GroqService", lambda: RecordingGroq())

    rag_router_client().post(
        "/rag/generate-questions",
        json={"user_id": "student-1", "subjects": ["Biology"], "chapters": {"Biology": "Cell"}, "count": 3},
    )

    assert 0 < seen["timeout_seconds"] <= gemini_service_module.QUIZ_BACKUP_TIMEOUT_SECONDS
    assert seen["max_tokens"] == gemini_service_module.QUIZ_BACKUP_MAX_TOKENS_PER_QUESTION * 3


def test_the_backup_is_skipped_when_the_request_budget_is_gone(monkeypatch, busy_gemini):
    class MustNotRun:
        configured = True

        def complete_json(self, prompt, **kwargs):  # pragma: no cover - must not run
            raise AssertionError("no time is left in the request for the backup provider")

    monkeypatch.setattr(gemini_service_module, "GroqService", lambda: MustNotRun())
    # Nothing left of the Node API's window: asking the backup would only
    # overrun it, so the Gemini error stands and the curated bank takes over.
    monkeypatch.setattr(gemini_service_module, "NODE_AI_REQUEST_TIMEOUT_SECONDS", 5.0)

    response = rag_router_client().post(
        "/rag/generate-questions",
        json={"user_id": "student-1", "subjects": ["Biology"], "chapters": {"Biology": "Cell"}, "count": 3},
    )

    assert response.status_code == 503
