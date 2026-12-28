const config = require('../config');
const ragService = require('../services/ragService');
const storageService = require('../services/storageService');
const { supabaseAdminClient, isSupabaseConfigured } = require('../config/supabase');
const { successResponse } = require('../utils/response');
const logger = require('../utils/logger');

async function probeDatabase() {
  if (!isSupabaseConfigured()) return 'process-memory';
  try {
    const timeout = new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 3000));
    const { error } = await Promise.race([
      supabaseAdminClient.from('profiles').select('id').limit(1),
      timeout,
    ]);
    return error ? 'error' : 'connected';
  } catch (err) {
    logger.error(`[Health] Database probe failed: ${err.message}`);
    return 'error';
  }
}

const getHealth = async (req, res, next) => {
  try {
    const ragHealth = await ragService.checkHealth();
    const dbStatus = await probeDatabase();

    const ragOnline = ragHealth.status === 'ok' || ragHealth.status === 'degraded';

    return successResponse(res, {
      status: 'online',
      version: '1.0.0',
      environment: config.env,
      services: {
        backend: 'online',
        // 'process-memory' means Supabase is not configured: records do not survive a restart.
        database: dbStatus,
        documentStorage: storageService.backend,
        ragServer: ragOnline ? 'online' : (ragHealth.status || 'offline'),
      },
      ragDetails: ragOnline
        ? {
            model: ragHealth.model,
            vectorStore: ragHealth.vector_store,
            embeddingBackend: ragHealth.embedding_backend,
            documentStorage: ragHealth.document_storage,
            degraded: ragHealth.degraded === true,
          }
        : undefined,
      timestamp: new Date().toISOString(),
    });
  } catch (err) {
    next(err);
  }
};

module.exports = {
  getHealth,
};
