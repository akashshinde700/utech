'use strict';

const prisma = require('../config/prisma');
const HttpError = require('./httpError');
const { assertJobcardAccess } = require('./jobcardAccess');
const { assertTaskAccess } = require('./taskAccess');

const REF_PERMISSIONS = {
  JOBCARD: { read: 'jobcard.read', update: 'jobcard.update' },
  INVOICE: { read: 'invoice.read', update: 'invoice.update' },
  DISPATCH: { read: 'dispatch.read', update: 'dispatch.update' },
  JOBWORK: { read: 'jobwork.read', update: 'jobwork.update' },
  GRN: { read: 'grn.read', update: 'grn.update' },
  QUALITY: { read: 'quality.read', update: 'quality.update' },
  PROJECT: { read: 'project.read', update: 'project.update' },
  ASSIGNMENT: { read: 'assignment.read', update: 'assignment.update' },
  // Operators and department-scoped task managers receive task.progress, not
  // task.update. Keep attachment writes on the same capability.
  TASK: { read: 'task.read', update: 'task.progress' },
};

const PARENT_RECORDS = {
  INVOICE: { delegate: 'invoice', label: 'Invoice', partyField: 'partyId' },
  DISPATCH: { delegate: 'dispatchChallan', label: 'Dispatch', partyField: 'partyId' },
  JOBWORK: { delegate: 'jobworkChallan', label: 'Jobwork challan', partyField: 'partyId' },
  GRN: { delegate: 'gRN', label: 'GRN', partyField: 'partyId' },
  QUALITY: { delegate: 'qualityCheck', label: 'Quality check' },
  PROJECT: { delegate: 'project', label: 'Project' },
};

function assertRefPermission(user, refType, action) {
  const perms = REF_PERMISSIONS[refType];
  if (!perms) throw new HttpError(400, 'Invalid refType');
  if (user && user.role === 'SUPERADMIN') return;
  if (!user || !Array.isArray(user.permissions) || !user.permissions.includes(perms[action])) {
    throw new HttpError(403, `Missing permission: ${perms[action]}`);
  }
}

async function assertPartyScope(user, partyId) {
  if (user && user.partyId != null
    && (partyId == null || Number(user.partyId) !== Number(partyId))) {
    throw new HttpError(403, 'This document belongs to another vendor account');
  }
}

async function assertTaskRecordAccess(user, taskId, db) {
  const task = await db.jobcardOperation.findUnique({
    where: { id: taskId },
    select: {
      id: true,
      departmentId: true,
      assignedToId: true,
      assignees: { select: { userId: true } },
    },
  });
  if (!task) throw new HttpError(404, 'Task not found');
  await assertTaskAccess(user, task);
}

async function assertAssignmentRecordAccess(user, assignmentId, db) {
  const assignment = await db.assignment.findUnique({
    where: { id: assignmentId },
    select: { assignedById: true, assignedToId: true },
  });
  if (!assignment) throw new HttpError(404, 'Assignment not found');
  // Admin / Plant Head / Superadmin oversight; everyone else must be a
  // direct participant in this hand-off.
  if (!(user.hierarchyLevel != null && user.hierarchyLevel <= 2)
    && assignment.assignedById !== user.id && assignment.assignedToId !== user.id) {
    throw new HttpError(403, 'This assignment is not visible to you');
  }
}

// Resolve and authorize a parent record before an attachment or assignment can
// expose or mutate its files. db may be Prisma itself or an interactive tx.
async function assertAttachmentAccess(user, refType, refId, action, db = prisma) {
  assertRefPermission(user, refType, action);

  if (refType === 'JOBCARD') {
    const jobcard = await db.jobcard.findUnique({
      where: { id: refId },
      select: { id: true, assignedOperatorId: true, projectEngineerId: true },
    });
    if (!jobcard) throw new HttpError(404, 'Jobcard not found');
    await assertJobcardAccess(user, jobcard, db);
  } else if (refType === 'ASSIGNMENT') {
    await assertAssignmentRecordAccess(user, refId, db);
  } else if (refType === 'TASK') {
    await assertTaskRecordAccess(user, refId, db);
  } else {
    const spec = PARENT_RECORDS[refType];
    const parent = await db[spec.delegate].findUnique({
      where: { id: refId },
      select: { id: true, ...(spec.partyField ? { [spec.partyField]: true } : {}), ...(refType === 'QUALITY' ? { refType: true, refId: true } : {}) },
    });
    if (!parent) throw new HttpError(404, `${spec.label} not found`);
    if (spec.partyField) await assertPartyScope(user, parent[spec.partyField]);

    // Quality checks are polymorphic records. Preserve the visibility rules of
    // a jobcard or task they certify rather than treating quality.read as a way
    // around those records' ownership/department boundaries.
    if (refType === 'QUALITY' && parent.refType === 'JOBCARD') {
      const jobcard = await db.jobcard.findUnique({
        where: { id: parent.refId },
        select: { id: true, assignedOperatorId: true, projectEngineerId: true },
      });
      if (!jobcard) throw new HttpError(404, 'Jobcard not found');
      await assertJobcardAccess(user, jobcard, db);
    } else if (refType === 'QUALITY' && parent.refType === 'TASK') {
      await assertTaskRecordAccess(user, parent.refId, db);
    } else if (refType === 'QUALITY' && ['GRN', 'DISPATCH'].includes(parent.refType)) {
      const linked = PARENT_RECORDS[parent.refType];
      const document = await db[linked.delegate].findUnique({
        where: { id: parent.refId }, select: { id: true, partyId: true },
      });
      if (!document) throw new HttpError(404, `${linked.label} not found`);
      await assertPartyScope(user, document.partyId);
    }
  }

  return true;
}

module.exports = { REF_PERMISSIONS, assertRefPermission, assertAttachmentAccess };
