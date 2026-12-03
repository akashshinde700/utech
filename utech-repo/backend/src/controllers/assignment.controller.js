'use strict';
const prisma = require('../config/prisma');
const HttpError = require('../utils/httpError');
const { audit } = require('../utils/audit');
const { notifyUsers } = require('../utils/notify');
const { lockJobcard } = require('../utils/transactionLocks');
const { assertJobcardAccess } = require('../utils/jobcardAccess');
const { assertAttachmentAccess } = require('../utils/attachmentAccess');
const { parseListQuery, paginated } = require('../utils/pagination');

const INCLUDE = {
  attachment: { select: { id: true, filename: true, category: true, refType: true, refId: true } },
  department: { select: { id: true, name: true, code: true } },
  departmentSubCategory: { select: { id: true, name: true } },
  assignedBy: { select: { id: true, name: true } },
  assignedTo: { select: { id: true, name: true } },
  completedBy: { select: { id: true, name: true } },
  // work on this assignment that was handed to an external vendor — this is
  // what turns the old free-text "sent to X" note into real, queryable data
  vendorWorkOrders: {
    select: {
      id: true, number: true, status: true,
      sentDate: true, expectedReturnDate: true, actualReturnDate: true,
      party: { select: { id: true, name: true } },
      po: { select: { id: true, number: true, status: true } },
    },
    orderBy: { createdAt: 'desc' },
  },
};

// Admin/Plant Head/Superadmin tier — the "Sub Admin + Plant Head" oversight
// audience from the brief maps onto the same hierarchyLevel<=2 tier already
// used for Department/User oversight visibility elsewhere in the app. The
// Project Engineer also gets full cross-department visibility here — they
// initiate every assignment chain, so they see it all the way through.
function isElevated(user) {
  return (user.hierarchyLevel != null && user.hierarchyLevel <= 2) || user.role === 'Project Engineer';
}

function assertParticipant(a, user) {
  if (isElevated(user)) return;
  if (a.assignedById !== user.id && a.assignedToId !== user.id) {
    throw new HttpError(403, 'This assignment is not visible to you');
  }
}

async function notifyUser(userId, payload, db = prisma) {
  await db.notification.create({ data: { userId, ...payload } });
}

function optionalQueryId(value, label) {
  if (value === undefined || value === null || value === '') return undefined;
  const raw = String(value);
  if (!/^[1-9]\d*$/.test(raw) || !Number.isSafeInteger(Number(raw))) {
    throw new HttpError(400, `Invalid ${label}`);
  }
  return Number(raw);
}

function assertAssignmentTarget(req, assignee, departmentId, subcategoryId) {
  if (!assignee || !assignee.isActive) throw new HttpError(400, 'Assignee not found or inactive');
  if (departmentId != null && assignee.departmentId !== departmentId) {
    throw new HttpError(400, 'Assigned user does not belong to the selected department.');
  }
  if (subcategoryId && assignee.departmentSubCategoryId !== subcategoryId) {
    throw new HttpError(400, 'Assigned user does not belong to the selected sub category.');
  }
  if (req.user.scopeToDepartment && assignee.role?.scopeToDepartment) {
    throw new HttpError(403, 'You can only assign work to employees in your department, not another management role');
  }
  if (req.user.role === 'Project Engineer' && assignee.role?.name !== 'Department Head') {
    throw new HttpError(403, 'Project Engineers may hand work to the selected department head');
  }
}

// Shared row scope for list and statistics. The UI passes the same "to me",
// "by me", department and status filters to both endpoints, so the summary can
// never describe a different set of rows than the table.
async function assignmentWhere(req) {
  const where = {};
  if (req.query.status) {
    const validStatuses = new Set(['ASSIGNED', 'IN_PROGRESS', 'COMPLETED', 'REOPENED', 'CANCELLED']);
    if (!validStatuses.has(req.query.status)) throw new HttpError(400, 'Invalid assignment status');
    where.status = req.query.status;
  }
  const attachmentId = optionalQueryId(req.query.attachmentId, 'attachment ID');
  const departmentId = optionalQueryId(req.query.departmentId, 'department ID');
  const departmentSubCategoryId = optionalQueryId(req.query.departmentSubCategoryId, 'subcategory ID');
  if (attachmentId !== undefined) where.attachmentId = attachmentId;
  if (departmentId !== undefined) where.departmentId = departmentId;
  if (departmentSubCategoryId !== undefined) where.departmentSubCategoryId = departmentSubCategoryId;

  let elevated = isElevated(req.user);
  // The assigned engineer may see the full delegation chain for a jobcard they
  // own even when they are not the direct participant in every hand-down.
  if (!elevated && where.attachmentId !== undefined) {
    const attachment = await prisma.attachment.findUnique({
      where: { id: where.attachmentId }, select: { refType: true, refId: true },
    });
    if (attachment && attachment.refType === 'JOBCARD') {
      const jobcard = await prisma.jobcard.findUnique({
        where: { id: attachment.refId }, select: { assignedOperatorId: true },
      });
      if (jobcard && jobcard.assignedOperatorId === req.user.id) elevated = true;
    }
  }

  let assignedToId = req.query.assignedToId === 'me'
    ? req.user.id : optionalQueryId(req.query.assignedToId, 'assignee ID');
  let assignedById = req.query.assignedById === 'me'
    ? req.user.id : optionalQueryId(req.query.assignedById, 'assigner ID');
  if (!elevated) {
    if (assignedToId !== undefined && assignedToId !== req.user.id) assignedToId = req.user.id;
    if (assignedById !== undefined && assignedById !== req.user.id) assignedById = req.user.id;
  }
  if (assignedToId !== undefined) where.assignedToId = assignedToId;
  if (assignedById !== undefined) where.assignedById = assignedById;
  if (assignedToId === undefined && assignedById === undefined && !elevated) {
    where.OR = [{ assignedToId: req.user.id }, { assignedById: req.user.id }];
  }
  return where;
}

async function list(req, res) {
  const { skip, take, page, pageSize } = parseListQuery(req.query, ['createdAt']);
  const where = await assignmentWhere(req);
  const [items, total] = await Promise.all([
    prisma.assignment.findMany({
      where, skip, take, orderBy: { createdAt: 'desc' }, include: INCLUDE,
    }),
    prisma.assignment.count({ where }),
  ]);
  res.json(paginated(items, total, page, pageSize));
}

// candidates for the "Assigned User" dropdown: active users belonging to the
// selected department (sub category, if also picked, narrows it further —
// it is not required), excluding the caller themselves.
// - A Project Engineer only ever hands work to the Department Head of that
//   department — the Head is the one who then delegates further down.
// - A Department Head (or any other scopeToDepartment management role) only
//   ever hands work to their own department's operators/employees, never to
//   another management-tier peer.
async function eligibleUsers(req, res) {
  const requestedDepartmentId = optionalQueryId(req.query.departmentId, 'department ID');
  let departmentId = requestedDepartmentId;
  if (req.user.scopeToDepartment) {
    if (req.user.departmentId == null) throw new HttpError(403, 'Your account is not assigned to a department');
    if (requestedDepartmentId !== undefined && requestedDepartmentId !== req.user.departmentId) {
      throw new HttpError(403, 'You can only assign work within your department');
    }
    departmentId = req.user.departmentId;
  }
  const departmentSubCategoryId = optionalQueryId(req.query.departmentSubCategoryId, 'subcategory ID');
  if (departmentSubCategoryId != null) {
    const subcategory = await prisma.departmentSubCategory.findUnique({
      where: { id: departmentSubCategoryId }, select: { departmentId: true },
    });
    if (!subcategory || subcategory.departmentId !== departmentId) {
      throw new HttpError(400, 'Selected subcategory does not belong to the selected department');
    }
  }
  if (!departmentId) return res.json([]);
  const users = await prisma.user.findMany({
    where: {
      isActive: true, departmentId,
      id: { not: req.user.id },
      ...(departmentSubCategoryId ? { departmentSubCategoryId } : {}),
      ...(req.user.role === 'Project Engineer' ? { role: { name: 'Department Head' } } : {}),
      ...(req.user.scopeToDepartment ? { role: { scopeToDepartment: false } } : {}),
    },
    select: { id: true, name: true, role: { select: { id: true, name: true } } },
    orderBy: { name: 'asc' },
  });
  res.json(users);
}

// dashboard counts — Project Engineer sees only what they assigned; the
// oversight tier (Sub Admin / Plant Head / Superadmin) sees everything,
// optionally broken down by department/sub category/user.
async function stats(req, res) {
  const where = await assignmentWhere(req);
  const now = new Date();
  const [statusRows, overdue] = await Promise.all([
    prisma.assignment.groupBy({ by: ['status'], where, _count: { _all: true } }),
    prisma.assignment.count({
      where: {
        AND: [where, {
          dueDate: { lt: now },
          status: { notIn: ['COMPLETED', 'CANCELLED'] },
        }],
      },
    }),
  ]);

  const counts = {
    total: 0, assigned: 0, inProgress: 0, completed: 0,
    reopened: 0, cancelled: 0, overdue,
  };
  const countByStatus = {
    ASSIGNED: 'assigned', IN_PROGRESS: 'inProgress', COMPLETED: 'completed',
    REOPENED: 'reopened', CANCELLED: 'cancelled',
  };
  for (const row of statusRows) {
    const n = Number(row._count?._all ?? 0);
    counts.total += n;
    const key = countByStatus[row.status];
    if (key) counts[key] = n;
  }
  counts.completionPercentage = counts.total ? Math.round((counts.completed / counts.total) * 100) : 0;

  let breakdown = null;
  const groupBy = req.query.groupBy;
  const groupSpecs = {
    department: { field: 'departmentId', model: 'department' },
    subCategory: { field: 'departmentSubCategoryId', model: 'departmentSubCategory' },
    user: { field: 'assignedToId', model: 'user' },
  };
  if (groupSpecs[groupBy]) {
    const { field, model } = groupSpecs[groupBy];
    const groupedRows = await prisma.assignment.groupBy({
      by: [field, 'status'], where, _count: { _all: true },
    });
    const ids = [...new Set(groupedRows.map((row) => row[field]).filter((id) => id != null))];
    const labels = ids.length
      ? await prisma[model].findMany({ where: { id: { in: ids } }, select: { id: true, name: true } })
      : [];
    const labelById = new Map(labels.map((row) => [row.id, row.name]));
    const groups = new Map();
    for (const row of groupedRows) {
      const id = row[field];
      const n = Number(row._count?._all ?? 0);
      if (!groups.has(id)) {
        groups.set(id, {
          label: id == null ? 'Unassigned' : (labelById.get(id) || 'Unassigned'),
          total: 0,
          completed: 0,
        });
      }
      const group = groups.get(id);
      group.total += n;
      if (row.status === 'COMPLETED') group.completed += n;
    }
    breakdown = [...groups.values()];
  }

  res.json({ ...counts, breakdown });
}

async function get(req, res) {
  const id = parseInt(req.params.id, 10);
  const a = await prisma.assignment.findUnique({ where: { id }, include: INCLUDE });
  if (!a) throw new HttpError(404, 'Assignment not found');
  assertParticipant(a, req.user);
  res.json(a);
}

// Assignment creation/reopening and job-card completion use the same parent
// lock so a completed project cannot acquire new open drawing assignments.
async function lockOpenJobcard(tx, attachment, user) {
  if (attachment.refType !== 'JOBCARD') return;
  await lockJobcard(tx, attachment.refId);
  const card = await tx.jobcard.findUnique({ where: { id: attachment.refId } });
  if (!card) throw new HttpError(404, 'Job card not found');
  await assertJobcardAccess(user, card, tx);
  if (card.status === 'COMPLETED') throw new HttpError(400, 'Revert the job card before assigning or reopening work');
  if (card.status === 'CANCELLED') throw new HttpError(400, 'Cannot assign or reopen work on a cancelled job card');
}

async function create(req, res) {
  const { attachmentId, assignedToId, pageNumbers, departmentId, departmentSubCategoryId, instructions, priority, dueDate } = req.body;
  const attachment = await prisma.attachment.findUnique({ where: { id: attachmentId } });
  if (!attachment) throw new HttpError(404, 'Attachment not found');
  // Assignment creation is a document hand-off, not a way to bypass the
  // document module's read permission or its object-level scope.
  await assertAttachmentAccess(req.user, attachment.refType, attachment.refId, 'read');

  let assignmentDepartmentId = departmentId ?? null;
  if (req.user.scopeToDepartment) {
    if (req.user.departmentId == null) throw new HttpError(403, 'Your account is not assigned to a department');
    if (departmentId != null && departmentId !== req.user.departmentId) {
      throw new HttpError(403, 'You can only assign work within your department');
    }
    assignmentDepartmentId = req.user.departmentId;
  }

  let subcategory = null;
  if (departmentSubCategoryId) {
    subcategory = await prisma.departmentSubCategory.findUnique({ where: { id: departmentSubCategoryId } });
    if (!subcategory) throw new HttpError(400, 'Sub category not found');
    if (assignmentDepartmentId != null && subcategory.departmentId !== assignmentDepartmentId) {
      throw new HttpError(400, 'Selected subcategory does not belong to the selected department.');
    }
    if (assignmentDepartmentId == null) assignmentDepartmentId = subcategory.departmentId;
  }

  const assignee = await prisma.user.findUnique({
    where: { id: assignedToId },
    include: { role: { select: { name: true, scopeToDepartment: true } } },
  });
  if (assignmentDepartmentId == null && assignee?.departmentId != null) {
    assignmentDepartmentId = assignee.departmentId;
  }
  assertAssignmentTarget(req, assignee, assignmentDepartmentId, departmentSubCategoryId);

  const cleanPages = pageNumbers && pageNumbers.length ? [...new Set(pageNumbers)].sort((x, y) => x - y) : null;

  const a = await prisma.$transaction(async (tx) => {
    let currentAttachment = await tx.attachment.findUnique({ where: { id: attachmentId } });
    if (!currentAttachment) throw new HttpError(404, 'Attachment not found');
    await assertAttachmentAccess(req.user, currentAttachment.refType, currentAttachment.refId, 'read', tx);
    await lockOpenJobcard(tx, currentAttachment, req.user);
    // Serialize duplicate checks and attachment deletion for every reference
    // type, not just jobcards. Delete uses the same parent-then-attachment lock
    // order and re-reads the row before acting.
    await tx.$queryRaw`SELECT \`id\` FROM \`Attachment\` WHERE \`id\` = ${attachmentId} FOR UPDATE`;
    currentAttachment = await tx.attachment.findUnique({ where: { id: attachmentId } });
    if (!currentAttachment) throw new HttpError(404, 'Attachment not found');
    await assertAttachmentAccess(req.user, currentAttachment.refType, currentAttachment.refId, 'read', tx);
    // Prevent a concurrent department/role change from invalidating the
    // authority check between validation and assignment creation.
    await tx.$queryRaw`SELECT \`id\` FROM \`User\` WHERE \`id\` = ${assignedToId} FOR UPDATE`;
    const currentAssignee = await tx.user.findUnique({
      where: { id: assignedToId },
      include: { role: { select: { name: true, scopeToDepartment: true } } },
    });
    if (assignmentDepartmentId == null && currentAssignee?.departmentId != null) {
      assignmentDepartmentId = currentAssignee.departmentId;
    }
    assertAssignmentTarget(req, currentAssignee, assignmentDepartmentId, departmentSubCategoryId);
    // The parent job-card lock also serializes identical assignments on that card.
    const existing = await tx.assignment.findMany({
      where: { attachmentId, assignedToId, status: { not: 'CANCELLED' } }, select: { pageNumbers: true },
    });
    const dup = existing.some((e) => {
      const ep = e.pageNumbers || null;
      if (!ep && !cleanPages) return true;
      if (!ep || !cleanPages || ep.length !== cleanPages.length) return false;
      return ep.every((p, i) => p === cleanPages[i]);
    });
    if (dup) throw new HttpError(409, 'This exact page range is already assigned to this user.');
    const created = await tx.assignment.create({
      data: {
        attachmentId, assignedToId, pageNumbers: cleanPages,
        departmentId: assignmentDepartmentId,
        departmentSubCategoryId: departmentSubCategoryId || null,
        instructions: instructions || null,
        priority: priority || 'MEDIUM',
        dueDate: dueDate || null,
        assignedById: req.user.id,
        status: 'ASSIGNED',
      },
      include: INCLUDE,
    });
    await notifyUser(assignedToId, {
      type: 'ASSIGNMENT_ASSIGNED', title: `New work assigned: ${attachment.filename}`,
      body: `${req.user.name} assigned you "${attachment.filename}"${cleanPages ? ` (page ${cleanPages.join(', ')})` : ''}.`,
      refType: 'ASSIGNMENT', refId: created.id,
    }, tx);
    return created;
  }, { isolationLevel: 'ReadCommitted' });
  await audit(req, 'create', 'Assignment', a.id, { attachmentId, assignedToId, departmentId: assignmentDepartmentId, departmentSubCategoryId, pageNumbers: cleanPages });
  res.status(201).json(a);
}

function transition(action, fromStatuses, toStatus, timestampField) {
  return async function (req, res) {
    const id = parseInt(req.params.id, 10);
    const a = await prisma.assignment.findUnique({ where: { id }, include: INCLUDE });
    if (!a) throw new HttpError(404, 'Assignment not found');
    if (a.assignedToId !== req.user.id) throw new HttpError(403, 'This assignment is not assigned to you');
    if (!fromStatuses.includes(a.status)) {
      throw new HttpError(400, `Cannot ${action} an assignment in ${a.status} status`);
    }
    const data = { status: toStatus };
    if (timestampField) data[timestampField] = new Date();
    if (action === 'start') {
      data.startNotes = req.body.startNotes || null;
    }
    if (action === 'complete') {
      data.completedById = req.user.id;
      data.completionRemarks = req.body.completionRemarks || null;
    }
    // Conditional update is the state-transition claim: exactly one request can
    // move the row out of any allowed source status. A pre-read alone is stale
    // as soon as two requests overlap (e.g. start and cancel).
    const updated = await prisma.$transaction(async (tx) => {
      const claim = await tx.assignment.updateMany({
        where: { id, assignedToId: req.user.id, status: { in: fromStatuses } },
        data,
      });
      if (claim.count !== 1) return null;
      return tx.assignment.findUnique({ where: { id }, include: INCLUDE });
    }, { isolationLevel: 'ReadCommitted' });
    if (!updated) {
      const current = await prisma.assignment.findUnique({ where: { id }, select: { status: true } });
      if (!current) throw new HttpError(404, 'Assignment not found');
      throw new HttpError(409, 'Assignment changed before this action completed; refresh and try again');
    }
    await audit(req, action, 'Assignment', id, { status: toStatus, startNotes: data.startNotes, completionRemarks: data.completionRemarks });

    if (action === 'start') {
      await notifyUser(a.assignedById, {
        type: 'ASSIGNMENT_STARTED', title: `Work started: ${a.attachment.filename}`,
        body: `${req.user.name} started work on "${a.attachment.filename}".`,
        refType: 'ASSIGNMENT', refId: id,
      });
    }
    if (action === 'complete') {
      await notifyUser(a.assignedById, {
        type: 'ASSIGNMENT_COMPLETED', title: `Work completed: ${a.attachment.filename}`,
        body: `${req.user.name} completed "${a.attachment.filename}".`,
        refType: 'ASSIGNMENT', refId: id,
      });
      // this assignment may itself be a hand-down of an earlier one (e.g. a
      // Department Head re-delegating what a Project Engineer gave them) —
      // walk one level up so whoever started that chain also hears about it
      const parent = await prisma.assignment.findFirst({
        where: { attachmentId: a.attachmentId, assignedToId: a.assignedById },
        orderBy: { createdAt: 'desc' },
      });
      if (parent && parent.assignedById !== a.assignedById && parent.assignedById !== req.user.id) {
        await notifyUser(parent.assignedById, {
          type: 'ASSIGNMENT_COMPLETED', title: `Work completed: ${a.attachment.filename}`,
          body: `${req.user.name} completed "${a.attachment.filename}" (delegated via ${a.assignedBy.name}).`,
          refType: 'ASSIGNMENT', refId: id,
        });
      }
      await notifyUsers(['Admin', 'Plant Head'], {
        type: 'ASSIGNMENT_COMPLETED', title: `Work completed: ${a.attachment.filename}`,
        body: `${req.user.name} completed "${a.attachment.filename}" assigned by ${a.assignedBy.name}.`,
        refType: 'ASSIGNMENT', refId: id,
      });
    }
    res.json(updated);
  };
}

const start = transition('start', ['ASSIGNED', 'REOPENED'], 'IN_PROGRESS', 'startedAt');
const complete = transition('complete', ['IN_PROGRESS'], 'COMPLETED', 'completedAt');

async function reopen(req, res) {
  const id = parseInt(req.params.id, 10);
  const a = await prisma.assignment.findUnique({ where: { id }, include: INCLUDE });
  if (!a) throw new HttpError(404, 'Assignment not found');
  if (a.assignedById !== req.user.id) throw new HttpError(403, 'Only the person who assigned this can reopen it');
  const updated = await prisma.$transaction(async (tx) => {
    await lockOpenJobcard(tx, a.attachment, req.user);
    const current = await tx.assignment.findUnique({ where: { id } });
    if (!current) throw new HttpError(404, 'Assignment not found');
    if (current.assignedById !== req.user.id) throw new HttpError(403, 'Only the person who assigned this can reopen it');
    if (current.status !== 'COMPLETED') throw new HttpError(400, `Cannot reopen an assignment in ${current.status} status`);
    const claim = await tx.assignment.updateMany({
      where: { id, assignedById: req.user.id, status: 'COMPLETED' },
      data: { status: 'REOPENED', completedAt: null, completedById: null },
    });
    if (claim.count !== 1) throw new HttpError(409, 'Assignment changed before it could be reopened; refresh and try again');
    const reopened = await tx.assignment.findUnique({ where: { id }, include: INCLUDE });
    await notifyUser(a.assignedToId, {
      type: 'ASSIGNMENT_REOPENED', title: `Work reopened: ${a.attachment.filename}`,
      body: `${req.user.name} reopened "${a.attachment.filename}"${req.body.reason ? `: ${req.body.reason}` : ''}.`,
      refType: 'ASSIGNMENT', refId: id,
    }, tx);
    return reopened;
  }, { isolationLevel: 'ReadCommitted' });
  await audit(req, 'reopen', 'Assignment', id, { reason: req.body.reason || null });
  res.json(updated);
}

async function cancel(req, res) {
  const id = parseInt(req.params.id, 10);
  const a = await prisma.assignment.findUnique({ where: { id } });
  if (!a) throw new HttpError(404, 'Assignment not found');
  if (a.assignedById !== req.user.id) throw new HttpError(403, 'Only the person who assigned this can cancel it');
  if (a.status !== 'ASSIGNED') throw new HttpError(400, `Cannot cancel an assignment in ${a.status} status`);
  const claim = await prisma.assignment.updateMany({
    where: { id, assignedById: req.user.id, status: 'ASSIGNED' },
    data: { status: 'CANCELLED' },
  });
  if (claim.count !== 1) {
    const current = await prisma.assignment.findUnique({ where: { id }, select: { status: true } });
    if (!current) throw new HttpError(404, 'Assignment not found');
    throw new HttpError(409, 'Assignment changed before it could be cancelled; refresh and try again');
  }
  const updated = await prisma.assignment.findUnique({ where: { id } });
  await audit(req, 'cancel', 'Assignment', id);
  res.json(updated);
}

async function activity(req, res) {
  const id = parseInt(req.params.id, 10);
  const a = await prisma.assignment.findUnique({ where: { id } });
  if (!a) throw new HttpError(404, 'Assignment not found');
  assertParticipant(a, req.user);
  const rows = await prisma.auditLog.findMany({
    where: { entity: 'Assignment', entityId: id },
    orderBy: { createdAt: 'asc' },
    include: { user: { select: { id: true, name: true } } },
  });
  res.json(rows);
}

module.exports = { list, eligibleUsers, stats, get, create, start, complete, reopen, cancel, activity };
