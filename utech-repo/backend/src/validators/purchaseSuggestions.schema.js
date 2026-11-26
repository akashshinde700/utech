'use strict';
const { z } = require('zod');

const createFromSuggestionsSchema = z.object({
  partyId: z.coerce.number().int().positive(),
  date: z.coerce.date().optional(),
  notes: z.string().trim().max(1000).optional().nullable(),
  items: z.array(z.object({
    itemId: z.coerce.number().int().positive(),
    qty: z.coerce.number().positive().max(99999999999.999),
    rate: z.coerce.number().positive().max(999999999999.99).optional(),
    gstRate: z.coerce.number().min(0).max(100).optional(),
  })).min(1).max(100),
});

module.exports = { createFromSuggestionsSchema };
