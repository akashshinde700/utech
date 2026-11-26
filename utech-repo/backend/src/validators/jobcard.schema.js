'use strict';
const { z } = require('zod');
const { partialNoDefaults } = require('./partial');
const { quantity } = require('./precision');

const lineSchema = z.object({
  id: z.number().int().optional(),
  itemId: z.number().int().optional().nullable(),
  itemName: z.string().optional().nullable(),
  qty: z.number().positive(),
  uomCode: z.string().optional().nullable(),
  notes: z.string().optional().nullable(),
});

// A job-card operation is a Task Progress task. `id` lets an edit address the
// EXISTING task so its assignment/progress/approval survive (AUD-214); omitting
// it creates a new one. Task identity and lifecycle (`title`, `status`,
// `progressPercent`, approvals) are deliberately NOT accepted here — they belong
// to /api/tasks, so a job-card save can never fake progress.
const operationSchema = z.object({
  id: z.number().int().positive().optional(),
  processId: z.number().int().optional().nullable(),
  machineId: z.number().int().optional().nullable(),
  sequence: z.number().int().default(0),
  notes: z.string().optional().nullable(),
});

const baseJobcard = {
  date: z.coerce.date(),
  partyId: z.number().int().optional().nullable(),
  itemId: z.number().int().optional().nullable(),
  itemDescription: z.string().optional().nullable(),
  assignedOperatorId: z.number().int().optional().nullable(),
  projectEngineerId: z.number().int().optional().nullable(),
  projectNumber: z.string().optional().nullable(),
  assemblyNumber: z.string().optional().nullable(),
  drawingNumber: z.string().optional().nullable(),
  qtyOrdered: z.number().nonnegative().default(0),
  startDate: z.coerce.date().optional().nullable(),
  endDate: z.coerce.date().optional().nullable(),
  remarks: z.string().optional().nullable(),
  lines: z.array(lineSchema).default([]),
  operations: z.array(operationSchema).default([]),
};

const createJobcardSchema = z.object(baseJobcard);
// partialNoDefaults, NOT .partial(): Zod v4 would otherwise re-inject
// `lines: []` / `operations: []` for keys the form did not send, and a sent
// `operations` array means "replace all" downstream — the exact AUD-201
// data-loss path. Omitted keys must stay undefined.
const updateJobcardSchema = partialNoDefaults(z.object({
  ...baseJobcard,
  status: z.enum(['DRAFT', 'IN_PROGRESS', 'ON_HOLD', 'REVERTED', 'COMPLETED', 'CANCELLED']).optional(),
  // JC-02 / MFG-04: produced and rejected quantities are derived from the
  // project's completed production batches (services/productionOutput.js),
  // so they are deliberately not accepted here — Zod strips them.
}));

const revertSchema = z.object({ reason: z.string().min(2) });

const checklistItemSchema = z.object({
  key: z.string(),
  label: z.string(),
  done: z.boolean(),
});

const progressSchema = z.object({
  workStatus: z.enum(['NOT_STARTED', 'IN_PROGRESS', 'TESTING', 'COMPLETED']).optional(),
  checklist: z.array(checklistItemSchema).optional(),
}).refine((d) => d.workStatus !== undefined || d.checklist !== undefined, {
  message: 'workStatus or checklist is required',
});

const noteSchema = z.object({
  kind: z.enum(['WORK_UPDATE', 'COMMENT']),
  body: z.string().min(1),
});

const jobworkLineSchema = z.object({
  itemId: z.number().int().optional().nullable(),
  description: z.string().optional().nullable(),
  processId: z.number().int().optional().nullable(),
  qtySent: quantity(z.number().positive()),
  weightSent: quantity(z.number().nonnegative()).optional().nullable(),
  rate: z.number().nonnegative().optional().nullable(),
  notes: z.string().optional().nullable(),
}).refine((l) => l.itemId != null || (l.description && l.description.trim()), {
  message: 'itemId or description is required',
});

const createJobworkSchema = z.object({
  date: z.coerce.date(),
  partyId: z.number().int(),
  notes: z.string().optional().nullable(),
  materialOwnerType: z.enum(['COMPANY', 'CUSTOMER']).default('COMPANY'),
  customerMaterialLotId: z.number().int().optional().nullable(),
  expectedReturnDate: z.coerce.date().optional().nullable(),
  lines: z.array(jobworkLineSchema).min(1),
}).refine((d) => d.materialOwnerType !== 'CUSTOMER' || d.customerMaterialLotId != null, {
  message: 'customerMaterialLotId is required when materialOwnerType is CUSTOMER',
  path: ['customerMaterialLotId'],
});

const receiveJobworkSchema = z.object({
  lines: z.array(z.object({
    id: z.number().int(),
    qtyReceived: quantity(z.number().nonnegative()).default(0),
    qtyRejected: quantity(z.number().nonnegative()).default(0),
    weightReceived: quantity(z.number().nonnegative()).optional(),
    weightRejected: quantity(z.number().nonnegative()).optional(),
  }).refine((line) => (line.weightReceived === undefined || line.qtyReceived > 0)
    && (line.weightRejected === undefined || line.qtyRejected > 0), 'A measured weight requires a corresponding quantity')).min(1).refine((lines) => new Set(lines.map((line) => line.id)).size === lines.length, 'Each jobwork line may be received only once per request'),
});

const dispatchLineSchema = z.object({
  itemId: z.number().int(),
  qty: z.number().positive(),
  uomCode: z.string().optional().nullable(),
  notes: z.string().optional().nullable(),
});

const createDispatchSchema = z.object({
  date: z.coerce.date(),
  partyId: z.number().int(),
  vehicleNo: z.string().optional().nullable(),
  driverName: z.string().optional().nullable(),
  driverPhone: z.string().optional().nullable(),
  ewayBillNo: z.string().optional().nullable(),
  invoiceId: z.number().int().optional().nullable(),
  notes: z.string().optional().nullable(),
  lines: z.array(dispatchLineSchema).min(1),
});

// Status transitions arrive in the URL. Validate them as strictly as a body
// field; the handler still enforces the DRAFT → DISPATCHED → DELIVERED
// transition rules, this only guarantees a real enum value reaches it.
const dispatchStatusParamsSchema = z.object({
  id: z.coerce.number().int().positive(),
  status: z.string().transform((s) => s.toUpperCase()).pipe(z.enum(['DISPATCHED', 'DELIVERED', 'CANCELLED'])),
});

module.exports = {
  createJobcardSchema, updateJobcardSchema, revertSchema,
  progressSchema, noteSchema,
  createJobworkSchema, receiveJobworkSchema,
  createDispatchSchema, dispatchStatusParamsSchema,
};
