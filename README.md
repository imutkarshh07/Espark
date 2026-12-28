# ESpark (Study Insights)

An AI-powered academic evaluation and cognitive diagnostic platform: a **React Native Expo** mobile app, a **React + Vite** web app, a **Node.js/Express** API, a **Python FastAPI RAG microservice**, and **Supabase Postgres + Storage**.

The rule the code follows: nothing is presented as real that was not produced by a real model or a real file. Documents are indexed from their actual text, every mistake diagnosis comes from Gemini or is explicitly marked as failed, and every fallback is either loud or a hard error.

---

## Architecture

- **Mobile app (`my-app/`)**: Expo Router screens for dashboard, tests, mistakes, insights, focus mode and doubt solving. Talks to the API with a Supabase access token, and shows a mistake's real `diagnosis_status` (`pending` / `diagnosed` / `failed`) with a retry instead of placeholder text.
- **Web app (`frontend/`)**: React + Vite portal (documents, tests, mistakes, profile).
- **API (`backend/`)**: `route -> controller -> service -> repository -> Supabase`, helmet, rate limits, Supabase JWT verification, per-user filtering and RLS.
- **RAG service (`rag-server/`)**: FastAPI. Reads the uploaded file from document storage, extracts text (PDF/TXT/Markdown), chunks it, embeds it with `gemini-embedding-001` at 384-d (or the local `all-MiniLM-L6-v2` when `EMBEDDING_BACKEND=sentence-transformers`), indexes it in Supabase pgvector, and diagnoses mistakes with Gemini.
- **Database**: Supabase Postgres. `supabase/schema.sql` is the single source of truth for tables, indexes and RLS policies.

## Ports

| Component | Port | Command |
|---|---|---|
| Node API | `5000` | `cd backend && npm run dev` |
| RAG service | `8000` | `cd rag-server && python -m uvicorn app.main:app --reload --port 8000` |
| Web app | `5173` | `cd frontend && npm run dev` |
| Expo bundler | `8081` | `cd my-app && npx expo start` |

## Quick start

Full detail in [docs/SETUP.md](docs/SETUP.md).

```bash
# 1. Database: paste supabase/schema.sql into the Supabase SQL editor, then
#    create a private Storage bucket named "study-documents".

# 2. API
cd backend
cp .env.example .env      # fill SUPABASE_*, RAG_SERVICE_TOKEN
npm install
npm run dev

# 3. RAG service
cd rag-server
cp .env.example .env      # same RAG_SERVICE_TOKEN, GEMINI_API_KEY, storage config
python -m venv venv && source venv/bin/activate   # Windows: venv\Scripts\activate
pip install -r requirements.txt
python -m uvicorn app.main:app --reload --port 8000

# 4. Web app
cd frontend
cp .env.example .env
npm install && npm run dev
```

`npm run start:services` (root) launches the API and the RAG service together on macOS, Linux and Windows.

## Document ingestion

`POST /api/documents/upload` (multipart `file`, plus `subject` and `chapter`) stores the file and indexes it synchronously:

- Supported: **PDF, TXT, Markdown**. Anything else is rejected with `DOCUMENT_TYPE_UNSUPPORTED`.
- The RAG service opens the stored bytes, extracts the text, chunks it and embeds it. A PDF with no extractable text (a scan) fails with a clear message instead of being indexed as a placeholder.
- The document row records `status` (`completed` / `failed`), `chunks_indexed` and `processing_error`. The web app shows those values.
- `POST /api/documents` (JSON) still registers a file the client uploaded directly to Supabase Storage, but only after the object is confirmed to exist.

## Mistake diagnosis

Every wrong answer becomes a mistake row with `diagnosis_status`:

- `pending`: the real Gemini diagnosis is running in the background.
- `diagnosed`: `category`, `reason`, `confidence` and the insight come from Gemini.
- `failed`: the AI call failed. `reason` stays `NULL`, `diagnosis_error` explains why, and no insight is written. `POST /api/mistakes/:id/diagnose` retries it.

There is no template diagnosis anywhere in the codebase.

## Tests

```bash
cd backend && npm test                       # 27 Jest/Supertest tests
cd rag-server && python -m pytest tests -q   # 38 pytest tests
cd rag-server && python -m unittest tests/test_standalone.py   # 21 tests (same suite, no pytest needed)
cd my-app && npx tsc --noEmit                # mobile type check
```

## Documentation

- [Local setup](docs/SETUP.md)
- [Architecture](docs/ARCHITECTURE.md)
- [API reference](docs/API.md)
- [Database schema](docs/DATABASE.md) (canonical SQL: [supabase/schema.sql](supabase/schema.sql))
- [RAG pipeline](docs/RAG.md)
- [Deployment](docs/DEPLOYMENT.md)
- [Agent/contributor notes](AGENTS.md)
