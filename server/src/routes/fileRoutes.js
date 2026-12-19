const express = require('express');
const router = express.Router();
const { serveUploadedFile } = require('../controllers/fileController');

// Handle every request under /uploads and /api/files through strict file access controls
router.all('*', serveUploadedFile);

module.exports = router;
