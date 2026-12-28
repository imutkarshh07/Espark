const axios = require('axios');
const config = require('../config');
const logger = require('../utils/logger');

class RAGService {
  constructor() {
    this.client = axios.create({
      baseURL: config.ragServerUrl,
      timeout: 60000,
      headers: {
        'Content-Type': 'application/json',
        // Service-to-service authentication.
        // The Python RAG service rejects any request missing this header.
        // This value comes from the RAG_SERVICE_TOKEN environment variable
        // and is never sent to mobile or web clients.
        ...(config.ragServiceToken ? { 'x-service-token': config.ragServiceToken } : {}),
      },
    });
  }

  async checkHealth() {
    try {
      const response = await this.client.get('/health');
      return response.data;
    } catch (err) {
      logger.warn('[RAGService] Health check failed:', err.message);
      return { status: 'offline', error: err.message };
    }
  }

  async processDocument({ userId, documentId, storagePath, fileName, subject, chapter, mimeType }) {
    try {
      logger.info(`[RAGService] Requesting process-document for doc ${documentId} (user: ${userId})`);
      const response = await this.client.post(
        '/rag/process-document',
        {
          user_id: userId,
          document_id: documentId,
          storage_path: storagePath,
          file_name: fileName,
          mime_type: mimeType || null,
          subject,
          chapter,
        },
        { timeout: 180000 }
      );
      return response.data;
    } catch (err) {
      const detail = err.response?.data?.detail;
      const message = typeof detail === 'string'
        ? detail
        : detail?.message || err.message || 'RAG document processing failed';
      logger.error(`[RAGService] Failed to process document ${documentId}: ${message}`);
      const processingError = new Error(message);
      processingError.statusCode = err.response?.status || 503;
      processingError.code = 'RAG_PROCESSING_FAILED';
      throw processingError;
    }
  }

  async deleteDocumentChunks({ userId, documentId }) {
    try {
      const response = await this.client.delete(`/rag/documents/${encodeURIComponent(documentId)}`, {
        params: { user_id: userId },
      });
      return response.data;
    } catch (err) {
      logger.error(`[RAGService] Failed to delete chunks for document ${documentId}:`, err.response?.data || err.message);
      const deleteError = new Error('Could not remove this document from the vector index.');
      deleteError.statusCode = 503;
      deleteError.code = 'RAG_DELETE_FAILED';
      throw deleteError;
    }
  }

  async analyzeMistake({ userId, documentIds = [], mistake }) {
    try {
      logger.info(`[RAGService] Requesting mistake analysis for user ${userId}`);
      const response = await this.client.post(
        '/rag/analyze-mistake',
        {
          user_id: userId,
          document_ids: documentIds,
          mistake: {
            question: mistake.question,
            student_answer: mistake.student_answer,
            correct_answer: mistake.correct_answer,
            topic: mistake.topic || 'General',
            subject: mistake.subject || 'General',
            chapter: mistake.chapter || 'General',
          },
        },
        { timeout: 120000 }
      );
      return response.data;
    } catch (err) {
      const upstreamStatus = err.response?.status;
      const detail = err.response?.data?.detail;
      const upstreamCode = typeof detail === 'object' ? detail.code : null;
      const message = typeof detail === 'string'
        ? detail
        : detail?.message || 'The AI diagnosis service is unavailable.';
      logger.error('[RAGService] Mistake analysis failed:', {
        status: upstreamStatus || null,
        code: upstreamCode || null,
      });
      const retryAfterSeconds = typeof detail === 'object' ? detail.retry_after_seconds : undefined;
      const diagnosisError = new Error(message);
      diagnosisError.statusCode = upstreamStatus === 400 ? 400 : 503;
      diagnosisError.code = upstreamCode || 'AI_DIAGNOSIS_FAILED';
      if (Number.isFinite(retryAfterSeconds) && retryAfterSeconds > 0) {
        diagnosisError.retryAfterSeconds = Math.round(retryAfterSeconds);
      } else if (upstreamStatus === 429) {
        diagnosisError.retryAfterSeconds = 60;
      }
      throw diagnosisError;
    }
  }

  async generateQuestions({
    userId,
    exam = 'NEET',
    classLevel = 'Class 12th',
    subjects = [],
    chapters = {},
    subtopic = null,
    difficulty = 'all',
    count = 10,
    excludedQuestions = [],
  }) {
    try {
      logger.info(`[RAGService] Requesting ${count} Gemini-generated quiz questions for user ${userId}`);
      const response = await this.client.post(
        '/rag/generate-questions',
        {
          user_id: userId,
          exam,
          class_level: classLevel,
          subjects,
          chapters,
          subtopic,
          difficulty,
          count,
          excluded_questions: excludedQuestions,
        },
        { timeout: 120000 }
      );
      return response.data;
    } catch (err) {
      logger.error('[RAGService] Gemini question generation failed:', {
        status: err.response?.status || null,
        code: err.code || null,
      });

      const upstreamStatus = err.response?.status;
      const detail = err.response?.data?.detail;
      const upstreamCode = typeof detail === 'object' ? detail.code : null;
      const upstreamMessage = typeof detail === 'string' ? detail : detail?.message;
      const retryAfterSeconds = typeof detail === 'object' ? detail.retry_after_seconds : undefined;
      const isTimeout = err.code === 'ECONNABORTED' || err.code === 'ETIMEDOUT';

      let statusCode = upstreamStatus || 503;
      let code = upstreamCode || 'AI_GENERATION_FAILED';
      let message = upstreamMessage;

      if (isTimeout) {
        statusCode = 504;
        code = 'AI_PROVIDER_TIMEOUT';
        message = 'The AI service took too long to build this test. Please try again.';
      } else if (upstreamStatus === 429) {
        code = 'AI_PROVIDER_RATE_LIMITED';
        message = upstreamMessage || "ESpark's AI has hit its limit right now. Try again in about a minute.";
      } else if (!err.response) {
        statusCode = 503;
        code = 'AI_SERVICE_UNAVAILABLE';
        message = 'The AI service is temporarily unavailable. Please try again.';
      } else if (!message) {
        message = 'The AI service could not build this test. Please try again.';
      }

      const generationError = new Error(message);
      generationError.statusCode = statusCode;
      generationError.code = code;
      if (retryAfterSeconds) generationError.retryAfterSeconds = retryAfterSeconds;
      throw generationError;
    }
  }

  async generatePractice({ userId, topic, difficulty = 'medium', count = 3 }) {
    try {
      const response = await this.client.post('/rag/generate-practice', {
        user_id: userId,
        topic,
        difficulty,
        count,
      });
      return response.data;
    } catch (err) {
      logger.error('[RAGService] Failed to generate practice:', err.response?.data || err.message);
      const practiceError = new Error(err.response?.data?.detail?.message || 'Could not generate practice questions.');
      practiceError.statusCode = 503;
      practiceError.code = 'AI_PRACTICE_FAILED';
      throw practiceError;
    }
  }

  async query({ userId, query, subject, chapter, topK = 5 }) {
    try {
      const response = await this.client.post('/rag/query', {
        user_id: userId,
        query,
        subject,
        chapter,
        top_k: topK,
      });
      return response.data;
    } catch (err) {
      logger.error('[RAGService] Query failed:', err.response?.data || err.message);
      throw new Error(err.response?.data?.detail || err.message || 'RAG query failed');
    }
  }

  async askDoubt({ userId, query, subject = 'General', chapter = 'General', fileContent = null, fileName = null, fileType = null }) {
    try {
      const effectiveQuery = (query && typeof query === 'string' && query.trim().length > 0)
        ? query.trim()
        : 'Please examine the attached question, diagram, or problem closely and provide a complete step-by-step academic solution.';

      logger.info(`[RAGService] Processing ask-doubt for user ${userId} on ${subject} — ${chapter}`);
      const response = await this.client.post('/rag/ask-doubt', {
        user_id: userId,
        query: effectiveQuery,
        subject,
        chapter,
        file_content: fileContent,
        file_name: fileName,
        file_type: fileType,
      }, { timeout: 110000 });
      return response.data;
    } catch (err) {
      const upstreamStatus = err.response?.status;
      const upstreamDetail = err.response?.data?.detail;
      const upstreamCode = typeof upstreamDetail === 'object' ? upstreamDetail.code : null;
      const upstreamRetryAfter = typeof upstreamDetail === 'object' ? upstreamDetail.retry_after_seconds : undefined;
      const isTimeout = err.code === 'ECONNABORTED' || err.code === 'ETIMEDOUT';
      const isUnavailable = !err.response || upstreamStatus === 502 || upstreamStatus === 503;
      const isBusy = upstreamStatus === 429
        || upstreamCode === 'AI_PROVIDER_RATE_LIMITED'
        || upstreamCode === 'AI_PROVIDER_UNAVAILABLE';
      // The student is told how long to wait, never the provider's own wording.
      const retryAfterSeconds = Number.isFinite(upstreamRetryAfter) && upstreamRetryAfter > 0
        ? Math.round(upstreamRetryAfter)
        : 60;
      const waitMinutes = Math.max(1, Math.ceil(retryAfterSeconds / 60));
      const busyMessage = `The AI service is busy. Try again in about ${waitMinutes} minute${waitMinutes === 1 ? '' : 's'}.`;

      const statusCode = isTimeout ? 504 : isBusy ? 503 : upstreamStatus || 503;
      const code = isTimeout
        ? 'AI_PROVIDER_TIMEOUT'
        : upstreamCode || (isBusy
          ? 'AI_PROVIDER_RATE_LIMITED'
          : isUnavailable ? 'AI_SERVICE_UNAVAILABLE' : 'AI_PROVIDER_ERROR');
      const message = isTimeout
        ? 'The AI service took too long to respond. Please try again.'
        : isBusy
          ? busyMessage
        : upstreamCode && typeof upstreamDetail.message === 'string'
          ? upstreamDetail.message
          : upstreamStatus === 502
            ? 'The AI service gateway is temporarily unavailable. Please try again.'
            : upstreamStatus === 503 || !err.response
              ? 'The AI service is temporarily unavailable. Please try again.'
              : upstreamStatus === 504
                ? 'The AI service took too long to respond. Please try again.'
                : 'The AI service could not complete this request. Please try again.';

      logger.error('[RAGService] askDoubt failed:', {
        status: upstreamStatus || null,
        code: err.code || null,
        upstreamCode,
      });
      const customErr = new Error(message);
      customErr.statusCode = statusCode;
      customErr.code = code;
      if (isBusy || isTimeout) customErr.retryAfterSeconds = retryAfterSeconds;
      throw customErr;
    }
  }
}

module.exports = new RAGService();
