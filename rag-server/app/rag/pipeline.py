from typing import List, Dict, Any, Optional
import logging

from app.rag.document_loader import PDFDocumentLoader, DocumentReadError
from app.rag.chunker import TextChunker
from app.embeddings.generator import EmbeddingGenerator
from app.core.vector_store import VectorStore, ChromaVectorStore, SupabaseVectorStore
from app.core.config import settings
from app.storage.document_store import DocumentStore, build_document_store

logger = logging.getLogger(__name__)


class IngestionError(RuntimeError):
    """Raised when a document cannot be read, chunked, embedded or indexed."""

    def __init__(self, message: str, status_code: int = 500):
        super().__init__(message)
        self.status_code = status_code


def _supabase_configured() -> bool:
    url = settings.SUPABASE_URL or ""
    key = settings.SUPABASE_SERVICE_ROLE_KEY or ""
    return bool(url) and bool(key) and "placeholder" not in url and "your-supabase" not in key


def _create_default_vector_store() -> VectorStore:
    # If Supabase URL and service key are provided, use pgvector for persistent cloud storage
    if _supabase_configured():
        try:
            return SupabaseVectorStore(
                supabase_url=settings.SUPABASE_URL,
                supabase_key=settings.SUPABASE_SERVICE_ROLE_KEY,
            )
        except Exception as e:
            logger.error("[RAGPipeline] SupabaseVectorStore init failed, falling back to Chroma: %s", e)

    return ChromaVectorStore(
        persist_directory=settings.CHROMA_PATH,
        collection_name=settings.COLLECTION_NAME,
    )


class RAGPipeline:
    """
    Core RAG Pipeline: ingests stored documents, indexes their real text, and
    performs tenant-isolated retrieval.
    """

    def __init__(
        self,
        vector_store: Optional[VectorStore] = None,
        document_store: Optional[DocumentStore] = None,
    ):
        self.loader = PDFDocumentLoader()
        self.chunker = TextChunker()
        self.embedder = EmbeddingGenerator()
        self.vector_store = vector_store or _create_default_vector_store()
        self.document_store = document_store or build_document_store()

    def describe(self) -> Dict[str, str]:
        return {
            "vector_store": getattr(self.vector_store, "backend", "unknown"),
            "embedding_backend": getattr(self.embedder, "backend", "unknown"),
            "embedding_dimension": self.embedder.dimension,
            "document_storage": self.document_store.backend,
        }

    def ingest_stored_document(
        self,
        storage_path: str,
        user_id: str,
        document_id: str,
        file_name: str,
        subject: str = "General",
        chapter: str = "General",
        mime_type: str = "",
    ) -> Dict[str, Any]:
        """Fetch the uploaded bytes from storage, then index them."""
        data = self.document_store.fetch(storage_path)
        return self.ingest_document(
            data=data,
            user_id=user_id,
            document_id=document_id,
            file_name=file_name,
            subject=subject,
            chapter=chapter,
            mime_type=mime_type,
        )

    def ingest_document(
        self,
        data: bytes,
        user_id: str,
        document_id: str,
        file_name: str,
        subject: str = "General",
        chapter: str = "General",
        mime_type: str = "",
    ) -> Dict[str, Any]:
        """Extract, chunk, embed and index the real text of one stored document."""
        if len(data) > settings.MAX_DOCUMENT_BYTES:
            raise IngestionError(
                f"Document is larger than the {settings.MAX_DOCUMENT_BYTES // (1024 * 1024)} MB ingestion limit.",
                413,
            )

        try:
            pages = self.loader.extract_pages(data, file_name=file_name, mime_type=mime_type)
        except DocumentReadError as e:
            raise IngestionError(str(e), 422) from e

        metadata_base = {
            "user_id": user_id,
            "document_id": document_id,
            "file_name": file_name,
            "subject": subject or "General",
            "chapter": chapter or "General",
        }
        chunks = self.chunker.chunk_document(pages, metadata_base)
        if not chunks:
            raise IngestionError(
                "No indexable text chunks were produced from this document.", 422
            )

        texts = [c["text"] for c in chunks]
        embeddings = self.embedder.embed_texts(texts)
        metadatas = [c["metadata"] for c in chunks]
        ids = [c["id"] for c in chunks]

        self.vector_store.add_documents(texts, embeddings, metadatas, ids)

        indexed = self.vector_store.count_document_chunks(user_id, document_id)
        if indexed != len(chunks):
            raise IngestionError(
                f"Vector store reports {indexed} chunks for document {document_id} but "
                f"{len(chunks)} were produced; indexing is incomplete."
            )

        characters = sum(len(p.get("text") or "") for p in pages)
        logger.info(
            "[RAGPipeline] Indexed document %s: %s pages, %s chars, %s chunks (%s / %s)",
            document_id,
            len(pages),
            characters,
            len(chunks),
            getattr(self.vector_store, "backend", "unknown"),
            getattr(self.embedder, "backend", "unknown"),
        )
        return {
            "status": "completed",
            "document_id": document_id,
            "chunks_indexed": len(chunks),
            "pages": len(pages),
            "characters": characters,
            "embedding_backend": getattr(self.embedder, "backend", "unknown"),
            "vector_store": getattr(self.vector_store, "backend", "unknown"),
        }

    def delete_document(self, user_id: str, document_id: str) -> None:
        self.vector_store.delete_document(user_id, document_id)

    def retrieve(
        self,
        user_id: str,
        query: str,
        top_k: int = 5,
        subject: Optional[str] = None,
        chapter: Optional[str] = None,
    ) -> List[Dict[str, Any]]:
        """
        Retrieves relevant document chunks strictly matching user_id.
        """
        query_embedding = self.embedder.embed_query(query)
        filters = {}
        if subject:
            filters["subject"] = subject
        if chapter:
            filters["chapter"] = chapter

        return self.vector_store.query(
            query_embedding=query_embedding,
            user_id=user_id,
            top_k=top_k,
            filters=filters if filters else None,
        )
