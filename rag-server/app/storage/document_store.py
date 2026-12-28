"""Document storage access for the RAG service.

The RAG service indexes the bytes that were actually uploaded. Two real storage
backends are supported:

* ``supabase-storage`` - production. Downloads the object from the private
  ``study-documents`` bucket with the service-role key.
* ``local-disk`` - development. Reads the file from ``LOCAL_STORAGE_DIR``, the
  same directory the Node backend writes to when Supabase is not configured.

There is no third "pretend" backend: if neither is configured, or the object is
missing, ingestion fails with a ``StorageError`` that the API turns into a
client-visible error.
"""
from __future__ import annotations

import logging
import os
from pathlib import Path
from typing import Optional
from urllib.parse import quote

logger = logging.getLogger(__name__)


class StorageError(RuntimeError):
    """Raised when the stored document cannot be located or downloaded."""

    def __init__(self, message: str, status_code: int = 502):
        super().__init__(message)
        self.status_code = status_code


class DocumentStore:
    def __init__(
        self,
        supabase_url: str = "",
        supabase_key: str = "",
        bucket: str = "study-documents",
        local_dir: str = "",
    ):
        self.supabase_url = (supabase_url or "").rstrip("/")
        self.supabase_key = supabase_key or ""
        self.bucket = bucket or "study-documents"
        self.local_dir = local_dir or ""

    @property
    def backend(self) -> str:
        if self.supabase_url and self.supabase_key:
            return "supabase-storage"
        if self.local_dir:
            return "local-disk"
        return "unconfigured"

    def describe(self) -> dict:
        return {"backend": self.backend, "bucket": self.bucket}

    def fetch(self, storage_path: str) -> bytes:
        """Return the stored bytes for ``storage_path`` or raise StorageError."""
        if not storage_path or not str(storage_path).strip():
            raise StorageError("Document has no storage path; nothing to ingest.", 400)

        backend = self.backend
        if backend == "supabase-storage":
            return self._fetch_supabase(str(storage_path))
        if backend == "local-disk":
            return self._fetch_local(str(storage_path))

        raise StorageError(
            "Document storage is not configured. Set SUPABASE_URL + "
            "SUPABASE_SERVICE_ROLE_KEY (production) or LOCAL_STORAGE_DIR (local development).",
            503,
        )

    def _fetch_supabase(self, storage_path: str) -> bytes:
        import httpx

        object_url = (
            f"{self.supabase_url}/storage/v1/object/"
            f"{quote(self.bucket, safe='')}/{quote(storage_path.lstrip('/'), safe='/')}"
        )
        headers = {
            "apikey": self.supabase_key,
            "Authorization": f"Bearer {self.supabase_key}",
        }
        try:
            with httpx.Client(timeout=30.0) as client:
                response = client.get(object_url, headers=headers)
        except Exception as exc:  # network layer
            logger.error("[DocumentStore] Supabase Storage download failed: %s", type(exc).__name__)
            raise StorageError("Could not reach document storage. Try again shortly.") from exc

        if response.status_code == 404:
            raise StorageError(
                f"Uploaded file was not found in bucket '{self.bucket}' at '{storage_path}'. "
                "Upload the file before registering the document.",
                422,
            )
        if response.status_code >= 400:
            logger.error(
                "[DocumentStore] Supabase Storage returned %s for %s",
                response.status_code,
                storage_path,
            )
            raise StorageError("Document storage rejected the download request.")

        if not response.content:
            raise StorageError("Stored document is empty.", 422)
        return response.content

    def _fetch_local(self, storage_path: str) -> bytes:
        root = Path(self.local_dir).expanduser().resolve()
        candidate = (root / storage_path.lstrip("/")).resolve()
        if root != candidate and root not in candidate.parents:
            raise StorageError("Invalid storage path.", 400)
        if not candidate.is_file():
            raise StorageError(
                f"Stored file not found at '{storage_path}' under LOCAL_STORAGE_DIR.",
                422,
            )
        data = candidate.read_bytes()
        if not data:
            raise StorageError("Stored document is empty.", 422)
        return data


def build_document_store() -> DocumentStore:
    from app.core.config import settings

    return DocumentStore(
        supabase_url=settings.SUPABASE_URL if "placeholder" not in (settings.SUPABASE_URL or "") else "",
        supabase_key=settings.SUPABASE_SERVICE_ROLE_KEY
        if "your-supabase" not in (settings.SUPABASE_SERVICE_ROLE_KEY or "")
        else "",
        bucket=settings.STORAGE_BUCKET,
        local_dir=settings.LOCAL_STORAGE_DIR or os.getenv("LOCAL_STORAGE_DIR", ""),
    )
