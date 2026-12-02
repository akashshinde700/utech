'use strict';
const { z } = require('zod');
const { partialNoDefaults } = require('./partial');
const { quantity } = require('./precision');

// The completion handler posts qtyProduced to finished-goods stock and writes
// qtyRejected off to scrap. Match stockService's DECIMAL(14,3) contract here
// so an over-precise or absurd value is rejected before the transaction opens,
// rather than being silently rounded by the database. Zero/zero completions
// are rejected: they close a batch without any physical result, making the
// ledger and the batch disagree about what happened.
const completeBatchSchema = z.object({
  qtyProduced: quantity(z.number().nonnegative()),
  qtyRejected: quantity(z.number().nonnegative()).optional().default(0),
}).refine(
  (v) => Number(v.qtyProduced) + Number(v.qtyRejected) > 0,
  'Enter a produced or rejected quantity greater than zero'
);

const materialSchema = z.object({
  itemId: z.number().int().positive(),
  qtyPlanned: quantity(z.number().nonnegative()),
  qtyConsumed: quantity(z.number().nonnegative()).optional(),
  uomCode: z.string().optional().nullable(),
  notes: z.string().optional().nullable(),
});

// createBatch spreads the rest of the body into prisma.productionBatch.create.
// Without this, a client could create a batch that already carries
// qtyProduced/qtyRejected/startTime/endTime — finished goods on paper that
// never moved through the stock ledger.
const createBatchSchema = z.object({
  date: z.coerce.date(),
  shiftId: z.number().int().positive(),
  itemId: z.number().int().positive(),
  jobcardId: z.number().int().positive().optional().nullable(),
  bomId: z.number().int().positive().optional().nullable(),
  machineId: z.number().int().positive().optional().nullable(),
  qtyPlanned: quantity(z.number().nonnegative()).default(0),
  notes: z.string().optional().nullable(),
  materialConsumptions: z.array(materialSchema).default([]),
});

const updateBatchSchema = z.object({
  date: z.coerce.date().optional(),
  shiftId: z.number().int().positive().optional(),
  itemId: z.number().int().positive().optional(),
  jobcardId: z.number().int().positive().optional().nullable(),
  bomId: z.number().int().positive().optional().nullable(),
  machineId: z.number().int().positive().optional().nullable(),
  qtyPlanned: quantity(z.number().nonnegative()).optional(),
  notes: z.string().optional().nullable(),
  materialConsumptions: z.array(materialSchema).optional(),
});

// qtyConsumed becomes a stock-out at completion — it must be a real number
const updateMaterialConsumptionSchema = z.object({
  materialId: z.number().int().positive(),
  qtyConsumed: quantity(z.number().nonnegative()),
});

const shiftSchema = z.object({
  code: z.string().min(1),
  name: z.string().min(1),
  startTime: z.string().optional().nullable(),
  endTime: z.string().optional().nullable(),
  isActive: z.boolean().optional(),
});
const updateShiftSchema = partialNoDefaults(shiftSchema.omit({ code: true }));

module.exports = {
  completeBatchSchema, createBatchSchema, updateBatchSchema,
  updateMaterialConsumptionSchema, shiftSchema, updateShiftSchema,
};
