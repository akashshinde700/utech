'use strict';
// Simulated locks exercise ordering, not real MySQL/InnoDB semantics.
import { expect, it } from 'vitest';

it('serializes cancellation against a simultaneous material edit', async () => {
  const state = { id: 1, number: 'PB-1', status: 'IN_PROGRESS' };
  let tail = Promise.resolve();
  let edits = 0;
  const isolation = [];
  const db = {
    $transaction: async (fn, options) => {
      isolation.push(options?.isolationLevel);
      let release;
      const tx = {
        $queryRaw: async () => {
          const previous = tail;
          tail = new Promise((resolve) => { release = resolve; });
          await previous;
        },
        productionBatch: {
          findUnique: async () => ({ ...state }),
          update: async ({ data }) => { Object.assign(state, data); return { ...state }; },
        },
        productionMaterial: {
          findUnique: async () => ({ id: 5, batchId: 1 }),
          update: async () => { edits++; return {}; },
        },
        auditLog: { create: async () => ({}) },
      };
      try { return await fn(tx); } finally { release?.(); }
    },
  };
  global.__prisma = db;
  const ctrl = require('../../src/controllers/production.controller');
  const req = { params: { id: '1' }, body: { materialId: 5, qtyConsumed: 1 }, user: { id: 1 }, headers: {}, ip: '127.0.0.1' };
  const res = () => ({ json: () => {} });
  const [cancel, edit] = await Promise.allSettled([ctrl.cancelBatch(req, res()), ctrl.updateMaterialConsumption(req, res())]);
  expect(cancel.status).toBe('fulfilled');
  expect(edit.status).toBe('rejected');
  expect(edit.reason.message).toMatch(/closed batch/i);
  expect(state.status).toBe('CANCELLED');
  expect(edits).toBe(0);
  expect(isolation).toEqual(['ReadCommitted', 'ReadCommitted']);
});

it('locks a job card before aggregating its completed batches', async () => {
  const calls = [];
  const tx = {
    $queryRaw: async () => { calls.push('lock'); },
    productionBatch: { aggregate: async () => { calls.push('aggregate'); return { _sum: { qtyProduced: 2, qtyRejected: 1 } }; } },
    jobcard: { update: async () => { calls.push('update'); } },
  };
  const { syncJobcardOutput } = require('../../src/services/productionOutput');
  expect(await syncJobcardOutput(tx, 7)).toEqual({ qtyProduced: 2, qtyRejected: 1 });
  expect(calls).toEqual(['lock', 'aggregate', 'update']);
});
