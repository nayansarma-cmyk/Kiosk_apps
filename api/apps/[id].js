'use strict';

// Vercel function: DELETE /api/apps/:id (remove).
const { handleApi } = require('../../lib/core');

module.exports = (req, res) => handleApi(req, res, '/api/apps/' + String((req.query && req.query.id) || ''));
