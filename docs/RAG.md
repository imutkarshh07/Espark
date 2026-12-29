# RAG Pipeline

## Components

```
POST /api/documents/upload
   └─ Node: validate type/size → storage.save() → documents row (pending)
        └─ POST /rag/process-document (x-service-token)
             ├─ DocumentStore.fetch(storage_path)      Supabase Storage | local disk
             ├─ PDFDocumentLoader.extract_pages()      pypdf | text/markdown
             ├─ TextChunker.chunk_document()           500 words, 100 overlap
             ├─ EmbeddingGenerator.embed_texts()       gemini-embedding-001 (384-d)
             └─ VectorStore.add_documents()            ChromaDB | Supabase pgvector
                  └─ count_document_chunks() verifies the write
        └─ documents row: completed + chunks_indexed, or failed + processing_error
```

## Ingestion rules

- Supported formats: **PDF, TXT, Markdown**. The app's upload endpoint rejects anything else.
- The stored bytes are always opened. `storage_path` is required by the API schema; a missing object is `422`.
- Text extraction failure, an empty file, or a PDF with no text layer (a scan) is an error. The service raises instead of indexing a placeholder.
- `chunks_indexed` is read back from the vector store after the insert; a mismatch fails the request.
- `POST /rag/process-document` returns `chunks_indexed`, `pages`, `characters`, `embedding_backend` and `vector_store`, so callers can report exactly what happened.

## Embeddings

The hosted Gemini embedding model (`gemini-embedding-001`, `output_dimensionality=384`, unit-normalised) by default — nothing heavy runs in the container, so the service fits a small instance. Set `EMBEDDING_BACKEND=sentence-transformers` to run `all-MiniLM-L6-v2` locally instead; that needs `pip install -r requirements-local.txt`. Both produce 384 dimensions, matching `vector(384)` in `supabase/schema.sql`.

If it cannot be loaded the service **fails at startup** with a message pointing at `requirements.txt`. Setting `ALLOW_DEGRADED_FALLBACK=true` is the only way to run the deterministic MD5 word-hash fallback, which is not semantic; the service then logs an error and `/health` reports `degraded: true` and `embedding_backend: "hash-fallback"`.

## Vector stores

| Store | When | Failure behaviour |
|---|---|---|
| `ChromaVectorStore` | default; persistent at `CHROMA_PATH` | raises `VectorStoreError`; in-memory list only with `ALLOW_DEGRADED_FALLBACK=true` |
| `SupabaseVectorStore` | when `SUPABASE_URL` + `SUPABASE_SERVICE_ROLE_KEY` are set | raises on insert, query and delete failures (never returns `[]` to hide a broken path) |

Both enforce `user_id` filtering on every query. `match_document_chunks` in `supabase/schema.sql` is the pgvector query.

## Mistake diagnosis

```
POST /rag/analyze-mistake
  ├─ retrieve top-k chunks for the student (user_id scoped, optional subject/chapter)
  ├─ Gemini: category, confidence, reason, explanation, recommended_action, practice questions
  └─ strict validation: missing reason/explanation/action or an unknown category is rejected
```

There is no template diagnosis. If Gemini is unconfigured or fails on every model, the diagnosis is first sent to the backup provider (Groq, `GROQ_API_KEY`): same prompt, same schema checks, its own quota and model list. A backup diagnosis is a normal diagnosis. Only when both providers fail does the endpoint return `503` with a code (`AI_PROVIDER_NOT_CONFIGURED`, `AI_PROVIDER_RATE_LIMITED`, `AI_PROVIDER_INVALID_RESPONSE`, ...), and the backend records `diagnosis_status = 'failed'` with the error and no reason. The backup gets only the time left inside the Node API's 120s window, never a fresh timeout.

## Practice and test generation

```
POST /rag/generate-questions     (the main quiz)
POST /rag/generate-practice      (targeted practice for one topic)
  ├─ Gemini: 25 questions per batch, in batches until the requested count is met
  ├─ every question checked: 4 distinct options, correct answer is one of them, not already used
  └─ if every model is busy: the same prompt goes to the backup provider, same checks
```

The batch size (25) and the Node side's 3-minute generation cache are unchanged. A backup answer that is short is topped up in another batch; one that does not parse into usable questions is discarded, the Gemini error stands, and the backend falls back to its curated question bank.

## Doubt solving

```
POST /rag/ask-doubt
  ├─ retrieve top-k chunks for the student (user_id scoped, optional subject/chapter)
  ├─ Gemini: answer, key takeaways, follow-up questions (attachment as image or extracted PDF text)
  └─ if every model stays busy: answer with the retrieved passages, quoted, and their citations
```

Each model in the fallback list gets two attempts with exponential backoff and jitter, then the next model is tried; the chain stops inside a 60s budget, below the Node API's 110s timeout. A model that answers `404` (retired for newer keys) is skipped without spending an attempt.

When every Gemini model is busy, the doubt is first sent to a second provider (Groq, `GROQ_API_KEY`), which has its own quota: same prompt, same JSON contract, its own model list. Image attachments are never sent there, because a text model cannot read an image; an image doubt goes straight to the retrieved-passages path. If the backup fails too, the provider error stands.

When every model is busy and retrieval found material, the answer is those passages quoted with `answer_source = "indexed_passages"` and the same source citations a generated answer gets. Nothing is invented: with no retrieved passage the endpoint returns the provider error (`AI_PROVIDER_RATE_LIMITED`, `AI_PROVIDER_UNAVAILABLE`, ...) with a wait time instead. A retrieval failure is logged and the doubt is answered without study context.

## Health

`GET /health` reports `status` (`ok`/`degraded`), `model`, `vector_store`, `embedding_backend`, `embedding_dimension`, `document_storage` and `gemini_key_configured`. It describes the backends actually in use.
