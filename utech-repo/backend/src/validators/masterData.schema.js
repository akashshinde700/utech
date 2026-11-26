'use strict';
const { z } = require('zod');
const { partialNoDefaults } = require('./partial');

// Machines and Projects are master data that used to accept any JSON body.
// The controllers whitelist fields, but a wrong type (a string "qty", a status
// that is not a Prisma enum value) reached the database and produced a 500
// instead of a useful 400. These schemas make the contract explicit.

const machineStatus = z.enum(['ACTIVE', 'MAINTENANCE', 'RETIRED']);

const machineSchema = z.object({
  code: z.string().trim().min(1).max(64),
  name: z.string().trim().min(1).max(200),
  type: z.string().trim().max(100).optional().nullable(),
  capacity: z.string().trim().max(100).optional().nullable(),
  status: machineStatus.optional(),
  notes: z.string().max(2000).optional().nullable(),
});
const updateMachineSchema = partialNoDefaults(machineSchema.omit({ code: true }));

const projectStatus = z.enum(['PLANNED', 'IN_PROGRESS', 'ON_HOLD', 'COMPLETED', 'CANCELLED']);
// <input type="date"> sends '' for "clear"; treat it like null, not as 1970.
const optionalDate = z.preprocess(
  (v) => (v === '' ? null : v),
  z.coerce.date().nullable().optional(),
);

const projectSchema = z.object({
  code: z.string().trim().min(1).max(64).optional(),
  name: z.string().trim().min(1).max(200),
  partyId: z.coerce.number().int().positive().nullable().optional(),
  budget: z.coerce.number().nonnegative().optional().nullable(),
  status: projectStatus.optional(),
  startDate: optionalDate,
  endDate: optionalDate,
});
const updateProjectSchema = partialNoDefaults(projectSchema);

const linkItemSchema = z.object({ itemId: z.coerce.number().int().positive() });

const taskStatus = z.enum(['TODO', 'IN_PROGRESS', 'BLOCKED', 'DONE']);
const projectTaskSchema = z.object({
  parentId: z.coerce.number().int().positive().nullable().optional(),
  name: z.string().trim().min(1).max(200),
  assignedTo: z.coerce.number().int().positive().nullable().optional(),
  status: taskStatus.optional(),
  startDate: optionalDate,
  dueDate: optionalDate,
  completedAt: optionalDate,
});
const updateProjectTaskSchema = partialNoDefaults(projectTaskSchema);

module.exports = {
  machineSchema, updateMachineSchema,
  projectSchema, updateProjectSchema, linkItemSchema,
  projectTaskSchema, updateProjectTaskSchema,
};
