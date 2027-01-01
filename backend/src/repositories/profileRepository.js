const { supabaseAdminClient } = require('../config/supabase');
const inMemoryStore = require('./inMemoryStore');
const { shouldUseMemoryStore, databaseError } = require('./memoryFallback');

// The profiles table holds exactly these columns. Callers used to pass an
// `email` too, which Postgres rejected, so registering a new student ended in
// a 500 after the account itself was created. Only real columns are written.
const PROFILE_COLUMNS = ['id', 'name', 'class', 'exam', 'avatar_url'];

const pickProfileColumns = (payload = {}) =>
  PROFILE_COLUMNS.reduce((picked, column) => {
    if (Object.prototype.hasOwnProperty.call(payload, column) && payload[column] !== undefined) {
      picked[column] = payload[column];
    }
    return picked;
  }, {});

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
      const record = { ...pickProfileColumns(profileData), updated_at: new Date().toISOString() };
      inMemoryStore.profiles.set(profileData.id, record);
      return record;
    }

    const { data, error } = await supabaseAdminClient
      .from('profiles')
      .upsert({ ...pickProfileColumns(profileData), updated_at: new Date().toISOString() }, { onConflict: 'id' })
      .select()
      .single();

    if (error) throw databaseError(SCOPE, error, 'Could not save the profile.');
    return data;
  }

  async update(id, updates) {
    if (shouldUseMemoryStore(SCOPE)) {
      const existing = (await this.getById(id)) || { id };
      const updated = { ...existing, ...pickProfileColumns(updates), updated_at: new Date().toISOString() };
      inMemoryStore.profiles.set(id, updated);
      return updated;
    }

    const { data, error } = await supabaseAdminClient
      .from('profiles')
      .update({ ...pickProfileColumns(updates), updated_at: new Date().toISOString() })
      .eq('id', id)
      .select()
      .single();

    if (error) throw databaseError(SCOPE, error, 'Could not update the profile.');
    return data;
  }
}

module.exports = new ProfileRepository();
