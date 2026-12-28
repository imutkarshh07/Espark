const fs = require('fs/promises');
const path = require('path');
const config = require('../config');
const { supabaseAdminClient, isSupabaseConfigured } = require('../config/supabase');
const logger = require('../utils/logger');

class StorageService {
  constructor() {
    this.bucket = config.storage.bucket;
    this.localDir = config.storage.localDir;
  }

  /** Which real backend is in use, for /api/health. */
  get backend() {
    if (isSupabaseConfigured()) return 'supabase-storage';
    if (this.localDir) return 'local-disk';
    return 'unconfigured';
  }

  assertWritable() {
    if (this.backend === 'unconfigured') {
      const err = new Error(
        'Document storage is not configured. Set SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY ' +
          '(production) or LOCAL_STORAGE_DIR (local development) in backend/.env.'
      );
      err.statusCode = 503;
      err.code = 'STORAGE_NOT_CONFIGURED';
      throw err;
    }
  }

  async save(storagePath, buffer, contentType) {
    this.assertWritable();

    if (this.backend === 'supabase-storage') {
      const { error } = await supabaseAdminClient.storage
        .from(this.bucket)
        .upload(storagePath, buffer, { contentType, upsert: false });
      if (error) {
        logger.error(`[StorageService] Supabase Storage upload failed: ${error.message}`);
        const err = new Error(`Could not store the uploaded file: ${error.message}`);
        err.statusCode = 502;
        err.code = 'STORAGE_UPLOAD_FAILED';
        throw err;
      }
      return storagePath;
    }

    const absolute = path.join(this.localDir, storagePath);
    await fs.mkdir(path.dirname(absolute), { recursive: true });
    await fs.writeFile(absolute, buffer);
    return storagePath;
  }

  async exists(storagePath) {
    if (!storagePath) return false;

    if (this.backend === 'supabase-storage') {
      const directory = path.posix.dirname(storagePath);
      const fileName = path.posix.basename(storagePath);
      const { data, error } = await supabaseAdminClient.storage
        .from(this.bucket)
        .list(directory === '.' ? '' : directory, { search: fileName, limit: 100 });
      if (error) {
        logger.error(`[StorageService] Supabase Storage listing failed: ${error.message}`);
        return false;
      }
      return (data || []).some((entry) => entry.name === fileName);
    }

    if (this.backend === 'local-disk') {
      try {
        const stat = await fs.stat(path.join(this.localDir, storagePath));
        return stat.isFile();
      } catch {
        return false;
      }
    }

    return false;
  }

  async remove(storagePath) {
    if (!storagePath) return;
    this.assertWritable();

    if (this.backend === 'supabase-storage') {
      const { error } = await supabaseAdminClient.storage.from(this.bucket).remove([storagePath]);
      if (error) {
        logger.error(`[StorageService] Supabase Storage delete failed: ${error.message}`);
        const err = new Error('Could not delete the stored file.');
        err.statusCode = 502;
        err.code = 'STORAGE_DELETE_FAILED';
        throw err;
      }
      return;
    }

    await fs.rm(path.join(this.localDir, storagePath), { force: true });
  }

  async createSignedUrl(storagePath, expiresIn = 3600) {
    if (this.backend !== 'supabase-storage') {
      const err = new Error('Signed URLs are only available with Supabase Storage.');
      err.statusCode = 400;
      err.code = 'STORAGE_SIGNED_URL_UNSUPPORTED';
      throw err;
    }
    const { data, error } = await supabaseAdminClient.storage
      .from(this.bucket)
      .createSignedUrl(storagePath, expiresIn);
    if (error) {
      const err = new Error(`Could not create a download link: ${error.message}`);
      err.statusCode = 502;
      err.code = 'STORAGE_SIGNED_URL_FAILED';
      throw err;
    }
    return data.signedUrl;
  }
}

module.exports = new StorageService();
