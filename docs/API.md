# Study Insights API Reference Manual

Base URLs:
- **Node.js Main Backend**: `http://localhost:5000/api`
- **Python RAG Microservice**: `http://localhost:8000`

---

## 1. Node.js Backend API

All protected endpoints require the following header:
```http
Authorization: Bearer <supabase_access_token>
```

### Standard Response Formats

**Success:**
```json
{
  "success": true,
  "data": { ... }
}
```

**Error:**
```json
{
  "success": false,
  "error": {
    "code": "RESOURCE_NOT_FOUND",
    "message": "Document not found or access denied."
  }
}
```

---

### Auth failures

A protected endpoint answers a rejected session with a stable code, never a bare
message the client has to interpret:

| Status | `error.code` | Meaning | What the app does |
| --- | --- | --- | --- |
| `401` | `UNAUTHORIZED` | Missing, malformed, expired or revoked access token | Refreshes the Supabase session once and replays the request; if the refresh fails it shows one line and opens sign-in |
| `503` | `AUTH_UNAVAILABLE` | Supabase Auth itself could not be reached or errored, so the token was never judged | Shows "could not check your session, try again" and keeps the session |

`AUTH_UNAVAILABLE` exists so a brief Supabase Auth outage does not read as an
expired session and sign a student out for nothing. Authentication runs before
any handler: a request with a bad token never reaches a controller, so nothing
is created, consumed or cached on a rejected session.

---

### System & Health

#### `GET /api/health`
Checks overall status of the Node API and dependent microservices.
- **Auth:** Public
- **Response:**
  ```json
  {
    "success": true,
    "data": {
      "status": "online",
      "version": "1.0.0",
      "environment": "development",
      "services": {
        "database": "configured",
        "ragServer": "ok"
      },
      "timestamp": "2026-09-19T11:45:00.000Z"
    }
  }
  ```

---

### Profile Management

#### `GET /api/profile`
Retrieves the profile of the authenticated student.
- **Auth:** Required

#### `PATCH /api/profile`
Updates profile information.
- **Auth:** Required
- **Body:**
  ```json
  {
    "name": "Alex Morgan",
    "class": "Class 12",
    "exam": "JEE Advanced"
  }
  ```

---

### Documents & Study Notes

#### `GET /api/documents`
Lists all study documents uploaded by the authenticated user.

#### `POST /api/documents/upload`
Uploads a file and indexes it. `multipart/form-data` with `file` (PDF, TXT or MD, up to 25 MB), optional `subject` and `chapter`.
Returns `201` with the document, whose `status` is `completed` (with `chunks_indexed`) or `failed` (with `processing_error`). Rejected types return `400 DOCUMENT_TYPE_UNSUPPORTED`; a file that cannot be read returns `status: "failed"` and a message.

#### `POST /api/documents`
Registers metadata for a file the client already uploaded to storage, then processes it in the background. Returns `400 DOCUMENT_UPLOAD_MISSING` if the object is not in storage.
- **Body:**
  ```json
  {
    "file_name": "Kinematics_Chapter_1.pdf",
    "storage_path": "user-uuid/doc-uuid/Kinematics_Chapter_1.pdf",
    "file_size": 2048500,
    "mime_type": "application/pdf",
    "subject": "Physics",
    "chapter": "Kinematics"
  }
  ```

#### `GET /api/documents/:id`
Retrieves single document metadata.

#### `DELETE /api/documents/:id`
Deletes the document's vectors first (so it cannot be cited), then the stored file and the row. Returns `503 RAG_DELETE_FAILED` if the vector delete fails.

---

### Tests & Questions

#### `GET /api/tests`
Lists available diagnostic assessments for the student.

#### `POST /api/tests`
Creates a test with embedded questions.
- **Body:**
  ```json
  {
    "title": "Thermodynamics Diagnostics",
    "subject": "Physics",
    "chapter": "Heat & Thermodynamics",
    "questions": [
      {
        "question_text": "In an adiabatic process, what remains zero?",
        "options": ["Heat exchange (Q=0)", "Work done (W=0)", "Internal energy change (dU=0)", "Pressure change"],
        "correct_answer": "Heat exchange (Q=0)",
        "explanation": "Adiabatic definition entails no heat exchange across boundaries.",
        "topic": "First Law",
        "difficulty": "medium"
      }
    ]
  }
  ```

#### `POST /api/tests/generate`
Builds a practice test with the RAG service (Gemini).
- **Body:** `exam`, `classLevel`, `subject` or `subjects[]`, `chapter` or `chapters{}`, `subtopic`, `difficulty`, `count` (3-150), `durationMinutes`.
- **Provider calls:** the RAG service asks Gemini for at most 25 questions per call, so a 25-question test is one provider call and a 100-question test is four.
- **Repeat presses:** a press with the same request within 3 minutes returns the test that was just built (same id) instead of generating again. A press that arrives while a generation is still running joins that generation.
- **Provider limits:** a Gemini 429 is retried with exponential backoff and jitter before the request fails, and the provider's own wording is never returned to a client.
- **Backup provider:** when every Gemini model is busy, the same prompt goes to Groq (`GROQ_API_KEY`), which has its own quota and model list, and its answer is read by the same validation (four distinct options, the correct answer must be one of them, nothing already used). A test the backup builds is a normal test. Only when both providers fail does the request fail, and the curated question bank stays the last resort.
- **Rate limited:** `429` with `error.code = "RATE_LIMIT_EXCEEDED"` or `"AI_PROVIDER_RATE_LIMITED"`, a plain sentence, `error.retry_after_seconds` and a `Retry-After` header.
- **Other failures:** `503`/`504` with a plain sentence. A non-quota failure is never reported as a rate limit.

#### `GET /api/tests/:id`
Returns test details and its questions.

#### `DELETE /api/tests/:id`
Deletes a test owned by the authenticated user.

---

### Test Attempts & Grading

#### `POST /api/tests/:id/start`
Starts a new attempt session.
- **Response:**
  ```json
  {
    "success": true,
    "data": {
      "id": "attempt-uuid",
      "test_id": "test-uuid",
      "started_at": "2026-09-19T11:45:00.000Z"
    }
  }
  ```

#### `POST /api/attempts/:id/answers`
Submits a single answer during the quiz.
- **Body:**
  ```json
  {
    "question_id": "question-uuid",
    "selected_answer": "Heat exchange (Q=0)",
    "time_taken": 45
  }
  ```

#### `POST /api/attempts/:id/complete`
Submits and grades the attempt, calculates score percentage, and triggers RAG mistake diagnosis for incorrect answers.
- **Body (optional batch answers):**
  ```json
  {
    "answers": [
      {
        "question_id": "question-uuid",
        "selected_answer": "Option A",
        "time_taken": 30
      }
    ]
  }
  ```

---

### Mistakes & Insights

#### `GET /api/mistakes`
Lists mistakes. Supports query filtering: `?category=conceptual`.

#### `GET /api/mistakes/:id`
Retrieves a single mistake with associated AI insight and practice questions.

#### `GET /api/insights`
Lists AI insights.

#### `GET /api/insights/:id`
Retrieves a specific cognitive diagnosis.

---

## 2. Python RAG Microservice API

Internal RPC endpoints invoked by the Node.js backend.

### `GET /health`
Returns microservice health and vector store status.

Every `/rag/*` endpoint requires the `x-service-token` header matching `RAG_SERVICE_TOKEN`; a missing or wrong token is `401`, an unconfigured token is `503`.

### `POST /rag/process-document`
Reads the stored file and indexes its real text.
- **Body:**
  ```json
  {
    "user_id": "student-uuid",
    "document_id": "doc-uuid",
    "storage_path": "student-uuid/doc-uuid/notes.pdf",
    "file_name": "notes.pdf",
    "mime_type": "application/pdf",
    "subject": "Physics",
    "chapter": "Motion"
  }
  ```
- **Response:** `{ "status": "completed", "document_id": "...", "chunks_indexed": 42, "pages": 6, "characters": 18421, "embedding_backend": "gemini:gemini-embedding-001", "vector_store": "supabase-pgvector" }`
- **Errors:** `422` when the file is missing, empty, unsupported or has no extractable text; `503` when storage or the vector store is unavailable. A placeholder is never indexed.

### `DELETE /rag/documents/{document_id}?user_id=...`
Deletes that user's chunks for the document.

### `POST /rag/analyze-mistake`
- **Body:**
  ```json
  {
    "user_id": "student-uuid",
    "document_ids": ["doc-uuid"],
    "mistake": {
      "question": "What is the unit of electric current?",
      "student_answer": "Volt",
      "correct_answer": "Ampere",
      "topic": "Current Electricity",
      "subject": "Physics",
      "chapter": "Circuits"
    }
  }
  ```
- **Response:**
  ```json
  {
    "category": "conceptual",
    "confidence": 0.88,
    "reason": "Confused electric potential with rate of charge flow.",
    "explanation": "Volts measure potential difference, whereas Amperes measure current (Coulombs per second).",
    "recommended_action": "Review the fundamental definitions in Chapter 3.",
    "practice_questions": [
      {
        "question_text": "Which formula defines electric current?",
        "options": ["I = Q / t", "I = V * R", "I = W / Q", "I = F * d"],
        "correct_answer": "I = Q / t",
        "explanation": "Current is defined as the rate of flow of electric charge."
      }
    ],
    "sources": [
      {
        "document_id": "doc-uuid",
        "file_name": "notes.pdf",
        "page": 2,
        "score": 0.91,
        "excerpt": "Electric current is the rate of flow of charge through any cross-section..."
      }
    ]
  }
  ```
- **Backup provider:** when every Gemini model is busy, the same prompt goes to Groq (`GROQ_API_KEY`) and its answer passes the same schema validation. A backup diagnosis is stored like any other; only when both providers fail does the mistake stay `diagnosis_status = 'failed'` with its honest reason and no reason text.

### `POST /rag/ask-doubt`
Answers one student doubt from retrieved study material plus the question and any attachment.
- **Body:** `user_id`, `query` (or an attachment), `subject` (default `General`, `Auto-Detect` is treated as "infer it"), `chapter`, and optionally `file_content` (base64), `file_name`, `file_type` (`image/jpeg`, `image/png`, `image/webp`, `application/pdf`).
- **Provider resilience:** each model in the fallback list gets two attempts with exponential backoff and jitter; when a model stays busy the next model is tried instead of failing the request. The whole chain stops inside a 60s budget so the Node API's 110s timeout is never reached.
- **Backup provider:** when every Gemini model is busy, the same prompt goes to Groq (`GROQ_API_KEY`) with its own quota and model list. Image attachments are never sent to it. If the backup fails too, the provider error stands.
- **When every model is busy:** if retrieval found passages, the answer is those passages quoted, with their source citations, and `answer_source = "indexed_passages"`. With nothing retrieved there is nothing honest to quote, so the provider error stands.
- **Retrieval failure:** an embedding provider failure is logged and the doubt is answered without study context rather than failing outright.
- **Response:** `answer`, `sources[]`, `key_takeaways[]`, `suggested_followups[]`, `confidence`, `answer_source` (`ai` or `indexed_passages`).
- **Busy:** `429` with `error.code = "AI_PROVIDER_RATE_LIMITED"`, `error.retry_after_seconds` and a `Retry-After` header. `503`/`504` carry a plain sentence; the provider's own wording is never returned to a client.
