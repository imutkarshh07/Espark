const { supabaseAdminClient } = require('../config/supabase');
const inMemoryStore = require('./inMemoryStore');
const { shouldUseMemoryStore, databaseError } = require('./memoryFallback');

const SCOPE = 'DocumentRepository';

class DocumentRepository {
  async getByUser(userId) {
    if (shouldUseMemoryStore(SCOPE)) {
      return (inMemoryStore.documents || []).filter((d) => d.user_id === userId);
    }

    const { data, error } = await supabaseAdminClient
      .from('documents')
      .select('*')
      .eq('user_id', userId)
      .order('created_at', { ascending: false });

    if (error) throw databaseError(SCOPE, error);
    return data || [];
  }

  async getById(id, userId = null) {
    if (shouldUseMemoryStore(SCOPE)) {
      const doc = (inMemoryStore.documents || []).find((d) => d.id === id);
      if (!doc) return null;
      if (userId && doc.user_id !== userId) return null;
      return doc;
    }

    let query = supabaseAdminClient.from('documents').select('*').eq('id', id);
    if (userId) {
      query = query.eq('user_id', userId);
    }
    const { data, error } = await query.maybeSingle();
    if (error) throw databaseError(SCOPE, error);
    return data || null;
  }

  async create(docData) {
    if (shouldUseMemoryStore(SCOPE)) {
      const newDoc = {
        id: docData.id || `doc-${Date.now()}`,
        ...docData,
        status: docData.status || 'pending',
        created_at: new Date().toISOString(),
      };
      if (!inMemoryStore.documents) inMemoryStore.documents = [];
      inMemoryStore.documents.unshift(newDoc);
      return newDoc;
    }

    const { data, error } = await supabaseAdminClient
      .from('documents')
      .insert([docData])
      .select()
      .single();

    if (error) throw databaseError(SCOPE, error, 'Could not save the document record.');
    return data;
  }

  async updateStatus(id, status, processingError = null, extra = {}) {
    const updates = { status, ...extra };
    if (processingError !== null && processingError !== undefined) {
      updates.processing_error = processingError;
    }

    if (shouldUseMemoryStore(SCOPE)) {
      const doc = (inMemoryStore.documents || []).find((d) => d.id === id);
      if (doc) {
        Object.assign(doc, updates);
        return doc;
      }
      return { id, ...updates };
    }

    const { data, error } = await supabaseAdminClient
      .from('documents')
      .update(updates)
      .eq('id', id)
      .select()
      .single();

    if (error) throw databaseError(SCOPE, error, 'Could not update the document status.');
    return data;
  }

  async delete(id, userId) {
    if (shouldUseMemoryStore(SCOPE)) {
      const idx = (inMemoryStore.documents || []).findIndex((d) => d.id === id && d.user_id === userId);
      if (idx !== -1) {
        return inMemoryStore.documents.splice(idx, 1)[0];
      }
      return null;
    }

    const { data, error } = await supabaseAdminClient
      .from('documents')
      .delete()
      .eq('id', id)
      .eq('user_id', userId)
      .select()
      .maybeSingle();

    if (error) throw databaseError(SCOPE, error, 'Could not delete the document record.');
    return data || null;
  }
}

module.exports = new DocumentRepository();
