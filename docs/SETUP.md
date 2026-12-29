# Local Development Setup

Runs the whole stack on macOS, Linux or Windows. Node 18+, Python 3.10–3.12, npm 9+.

---

## 1. Ports

| Service | Port | URL |
|---|---|---|
| Node API | `5000` | `http://localhost:5000/api` |
| RAG service | `8000` | `http://localhost:8000` |
| Web app | `5173` | `http://localhost:5173` |
| Expo bundler | `8081` | `npx expo start` |

The API port is `PORT` (default **5000**). Keep the web/mobile `API_URL` on the same port.

---

## 2. Database and storage (Supabase)

1. Supabase Dashboard → **SQL Editor** → New query.
2. Paste all of [`supabase/schema.sql`](../supabase/schema.sql) and click **Run**. It is idempotent and also contains the `ALTER TABLE` statements that upgrade an older database (new columns, `document_chunks`, `match_document_chunks`, `focus_sessions`, `study_activities`).
3. **Storage** → New bucket → name `study-documents` → **Private**.

That file is the only schema source; `docs/DATABASE.md` documents it rather than duplicating the DDL.

---

## 3. RAG service (`rag-server/`)

```bash
cd rag-server
python -m venv venv
source venv/bin/activate        # Windows: venv\Scripts\activate
pip install -r requirements.txt
cp .env.example .env
```

`rag-server/.env`:

```env
PORT=8000
ENVIRONMENT=development

# Gemini
GEMINI_API_KEY=your-gemini-api-key
GEMINI_MODEL=gemini-flash-latest
# Optional: a second provider so a doubt still gets answered when every
# Gemini model is busy. Text only. Leave empty to disable.
GROQ_API_KEY=
GROQ_MODEL=openai/gpt-oss-120b
GROQ_FALLBACK_MODELS=openai/gpt-oss-20b,qwen/qwen3.8-27b

# Shared secret with the Node backend (required, the service fails closed)
# openssl rand -hex 32
RAG_SERVICE_TOKEN=the-same-value-as-backend

# Document storage: Supabase Storage in production ...
SUPABASE_URL=https://your-project.supabase.co
SUPABASE_SERVICE_ROLE_KEY=your-service-role-key
STORAGE_BUCKET=study-documents

# ... or local disk for development without Supabase (absolute path recommended)
# LOCAL_STORAGE_DIR=/absolute/path/to/espark/backend/.local-storage

# Vector store
CHROMA_PATH=./data/chroma
EMBEDDING_BACKEND=gemini          # or sentence-transformers for the local model
GEMINI_EMBEDDING_MODEL=gemini-embedding-001
EMBEDDING_DIMENSION=384           # must match vector(384) in schema.sql
EMBEDDING_MODEL_NAME=all-MiniLM-L6-v2

# Development only: allow the non-semantic hash embedding / in-memory chunk list
# when chromadb or sentence-transformers are missing. Default false = fail loudly.
ALLOW_DEGRADED_FALLBACK=false
```

Start it:

```bash
python -m uvicorn app.main:app --reload --port 8000
```

`pip install -r requirements.txt` is the light set: the embedding model is hosted on Gemini, so there is no torch. `pip install -r requirements-local.txt` adds `sentence-transformers` and `chromadb` for offline work; the first start then downloads the 90 MB `all-MiniLM-L6-v2` model. With no usable embedding backend the service refuses to start (unless `ALLOW_DEGRADED_FALLBACK=true`) instead of silently indexing with a word-hash vector.

Check `GET /health`: it reports the real `vector_store`, `embedding_backend` and `document_storage` in use, and `degraded: true` if any fallback is active.

---

## 4. API (`backend/`)

```bash
cd backend
npm install
cp .env.example .env
```

`backend/.env`:

```env
NODE_ENV=development
PORT=5000

SUPABASE_URL=https://your-project.supabase.co
SUPABASE_PUBLISHABLE_KEY=your-publishable-key
SUPABASE_SERVICE_ROLE_KEY=your-service-role-key

RAG_SERVER_URL=http://localhost:8000
RAG_SERVICE_TOKEN=the-same-value-as-rag-server   # required, the RAG service returns 503 without it

FRONTEND_URL=http://localhost:5173

# Document storage. With Supabase configured, uploads go to Supabase Storage.
# Without it, set LOCAL_STORAGE_DIR (same directory the RAG service reads):
# LOCAL_STORAGE_DIR=./.local-storage
# STORAGE_BUCKET=study-documents
```

```bash
npm run dev     # nodemon
npm test        # Jest + Supertest
```

Without `SUPABASE_URL`/`SUPABASE_SERVICE_ROLE_KEY` the API runs on a process-local store and logs a warning at boot; records are lost on restart and `/api/health` reports `database: "process-memory"`. That mode is for development only.

---

## 5. Web app (`frontend/`)

```bash
cd frontend
cp .env.example .env
npm install
npm run dev
```

`frontend/.env`:

```env
VITE_SUPABASE_URL=https://your-project.supabase.co
VITE_SUPABASE_PUBLISHABLE_KEY=your-publishable-key
VITE_API_BASE_URL=http://localhost:5000/api
```

The Supabase URL and key are read from the environment only; the app throws a clear error at boot if they are missing.

---

## 6. Mobile app (`my-app/`)

```bash
cd my-app
cp .env.example .env
npm install
npx expo start
```

`my-app/.env`:

```env
EXPO_PUBLIC_SUPABASE_URL=https://your-project.supabase.co
EXPO_PUBLIC_SUPABASE_ANON_KEY=your-supabase-publishable-key
EXPO_PUBLIC_API_URL=http://localhost:5000/api   # Android emulator: http://10.0.2.2:5000/api
```

The mobile screens render the API's diagnosis state instead of inventing one. `diagnosis_status` is
`pending`, `diagnosed` or `failed`, `reason` exists only for a real diagnosis, and a pending or failed
row shows **Run AI diagnosis** / **Retry AI diagnosis**, which calls `POST /api/mistakes/:id/diagnose`
and reloads the row. No screen falls back to example mistakes, example percentages or a fabricated
installed-app list; missing data is shown as missing.

Checks before shipping a mobile change:

```bash
cd my-app
npx tsc --noEmit
npx expo-doctor
npx expo export --platform android --output-dir /tmp/export-android
npx expo export --platform ios --output-dir /tmp/export-ios
```

An installable Android APK is built with EAS: `eas build --profile preview --platform android`.
`eas.json` already sets `buildType: apk` plus the public `EXPO_PUBLIC_*` values for the `preview` and
`production` profiles, and `app.json` carries the EAS `projectId`, so the build needs the owner's Expo
account, not a local Android SDK.

---

## 7. Both services at once

```bash
npm run start:services      # root: starts uvicorn on 8000 and the API on 5000
```

On Windows this uses `python`, elsewhere `python3`; override with `PYTHON=...`.

---

## 8. Troubleshooting

- **`Service authentication is not configured` (503)**: `RAG_SERVICE_TOKEN` is empty in `rag-server/.env`.
- **401 from the RAG service**: the two `RAG_SERVICE_TOKEN` values differ.
- **`Document storage is not configured` (503)**: set `SUPABASE_*` or `LOCAL_STORAGE_DIR` in both services, pointing at the same place.
- **Upload returns `status: failed`**: read `processing_error` — a scanned PDF with no text layer, or a file type other than PDF/TXT/MD.
- **`match_document_chunks failed`**: re-run `supabase/schema.sql`; the function or `document_chunks` table is missing.
