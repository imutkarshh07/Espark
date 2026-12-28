import json
import tempfile
import unittest
from unittest.mock import patch

from app.core.vector_store import ChromaVectorStore
from app.rag.chunker import TextChunker
from app.rag.document_loader import DocumentReadError, PDFDocumentLoader
from app.rag.pipeline import IngestionError, RAGPipeline
from app.services import gemini_service as gemini_service_module
from app.services.gemini_service import GeminiService, GeminiServiceError


class TestRAGMicroservice(unittest.TestCase):
    def test_chunker(self):
        chunker = TextChunker(chunk_size=10, chunk_overlap=2)
        pages = [
            {"page": 1, "text": "Newton's first law of motion states that an object remains at rest unless acted upon."}
        ]
        metadata = {"user_id": "u1", "document_id": "d1"}
        chunks = chunker.chunk_document(pages, metadata)
        self.assertTrue(len(chunks) > 0)
        self.assertEqual(chunks[0]["metadata"]["user_id"], "u1")
        self.assertEqual(chunks[0]["metadata"]["page"], 1)
        # chunk_index is what the Supabase vector store stores per row
        self.assertEqual(chunks[0]["metadata"]["chunk_index"], 0)
        self.assertIn("Newton", chunks[0]["text"])

    def test_vector_store_isolation(self):
        tmpdir = tempfile.mkdtemp(prefix="espark-chroma-")
        store = ChromaVectorStore(persist_directory=tmpdir, collection_name="test_isolation_unit")

        # User A document
        store.add_documents(
            texts=["User A private chemistry notes"],
            embeddings=[[0.05] * 384],
            metadatas=[{"user_id": "user_a", "document_id": "chem_a"}],
            ids=["chunk_a_1"]
        )

        # User B document
        store.add_documents(
            texts=["User B confidential history essay"],
            embeddings=[[0.05] * 384],
            metadatas=[{"user_id": "user_b", "document_id": "hist_b"}],
            ids=["chunk_b_1"]
        )

        # Query as User A
        hits_a = store.query(query_embedding=[0.05] * 384, user_id="user_a")
        for hit in hits_a:
            self.assertEqual(hit["metadata"]["user_id"], "user_a")
            self.assertNotEqual(hit["metadata"]["document_id"], "hist_b")

        # Query as User B
        hits_b = store.query(query_embedding=[0.05] * 384, user_id="user_b")
        for hit in hits_b:
            self.assertEqual(hit["metadata"]["user_id"], "user_b")
            self.assertNotEqual(hit["metadata"]["document_id"], "chem_a")

    def test_mistake_diagnosis_requires_configured_ai(self):
        service = GeminiService(api_key="")
        service._client = None

        with self.assertRaises(GeminiServiceError) as raised:
            service.analyze_mistake_with_context(
                question="Calculate force with mass 2kg and acceleration 3m/s^2",
                student_answer="5 N",
                correct_answer="6 N",
                topic="Newtonian Mechanics",
                context_chunks=["F = m * a"],
            )

        self.assertEqual(raised.exception.status_code, 503)
        self.assertEqual(raised.exception.code, "AI_PROVIDER_NOT_CONFIGURED")

    def test_mistake_diagnosis_rejects_incomplete_model_output(self):
        """A half-formed model answer must fail, never be topped up with template text."""
        service = GeminiService(model="gemini-test-configured")

        class FakeModels:
            def generate_content(self, model, contents):
                return type("Response", (), {
                    "text": json.dumps({"category": "conceptual", "confidence": 0.8})
                })()

        class FakeClient:
            models = FakeModels()

        service._client = FakeClient()

        with self.assertRaises(GeminiServiceError) as raised:
            service.analyze_mistake_with_context(
                question="Q",
                student_answer="A",
                correct_answer="B",
                topic="T",
                context_chunks=[],
            )

        self.assertEqual(raised.exception.code, "AI_PROVIDER_INVALID_RESPONSE")

    def test_mistake_diagnosis_returns_model_reason_verbatim(self):
        service = GeminiService(model="gemini-test-configured")
        payload = {
            "category": "calculation",
            "confidence": 0.91,
            "reason": "Multiplied mass by acceleration then subtracted one newton.",
            "explanation": "F = m x a gives 6 N; the answer 5 N drops one newton.",
            "recommended_action": "Redo unit-carrying multiplication drills.",
            "practice_questions": [
                {
                    "question_text": "A 4 kg body accelerates at 2 m/s^2. Net force?",
                    "options": ["2 N", "6 N", "8 N", "16 N"],
                    "correct_answer": "8 N",
                    "explanation": "F = m x a = 8 N.",
                }
            ],
        }

        class FakeModels:
            def generate_content(self, model, contents):
                return type("Response", (), {"text": json.dumps(payload)})()

        class FakeClient:
            models = FakeModels()

        service._client = FakeClient()
        result = service.analyze_mistake_with_context(
            question="Q",
            student_answer="5 N",
            correct_answer="6 N",
            topic="Newtonian Mechanics",
            context_chunks=["F = m * a"],
        )

        self.assertEqual(result["reason"], payload["reason"])
        self.assertEqual(result["category"], "calculation")
        self.assertEqual(result["confidence"], 0.91)
        self.assertEqual(result["practice_questions"][0]["correct_answer"], "8 N")

    def test_document_loader_reads_text_and_rejects_empty_documents(self):
        loader = PDFDocumentLoader()
        pages = loader.extract_pages(
            "Newton's second law: F = m a.\n\nMomentum is conserved.".encode("utf-8"),
            file_name="notes.txt",
            mime_type="text/plain",
        )
        self.assertEqual(pages[0]["page"], 1)
        self.assertIn("Newton", pages[0]["text"])

        with self.assertRaises(DocumentReadError):
            loader.extract_pages(b"", file_name="empty.txt")

        with self.assertRaises(DocumentReadError):
            loader.extract_pages(b"binary", file_name="slides.pptx")

    def test_ingestion_indexes_the_real_document_text(self):
        class RecordingStore:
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

        store = RecordingStore()
        pipeline = RAGPipeline.__new__(RAGPipeline)
        pipeline.loader = PDFDocumentLoader()
        pipeline.chunker = TextChunker(chunk_size=50, chunk_overlap=10)
        pipeline.vector_store = store

        class FakeEmbedder:
            backend = "fake-embedder"
            dimension = 3

            def embed_texts(self, texts):
                return [[0.1, 0.2, 0.3] for _ in texts]

        pipeline.embedder = FakeEmbedder()

        body = (
            "Photosynthesis converts light energy into chemical energy. "
            "Chlorophyll absorbs light in the blue and red bands. "
            "The Calvin cycle fixes carbon dioxide into glucose."
        )
        result = pipeline.ingest_document(
            data=body.encode("utf-8"),
            user_id="user-1",
            document_id="doc-1",
            file_name="photosynthesis.txt",
            subject="Biology",
            chapter="Photosynthesis",
        )

        self.assertEqual(result["status"], "completed")
        self.assertEqual(result["chunks_indexed"], len(store.rows))
        indexed_text = " ".join(r["text"] for r in store.rows)
        for phrase in ["Photosynthesis", "Chlorophyll", "Calvin cycle"]:
            self.assertIn(phrase, indexed_text)

        with self.assertRaises(IngestionError):
            pipeline.ingest_document(
                data=b"",
                user_id="user-1",
                document_id="doc-2",
                file_name="blank.pdf",
            )

    def test_quiz_generation_still_uses_configured_model(self):
        service = GeminiService(model="gemini-test-configured")
        generated_question = {
            "question_text": "Which process moves water across a selectively permeable membrane?",
            "options": ["Osmosis", "Diffusion", "Active transport", "Filtration"],
            "correct_answer": "Osmosis",
            "explanation": "Osmosis is the movement of water across a selectively permeable membrane.",
            "subject": "Biology",
            "chapter": "Cell Transport",
        }

        class FakeModels:
            calls = []

            def generate_content(self, **kwargs):
                self.calls.append(kwargs)
                return type("Response", (), {
                    "text": json.dumps({"questions": [generated_question]})
                })()

        class FakeClient:
            models = FakeModels()

        service._client = FakeClient()
        questions = service.generate_quiz_questions(
            exam="NEET",
            class_level="12",
            subjects=["Biology"],
            chapters={"Biology": "Cell Transport"},
            subtopic=None,
            difficulty="easy",
            count=1,
        )

        self.assertEqual(len(questions), 1)
        self.assertEqual(questions[0]["correct_answer"], "Osmosis")
        self.assertEqual(service._client.models.calls[0]["model"], "gemini-test-configured")

    def test_solve_doubt(self):
        service = GeminiService()
        class FakeModels:
            def generate_content(self, model, contents):
                self.model = model
                self.contents = contents
                return type("Response", (), {
                    "text": '{"answer":"Osmosis is water movement through a selectively permeable membrane.","key_takeaways":["Water moves down its water potential gradient."],"suggested_followups":["What is a hypertonic solution?"],"confidence":0.97}'
                })()

        class FakeClient:
            models = FakeModels()

        service._client = FakeClient()
        result = service.solve_doubt(
            query="Explain osmosis",
            subject="Auto-Detect",
            chapter="General",
        )
        self.assertIn("selectively permeable membrane", result["answer"])
        self.assertEqual(len(result["key_takeaways"]), 1)
        self.assertEqual(len(result["suggested_followups"]), 1)
        self.assertIn("infer it from the question", service._client.models.contents[0])

    def test_solve_doubt_requires_configured_ai(self):
        service = GeminiService()
        service._client = None

        with self.assertRaises(GeminiServiceError) as raised:
            service.solve_doubt(query="Explain osmosis")

        self.assertEqual(raised.exception.status_code, 503)
        self.assertEqual(raised.exception.code, "AI_PROVIDER_NOT_CONFIGURED")

    def test_solve_doubt_maps_provider_timeout(self):
        service = GeminiService()

        class FailingModels:
            def generate_content(self, model, contents):
                raise TimeoutError("provider timed out")

        class FakeClient:
            models = FailingModels()

        service._client = FakeClient()
        with patch("app.services.gemini_service.time.sleep"):
            with self.assertRaises(GeminiServiceError) as raised:
                service.solve_doubt(query="Explain osmosis")

        self.assertEqual(raised.exception.status_code, 504)
        self.assertEqual(raised.exception.code, "AI_PROVIDER_TIMEOUT")

    def test_doubt_retries_transient_provider_error_then_succeeds(self):
        service = GeminiService(model="gemini-test-configured")

        class ProviderError(Exception):
            code = 503

        class FakeModels:
            calls = 0
            models_used = []

            def generate_content(self, model, contents):
                self.calls += 1
                self.models_used.append(model)
                if self.calls == 1:
                    raise ProviderError("temporarily unavailable")
                return "generated response"

        class FakeClient:
            models = FakeModels()

        service._client = FakeClient()
        with patch("app.services.gemini_service.time.sleep"):
            response = service._generate_doubt_content(["question"])

        self.assertEqual(response, "generated response")
        self.assertEqual(service._client.models.calls, 2)
        self.assertEqual(
            service._client.models.models_used,
            ["gemini-test-configured", "gemini-test-configured"],
        )

    def test_model_fallback_list_contains_only_supported_multimodal_flash_models(self):
        service = GeminiService(model="gemini-test-configured")

        self.assertEqual(
            service._get_models_to_try(),
            [
                "gemini-test-configured",
                "gemini-flash-latest",
                "gemini-3-flash-preview",
                "gemini-3.5-flash",
                "gemini-3.1-flash-lite",
                "gemini-flash-lite-latest",
            ],
        )
        self.assertEqual(
            GeminiService(model="gemini-flash-latest")._get_models_to_try(),
            [
                "gemini-flash-latest",
                "gemini-3-flash-preview",
                "gemini-3.5-flash",
                "gemini-3.1-flash-lite",
                "gemini-flash-lite-latest",
            ],
        )
        # The provider now answers 404 for this one on newer keys.
        self.assertNotIn("gemini-2.5-flash", service._get_models_to_try())

    def test_doubt_switches_models_on_not_found_without_retrying_missing_model(self):
        service = GeminiService(model="gemini-test-missing")

        class ModelNotFoundError(Exception):
            code = 404

        class FakeModels:
            models_used = []

            def generate_content(self, model, contents):
                self.models_used.append(model)
                if model == "gemini-test-missing":
                    raise ModelNotFoundError("model not found")
                return "fallback response"

        class FakeClient:
            models = FakeModels()

        service._client = FakeClient()
        response = service._generate_doubt_content(["question"])

        self.assertEqual(response, "fallback response")
        self.assertEqual(
            service._client.models.models_used,
            ["gemini-test-missing", "gemini-flash-latest"],
        )

    def test_doubt_model_fallback_preserves_image_and_pdf_attachments(self):
        class ModelNotFoundError(Exception):
            code = 404

        for mime_type, file_bytes in (
            ("image/png", b"image bytes"),
            ("application/pdf", b"%PDF-1.4"),
        ):
            with self.subTest(mime_type=mime_type):
                service = GeminiService(model="gemini-test-missing")

                class FakeModels:
                    calls = []

                    def generate_content(self, model, contents):
                        self.calls.append((model, contents))
                        if model == "gemini-test-missing":
                            raise ModelNotFoundError("model not found")
                        return type("Response", (), {
                            "text": json.dumps({
                                "answer": "Generated attachment explanation.",
                                "key_takeaways": [],
                                "suggested_followups": [],
                                "confidence": 0.9,
                            })
                        })()

                class FakeClient:
                    models = FakeModels()

                service._client = FakeClient()
                result = service.solve_doubt(
                    query="Explain this attachment",
                    file_bytes=file_bytes,
                    file_mime_type=mime_type,
                )

                self.assertIn("Generated attachment explanation", result["answer"])
                self.assertEqual(len(service._client.models.calls), 2)
                fallback_contents = service._client.models.calls[1][1]
                self.assertEqual(fallback_contents[1].inline_data.mime_type, mime_type)
                self.assertEqual(fallback_contents[1].inline_data.data, file_bytes)

    def test_doubt_tries_next_model_after_each_model_returns_not_found(self):
        service = GeminiService(model="gemini-test-missing")

        class ModelNotFoundError(Exception):
            code = 404

        class FakeModels:
            models_used = []

            def generate_content(self, model, contents):
                self.models_used.append(model)
                raise ModelNotFoundError("model not found")

        class FakeClient:
            models = FakeModels()

        service._client = FakeClient()
        with self.assertRaises(GeminiServiceError) as raised:
            service._generate_doubt_content(["question"])

        self.assertEqual(raised.exception.status_code, 503)
        self.assertEqual(raised.exception.code, "AI_MODEL_UNAVAILABLE")
        self.assertEqual(service._client.models.models_used, service._get_models_to_try())

    def test_doubt_does_not_retry_invalid_provider_request(self):
        service = GeminiService()

        class ProviderError(Exception):
            code = 400

        class FakeModels:
            calls = 0

            def generate_content(self, model, contents):
                self.calls += 1
                raise ProviderError("invalid request")

        class FakeClient:
            models = FakeModels()

        service._client = FakeClient()
        with patch("app.services.gemini_service.time.sleep") as sleep:
            with self.assertRaises(GeminiServiceError) as raised:
                service._generate_doubt_content(["question"])

        self.assertEqual(raised.exception.status_code, 400)
        self.assertEqual(raised.exception.code, "AI_PROVIDER_INVALID_REQUEST")
        self.assertEqual(service._client.models.calls, 1)
        sleep.assert_not_called()

    def test_doubt_tries_every_model_before_giving_up(self):
        service = GeminiService()

        class ProviderError(Exception):
            code = 503

        class FakeModels:
            def __init__(self):
                self.models_tried = []

            def generate_content(self, model, contents):
                self.models_tried.append(model)
                raise ProviderError("temporarily unavailable")

        class FakeClient:
            def __init__(self):
                self.models = FakeModels()

        service._client = FakeClient()
        with patch("app.services.gemini_service.time.sleep"):
            with self.assertRaises(GeminiServiceError) as raised:
                service._generate_doubt_content(["question"])

        self.assertEqual(raised.exception.status_code, 503)
        self.assertEqual(raised.exception.code, "AI_PROVIDER_UNAVAILABLE")
        # One busy model must not fail the doubt: every fallback is tried, each
        # with its own attempts.
        expected_models = service._get_models_to_try()
        self.assertEqual(
            sorted(set(service._client.models.models_tried)),
            sorted(set(expected_models)),
        )
        self.assertEqual(
            len(service._client.models.models_tried),
            len(expected_models) * gemini_service_module.DOUBT_MAX_ATTEMPTS_PER_MODEL,
        )

    def test_doubt_retries_rate_limit_and_maps_exhaustion(self):
        service = GeminiService()

        class ProviderError(Exception):
            code = 429

        class FakeModels:
            def __init__(self):
                self.calls = 0

            def generate_content(self, model, contents):
                self.calls += 1
                raise ProviderError("rate limited")

        class FakeClient:
            def __init__(self):
                self.models = FakeModels()

        service._client = FakeClient()
        with patch("app.services.gemini_service.time.sleep"):
            with self.assertRaises(GeminiServiceError) as raised:
                service._generate_doubt_content(["question"])

        # A rate limit stays a 429 with its own code so the client can show a
        # wait time; the Node API turns it into a plain busy sentence.
        self.assertEqual(raised.exception.status_code, 429)
        self.assertEqual(raised.exception.code, "AI_PROVIDER_RATE_LIMITED")
        self.assertEqual(
            service._client.models.calls,
            len(service._get_models_to_try()) * gemini_service_module.DOUBT_MAX_ATTEMPTS_PER_MODEL,
        )

    def test_doubt_maps_upstream_gateway_timeout(self):
        service = GeminiService()

        class ProviderError(Exception):
            code = 504

        class FakeModels:
            def generate_content(self, model, contents):
                raise ProviderError("gateway timeout")

        class FakeClient:
            models = FakeModels()

        service._client = FakeClient()
        with patch("app.services.gemini_service.time.sleep"):
            with self.assertRaises(GeminiServiceError) as raised:
                service._generate_doubt_content(["question"])

        self.assertEqual(raised.exception.status_code, 504)
        self.assertEqual(raised.exception.code, "AI_PROVIDER_TIMEOUT")

    def test_doubt_maps_authentication_errors_without_retrying(self):
        for provider_status in (401, 403):
            with self.subTest(provider_status=provider_status):
                service = GeminiService()

                class ProviderError(Exception):
                    code = provider_status

                class FakeModels:
                    calls = 0

                    def generate_content(self, model, contents):
                        self.calls += 1
                        raise ProviderError("authentication failed")

                class FakeClient:
                    models = FakeModels()

                service._client = FakeClient()
                with patch("app.services.gemini_service.time.sleep") as sleep:
                    with self.assertRaises(GeminiServiceError) as raised:
                        service._generate_doubt_content(["question"])

                self.assertEqual(raised.exception.status_code, 503)
                self.assertEqual(raised.exception.code, "AI_PROVIDER_CONFIGURATION")
                self.assertEqual(service._client.models.calls, 1)
                sleep.assert_not_called()


if __name__ == "__main__":
    unittest.main()
