const path = require('path');
const crypto = require('crypto');
const documentRepository = require('../repositories/documentRepository');
const ragService = require('./ragService');
const storageService = require('./storageService');
const config = require('../config');
const logger = require('../utils/logger');

// Formats the ingestion pipeline can actually read (see rag-server/app/rag/document_loader.py).
const ALLOWED_EXTENSIONS = ['.pdf', '.txt', '.md', '.markdown'];

const MIME_BY_EXTENSION = {
  '.pdf': 'application/pdf',
  '.txt': 'text/plain',
  '.md': 'text/markdown',
  '.markdown': 'text/markdown',
};

class DocumentService {
  async listDocuments(userId) {
    return await documentRepository.getByUser(userId);
  }

  async getDocument(id, userId) {
    const doc = await documentRepository.getById(id, userId);
    if (!doc) {
      const err = new Error('Document not found or access denied.');
      err.statusCode = 404;
      err.code = 'DOCUMENT_NOT_FOUND';
      throw err;
    }
    return doc;
  }

  /**
   * Register a document that the client uploaded straight to storage.
   * The stored object must exist: registering a row for a file that was never
   * uploaded is exactly how documents used to look "indexed" while empty.
   */
  async createDocument(userId, docData) {
    const exists = await storageService.exists(docData.storage_path);
    if (!exists) {
      const err = new Error(
        'The uploaded file was not found in document storage. Upload the file before registering it.'
      );
      err.statusCode = 400;
      err.code = 'DOCUMENT_UPLOAD_MISSING';
      throw err;
    }

    const document = await documentRepository.create({
      user_id: userId,
      file_name: docData.file_name,
      storage_path: docData.storage_path,
      file_size: docData.file_size || null,
      mime_type: docData.mime_type || 'application/pdf',
      status: 'pending',
      subject: docData.subject || 'General',
      chapter: docData.chapter || 'General',
    });

    // Processing runs in the background; the record reports its real status.
    this.processDocument(document).catch((err) => {
      logger.error(`[DocumentService] Async processing failure for ${document.id}: ${err.message}`);
    });

    return document;
  }

  /**
   * Accept a file upload, store it, and index it. Returns the document with the
   * real outcome (completed + chunks_indexed, or failed + processing_error).
   */
  async uploadDocument(userId, { file, subject = 'General', chapter = 'General' }) {
    if (!file || !file.buffer || file.buffer.length === 0) {
      const err = new Error('Choose a file to upload.');
      err.statusCode = 400;
      err.code = 'DOCUMENT_UPLOAD_EMPTY';
      throw err;
    }

    const extension = path.extname(file.originalname || '').toLowerCase();
    if (!ALLOWED_EXTENSIONS.includes(extension)) {
      const err = new Error(`Unsupported file type '${extension || 'unknown'}'. Upload a PDF, TXT or Markdown file.`);
      err.statusCode = 400;
      err.code = 'DOCUMENT_TYPE_UNSUPPORTED';
      throw err;
    }

    if (file.size > config.storage.maxUploadBytes) {
      const err = new Error(
        `File is larger than the ${Math.round(config.storage.maxUploadBytes / (1024 * 1024))} MB upload limit.`
      );
      err.statusCode = 413;
      err.code = 'DOCUMENT_TOO_LARGE';
      throw err;
    }

    const documentId = crypto.randomUUID();
    const safeName = path.basename(file.originalname).replace(/[^a-zA-Z0-9._-]/g, '_');
    const storagePath = `${userId}/${documentId}/${safeName}`;
    const mimeType = file.mimetype && file.mimetype !== 'application/octet-stream'
      ? file.mimetype
      : MIME_BY_EXTENSION[extension] || 'application/octet-stream';

    await storageService.save(storagePath, file.buffer, mimeType);

    const document = await documentRepository.create({
      id: documentId,
      user_id: userId,
      file_name: file.originalname,
      storage_path: storagePath,
      file_size: file.size,
      mime_type: mimeType,
      status: 'pending',
      subject: subject || 'General',
      chapter: chapter || 'General',
    });

    return await this.processDocument(document);
  }

  async processDocument(document) {
    await documentRepository.updateStatus(document.id, 'processing');

    try {
      const result = await ragService.processDocument({
        userId: document.user_id,
        documentId: document.id,
        storagePath: document.storage_path,
        fileName: document.file_name,
        mimeType: document.mime_type,
        subject: document.subject,
        chapter: document.chapter,
      });

      const updated = await documentRepository.updateStatus(document.id, 'completed', null, {
        chunks_indexed: result.chunks_indexed || 0,
      });
      logger.info(
        `[DocumentService] Document ${document.id} indexed: ${result.chunks_indexed} chunks from ${result.pages} pages`
      );
      return { ...document, ...updated, status: 'completed', chunks_indexed: result.chunks_indexed || 0 };
    } catch (err) {
      const message = err.message || 'Document processing failed.';
      logger.error(`[DocumentService] Processing failed for ${document.id}: ${message}`);
      const updated = await documentRepository.updateStatus(document.id, 'failed', message, {
        chunks_indexed: 0,
      });
      return { ...document, ...updated, status: 'failed', processing_error: message };
    }
  }

  async deleteDocument(id, userId) {
    const doc = await this.getDocument(id, userId);

    // Remove the vectors first: a deleted document must not stay citable.
    await ragService.deleteDocumentChunks({ userId, documentId: doc.id });

    if (doc.storage_path) {
      await storageService.remove(doc.storage_path);
    }
    return await documentRepository.delete(id, userId);
  }
}

module.exports = new DocumentService();
