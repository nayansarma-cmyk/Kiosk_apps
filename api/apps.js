'use strict';

// Vercel function: GET /api/apps (list) and POST /api/apps (submit).
const { handleApi } = require('../lib/core');

module.exports = (req, res) => handleApi(req, res, '/api/apps');
