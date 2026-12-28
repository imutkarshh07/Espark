import base64
import pytest
from fastapi.testclient import TestClient
from app.main import app
from app.core.vector_store import ChromaVectorStore
from app.api import router as rag_router
from app.services.gemini_service import GeminiService, GeminiServiceError
from app.storage.document_store import StorageError

from tests.conftest import SERVICE_HEADERS, SERVICE_TOKEN  # noqa: E402

client = TestClient(app)
client.headers.update(SERVICE_HEADERS)


def test_health_check():
    response = client.get("/health")
    assert response.status_code == 200
    data = response.json()
    assert data["status"] in {"ok", "degraded"}
    assert data["version"] == "1.0.0"
    assert "service" in data
    assert isinstance(data["gemini_key_configured"], bool)
    # The health payload must name the backends actually in use.
    assert data["vector_store"] in {"chromadb", "supabase-pgvector", "in-memory-fallback"}
    assert "embedding_backend" in data
    assert data["degraded"] == (data["status"] == "degraded")


def test_vector_store_tenant_isolation():
    store = ChromaVectorStore(persist_directory="./data/test_chroma", collection_name="test_isolation")

    # Add chunk for User A
    store.add_documents(
        texts=["User A private physics notes on Newton's laws"],
        embeddings=[[0.1] * 384],
        metadatas=[{"user_id": "user_a", "document_id": "doc_a", "subject": "Physics"}],
        ids=["chunk_a_1"]
    )

    # Add chunk for User B
    store.add_documents(
        texts=["User B confidential biology notes on genetics and alleles"],
        embeddings=[[0.1] * 384],
        metadatas=[{"user_id": "user_b", "document_id": "doc_b", "subject": "Biology"}],
        ids=["chunk_b_1"]
    )

    # Query as User A: User A must NEVER see User B's chunk
    results_a = store.query(
        query_embedding=[0.1] * 384,
        user_id="user_a",
        top_k=5
    )
    for hit in results_a:
        assert hit["metadata"]["user_id"] == "user_a"
        assert hit["metadata"]["document_id"] != "doc_b"

    # Query as User B: User B must NEVER see User A's chunk
    results_b = store.query(
        query_embedding=[0.1] * 384,
        user_id="user_b",
        top_k=5
    )
    for hit in results_b:
        assert hit["metadata"]["user_id"] == "user_b"
        assert hit["metadata"]["document_id"] != "doc_a"


class _RecordingStore:
    backend = "test-store"

    def __init__(self):
        self.rows = []

    def add_documents(self, texts, embeddings, metadatas, ids):
        for text, emb, meta, doc_id in zip(texts, embeddings, metadatas, ids):
            self.rows.append({"id": doc_id, "text": text, "metadata": meta})

    def count_document_chunks(self, user_id, document_id):
        return sum(
            1 for r in self.rows
            if r["metadata"]["user_id"] == user_id
            and r["metadata"]["document_id"] == document_id
        )


def test_process_document_indexes_the_stored_file(monkeypatch):
    store = _RecordingStore()
    monkeypatch.setattr(rag_router.rag_pipeline, "vector_store", store)
    monkeypatch.setattr(
        rag_router.rag_pipeline.embedder, "embed_texts", lambda texts: [[0.1] * 384 for _ in texts]
    )
    body = (
        "Ohm's law states V = I R for an ohmic conductor at constant temperature. "
        "Resistivity depends on the material and on temperature."
    ).encode("utf-8")
    monkeypatch.setattr(rag_router.rag_pipeline.document_store, "fetch", lambda path: body)

    response = client.post(
        "/rag/process-document",
        json={
            "user_id": "student_test_1",
            "document_id": "doc_test_1",
            "storage_path": "student_test_1/doc_test_1/current-electricity.txt",
            "file_name": "current-electricity.txt",
            "mime_type": "text/plain",
            "subject": "Physics",
            "chapter": "Current Electricity",
        },
    )

    assert response.status_code == 200, response.text
    data = response.json()
    assert data["status"] == "completed"
    assert data["chunks_indexed"] == len(store.rows) > 0
    indexed = " ".join(row["text"] for row in store.rows)
    assert "Ohm's law" in indexed and "Resistivity" in indexed
    assert data["characters"] == len(body.decode("utf-8"))


def test_process_document_reports_a_missing_stored_file(monkeypatch):
    def missing(path):
        raise StorageError("Stored file not found at 'x'.", 422)

    monkeypatch.setattr(rag_router.rag_pipeline.document_store, "fetch", missing)

    response = client.post(
        "/rag/process-document",
        json={
            "user_id": "student_test_1",
            "document_id": "doc_missing",
            "storage_path": "student_test_1/doc_missing/gone.pdf",
            "file_name": "gone.pdf",
        },
    )

    assert response.status_code == 422
    assert "not found" in response.json()["detail"].lower()


def test_process_document_rejects_a_document_without_text(monkeypatch):
    monkeypatch.setattr(
        rag_router.rag_pipeline.document_store, "fetch", lambda path: b"%PDF-1.4 empty"
    )

    response = client.post(
        "/rag/process-document",
        json={
            "user_id": "student_test_1",
            "document_id": "doc_scan",
            "storage_path": "student_test_1/doc_scan/scan.pdf",
            "file_name": "scan.pdf",
            "mime_type": "application/pdf",
        },
    )

    assert response.status_code == 422
    assert response.json()["detail"]


def test_mistake_analyzer_endpoint_returns_the_model_diagnosis(monkeypatch):
    monkeypatch.setattr(rag_router.rag_pipeline, "retrieve", lambda **kwargs: [])

    def fake_diagnosis(**kwargs):
        return {
            "category": "memory",
            "confidence": 0.86,
            "reason": "Confused km/h with km/s for the speed of light.",
            "explanation": "The correct unit is km/s; km/h is 3600 times smaller.",
            "recommended_action": "Drill SI unit conversions.",
            "practice_questions": [],
        }

    monkeypatch.setattr(
        rag_router.gemini_service, "analyze_mistake_with_context", fake_diagnosis
    )

    payload = {
        "user_id": "student_test_1",
        "document_ids": [],
        "mistake": {
            "question": "What is the speed of light in vacuum?",
            "student_answer": "300,000 km/h",
            "correct_answer": "300,000 km/s",
            "topic": "Electromagnetism",
            "subject": "Physics",
            "chapter": "Light",
        },
    }
    response = client.post("/rag/analyze-mistake", json=payload)

    assert response.status_code == 200, response.text
    data = response.json()
    assert data["category"] == "memory"
    assert data["reason"] == "Confused km/h with km/s for the speed of light."


def test_mistake_analyzer_endpoint_surfaces_ai_failures(monkeypatch):
    monkeypatch.setattr(rag_router.rag_pipeline, "retrieve", lambda **kwargs: [])

    def raise_unavailable(**kwargs):
        raise GeminiServiceError(
            503,
            "AI_PROVIDER_NOT_CONFIGURED",
            "The AI diagnosis service is not configured.",
        )

    monkeypatch.setattr(
        rag_router.gemini_service, "analyze_mistake_with_context", raise_unavailable
    )

    response = client.post(
        "/rag/analyze-mistake",
        json={
            "user_id": "student_test_1",
            "mistake": {
                "question": "Q",
                "student_answer": "A",
                "correct_answer": "B",
            },
        },
    )

    assert response.status_code == 503
    assert response.json()["detail"]["code"] == "AI_PROVIDER_NOT_CONFIGURED"


def test_service_token_is_required():
    anonymous = TestClient(app)
    response = anonymous.post("/rag/query", json={"user_id": "u", "query": "osmosis"})
    assert response.status_code == 401
    assert "token" in response.json()["detail"].lower()


def test_service_token_rejects_a_wrong_token():
    wrong = TestClient(app)
    response = wrong.post(
        "/rag/query",
        json={"user_id": "u", "query": "osmosis"},
        headers={"x-service-token": "nope"},
    )
    assert response.status_code == 401


def test_ask_doubt_rejects_empty_question():
    response = client.post("/rag/ask-doubt", json={"user_id": "student-1", "query": " "})
    assert response.status_code == 422


def test_ask_doubt_rejects_invalid_base64_attachment(monkeypatch):
    monkeypatch.setattr(rag_router.rag_pipeline, "retrieve", lambda **kwargs: [])
    response = client.post(
        "/rag/ask-doubt",
        json={
            "user_id": "student-1",
            "query": "What is shown?",
            "file_content": "not-base64!",
            "file_name": "question.png",
            "file_type": "image/png",
        },
    )
    assert response.status_code == 400
    assert response.json()["detail"] == "Attachment data is not valid base64."


@pytest.mark.parametrize(
    "payload",
    [
        {"query": "Explain osmosis", "subject": "Biology"},
        {"query": "Explain osmosis", "subject": "Auto-Detect"},
        {
            "query": "What is shown?",
            "file_content": "aGVsbG8=",
            "file_name": "gallery.png",
            "file_type": "image/png",
        },
        {
            "query": "What is shown?",
            "file_content": "aGVsbG8=",
            "file_name": "camera.jpg",
            "file_type": "image/jpeg",
        },
        {
            "query": "Summarize this page",
            "file_content": "JVBERi0xLjQ=",
            "file_name": "notes.pdf",
            "file_type": "application/pdf",
        },
    ],
)
def test_ask_doubt_forwards_text_subject_and_attachments(monkeypatch, payload):
    captured = {}
    monkeypatch.setattr(rag_router.rag_pipeline, "retrieve", lambda **kwargs: [])

    def fake_solve_doubt(**kwargs):
        captured.update(kwargs)
        return {
            "answer": "Genuine generated answer from the test model.",
            "key_takeaways": [],
            "suggested_followups": [],
            "confidence": 0.9,
        }

    monkeypatch.setattr(rag_router.gemini_service, "solve_doubt", fake_solve_doubt)
    if payload.get("file_type") == "application/pdf":
        monkeypatch.setattr(
            rag_router.rag_pipeline.loader,
            "load_pdf",
            lambda _: [{"page": 1, "text": "Test PDF text"}],
        )

    response = client.post(
        "/rag/ask-doubt",
        json={"user_id": "student-1", **payload},
    )

    assert response.status_code == 200
    assert response.json()["answer"] == "Genuine generated answer from the test model."
    assert captured["query"] == payload["query"]
    if payload.get("file_content"):
        assert captured["file_bytes"] == base64.b64decode(payload["file_content"])
        assert captured["file_mime_type"] == payload["file_type"]


def test_ask_doubt_returns_provider_configuration_error(monkeypatch):
    monkeypatch.setattr(rag_router.rag_pipeline, "retrieve", lambda **kwargs: [])

    def raise_not_configured(**kwargs):
        raise GeminiServiceError(
            503,
            "AI_PROVIDER_NOT_CONFIGURED",
            "The AI service is not configured. Please contact support.",
        )

    monkeypatch.setattr(rag_router.gemini_service, "solve_doubt", raise_not_configured)
    response = client.post(
        "/rag/ask-doubt",
        json={"user_id": "student-1", "query": "Explain osmosis"},
    )

    assert response.status_code == 503
    assert response.json()["detail"]["code"] == "AI_PROVIDER_NOT_CONFIGURED"
