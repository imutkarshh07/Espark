# Notes for contributors and coding agents

## Shape of the repo

- `backend/` Node 18 Express API: `routes -> controllers -> services -> repositories -> Supabase`.
- `rag-server/` Python FastAPI service: `api -> rag (loader, chunker, pipeline) -> embeddings/vector_store -> services (Gemini)`.
- `frontend/` React + Vite web app. `my-app/` Expo mobile app.
- `supabase/schema.sql` is the only schema source of truth.

## Non-negotiables

1. **No invented content.** If Gemini fails, the mistake stays `diagnosis_status = 'failed'` with `reason = NULL`. Never add a template reason, explanation or practice question to make the UI look complete.
2. **No fake ingestion.** Indexing must read the stored bytes and index their extracted text. A file that cannot be read is an error, not a placeholder chunk.
3. **No silent degradation.** Repositories only use the process-local store when Supabase is genuinely unconfigured, and they log it once. A configured-but-failing query throws `DATABASE_UNAVAILABLE`. The RAG service fails to start without `chromadb`/`sentence-transformers` unless `ALLOW_DEGRADED_FALLBACK=true`, and `/health` then reports `degraded: true`.
4. **Keep the security surface.** Helmet, rate limits, Supabase JWT verification, the fail-closed `RAG_SERVICE_TOKEN`, `user_id` filtering in every query and RLS in the schema all stay.
5. **Docs move with code.** A change to behaviour updates `README.md`, `docs/SETUP.md` and the relevant doc in the same commit. No claim the code does not back.

## Layout rules

- Storage access goes through `backend/src/services/storageService.js` and `rag-server/app/storage/document_store.py` (Supabase Storage or local disk).
- Vector access goes through the `VectorStore` interface; `ChromaVectorStore` and `SupabaseVectorStore` both raise on failure.
- New tables need: DDL + indexes + RLS + a migration `ALTER`/`CREATE IF NOT EXISTS` in `supabase/schema.sql`, and a row in `docs/DATABASE.md`.

## Tests

```bash
cd backend && npm test
cd rag-server && python -m pytest tests -q     # or: python -m unittest tests/test_standalone.py
cd frontend && npm run build
cd my-app && npx tsc --noEmit
```

RAG tests need `RAG_SERVICE_TOKEN` set; `tests/conftest.py` provides one and sends it on every request.

## Housekeeping

No runtime state in git: no `*.sqlite3`, no `rag-server/data/`, no `backend/src/data/*.json`, no committed `.env`. `npm ci` must work on Linux, macOS and Windows — do not pin platform-specific binaries (`@rollup/rollup-darwin-arm64` etc.) as dependencies.
