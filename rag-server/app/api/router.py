import base64
import binascii
import logging
from fastapi import APIRouter, HTTPException, Depends
from app.api.dependencies import verify_service_token
from app.api.schemas import (
    ProcessDocumentRequest,
    ProcessDocumentResponse,
    MistakeAnalysisRequest,
    MistakeAnalysisResponse,
    GeneratePracticeRequest,
    GeneratePracticeResponse,
    GenerateQuestionsRequest,
    GenerateQuestionsResponse,
    RAGQueryRequest,
    RAGQueryResponse,
    DoubtSolverRequest,
    DoubtSolverResponse,
    SourceCitation,
)
from app.rag.pipeline import RAGPipeline, IngestionError
from app.core.vector_store import VectorStoreError
from app.embeddings.generator import EmbeddingUnavailableError
from app.storage.document_store import StorageError
from app.services.mistake_analyzer import MistakeAnalyzer
from app.services.gemini_service import GeminiService, GeminiServiceError
from app.services.grounded_answer import build_grounded_answer

api_router = APIRouter(prefix="/rag", tags=["RAG Microservice"], dependencies=[Depends(verify_service_token)])
logger = logging.getLogger(__name__)

# Shared pipeline and analyzer singletons
rag_pipeline = RAGPipeline()
gemini_service = GeminiService()
mistake_analyzer = MistakeAnalyzer(pipeline=rag_pipeline, gemini_service=gemini_service)


@api_router.post("/process-document", response_model=ProcessDocumentResponse)
def process_document(request: ProcessDocumentRequest):
    """Ingest the uploaded document that is actually stored for this user.

    Reads the stored bytes, extracts their text, chunks, embeds and indexes it,
    and reports the real counts. Any failure is returned as an error: the
    service never indexes a placeholder in place of the file.
    """
    try:
        result = rag_pipeline.ingest_stored_document(
            storage_path=request.storage_path or "",
            user_id=request.user_id,
            document_id=request.document_id,
            file_name=request.file_name,
            subject=request.subject or "General",
            chapter=request.chapter or "General",
            mime_type=request.mime_type or "",
        )
        return ProcessDocumentResponse(**result)
    except (StorageError, IngestionError) as e:
        logger.warning(
            "[RAGRouter] Ingestion failed for document %s: %s", request.document_id, e
        )
        raise HTTPException(status_code=getattr(e, "status_code", 422), detail="The document was not found in storage or could not be read. Please upload it again.") from e
    except (VectorStoreError, EmbeddingUnavailableError) as e:
        logger.exception("[RAGRouter] Vector indexing unavailable for document %s", request.document_id)
        raise HTTPException(status_code=503, detail="The document service is temporarily unavailable. Please try again.") from e
    except Exception as e:
        logger.exception("[RAGRouter] Document processing failed for %s", request.document_id)
        raise HTTPException(status_code=503, detail="The document could not be processed right now. Please try again.") from e


@api_router.delete("/documents/{document_id}")
def delete_document(document_id: str, user_id: str):
    """Remove a document's chunks so deleted notes cannot be cited."""
    try:
        rag_pipeline.delete_document(user_id=user_id, document_id=document_id)
        return {"status": "deleted", "document_id": document_id}
    except VectorStoreError as e:
        raise HTTPException(status_code=503, detail="The document service is temporarily unavailable. Please try again.") from e


@api_router.post("/analyze-mistake", response_model=MistakeAnalysisResponse)
def analyze_mistake(request: MistakeAnalysisRequest):
    try:
        diagnosis = mistake_analyzer.analyze_mistake(
            user_id=request.user_id,
            question=request.mistake.question,
            student_answer=request.mistake.student_answer,
            correct_answer=request.mistake.correct_answer,
            topic=request.mistake.topic or "General",
            subject=request.mistake.subject,
            chapter=request.mistake.chapter,
            document_ids=request.document_ids,
        )
        return diagnosis
    except GeminiServiceError as e:
        raise HTTPException(
            status_code=e.status_code,
            detail={"code": e.code, "message": e.public_message},
        ) from e
    except VectorStoreError as e:
        logger.exception("[RAGRouter] Vector retrieval failed during mistake analysis")
        raise HTTPException(status_code=503, detail="The document service is temporarily unavailable. Please try again.") from e
    except Exception as e:
        logger.exception("[RAGRouter] Mistake analysis failed")
        raise HTTPException(status_code=503, detail="The diagnosis service could not complete this request. Please try again.")


@api_router.post("/generate-questions", response_model=GenerateQuestionsResponse)
def generate_questions(request: GenerateQuestionsRequest):
    try:
        questions = gemini_service.generate_quiz_questions(
            exam=request.exam or "NEET",
            class_level=request.class_level or "Class 12th",
            subjects=request.subjects,
            chapters=request.chapters,
            subtopic=request.subtopic,
            difficulty=request.difficulty or "all",
            count=request.count,
            excluded_questions=request.excluded_questions,
        )
        return GenerateQuestionsResponse(questions=questions)
    except GeminiServiceError as e:
        # The provider's own wording never reaches the student: the code and a
        # plain sentence do, so the app can say how long to wait.
        logger.warning("[RAGRouter] Quiz generation failed code=%s status=%s", e.code, e.status_code)
        raise HTTPException(
            status_code=e.status_code,
            detail={"code": e.code, "message": e.public_message},
        ) from e
    except Exception as e:
        logger.exception("[RAGRouter] Quiz generation failed")
        raise HTTPException(
            status_code=503,
            detail={
                "code": "AI_GENERATION_FAILED",
                "message": "The AI service could not build this test. Please try again.",
            },
        ) from e


@api_router.post("/generate-practice", response_model=GeneratePracticeResponse)
def generate_practice(request: GeneratePracticeRequest):
    """Generate real targeted practice questions for a topic with Gemini."""
    count = max(1, min(int(request.count or 3), 10))
    try:
        questions = gemini_service.generate_quiz_questions(
            exam="NEET",
            class_level="Class 12th",
            subjects=[],
            chapters={},
            subtopic=request.topic,
            difficulty=request.difficulty or "medium",
            count=count,
            excluded_questions=[],
        )
        return GeneratePracticeResponse(practice_questions=questions)
    except GeminiServiceError as e:
        raise HTTPException(
            status_code=e.status_code,
            detail={"code": e.code, "message": e.public_message},
        ) from e
    except Exception as e:
        logger.exception("[RAGRouter] Practice generation failed")
        raise HTTPException(status_code=503, detail="Practice generation could not complete. Please try again.")


@api_router.post("/query", response_model=RAGQueryResponse)
def query_rag(request: RAGQueryRequest):
    try:
        hits = rag_pipeline.retrieve(
            user_id=request.user_id,
            query=request.query,
            top_k=request.top_k or 5,
            subject=request.subject,
            chapter=request.chapter,
        )
        return RAGQueryResponse(query=request.query, results=hits)
    except Exception as e:
        raise HTTPException(status_code=503, detail="The study material search could not complete. Please try again.")


@api_router.post("/ask-doubt", response_model=DoubtSolverResponse)
def ask_doubt(request: DoubtSolverRequest):
    try:
        effective_query = (request.query or "").strip()
        if not effective_query:
            effective_query = "Please examine the attached question, diagram, or problem closely and provide a complete step-by-step academic solution."

        # 1. Retrieve relevant chunks from vector store. A retrieval failure
        # (an embedding provider blip) must not sink the whole doubt: log it and
        # let the model answer without study context.
        try:
            hits = rag_pipeline.retrieve(
                user_id=request.user_id,
                query=effective_query,
                top_k=4,
                subject=request.subject if request.subject not in {"General", "Auto-Detect"} else None,
                chapter=request.chapter if request.chapter != "General" else None,
            )
        except Exception as retrieval_error:
            logger.warning(
                "[RAGRouter] Doubt retrieval failed (%s); answering without study context",
                type(retrieval_error).__name__,
            )
            hits = []
        context_chunks = [h.get("text", "") for h in hits if h.get("text")]
        logger.info(
            "[RAGRouter] Doubt retrieval hits=%s user=%s",
            len(context_chunks),
            request.user_id,
        )
        
        # 2. Extract uploaded file content if provided
        file_text = None
        file_bytes = None
        file_mime_type = request.file_type or None

        if request.file_content:
            raw_content = request.file_content
            if "," in raw_content and "base64" in raw_content:
                raw_content = raw_content.split(",", 1)[1]
            try:
                decoded = base64.b64decode(raw_content, validate=True)
            except (ValueError, binascii.Error) as err:
                raise HTTPException(status_code=400, detail="Attachment data is not valid base64.") from err
            if not decoded:
                raise HTTPException(status_code=400, detail="The attached file is empty.")
            if len(decoded) > 10 * 1024 * 1024:
                raise HTTPException(status_code=413, detail="Attachments must be 10 MB or smaller.")

            file_bytes = decoded
            if not file_mime_type and request.file_name:
                lower_name = request.file_name.lower()
                if lower_name.endswith((".jpg", ".jpeg")):
                    file_mime_type = "image/jpeg"
                elif lower_name.endswith(".png"):
                    file_mime_type = "image/png"
                elif lower_name.endswith(".webp"):
                    file_mime_type = "image/webp"
                elif lower_name.endswith(".pdf"):
                    file_mime_type = "application/pdf"
            if file_mime_type not in {"image/jpeg", "image/png", "image/webp", "application/pdf"}:
                raise HTTPException(status_code=415, detail="Attach a JPEG, PNG, WEBP image, or PDF.")

        if file_bytes and (file_mime_type == "application/pdf" or (request.file_name and request.file_name.lower().endswith(".pdf"))):
            try:
                pdf_pages = rag_pipeline.loader.load_pdf(file_bytes)
                extracted_pdf_text = "\n\n".join(
                    f"--- Page {p.get('page', 1)} ---\n" + p.get("text", "")
                    for p in pdf_pages if p.get("text")
                )
                if extracted_pdf_text.strip():
                    file_text = (file_text or "") + "\n\nEXTRACTED PDF DOCUMENT TEXT:\n" + extracted_pdf_text[:15000]
            except Exception as pdf_err:
                print(f"[RAGRouter] Note: Direct PDF text extraction error: {pdf_err}")

        # 3. Synthesize answer with Gemini. If every model is busy, answer from
        # the passages we retrieved rather than showing the student a red
        # banner: a sourced quote beats no answer. With nothing retrieved there
        # is nothing honest to quote, so the provider error stands.
        try:
            solution = gemini_service.solve_doubt(
                query=effective_query,
                subject=request.subject or "General",
                chapter=request.chapter or "General",
                context_chunks=context_chunks,
                file_context=file_text,
                file_bytes=file_bytes,
                file_mime_type=file_mime_type,
            )
            answer_source = "ai"
        except GeminiServiceError as provider_error:
            grounded = build_grounded_answer(effective_query, context_chunks)
            if grounded is None:
                raise
            logger.warning(
                "[RAGRouter] Doubt answered from %s indexed passage(s) after provider failure code=%s",
                len(context_chunks),
                provider_error.code,
            )
            solution = grounded
            answer_source = "indexed_passages"

        sources = []
        for h in hits:
            sources.append(
                SourceCitation(
                    document_id=h.get("metadata", {}).get("document_id", "doc-system"),
                    file_name=h.get("metadata", {}).get("file_name", "NCERT Reference"),
                    page=int(h.get("metadata", {}).get("page", 1)),
                    score=round(float(h.get("score", 0.85)), 2),
                    excerpt=h.get("text", "")[:180],
                )
            )

        return DoubtSolverResponse(
            answer=solution["answer"],
            sources=sources,
            key_takeaways=solution.get("key_takeaways", []),
            suggested_followups=solution.get("suggested_followups", []),
            confidence=solution.get("confidence", 0.90),
            answer_source=answer_source,
        )
    except GeminiServiceError as e:
        detail = {"code": e.code, "message": e.public_message}
        if e.code == "AI_PROVIDER_RATE_LIMITED":
            # Tell the student how long to wait instead of leaving them guessing.
            detail["retry_after_seconds"] = 60
        raise HTTPException(status_code=e.status_code, detail=detail) from e
    except HTTPException:
        raise
    except Exception as e:
        logger.exception("Doubt solving failed")
        raise HTTPException(status_code=500, detail="Doubt solving failed. Please try again.") from e
