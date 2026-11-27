'use strict';

// Regression: the Project Engineer bound to a project (projectEngineerId)
// could not open their own project — assertJobcardAccess compared only
// assignedOperatorId, so the engineer the jobcard form itself recorded was
// locked out with "This project is not assigned to you".

import { describe, it, expect } from 'vitest';
const { assertJobcardAccess } = require('../../src/utils/jobcardAccess');
const HttpError = require('../../src/utils/httpError');

function makeDb({ assignmentCount = 0, taskCount = 0 } = {}) {
  return {
    assignment: { count: async () => assignmentCount },
    jobcardOperationAssignee: { count: async () => taskCount },
    jobcard: { findUnique: async () => null },
  };
}

const JC = { id: 1, assignedOperatorId: 20, projectEngineerId: 9 };

describe('assertJobcardAccess — Project Engineer chain', () => {
  it('lets the recorded Project Engineer open their own project', async () => {
    const user = { id: 9, role: 'Project Engineer', scopeToDepartment: false };
    await expect(assertJobcardAccess(user, { ...JC }, makeDb())).resolves.toBeUndefined();
  });

  it('re-fetches projectEngineerId when the caller did not select it', async () => {
    // regression: attachment.controller passed a select without
    // projectEngineerId and the engineer was locked out of the drawings
    const user = { id: 9, role: 'Project Engineer', scopeToDepartment: false };
    const db = makeDb();
    let fetched = 0;
    db.jobcard.findUnique = async () => { fetched += 1; return { projectEngineerId: 9 }; };
    await expect(assertJobcardAccess(user, { id: 1, assignedOperatorId: 20 }, db)).resolves.toBeUndefined();
    expect(fetched).toBe(1);
  });

  it('still lets an engineer who is the assigned operator in', async () => {
    const user = { id: 20, role: 'Project Engineer', scopeToDepartment: false };
    await expect(assertJobcardAccess(user, { ...JC }, makeDb())).resolves.toBeUndefined();
  });

  it('still admits an engineer holding a drawing assignment or task on the card', async () => {
    const user = { id: 30, role: 'Project Engineer', scopeToDepartment: false };
    await expect(assertJobcardAccess(user, { ...JC }, makeDb({ assignmentCount: 1 }))).resolves.toBeUndefined();
    await expect(assertJobcardAccess(user, { ...JC }, makeDb({ taskCount: 2 }))).resolves.toBeUndefined();
  });

  it('still rejects an unrelated Project Engineer', async () => {
    const user = { id: 31, role: 'Project Engineer', scopeToDepartment: false };
    await expect(assertJobcardAccess(user, { ...JC }, makeDb())).rejects.toMatchObject({
      statusCode: 403,
      message: 'This project is not assigned to you',
    });
  });

  it('leaves operator and department-scoped behaviour unchanged', async () => {
    const operator = { id: 20, role: 'OPERATOR', scopeToDepartment: false };
    await expect(assertJobcardAccess(operator, { ...JC }, makeDb())).resolves.toBeUndefined();
    const stranger = { id: 40, role: 'OPERATOR', scopeToDepartment: false };
    await expect(assertJobcardAccess(stranger, { ...JC }, makeDb())).rejects.toMatchObject({ statusCode: 403 });
    const deptHead = { id: 50, role: 'Department Head', scopeToDepartment: true };
    await expect(assertJobcardAccess(deptHead, { ...JC }, makeDb({ assignmentCount: 1 }))).resolves.toBeUndefined();
    await expect(assertJobcardAccess(deptHead, { ...JC }, makeDb())).rejects.toMatchObject({ statusCode: 403 });
  });

  it('HttpError keeps its 403 status through the new branch', () => {
    expect(new HttpError(403, 'x').statusCode).toBe(403);
  });
});
