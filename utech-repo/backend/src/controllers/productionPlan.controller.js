'use strict';
const prisma = require('../config/prisma');
const { buildProductionPlan } = require('../services/productionPlan');

// ERPNext-style, read-only production plan. See services/productionPlan.js —
// it never reserves stock or creates jobcards.
async function get(_req, res) {
  res.json(await buildProductionPlan(prisma));
}

module.exports = { get };
