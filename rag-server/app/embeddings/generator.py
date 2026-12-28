from typing import List
import hashlib
import logging

import numpy as np

from app.core.config import settings

logger = logging.getLogger(__name__)


class EmbeddingUnavailableError(RuntimeError):
    """Raised when no real embedding backend is available and degraded mode is off."""


class EmbeddingGenerator:
    """
    Generates dense embeddings for text chunks and queries.

    Two real backends, both 384-dimensional so they match the pgvector column in
    supabase/schema.sql:

    - ``gemini`` (default when GEMINI_API_KEY is set): Google's hosted embedding
      endpoint (gemini-embedding-001) with output_dimensionality=384. Nothing
      heavy runs in this container, which is what lets the service fit a 512 MB
      instance.
    - ``sentence-transformers``: the local all-MiniLM-L6-v2 model, for a machine
      that can carry torch.

    ``EMBEDDING_BACKEND=auto`` picks gemini when a key is configured and the local
    model otherwise. If the chosen backend cannot start, the default behaviour is
    to fail: a deterministic word-hash vector is not a semantic embedding and
    silently swapping it in produced meaningless retrieval. Set
    ``ALLOW_DEGRADED_FALLBACK=true`` to run the hash fallback deliberately; the
    service then reports ``embedding_backend=hash-fallback`` on /health and logs
    an error at startup.
    """

    def __init__(self, model_name: str = settings.EMBEDDING_MODEL_NAME):
        self.model_name = model_name
        self._model = None
        self._client = None
        self._dimension = settings.EMBEDDING_DIMENSION
        self.backend = "uninitialised"
        self._init_backend()

    # ------------------------------------------------------------------ setup

    def _init_backend(self) -> None:
        requested = (settings.EMBEDDING_BACKEND or "auto").strip().lower()
        if requested == "gemini":
            self._init_gemini()
        elif requested in ("sentence-transformers", "sentence_transformers", "local"):
            self._init_sentence_transformers()
        else:  # auto
            if settings.GEMINI_API_KEY:
                self._init_gemini()
            else:
                self._init_sentence_transformers()

    def _init_gemini(self) -> None:
        if not settings.GEMINI_API_KEY:
            self._handle_failure(
                "EMBEDDING_BACKEND=gemini but GEMINI_API_KEY is empty",
                RuntimeError("missing GEMINI_API_KEY"),
            )
            return
        try:
            from google import genai
            from google.genai import types

            self._client = genai.Client(
                api_key=settings.GEMINI_API_KEY,
                http_options=types.HttpOptions(
                    timeout=30_000,
                    retry_options=types.HttpRetryOptions(attempts=3),
                ),
            )
            self._gemini_model = settings.GEMINI_EMBEDDING_MODEL
            self._dimension = settings.EMBEDDING_DIMENSION
            self.backend = f"gemini:{self._gemini_model}"
            logger.info(
                "[EmbeddingGenerator] Using %s (%s dimensions)",
                self._gemini_model,
                self._dimension,
            )
        except Exception as exc:
            self._handle_failure("google-genai client could not be created", exc)

    def _init_sentence_transformers(self) -> None:
        try:
            from sentence_transformers import SentenceTransformer
        except ImportError as exc:
            self._handle_failure(
                "sentence-transformers is not installed. Either set EMBEDDING_BACKEND=gemini "
                "with a GEMINI_API_KEY, or install the local stack with "
                "'pip install -r requirements-local.txt'",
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
                f"{reason}. Ingestion and retrieval need real embeddings. Set "
                "EMBEDDING_BACKEND=gemini with a GEMINI_API_KEY, or install the local "
                "stack with 'pip install -r requirements-local.txt'. To run the "
                "deterministic hash fallback anyway (dev only, not semantic), set "
                "ALLOW_DEGRADED_FALLBACK=true."
            ) from exc
        logger.error(
            "[EmbeddingGenerator] DEGRADED MODE: %s (%s). Using the non-semantic "
            "hash fallback; retrieval quality will be poor.",
            reason,
            type(exc).__name__,
        )
        self._model = None
        self._client = None
        self.backend = "hash-fallback"

    # ----------------------------------------------------------------- public

    @property
    def dimension(self) -> int:
        return self._dimension

    def embed_texts(self, texts: List[str]) -> List[List[float]]:
        """Embed document chunks (retrieval-document task)."""
        if not texts:
            return []
        if self._client is not None:
            return self._embed_with_gemini(texts, task_type="RETRIEVAL_DOCUMENT")
        if self._model is not None:
            embeddings = self._model.encode(texts, show_progress_bar=False, normalize_embeddings=True)
            return embeddings.tolist()
        return [self._fallback_embed(t) for t in texts]

    def embed_query(self, text: str) -> List[float]:
        """Embed a search query (retrieval-query task)."""
        if self._client is not None:
            return self._embed_with_gemini([text], task_type="RETRIEVAL_QUERY")[0]
        if self._model is not None:
            embedding = self._model.encode([text], show_progress_bar=False, normalize_embeddings=True)
            return embedding[0].tolist()
        return self._fallback_embed(text)

    # ---------------------------------------------------------------- gemini

    def _embed_with_gemini(self, texts: List[str], task_type: str) -> List[List[float]]:
        from google.genai import types

        config = types.EmbedContentConfig(
            task_type=task_type,
            output_dimensionality=self._dimension,
        )
        out: List[List[float]] = []
        batch_size = max(1, int(settings.EMBEDDING_BATCH_SIZE))
        for start in range(0, len(texts), batch_size):
            batch = texts[start : start + batch_size]
            response = self._client.models.embed_content(
                model=self._gemini_model,
                contents=batch,
                config=config,
            )
            embeddings = getattr(response, "embeddings", None) or []
            if len(embeddings) != len(batch):
                raise RuntimeError(
                    f"{self._gemini_model} returned {len(embeddings)} embeddings for "
                    f"{len(batch)} inputs"
                )
            for emb in embeddings:
                values = list(getattr(emb, "values", []) or [])
                if len(values) != self._dimension:
                    raise RuntimeError(
                        f"{self._gemini_model} returned {len(values)} dimensions, "
                        f"expected {self._dimension}"
                    )
                out.append(self._normalise(values))
        return out

    @staticmethod
    def _normalise(values: List[float]) -> List[float]:
        # gemini-embedding-001 returns unnormalised vectors at dimensions below
        # 3072; cosine similarity in pgvector needs unit vectors.
        vec = np.asarray(values, dtype=np.float32)
        norm = float(np.linalg.norm(vec))
        if norm > 0:
            vec = vec / norm
        return vec.tolist()

    # --------------------------------------------------------------- fallback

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
