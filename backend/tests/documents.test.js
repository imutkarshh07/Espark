const fs = require('fs');
const os = require('os');
const path = require('path');

// Configure local disk storage before the app (and its config) is required.
const STORAGE_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'espark-storage-'));
process.env.LOCAL_STORAGE_DIR = STORAGE_ROOT;
process.env.SUPABASE_URL = '';
process.env.SUPABASE_SERVICE_ROLE_KEY = '';

const request = require('supertest');
const app = require('../src/app');
const ragService = require('../src/services/ragService');

const AUTH = 'Bearer mock-token-student-1';

describe('Document upload and ingestion', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('stores the uploaded file and reports the real indexed chunk count', async () => {
    jest.spyOn(ragService, 'processDocument').mockResolvedValue({
      status: 'completed',
      document_id: 'ignored',
      chunks_indexed: 4,
      pages: 1,
    });

    const response = await request(app)
      .post('/api/documents/upload')
      .set('Authorization', AUTH)
      .field('subject', 'Physics')
      .field('chapter', 'Kinematics')
      .attach('file', Buffer.from('Newton second law: F = m a. Momentum p = m v.'), 'notes.txt');

    expect(response.status).toBe(201);
    expect(response.body.data.status).toBe('completed');
    expect(response.body.data.chunks_indexed).toBe(4);

    const stored = path.join(STORAGE_ROOT, response.body.data.storage_path);
    expect(fs.existsSync(stored)).toBe(true);
    expect(fs.readFileSync(stored, 'utf-8')).toContain('Newton second law');
  });

  it('reports a failed indexing run instead of claiming the document is indexed', async () => {
    jest.spyOn(ragService, 'processDocument').mockRejectedValue(
      Object.assign(new Error('No text could be extracted from this file.'), {
        statusCode: 422,
        code: 'RAG_PROCESSING_FAILED',
      })
    );

    const response = await request(app)
      .post('/api/documents/upload')
      .set('Authorization', AUTH)
      .attach('file', Buffer.from('%PDF-1.4 scanned'), 'scan.pdf');

    expect(response.status).toBe(201);
    expect(response.body.data.status).toBe('failed');
    expect(response.body.message).toContain('indexing failed');
    expect(response.body.data.processing_error).toContain('No text could be extracted');
    expect(response.body.data.chunks_indexed).toBe(0);
  });

  it('rejects file types the ingestion pipeline cannot read', async () => {
    const response = await request(app)
      .post('/api/documents/upload')
      .set('Authorization', AUTH)
      .attach('file', Buffer.from('slides'), 'deck.pptx');

    expect(response.status).toBe(400);
    expect(response.body.error.code).toBe('DOCUMENT_TYPE_UNSUPPORTED');
  });

  it('refuses to register a document whose file was never uploaded', async () => {
    const response = await request(app)
      .post('/api/documents')
      .set('Authorization', AUTH)
      .send({
        file_name: 'missing.pdf',
        storage_path: 'student-1/ghost/missing.pdf',
        subject: 'Physics',
      });

    expect(response.status).toBe(400);
    expect(response.body.error.code).toBe('DOCUMENT_UPLOAD_MISSING');
  });

  it('deletes the vectors before dropping the document record', async () => {
    jest.spyOn(ragService, 'processDocument').mockResolvedValue({ chunks_indexed: 1, pages: 1 });
    const deleteChunks = jest.spyOn(ragService, 'deleteDocumentChunks').mockResolvedValue({ status: 'deleted' });

    const upload = await request(app)
      .post('/api/documents/upload')
      .set('Authorization', AUTH)
      .attach('file', Buffer.from('Short notes for deletion.'), 'notes.md');

    const response = await request(app)
      .delete(`/api/documents/${upload.body.data.id}`)
      .set('Authorization', AUTH);

    expect(response.status).toBe(200);
    expect(deleteChunks).toHaveBeenCalledWith({
      userId: 'student-1',
      documentId: upload.body.data.id,
    });
  });
});
