import os

try:
    from dotenv import load_dotenv
    load_dotenv()
except Exception:
    pass


def _flag(name: str, default: bool = False) -> bool:
    raw = os.getenv(name)
    if raw is None or raw == "":
        return default
    return raw.strip().lower() in {"1", "true", "yes", "on"}


try:
    from pydantic_settings import BaseSettings, SettingsConfigDict

    class Settings(BaseSettings):
        PROJECT_NAME: str = "Study Insights RAG Microservice"
        VERSION: str = "1.0.0"
        ENVIRONMENT: str = "development"
        PORT: int = 8000
        HOST: str = "0.0.0.0"

        # Gemini API
        GEMINI_API_KEY: str = ""
        GEMINI_MODEL: str = "gemini-flash-latest"

        # Backup provider, used when every Gemini model is busy: doubts, test and
        # practice generation, and mistake diagnosis. Text only: an image
        # attachment is never sent here.
        GROQ_API_KEY: str = ""
        GROQ_MODEL: str = "openai/gpt-oss-120b"
        GROQ_FALLBACK_MODELS: str = "openai/gpt-oss-20b,qwen/qwen3.8-27b"

        # Service-to-service authentication
        # Shared secret between Node backend and this Python service.
        # Must be set in Render environment; never committed to source control.
        RAG_SERVICE_TOKEN: str = ""

        # Allowed backend origin for CORS (set to https://espark-backend.onrender.com)
        BACKEND_ORIGIN: str = ""

        # Supabase (vector store + document storage)
        SUPABASE_URL: str = ""
        SUPABASE_SERVICE_ROLE_KEY: str = ""
        STORAGE_BUCKET: str = "study-documents"

        # Local filesystem document storage. Development only: when set, the RAG
        # service reads uploaded files from this directory instead of Supabase
        # Storage. Must point at the same directory the Node backend writes to.
        LOCAL_STORAGE_DIR: str = ""

        # Vector Storage
        CHROMA_PATH: str = "./data/chroma"
        COLLECTION_NAME: str = "study_insights_documents"

        # Embedding Model
        EMBEDDING_MODEL_NAME: str = "all-MiniLM-L6-v2"

        # Which embedding backend to use: "gemini" (hosted, no torch in the
        # container), "sentence-transformers" (local model), or "auto" (gemini
        # when GEMINI_API_KEY is set, the local model otherwise).
        EMBEDDING_BACKEND: str = "auto"
        GEMINI_EMBEDDING_MODEL: str = "gemini-embedding-001"
        # Must match the pgvector column in supabase/schema.sql: vector(384).
        EMBEDDING_DIMENSION: int = 384
        EMBEDDING_BATCH_SIZE: int = 64

        # When false (default) a missing chromadb / sentence-transformers install is a
        # hard startup error instead of a silent downgrade to the hash embedding and an
        # in-memory chunk list.
        ALLOW_DEGRADED_FALLBACK: bool = False

        # Largest document the service will index (bytes).
        MAX_DOCUMENT_BYTES: int = 25 * 1024 * 1024

        model_config = SettingsConfigDict(
            env_file=".env",
            env_file_encoding="utf-8",
            extra="ignore"
        )

    settings = Settings()

except ImportError:
    class FallbackSettings:
        PROJECT_NAME: str = os.getenv("PROJECT_NAME", "Study Insights RAG Microservice")
        VERSION: str = "1.0.0"
        ENVIRONMENT: str = os.getenv("ENVIRONMENT", "development")
        PORT: int = int(os.getenv("PORT", "8000"))
        HOST: str = os.getenv("HOST", "0.0.0.0")

        # Gemini API
        GEMINI_API_KEY: str = os.getenv("GEMINI_API_KEY", "")
        GEMINI_MODEL: str = os.getenv("GEMINI_MODEL", "gemini-flash-latest")

        # Backup provider for doubts (text only)
        GROQ_API_KEY: str = os.getenv("GROQ_API_KEY", "")
        GROQ_MODEL: str = os.getenv("GROQ_MODEL", "openai/gpt-oss-120b")
        GROQ_FALLBACK_MODELS: str = os.getenv("GROQ_FALLBACK_MODELS", "openai/gpt-oss-20b,qwen/qwen3.8-27b")

        # Supabase
        SUPABASE_URL: str = os.getenv("SUPABASE_URL", "")
        SUPABASE_SERVICE_ROLE_KEY: str = os.getenv("SUPABASE_SERVICE_ROLE_KEY", "")
        STORAGE_BUCKET: str = os.getenv("STORAGE_BUCKET", "study-documents")

        # Local filesystem document storage (development only)
        LOCAL_STORAGE_DIR: str = os.getenv("LOCAL_STORAGE_DIR", "")

        # Vector Storage
        CHROMA_PATH: str = os.getenv("CHROMA_PATH", "./data/chroma")
        COLLECTION_NAME: str = os.getenv("COLLECTION_NAME", "study_insights_documents")

        # Embedding Model
        EMBEDDING_MODEL_NAME: str = os.getenv("EMBEDDING_MODEL_NAME", "all-MiniLM-L6-v2")

        EMBEDDING_BACKEND: str = os.getenv("EMBEDDING_BACKEND", "auto")
        GEMINI_EMBEDDING_MODEL: str = os.getenv("GEMINI_EMBEDDING_MODEL", "gemini-embedding-001")
        EMBEDDING_DIMENSION: int = int(os.getenv("EMBEDDING_DIMENSION", "384"))
        EMBEDDING_BATCH_SIZE: int = int(os.getenv("EMBEDDING_BATCH_SIZE", "64"))

        ALLOW_DEGRADED_FALLBACK: bool = _flag("ALLOW_DEGRADED_FALLBACK", False)
        MAX_DOCUMENT_BYTES: int = int(os.getenv("MAX_DOCUMENT_BYTES", str(25 * 1024 * 1024)))

        # Service-to-service authentication
        RAG_SERVICE_TOKEN: str = os.getenv("RAG_SERVICE_TOKEN", "")

    settings = FallbackSettings()
