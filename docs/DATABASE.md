# Database Schema & Security

The canonical DDL is [`supabase/schema.sql`](../supabase/schema.sql). Run that file in the Supabase SQL editor. This document describes it; it deliberately does not repeat the SQL, because the two copies used to drift (the markdown copy was missing `document_chunks` and `match_document_chunks`, so following it produced a database the vector path could not use).

## Tables

| Table | Purpose |
|---|---|
| `profiles` | One row per `auth.users` row, created by the `on_auth_user_created` trigger. |
| `documents` | Uploaded study material: `storage_path`, `status`, `processing_error`, `chunks_indexed`. |
| `tests` / `questions` | Generated practice tests and their questions. |
| `attempts` / `answers` | A student's run through a test and each answer. |
| `mistakes` | One row per wrong answer, with the diagnosis state. |
| `insights` / `practice_questions` | The AI diagnosis and its follow-up drills. |
| `focus_sessions` | Study-timer sessions (previously kept in a committed JSON file). |
| `study_activities` | Point-earning activity such as doubt solving. |
| `document_chunks` | pgvector store: chunk text, metadata and a `vector(384)` embedding. |

## Diagnosis state (`mistakes`)

| Column | Meaning |
|---|---|
| `category` | `conceptual`, `careless`, `time_pressure`, `memory`, `calculation`, or `unknown` before a real diagnosis exists. |
| `confidence` | `NULL` until Gemini returns one. |
| `reason` | The model's reason. `NULL` when the diagnosis has not succeeded; never a template. |
| `diagnosis_status` | `pending` → `diagnosed` or `failed`. |
| `diagnosis_error` | Why the diagnosis failed, shown to the student. |

## Document state (`documents`)

`status` moves `pending → processing → completed | failed`. `chunks_indexed` is the number of chunks the vector store confirmed for that document; `processing_error` carries the ingestion failure message.

## Vector search

- `document_chunks` holds one row per chunk: `id TEXT` (chunk id), `document_id`, `user_id`, `chunk_index`, `text`, `metadata JSONB`, `embedding vector(384)`.
- `match_document_chunks(query_embedding, match_count, filter_user_id, filter_subject, filter_chapter)` returns the nearest chunks with cosine similarity, filtered by user.
- The RAG service raises an error when this function or table is missing. It never returns an empty result to hide a broken vector path.

## Row Level Security

RLS is enabled on every table. Policies grant access only to rows the authenticated user owns (`auth.uid() = user_id`), or, for child tables, rows whose parent belongs to the user (`questions` via `tests`, `answers` via `attempts`, `practice_questions` via `insights`, `document_chunks` via `user_id`).

The API uses the service-role key server-side and additionally filters by `user_id` in every repository query; RLS is the second line of defence for direct client access.

## Storage

Bucket `study-documents`, private. Object key convention: `{user_id}/{document_id}/{file_name}`.

Storage RLS policies (create in Dashboard → Storage → Policies) restrict each user to the folder named after their uid:

```
(bucket_id = 'study-documents' AND auth.uid()::text = (storage.foldername(name))[1])
```
for select, insert and delete.

## Migrating an existing database

Re-run `supabase/schema.sql`. It contains `ALTER TABLE ... ADD COLUMN IF NOT EXISTS` statements for `documents.chunks_indexed`, `mistakes.diagnosis_status` and `mistakes.diagnosis_error`, plus `CREATE TABLE IF NOT EXISTS` for `focus_sessions` and `study_activities`, so an older project is brought up to date in one run.
