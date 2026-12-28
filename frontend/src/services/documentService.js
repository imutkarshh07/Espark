import api from './api';

export const documentService = {
  async listDocuments() {
    const res = await api.get('/documents');
    return res.data;
  },

  async getDocument(id) {
    const res = await api.get(`/documents/${id}`);
    return res.data;
  },

  /**
   * Upload a study document through the API. The backend stores the file in
   * document storage, extracts its text and indexes it, then returns the real
   * outcome (status completed/failed, chunks_indexed or processing_error).
   */
  async uploadDocument(file, { subject = 'General', chapter = 'General' } = {}) {
    const form = new FormData();
    form.append('file', file);
    form.append('subject', subject);
    form.append('chapter', chapter);

    const res = await api.post('/documents/upload', form, {
      headers: { 'Content-Type': 'multipart/form-data' },
      timeout: 180000,
    });

    if (res.data && res.data.status === 'failed') {
      throw new Error(res.data.processing_error || 'The document could not be indexed.');
    }
    return res.data;
  },

  async deleteDocument(id) {
    const res = await api.delete(`/documents/${id}`);
    return res.data;
  },
};
