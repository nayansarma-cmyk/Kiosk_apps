'use strict';

// Vercel function: GET /api/logo/:id (an app's logo image).
const { handleApi } = require('../../lib/core');

module.exports = (req, res) => handleApi(req, res, '/api/logo/' + String((req.query && req.query.id) || ''));
