from abc import ABC, abstractmethod
from typing import List, Dict, Any, Optional
from pathlib import Path
import logging

from app.core.config import settings

logger = logging.getLogger(__name__)


class VectorStoreError(RuntimeError):
    """Raised when the vector store cannot be opened, written or queried."""


class VectorStore(ABC):
    """
    Abstract base class for vector store operations.
    Allows seamless swapping between ChromaDB and Supabase pgvector
    without modifying application RAG workflows.
    """

    backend: str = "unknown"

    @abstractmethod
    def add_documents(
        self,
        texts: List[str],
        embeddings: List[List[float]],
        metadatas: List[Dict[str, Any]],
        ids: List[str],
    ) -> None:
        """Add vectorized document chunks to the store with tenant metadata."""
        pass

    @abstractmethod
    def query(
        self,
        query_embedding: List[float],
        user_id: str,
        top_k: int = 5,
        filters: Optional[Dict[str, Any]] = None,
    ) -> List[Dict[str, Any]]:
        """
        Query the vector store.
        MANDATORY: Always enforces user_id isolation so User A cannot read User B documents.
        """
        pass

    @abstractmethod
    def delete_document(self, user_id: str, document_id: str) -> None:
        """Delete all chunks belonging to a document under user_id."""
        pass

    @abstractmethod
    def count_user_chunks(self, user_id: str) -> int:
        """Count indexed chunks belonging to a specific user."""
        pass

    def count_document_chunks(self, user_id: str, document_id: str) -> int:
        """Count indexed chunks for one document (used to verify ingestion)."""
        raise NotImplementedError


class ChromaVectorStore(VectorStore):
    """
    ChromaDB implementation of the VectorStore interface.
    Persists data locally in chroma_path and enforces user_id tenant filtering.
    """

    def __init__(self, persist_directory: str = "./data/chroma", collection_name: str = "study_insights_documents"):
        self.persist_directory = persist_directory
        self.collection_name = collection_name
        self._client = None
        self._collection = None
        self._fallback_store: List[Dict[str, Any]] = []
        self._init_chroma()

    def _init_chroma(self):
        Path(self.persist_directory).mkdir(parents=True, exist_ok=True)
        try:
            import chromadb
            from chromadb.config import Settings as ChromaSettings

            self._client = chromadb.PersistentClient(
                path=self.persist_directory,
                settings=ChromaSettings(anonymized_telemetry=False)
            )
            self._collection = self._client.get_or_create_collection(
                name=self.collection_name,
                metadata={"hnsw:space": "cosine"}
            )
            self.backend = "chromadb"
        except Exception as e:
            if not settings.ALLOW_DEGRADED_FALLBACK:
                raise VectorStoreError(
                    f"ChromaDB could not be initialised at '{self.persist_directory}': {e}. "
                    "Install the local stack with 'pip install -r requirements-local.txt', or set "
                    "ALLOW_DEGRADED_FALLBACK=true to use a process-local chunk list "
                    "(dev only: everything is lost on restart)."
                ) from e
            logger.error(
                "[ChromaVectorStore] DEGRADED MODE: ChromaDB unavailable (%s). Indexing into a "
                "process-local list; all chunks are lost on restart.",
                e,
            )
            self.backend = "in-memory-fallback"
            self._collection = None

    def add_documents(
        self,
        texts: List[str],
        embeddings: List[List[float]],
        metadatas: List[Dict[str, Any]],
        ids: List[str],
    ) -> None:
        if self._collection is not None:
            try:
                self._collection.upsert(
                    ids=ids,
                    documents=texts,
                    embeddings=embeddings,
                    metadatas=metadatas,
                )
            except Exception as e:
                raise VectorStoreError(f"ChromaDB rejected the chunk insert: {e}") from e
        else:
            for text, emb, meta, doc_id in zip(texts, embeddings, metadatas, ids):
                self._fallback_store.append({
                    "id": doc_id,
                    "text": text,
                    "embedding": emb,
                    "metadata": meta,
                })

    def query(
        self,
        query_embedding: List[float],
        user_id: str,
        top_k: int = 5,
        filters: Optional[Dict[str, Any]] = None,
    ) -> List[Dict[str, Any]]:
        # Enforce user_id tenant isolation
        conditions: List[Dict[str, Any]] = [{"user_id": user_id}]
        if filters:
            for k, v in filters.items():
                if v is not None:
                    conditions.append({k: v})

        where_clause: Dict[str, Any] = conditions[0] if len(conditions) == 1 else {"$and": conditions}

        if self._collection is not None:
            try:
                results = self._collection.query(
                    query_embeddings=[query_embedding],
                    n_results=top_k,
                    where=where_clause,
                    include=["documents", "metadatas", "distances"],
                )
            except Exception as e:
                raise VectorStoreError(f"ChromaDB query failed: {e}") from e

            hits = []
            if results and results.get("documents") and len(results["documents"]) > 0:
                docs = results["documents"][0]
                metas = results["metadatas"][0] if results.get("metadatas") else [{}] * len(docs)
                dists = results["distances"][0] if results.get("distances") else [0.0] * len(docs)

                for doc, meta, dist in zip(docs, metas, dists):
                    similarity = max(0.0, 1.0 - dist)  # Cosine distance to similarity
                    hits.append({
                        "text": doc,
                        "metadata": meta,
                        "score": round(similarity, 4),
                    })
            return hits

        matching = [item for item in self._fallback_store if item["metadata"].get("user_id") == user_id]
        hits = []
        for item in matching[:top_k]:
            hits.append({
                "text": item["text"],
                "metadata": item["metadata"],
                "score": 0.0,
            })
        return hits

    def delete_document(self, user_id: str, document_id: str) -> None:
        if self._collection is not None:
            try:
                self._collection.delete(
                    where={"$and": [{"user_id": user_id}, {"document_id": document_id}]}
                )
            except Exception as e:
                raise VectorStoreError(f"ChromaDB delete failed: {e}") from e
        else:
            self._fallback_store = [
                item for item in self._fallback_store
                if not (item["metadata"].get("user_id") == user_id and item["metadata"].get("document_id") == document_id)
            ]

    def count_user_chunks(self, user_id: str) -> int:
        if self._collection is not None:
            try:
                results = self._collection.get(where={"user_id": user_id})
            except Exception as e:
                raise VectorStoreError(f"ChromaDB count failed: {e}") from e
            return len(results.get("ids", []))
        return sum(1 for item in self._fallback_store if item["metadata"].get("user_id") == user_id)

    def count_document_chunks(self, user_id: str, document_id: str) -> int:
        if self._collection is not None:
            try:
                results = self._collection.get(
                    where={"$and": [{"user_id": user_id}, {"document_id": document_id}]}
                )
            except Exception as e:
                raise VectorStoreError(f"ChromaDB count failed: {e}") from e
            return len(results.get("ids", []))
        return sum(
            1
            for item in self._fallback_store
            if item["metadata"].get("user_id") == user_id
            and item["metadata"].get("document_id") == document_id
        )


class SupabaseVectorStore(VectorStore):
    """
    Supabase PostgreSQL + pgvector cloud implementation.
    Persists vectorized document chunks in Supabase `document_chunks` table,
    surviving any Render container spin-downs or restarts.

    Every failure raises VectorStoreError: a broken vector path must never look
    like "this student has no matching material".
    """

    backend = "supabase-pgvector"

    def __init__(self, supabase_url: str = "", supabase_key: str = ""):
        self.supabase_url = (supabase_url or settings.SUPABASE_URL).rstrip("/")
        self.supabase_key = supabase_key or settings.SUPABASE_SERVICE_ROLE_KEY
        if not self.supabase_url or not self.supabase_key:
            raise VectorStoreError("SupabaseVectorStore needs SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY.")
        self.headers = {
            "apikey": self.supabase_key,
            "Authorization": f"Bearer {self.supabase_key}",
            "Content-Type": "application/json",
            "Prefer": "return=minimal,resolution=merge-duplicates",
        }

    def _post(self, path: str, payload: Any, timeout: float = 30.0):
        import httpx

        with httpx.Client(timeout=timeout) as client:
            return client.post(f"{self.supabase_url}{path}", headers=self.headers, json=payload)

    def add_documents(
        self,
        texts: List[str],
        embeddings: List[List[float]],
        metadatas: List[Dict[str, Any]],
        ids: List[str],
    ) -> None:
        rows = []
        for text, emb, meta, doc_id in zip(texts, embeddings, metadatas, ids):
            document_id = meta.get("document_id")
            user_id = meta.get("user_id")
            if not document_id or not user_id:
                raise VectorStoreError("Chunk metadata is missing document_id/user_id; refusing to index.")
            rows.append({
                "id": str(doc_id),
                "document_id": document_id,
                "user_id": user_id,
                "chunk_index": int(meta.get("chunk_index", 0)),
                "text": text,
                "embedding": emb,
                "metadata": meta,
            })

        if not rows:
            return

        try:
            resp = self._post("/rest/v1/document_chunks", rows)
        except Exception as e:
            logger.error("[SupabaseVectorStore] Insert request failed: %s", type(e).__name__)
            raise VectorStoreError("Could not reach the Supabase vector store.") from e

        if resp.status_code >= 400:
            logger.error("[SupabaseVectorStore] Insert rejected (%s): %s", resp.status_code, resp.text[:400])
            raise VectorStoreError(
                f"Supabase rejected the document_chunks insert (HTTP {resp.status_code}). "
                "Apply supabase/schema.sql so the table and match_document_chunks function exist."
            )

    def query(
        self,
        query_embedding: List[float],
        user_id: str,
        top_k: int = 5,
        filters: Optional[Dict[str, Any]] = None,
    ) -> List[Dict[str, Any]]:
        payload = {
            "query_embedding": query_embedding,
            "match_count": top_k,
            "filter_user_id": user_id,
            "filter_subject": filters.get("subject") if filters else None,
            "filter_chapter": filters.get("chapter") if filters else None,
        }

        try:
            resp = self._post("/rest/v1/rpc/match_document_chunks", payload)
        except Exception as e:
            logger.error("[SupabaseVectorStore] Query request failed: %s", type(e).__name__)
            raise VectorStoreError("Could not reach the Supabase vector store.") from e

        if resp.status_code != 200:
            logger.error("[SupabaseVectorStore] RPC query rejected (%s): %s", resp.status_code, resp.text[:400])
            raise VectorStoreError(
                f"Supabase match_document_chunks failed (HTTP {resp.status_code}). "
                "Apply supabase/schema.sql so the function exists."
            )

        data = resp.json()
        hits = []
        for item in data:
            hits.append({
                "text": item.get("text", ""),
                "metadata": item.get("metadata", {}),
                "score": round(float(item.get("similarity", 0.0)), 4),
            })
        return hits

    def delete_document(self, user_id: str, document_id: str) -> None:
        import httpx

        try:
            with httpx.Client(timeout=15.0) as client:
                resp = client.delete(
                    f"{self.supabase_url}/rest/v1/document_chunks",
                    headers=self.headers,
                    params={"user_id": f"eq.{user_id}", "document_id": f"eq.{document_id}"},
                )
        except Exception as e:
            raise VectorStoreError("Could not reach the Supabase vector store.") from e
        if resp.status_code >= 400:
            logger.error("[SupabaseVectorStore] Delete rejected (%s): %s", resp.status_code, resp.text[:300])
            raise VectorStoreError("Supabase rejected the chunk delete.")

    def count_user_chunks(self, user_id: str) -> int:
        return self._count({"user_id": f"eq.{user_id}"})

    def count_document_chunks(self, user_id: str, document_id: str) -> int:
        return self._count({"user_id": f"eq.{user_id}", "document_id": f"eq.{document_id}"})

    def _count(self, params: Dict[str, str]) -> int:
        import httpx

        headers = {**self.headers, "Prefer": "count=exact"}
        try:
            with httpx.Client(timeout=15.0) as client:
                resp = client.get(
                    f"{self.supabase_url}/rest/v1/document_chunks",
                    headers=headers,
                    params={**params, "select": "id"},
                )
        except Exception as e:
            raise VectorStoreError("Could not reach the Supabase vector store.") from e
        if resp.status_code >= 400:
            logger.error("[SupabaseVectorStore] Count rejected (%s): %s", resp.status_code, resp.text[:300])
            raise VectorStoreError("Supabase rejected the chunk count.")
        content_range = resp.headers.get("content-range", "")
        if "/" in content_range:
            try:
                return int(content_range.split("/")[1])
            except (TypeError, ValueError):
                pass
        return len(resp.json())
