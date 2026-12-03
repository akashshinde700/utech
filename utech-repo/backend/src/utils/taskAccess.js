'use strict';

const HttpError = require('./httpError');

// Keep task record and attachment access on the same rule. The assignee join
// table is authoritative for multi-operator tasks; assignedToId remains a
// denormalized primary for legacy queries.
function isAssigneeOf(task, userId) {
  if (task.assignedToId === userId) return true;
  return (task.assignees || []).some((assignee) => assignee.userId === userId);
}

async function assertTaskAccess(user, task) {
  if (!user || user.role === 'SUPERADMIN') return;
  if (user.scopeToDepartment) {
    if (user.departmentId == null || task.departmentId !== user.departmentId) {
      throw new HttpError(403, 'This task is outside your department');
    }
    return;
  }
  if (user.role === 'OPERATOR' && !isAssigneeOf(task, user.id)) {
    throw new HttpError(403, 'This task is not assigned to you');
  }
}

module.exports = { assertTaskAccess, isAssigneeOf };
