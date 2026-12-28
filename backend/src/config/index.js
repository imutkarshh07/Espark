const path = require('path');
const dotenv = require('dotenv');

dotenv.config();

const isProduction = (process.env.NODE_ENV || 'development') === 'production';

// In production, require deliberate origins (or comma-separated list); only default to * in dev/test
const defaultCorsOrigin = isProduction ? (process.env.FRONTEND_URL || '') : '*';

const isPlaceholder = (value) =>
  !value || value.includes('your-') || value.includes('placeholder');

const config = {
  env: process.env.NODE_ENV || 'development',
  port: parseInt(process.env.PORT || '5000', 10),
  supabase: {
    url: process.env.SUPABASE_URL || '',
    publishableKey: process.env.SUPABASE_PUBLISHABLE_KEY || '',
    serviceRoleKey: process.env.SUPABASE_SERVICE_ROLE_KEY || '',
  },
  ragServerUrl: process.env.RAG_SERVER_URL || 'http://127.0.0.1:8000',
  // Shared secret sent by Node on every request to the Python RAG service.
  // Set only in Render environment variables – never expose to mobile/web clients.
  ragServiceToken: process.env.RAG_SERVICE_TOKEN || '',
  frontendUrl: process.env.FRONTEND_URL || 'http://localhost:5173',
  corsOrigin: process.env.CORS_ORIGIN || defaultCorsOrigin,
  jwtSecret: process.env.JWT_SECRET || '',
  storage: {
    // Supabase Storage bucket for uploaded study documents.
    bucket: process.env.STORAGE_BUCKET || 'study-documents',
    // Development only: when Supabase is not configured, documents are written
    // to this directory instead of Supabase Storage. Never used in production.
    localDir: process.env.LOCAL_STORAGE_DIR
      ? path.resolve(process.cwd(), process.env.LOCAL_STORAGE_DIR)
      : '',
    maxUploadBytes: parseInt(process.env.MAX_UPLOAD_BYTES || String(25 * 1024 * 1024), 10),
  },
  // Only a real project URL + service-role key count as "configured". Anything
  // else means the app runs on the process-local store, which it says out loud.
  supabaseConfigured:
    !isPlaceholder(process.env.SUPABASE_URL) && !isPlaceholder(process.env.SUPABASE_SERVICE_ROLE_KEY),
};

module.exports = config;
