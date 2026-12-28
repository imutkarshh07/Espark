from typing import List
import hashlib
import logging

import numpy as np

from app.core.config import settings

logger = logging.getLogger(__name__)


class EmbeddingUnavailableError(RuntimeError):
    """Raised when the real embedding model is missing and degraded mode is off."""


class EmbeddingGenerator:
    """
    Generates dense embeddings for text chunks and queries with
    sentence-transformers (all-MiniLM-L6-v2, 384 dimensions).

    If the model cannot be loaded the default behaviour is to fail: a
    deterministic word-hash vector is not a semantic embedding and silently
    swapping it in produced meaningless retrieval. Set
    ``ALLOW_DEGRADED_FALLBACK=true`` to run the hash fallback deliberately; the
    service then reports ``embedding_backend=hash-fallback`` on /health and logs
    an error at startup.
    """

    def __init__(self, model_name: str = settings.EMBEDDING_MODEL_NAME):
        self.model_name = model_name
        self._model = None
        self._dimension = 384
        self.backend = "uninitialised"
        self._load_model()

    def _load_model(self):
        try:
            from sentence_transformers import SentenceTransformer
        except ImportError as exc:
            self._handle_failure(
                "sentence-transformers is not installed; run 'pip install -r requirements.txt'",
                exc,
            )
            return

        try:
            self._model = SentenceTransformer(self.model_name)
            dimension_getter = getattr(self._model, "get_embedding_dimension", None) or getattr(
                self._model, "get_sentence_embedding_dimension"
            )
            self._dimension = dimension_getter()
            self.backend = f"sentence-transformers:{self.model_name}"
            logger.info(
                "[EmbeddingGenerator] Loaded %s (%s dimensions)",
                self.model_name,
                self._dimension,
            )
        except Exception as exc:
            self._handle_failure(
                f"sentence-transformers could not load '{self.model_name}'",
                exc,
            )

    def _handle_failure(self, reason: str, exc: Exception) -> None:
        if not settings.ALLOW_DEGRADED_FALLBACK:
            raise EmbeddingUnavailableError(
                f"{reason}. Ingestion and retrieval need real embeddings; install the "
                "dependencies in rag-server/requirements.txt. To run the deterministic "
                "hash fallback anyway (dev only, not semantic), set "
                "ALLOW_DEGRADED_FALLBACK=true."
            ) from exc
        logger.error(
            "[EmbeddingGenerator] DEGRADED MODE: %s (%s). Using the non-semantic "
            "hash fallback; retrieval quality will be poor.",
            reason,
            type(exc).__name__,
        )
        self._model = None
        self.backend = "hash-fallback"

    @property
    def dimension(self) -> int:
        return self._dimension

    def embed_texts(self, texts: List[str]) -> List[List[float]]:
        if not texts:
            return []

        if self._model is not None:
            embeddings = self._model.encode(texts, show_progress_bar=False, normalize_embeddings=True)
            return embeddings.tolist()
        return [self._fallback_embed(t) for t in texts]

    def embed_query(self, text: str) -> List[float]:
        if self._model is not None:
            embedding = self._model.encode([text], show_progress_bar=False, normalize_embeddings=True)
            return embedding[0].tolist()
        return self._fallback_embed(text)

    def _fallback_embed(self, text: str) -> List[float]:
        # Deterministic 384-dimensional word-hash vector. NOT semantic.
        vec = np.zeros(self._dimension, dtype=np.float32)
        words = text.lower().split()
        for idx, word in enumerate(words):
            h = int(hashlib.md5(word.encode('utf-8')).hexdigest(), 16)
            slot = h % self._dimension
            vec[slot] += 1.0 / (idx + 1)
        norm = np.linalg.norm(vec)
        if norm > 0:
            vec /= norm
        return vec.tolist()
