# Study Insights Architecture & System Design

## 1. System Overview

**Study Insights** is a modular, production-ready educational platform designed to diagnose student test errors, identify root causes across cognitive categories, and synthesize targeted practice drills grounded in textbook study materials.

```mermaid
graph TD
    subgraph Client Layer
        ReactApp["React Frontend (Vite) :5173"]
    end

    subgraph Authentication & Storage
        SupaAuth["Supabase Auth (JWT)"]
        SupaStorage["Supabase Storage (study-documents)"]
        SupaDB[("Supabase PostgreSQL")]
    end

    subgraph Application Server
        NodeAPI["Node.js + Express Backend :5000"]
    end

    subgraph AI & Retrieval Microservice
        PythonRAG["Python FastAPI RAG Server :8000"]
        ChromaStore[("ChromaDB Vector Store")]
        GeminiLLM["Google Gemini API (gemini-flash-latest)"]
    end

    ReactApp -->|1. Authenticate / Session| SupaAuth
    ReactApp -->|2. Upload Original PDF| SupaStorage
    ReactApp -->|3. REST API + Bearer Token| NodeAPI

    NodeAPI -->|4. Validate Token & User| SupaAuth
    NodeAPI -->|5. Relational Queries (RLS)| SupaDB
    NodeAPI -->|6. Storage Signed URLs| SupaStorage
    NodeAPI -->|7. HTTP Microservice RPC| PythonRAG

    PythonRAG -->|8. Isolated Vector Search| ChromaStore
    PythonRAG -->|9. Structured Diagnosis & Drills| GeminiLLM
```

---

## 2. Key Architectural Decisions

### Why MongoDB Was Rejected
1. **Relational Integrity**: Academic entities (Users $\rightarrow$ Tests $\rightarrow$ Questions $\rightarrow$ Attempts $\rightarrow$ Answers $\rightarrow$ Mistakes $\rightarrow$ Insights $\rightarrow$ Practice Questions) are inherently relational. PostgreSQL foreign keys with `ON DELETE CASCADE` guarantee data consistency.
2. **Native JSONB Support**: PostgreSQL provides native, queryable, indexed `JSONB` for flexible structures like question options and practice drill choices, achieving all the benefits of a document store without polyglot database complexity.
3. **Row-Level Security (RLS)**: PostgreSQL enforces data isolation directly at the database engine level based on `auth.uid()`, preventing cross-tenant data leaks.
4. **Architectural Simplicity**: Running two primary databases (PostgreSQL + MongoDB) doubles operational complexity, maintenance overhead, and latency.

### Why Supabase is the Primary Database
- **Unified Backend Service**: Supabase natively bundles PostgreSQL, Authentication, and S3-compatible Blob Storage.
- **Single Auth Authority**: Supabase Auth securely manages user identities, refresh tokens, and JWT issuance without requiring custom, vulnerable auth logic.

### Why the Python RAG Microservice Remains Separate
- **Python Ecosystem Dominance**: The leading libraries for PDF text extraction (`pypdf`), semantic chunking, embeddings (`sentence-transformers`, `gemini-embedding-001`), and local vector search (`chromadb`, `faiss`) are native to Python.
- **Compute Isolation**: Vector search and high-throughput embedding calculations are CPU/GPU-bound tasks. Isolating them in an independent FastAPI microservice prevents blocking the event loop of the Node.js I/O server.
- **Swappable AI Backend**: The Node.js application layer communicates with Python over a strictly typed HTTP contract, allowing the AI layer to scale, migrate, or update independently.

---

## 3. End-to-End Request Flows

### A. Authentication Flow
1. **User Sign In**: User submits credentials to Supabase Auth from the React frontend.
2. **Token Issuance**: Supabase returns a JWT `access_token` and `refresh_token` stored securely in the browser.
3. **API Request**: When making calls to Node.js, the React API interceptor appends `Authorization: Bearer <access_token>`.
4. **Token Verification**: Node.js `authMiddleware` validates the token with `supabase.auth.getUser(token)`.
5. **Context Binding**: The verified user ID is bound to `req.user.id`. Client-provided user IDs are strictly ignored.

### B. Document Upload & Ingestion Flow
1. **Upload**: the web app posts the file to `POST /api/documents/upload` (multipart). The backend validates type (PDF/TXT/MD) and size, then writes the bytes to document storage (Supabase Storage, or `LOCAL_STORAGE_DIR` in development) at `user_id/document_id/filename`.
2. **Registration**: Node records the document in `documents` with status `pending`.
3. **RAG Dispatch**: Node calls `POST /rag/process-document` with the storage path and mime type.
4. **Read the real file**: the RAG service downloads those bytes from the same storage and extracts page text. A file with no extractable text fails; nothing is indexed in its place.
5. **Chunking**: sliding-window chunks carry `user_id`, `document_id`, `file_name`, `subject`, `chapter`, `page`, `chunk_index`, `chunk_id`.
6. **Embedding and indexing**: 384-d embeddings (hosted `gemini-embedding-001` by default, local `all-MiniLM-L6-v2` as an option) are written to Supabase pgvector, and the chunk count is read back to verify the write.
7. **Status**: Node stores `status` (`completed`/`failed`), `chunks_indexed` and `processing_error`, and the client shows exactly that.

The legacy path (`POST /api/documents` after a direct browser-to-Supabase-Storage upload) is still supported, but the backend now verifies the object exists before creating the row.

### C. Test Submission & AI Mistake Diagnosis Flow
1. **Attempt Submission**: Student finishes a test in React and calls `POST /api/attempts/:id/complete`.
2. **Grading**: Node.js grades each answer against the correct answer key in the database and computes the overall percentage score.
3. **Wrong Answer Detection**: Incorrect answers are identified.
4. **Mistake rows first**: every wrong answer is stored immediately with `diagnosis_status = 'pending'`, `category = 'unknown'`, `reason = NULL`. The response is fast and contains no invented content.
5. **Background diagnosis**: Node diagnoses the pending rows (2 at a time) through Python `POST /rag/analyze-mistake`.
6. **Tenant-isolated retrieval**: Python queries the vector store with `where={"user_id": user_id}`, so only the student's own material is searched.
7. **Gemini**: retrieved chunks, the question, the student's answer and the correct answer go to `gemini-flash-latest`, which must return `category`, `confidence`, `reason`, `explanation`, `recommended_action` and practice questions. A response missing any required field is rejected.
8. **Outcome**: success stores the diagnosis and insight (`diagnosed`); failure stores `diagnosis_status = 'failed'` plus `diagnosis_error` and no insight. `POST /api/mistakes/:id/diagnose` retries a failed row.

---

## 4. Security & Tenant Isolation Model

| Surface | Protection Mechanism |
|---|---|
| **Client Secrets** | React only has `VITE_SUPABASE_URL` and `VITE_SUPABASE_PUBLISHABLE_KEY`. `SUPABASE_SERVICE_ROLE_KEY` and `GEMINI_API_KEY` are never exposed to the frontend. |
| **API Endpoints** | All protected routes require a valid Supabase JWT Bearer token. |
| **Data Ownership** | Every controller and repository explicitly enforces `auth.uid() = user_id`. |
| **Cross-Tenant Test** | Automated test `tests/security.test.js` verifies User A receives 404 when querying User B's documents, attempts, mistakes, or insights. |
| **Network Security** | Helmet security headers enabled; strict CORS whitelist configured (no `*` in production); rate limiters prevent DDoS and credential stuffing. |
