const express = require('express');
const multer = require('multer');
const documentController = require('../controllers/documentController');
const authMiddleware = require('../middleware/authMiddleware');
const config = require('../config');
const { validate, createDocumentSchema } = require('../validators');

const router = express.Router();

// Files are held in memory and written to the configured storage backend by the
// document service, so nothing is written to disk before it is validated.
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: config.storage.maxUploadBytes },
});

router.use(authMiddleware);

router.get('/', documentController.listDocuments);
router.post('/', validate(createDocumentSchema), documentController.createDocument);
router.post('/upload', upload.single('file'), documentController.uploadDocument);
router.get('/:id', documentController.getDocument);
router.delete('/:id', documentController.deleteDocument);

module.exports = router;
