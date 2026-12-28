const { supabaseAdminClient } = require('../config/supabase');
const inMemoryStore = require('./inMemoryStore');
const { shouldUseMemoryStore, databaseError } = require('./memoryFallback');

const SCOPE = 'ProfileRepository';

class ProfileRepository {
  async getById(id) {
    if (shouldUseMemoryStore(SCOPE)) {
      return inMemoryStore.profiles.get(id) || null;
    }

    const { data, error } = await supabaseAdminClient
      .from('profiles')
      .select('*')
      .eq('id', id)
      .maybeSingle();

    if (error) throw databaseError(SCOPE, error);
    return data || null;
  }

  async upsert(profileData) {
    if (shouldUseMemoryStore(SCOPE)) {
      const record = { ...profileData, updated_at: new Date().toISOString() };
      inMemoryStore.profiles.set(profileData.id, record);
      return record;
    }

    const { data, error } = await supabaseAdminClient
      .from('profiles')
      .upsert({ ...profileData, updated_at: new Date().toISOString() }, { onConflict: 'id' })
      .select()
      .single();

    if (error) throw databaseError(SCOPE, error, 'Could not save the profile.');
    return data;
  }

  async update(id, updates) {
    if (shouldUseMemoryStore(SCOPE)) {
      const existing = (await this.getById(id)) || { id };
      const updated = { ...existing, ...updates, updated_at: new Date().toISOString() };
      inMemoryStore.profiles.set(id, updated);
      return updated;
    }

    const { data, error } = await supabaseAdminClient
      .from('profiles')
      .update({ ...updates, updated_at: new Date().toISOString() })
      .eq('id', id)
      .select()
      .single();

    if (error) throw databaseError(SCOPE, error, 'Could not update the profile.');
    return data;
  }
}

module.exports = new ProfileRepository();
