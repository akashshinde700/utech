'use strict';
const bcrypt = require('bcryptjs');
const prisma = require('../config/prisma');
const env = require('../config/env');
const { parseListQuery, paginated } = require('../utils/pagination');
const HttpError = require('../utils/httpError');
const { audit } = require('../utils/audit');

const SAFE_USER = {
  id: true, email: true, name: true, phone: true, isActive: true,
  lastLoginAt: true, createdAt: true, updatedAt: true,
  role: { select: { id: true, name: true } },
  department: { select: { id: true, name: true } },
  departmentSubCategory: { select: { id: true, name: true } },
  reportingTo: { select: { id: true, name: true } },
};

async function list(req, res) {
  const { skip, take, page, pageSize, sortBy, sortDir, search } = parseListQuery(req.query, [
    'createdAt', 'name', 'email',
  ]);
  const where = search
    ? { OR: [{ name: { contains: search } }, { email: { contains: search } }] }
    : {};
  if (req.query.roleId) where.roleId = parseInt(req.query.roleId, 10);
  if (req.query.departmentId) where.departmentId = parseInt(req.query.departmentId, 10);
  if (req.query.departmentSubCategoryId) where.departmentSubCategoryId = parseInt(req.query.departmentSubCategoryId, 10);
  if (req.query.isActive !== undefined) where.isActive = req.query.isActive === 'true';

  // department-scoped roles (Department Head / Supervisor / Team Leader) only
  // ever see users in their own department, regardless of other filters
  if (req.user.scopeToDepartment) where.departmentId = req.user.departmentId;

  const [items, total] = await Promise.all([
    prisma.user.findMany({ where, skip, take, orderBy: [{ [sortBy]: sortDir }, { id: sortDir }], select: SAFE_USER }),
    prisma.user.count({ where }),
  ]);
  res.json(paginated(items, total, page, pageSize));
}

// candidates for the "Reporting To" dropdown: active users whose role outranks
// (lower hierarchyLevel than) the target role — data-driven, no hardcoded
// role-name-to-role-name map, so a newly added role just needs a level.
async function reportingCandidates(req, res) {
  const roleId = parseInt(req.query.roleId, 10);
  if (!roleId) return res.json([]);
  const role = await prisma.role.findUnique({ where: { id: roleId } });
  if (!role || role.hierarchyLevel == null) return res.json([]);
  const users = await prisma.user.findMany({
    where: { isActive: true, role: { hierarchyLevel: { lt: role.hierarchyLevel } } },
    select: { id: true, name: true, role: { select: { id: true, name: true, hierarchyLevel: true } } },
    orderBy: { role: { hierarchyLevel: 'desc' } },
  });
  res.json(users);
}

async function get(req, res) {
  const id = parseInt(req.params.id, 10);
  const user = await prisma.user.findUnique({ where: { id }, select: SAFE_USER });
  if (!user) throw new HttpError(404, 'User not found');
  if (req.user.scopeToDepartment && user.department?.id !== req.user.departmentId) {
    throw new HttpError(403, 'This user is not in your department');
  }
  res.json(user);
}

// Department Head / Supervisor / Team Leader roles require a departmentId —
// enforced here (not in zod) since it depends on a DB lookup of the target Role.
async function assertDepartmentRequirement(roleId, departmentId, db = prisma) {
  if (!roleId) return;
  const role = await db.role.findUnique({ where: { id: roleId } });
  if (role && role.requiresDepartment && !departmentId) {
    throw new HttpError(400, 'Department is required for this role');
  }
}

async function assertDepartmentExists(departmentId, db = prisma) {
  if (departmentId == null) return;
  const department = await db.department.findUnique({
    where: { id: departmentId }, select: { id: true, isActive: true },
  });
  if (!department) throw new HttpError(400, 'Department not found');
  if (department.isActive === false) throw new HttpError(400, 'Cannot assign a user to an inactive department');
}

async function lockAndAssertActiveDepartment(tx, departmentId) {
  if (departmentId == null) return;
  // Department deactivation/update uses the same row lock. A user cannot be
  // created or transferred into a department that became inactive after the
  // earlier request validation ran.
  await tx.$queryRaw`SELECT \`id\` FROM \`Department\` WHERE \`id\` = ${departmentId} FOR UPDATE`;
  await assertDepartmentExists(departmentId, tx);
}

// a sub category must belong to the department actually selected on the user —
// prevents e.g. picking "CNC Operator" (under CNC/VMC) while Department is set
// to Fabrication.
async function assertSubCategoryBelongsToDepartment(departmentId, departmentSubCategoryId, db = prisma) {
  if (!departmentSubCategoryId) return;
  const sc = await db.departmentSubCategory.findUnique({ where: { id: departmentSubCategoryId } });
  if (!sc) throw new HttpError(400, 'Sub category not found');
  if (sc.departmentId !== departmentId) {
    throw new HttpError(400, 'Selected subcategory does not belong to the selected department.');
  }
}

// --- privilege guards -------------------------------------------------------
// Only SUPERADMIN / top-level callers (hierarchyLevel <= 1) may hand out
// roles, reset passwords or toggle active state — without this, a Department
// Head with user.update could promote anyone to SUPERADMIN or take over the
// Super Admin account.
function isPrivilegedCaller(req) {
  return req.user.role === 'SUPERADMIN' ||
    (req.user.hierarchyLevel != null && req.user.hierarchyLevel <= 1);
}

function assertCanDeleteUser(req, target) {
  if (target.id === req.user.id) throw new HttpError(400, 'You cannot delete your own account');
  assertSameDepartment(req, target.departmentId);
  if (req.user.role === 'SUPERADMIN') return;

  const callerLevel = req.user.hierarchyLevel;
  const targetLevel = target.role?.hierarchyLevel;
  if (callerLevel == null || targetLevel == null || targetLevel <= callerLevel) {
    throw new HttpError(403, 'You may only delete users who are below your role in the hierarchy');
  }
}

// Lock the singleton SUPERADMIN role row before counting: concurrent requests
// cannot both observe each other as the final active administrator and revoke
// both accounts in separate transactions.
async function assertActiveSuperadminRemains(tx, targetId) {
  await tx.$queryRaw`SELECT \`id\` FROM \`Role\` WHERE \`name\` = 'SUPERADMIN' FOR UPDATE`;
  const remaining = await tx.user.count({
    where: { id: { not: targetId }, isActive: true, role: { name: 'SUPERADMIN' } },
  });
  if (remaining < 1) throw new HttpError(409, 'Cannot remove the last active SUPERADMIN account');
}

const PRIVILEGED_FIELDS = ['roleId', 'password', 'isActive'];

function assertNoPrivilegedFields(req, data) {
  if (isPrivilegedCaller(req)) return;
  const attempted = PRIVILEGED_FIELDS.filter((f) => data[f] !== undefined);
  if (attempted.length) {
    throw new HttpError(403, `Only administrators can change: ${attempted.join(', ')}`);
  }
}

// a caller can never assign a role that outranks or equals their own (a
// Department Head must not mint another Department Head), unless SUPERADMIN
async function assertRoleHierarchy(req, roleId) {
  if (!roleId) return;
  const role = await prisma.role.findUnique({ where: { id: roleId } });
  if (!role) throw new HttpError(400, 'Role not found');
  if (req.user.role === 'SUPERADMIN') return;
  const callerLevel = req.user.hierarchyLevel;
  if (callerLevel != null && role.hierarchyLevel != null && role.hierarchyLevel <= callerLevel) {
    throw new HttpError(403, `You cannot assign the "${role.name}" role`);
  }
}

// "Reporting To" must follow the hierarchy: the chosen user's role has to
// outrank the target user's role (same rule the reporting-candidates
// dropdown applies), otherwise the chain can be pointed at a subordinate.
async function assertReportingToHierarchy(targetRoleId, reportingToId) {
  if (reportingToId == null) return;
  const boss = await prisma.user.findUnique({
    where: { id: reportingToId },
    select: { id: true, role: { select: { hierarchyLevel: true } } },
  });
  if (!boss) throw new HttpError(400, 'Reporting-to user not found');
  const targetRole = targetRoleId
    ? await prisma.role.findUnique({ where: { id: targetRoleId }, select: { hierarchyLevel: true } })
    : null;
  if (boss.role && targetRole && boss.role.hierarchyLevel != null && targetRole.hierarchyLevel != null) {
    if (boss.role.hierarchyLevel >= targetRole.hierarchyLevel) {
      throw new HttpError(400, 'Reporting-to user must have a role senior to the target user\'s role');
    }
  }
}

// department-scoped callers (Department Head / Supervisor / Team Leader) may
// only touch users inside their own department
function assertSameDepartment(req, targetDepartmentId) {
  if (isPrivilegedCaller(req)) return;
  if (req.user.scopeToDepartment) {
    if (req.user.departmentId == null || targetDepartmentId !== req.user.departmentId) {
      throw new HttpError(403, 'This user is not in your department');
    }
    return;
  }
  if (req.user.departmentId != null && targetDepartmentId !== req.user.departmentId) {
    throw new HttpError(403, 'This user is not in your department');
  }
}

async function create(req, res) {
  const { password, ...data } = req.body;
  assertNoPrivilegedFields(req, { ...data, password }); // password is required to create an account, but only admins hold user.create anyway
  if (data.departmentId !== undefined) {
    assertSameDepartment(req, data.departmentId);
  } else if (req.user.departmentId != null && !(req.user.hierarchyLevel != null && req.user.hierarchyLevel <= 1)) {
    // department-scoped callers create users in their own department
    data.departmentId = req.user.departmentId;
  }
  await assertDepartmentExists(data.departmentId);
  await assertRoleHierarchy(req, data.roleId);
  await assertDepartmentRequirement(data.roleId, data.departmentId);
  await assertSubCategoryBelongsToDepartment(data.departmentId, data.departmentSubCategoryId);
  const passwordHash = await bcrypt.hash(password, env.BCRYPT_ROUNDS);
  const user = await prisma.$transaction(async (tx) => {
    await lockAndAssertActiveDepartment(tx, data.departmentId);
    const created = await tx.user.create({
      data: { ...data, passwordHash },
      select: SAFE_USER,
    });
    await audit(req, 'create', 'User', created.id, {
      roleId: created.role ? created.role.id : data.roleId || null,
      departmentId: data.departmentId || null,
      departmentSubCategoryId: data.departmentSubCategoryId || null,
    }, tx, { required: true });
    return created;
  });
  res.status(201).json(user);
}

async function update(req, res) {
  const id = parseInt(req.params.id, 10);
  const body = { ...req.body };
  const existing = await prisma.user.findUnique({
    where: { id }, include: { role: { select: { name: true, hierarchyLevel: true } } },
  });
  if (!existing) throw new HttpError(404, 'User not found');
  if (id === req.user.id && body.isActive === false) {
    throw new HttpError(400, 'You cannot deactivate your own account');
  }

  assertNoPrivilegedFields(req, body);
  assertSameDepartment(req, existing.departmentId);
  // Authorize the destination as well as the current record. A department
  // transfer changes the target's live scope, so only top-level administrators
  // may change departments; scoped managers can still edit within their team.
  if (body.departmentId !== undefined) {
    assertSameDepartment(req, body.departmentId);
    if (body.departmentId !== existing.departmentId && !isPrivilegedCaller(req)) {
      throw new HttpError(403, 'Only top-level administrators can transfer users between departments');
    }
    await assertDepartmentExists(body.departmentId);
  }

  if (body.roleId !== undefined) {
    await assertRoleHierarchy(req, body.roleId);
  }
  if (body.reportingToId !== undefined) {
    const targetRoleId = body.roleId !== undefined ? body.roleId : existing.roleId;
    await assertReportingToHierarchy(targetRoleId, body.reportingToId);
  }

  const data = { ...body };
  if (data.roleId !== undefined || data.departmentId !== undefined || data.departmentSubCategoryId !== undefined) {
    const roleId = data.roleId !== undefined ? data.roleId : existing.roleId;
    const departmentId = data.departmentId !== undefined ? data.departmentId : existing.departmentId;
    const departmentSubCategoryId = data.departmentSubCategoryId !== undefined ? data.departmentSubCategoryId : existing.departmentSubCategoryId;
    await assertDepartmentRequirement(roleId, departmentId);
    await assertSubCategoryBelongsToDepartment(departmentId, departmentSubCategoryId);
  }
  if (data.password) {
    data.passwordHash = await bcrypt.hash(data.password, env.BCRYPT_ROUNDS);
    delete data.password;
  }
  const user = await prisma.$transaction(async (tx) => {
    // Serialize changes to this account and base the final-admin/session checks
    // on the row that will actually be updated, not a stale preflight read.
    await tx.$queryRaw`SELECT \`id\` FROM \`User\` WHERE \`id\` = ${id} FOR UPDATE`;
    const current = await tx.user.findUnique({
      where: { id }, include: { role: { select: { name: true, hierarchyLevel: true } } },
    });
    if (!current) throw new HttpError(404, 'User not found');
    if (id === req.user.id && data.isActive === false) {
      throw new HttpError(400, 'You cannot deactivate your own account');
    }
    assertSameDepartment(req, current.departmentId);

    if (data.departmentId !== undefined) {
      await lockAndAssertActiveDepartment(tx, data.departmentId);
    }
    const finalRoleId = data.roleId !== undefined ? data.roleId : current.roleId;
    const finalDepartmentId = data.departmentId !== undefined ? data.departmentId : current.departmentId;
    const finalSubCategoryId = data.departmentSubCategoryId !== undefined
      ? data.departmentSubCategoryId : current.departmentSubCategoryId;
    await assertDepartmentRequirement(finalRoleId, finalDepartmentId, tx);
    await assertSubCategoryBelongsToDepartment(finalDepartmentId, finalSubCategoryId, tx);

    const removingSuperadmin = current.isActive
      && current.role?.name === 'SUPERADMIN'
      && (data.isActive === false || (data.roleId !== undefined && data.roleId !== current.roleId));
    if (removingSuperadmin) await assertActiveSuperadminRemains(tx, id);

    const updateData = { ...data };
    const revokeSessions = data.passwordHash !== undefined
      || (data.isActive !== undefined && data.isActive !== current.isActive);
    if (revokeSessions) updateData.tokenVersion = { increment: 1 };
    const auditPayload = {
      // role changes are audited with the affected role id — role/permission
      // changes must never be silent
      ...(data.roleId !== undefined ? { previousRoleId: current.roleId, newRoleId: data.roleId } : {}),
      ...(data.isActive !== undefined ? { previousIsActive: current.isActive, newIsActive: data.isActive } : {}),
      ...(data.departmentId !== undefined ? { previousDepartmentId: current.departmentId, newDepartmentId: data.departmentId } : {}),
      ...(data.departmentSubCategoryId !== undefined ? { previousSubCategoryId: current.departmentSubCategoryId, newSubCategoryId: data.departmentSubCategoryId } : {}),
      ...(revokeSessions ? { sessionsRevoked: true } : {}),
    };
    const updated = await tx.user.update({ where: { id }, data: updateData, select: SAFE_USER });
    await audit(req, 'update', 'User', id, auditPayload, tx, { required: true });
    return updated;
  });
  res.json(user);
}

async function remove(req, res) {
  const id = parseInt(req.params.id, 10);
  const user = await prisma.user.findUnique({
    where: { id }, include: { role: { select: { name: true, hierarchyLevel: true } } },
  });
  if (!user) throw new HttpError(404, 'User not found');
  assertCanDeleteUser(req, user);

  if (user.isActive) {
    await prisma.$transaction(async (tx) => {
      // Re-read under a row lock so hierarchy, active-state, and last-admin
      // checks cannot be invalidated by a concurrent user edit.
      await tx.$queryRaw`SELECT \`id\` FROM \`User\` WHERE \`id\` = ${id} FOR UPDATE`;
      const current = await tx.user.findUnique({
        where: { id }, include: { role: { select: { name: true, hierarchyLevel: true } } },
      });
      if (!current) throw new HttpError(404, 'User not found');
      assertCanDeleteUser(req, current);
      if (!current.isActive) throw new HttpError(409, 'User state changed; refresh and try again');
      if (current.role?.name === 'SUPERADMIN') await assertActiveSuperadminRemains(tx, id);
      await tx.user.update({ where: { id }, data: { isActive: false, tokenVersion: { increment: 1 } } });
      await audit(req, 'deactivate', 'User', id, { email: current.email, sessionsRevoked: true }, tx, { required: true });
    });
    return res.json({ ok: true, deleted: false });
  }

  await prisma.$transaction(async (tx) => {
    // The row lock also prevents a new FK-linked assignment from racing the
    // history check while the user is being permanently removed.
    await tx.$queryRaw`SELECT \`id\` FROM \`User\` WHERE \`id\` = ${id} FOR UPDATE`;
    const current = await tx.user.findUnique({
      where: { id }, include: { role: { select: { name: true, hierarchyLevel: true } } },
    });
    if (!current) throw new HttpError(404, 'User not found');
    assertCanDeleteUser(req, current);
    if (current.isActive) throw new HttpError(409, 'User state changed; refresh and try again');
    if (current.role?.name === 'SUPERADMIN') await assertActiveSuperadminRemains(tx, id);

    const asgCount = await tx.assignment.count({
      where: { OR: [{ assignedById: id }, { assignedToId: id }, { completedById: id }] },
    });
    if (asgCount > 0) {
      throw new HttpError(400, 'Cannot permanently delete this user — they have assignment history. Reassign or cancel those assignments first.');
    }
    // Task assignee rows have a required user FK and are the durable record of
    // each operator's completion tick. Preserve that history just as we do for
    // drawing assignments instead of letting the FK turn deletion into a 500.
    const taskAssignmentCount = await tx.jobcardOperationAssignee.count({ where: { userId: id } });
    if (taskAssignmentCount > 0) {
      throw new HttpError(400, 'Cannot permanently delete this user — they have task assignment history.');
    }

    await tx.user.updateMany({ where: { reportingToId: id }, data: { reportingToId: null } });
    await tx.department.updateMany({ where: { departmentHeadUserId: id }, data: { departmentHeadUserId: null } });
    await tx.customerMaterialLot.updateMany({ where: { createdById: id }, data: { createdById: null } });
    await tx.invoice.updateMany({ where: { createdById: id }, data: { createdById: null } });
    await tx.jobcard.updateMany({ where: { createdById: id }, data: { createdById: null } });
    await tx.jobcard.updateMany({ where: { assignedOperatorId: id }, data: { assignedOperatorId: null } });
    await tx.jobcard.updateMany({ where: { projectEngineerId: id }, data: { projectEngineerId: null } });
    await tx.jobcardNote.updateMany({ where: { authorId: id }, data: { authorId: null } });
    await tx.jobcardRevert.updateMany({ where: { revertedById: id }, data: { revertedById: null } });
    await tx.expense.updateMany({ where: { createdById: id }, data: { createdById: null } });
    await tx.attachment.updateMany({ where: { uploadedById: id }, data: { uploadedById: null } });
    await tx.auditLog.updateMany({ where: { userId: id }, data: { userId: null } });
    await tx.otp.updateMany({ where: { userId: id }, data: { userId: null } });
    // Notification.userId cascades on delete at the DB level
    await tx.user.delete({ where: { id } });
    await audit(req, 'delete', 'User', id, { email: current.email }, tx, { required: true });
  });
  res.json({ ok: true, deleted: true });
}

// --- per-user permission overrides -------------------------------------
// The role stays the baseline; these add or remove single capabilities for
// one person (e.g. only some Department Heads may create tasks). Mirrors
// effectivePermissions() in middleware/auth.js.

async function listPermissions(req, res) {
  const id = parseInt(req.params.id, 10);
  const user = await prisma.user.findUnique({
    where: { id },
    include: {
      role: { include: { permissions: { include: { permission: true } } } },
      permissionOverrides: { include: { permission: true } },
    },
  });
  if (!user) throw new HttpError(404, 'User not found');
  assertSameDepartment(req, user.departmentId);

  const all = await prisma.permission.findMany({ orderBy: [{ module: 'asc' }, { action: 'asc' }] });
  const fromRole = new Set((user.role ? user.role.permissions : []).map((rp) => rp.permission.key));
  const overrideByKey = new Map(user.permissionOverrides.map((o) => [o.permission.key, o.allow]));

  res.json({
    roleName: user.role ? user.role.name : null,
    permissions: all.map((p) => ({
      key: p.key,
      module: p.module,
      action: p.action,
      fromRole: fromRole.has(p.key),
      // null = inherit the role, true = granted here, false = revoked here
      override: overrideByKey.has(p.key) ? overrideByKey.get(p.key) : null,
      effective: overrideByKey.has(p.key) ? overrideByKey.get(p.key) : fromRole.has(p.key),
    })),
  });
}

async function setPermissions(req, res) {
  const id = parseInt(req.params.id, 10);
  const user = await prisma.user.findUnique({ where: { id }, select: { id: true, email: true, departmentId: true } });
  if (!user) throw new HttpError(404, 'User not found');
  assertSameDepartment(req, user.departmentId);
  // Permission overrides can grant capabilities the caller's role does not
  // have, including administrative permissions. Require the same trusted tier
  // that may assign roles; an unscoped custom role with user.update is not enough.
  if (!isPrivilegedCaller(req)) {
    throw new HttpError(403, 'Only top-level administrators can change permission overrides');
  }

  const { overrides } = req.body; // [{ key, allow }] — allow null/absent removes the override
  const keys = overrides.map((o) => o.key);
  const perms = await prisma.permission.findMany({ where: { key: { in: keys } } });
  const idByKey = new Map(perms.map((p) => [p.key, p.id]));
  const unknown = keys.filter((k) => !idByKey.has(k));
  if (unknown.length) throw new HttpError(400, `Unknown permission key(s): ${unknown.join(', ')}`);

  await prisma.$transaction(async (tx) => {
    await tx.userPermission.deleteMany({ where: { userId: id, permissionId: { in: [...idByKey.values()] } } });
    const rows = overrides
      .filter((o) => o.allow === true || o.allow === false)
      .map((o) => ({ userId: id, permissionId: idByKey.get(o.key), allow: o.allow }));
    if (rows.length) await tx.userPermission.createMany({ data: rows, skipDuplicates: true });
    await audit(req, 'setPermissions', 'User', id, { email: user.email, overrides }, tx, { required: true });
  });
  res.json({ ok: true });
}

module.exports = { list, get, create, update, remove, reportingCandidates, listPermissions, setPermissions };
