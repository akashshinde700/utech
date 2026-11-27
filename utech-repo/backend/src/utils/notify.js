'use strict';
const prisma = require('../config/prisma');
const mailer = require('../services/mailer');

/**
 * Create an in-app notification for every active user whose role name is in
 * `roleNames` — and email the same people when they have an address on file.
 * Failure is swallowed, mirroring audit() — notifications must never break
 * the action that triggered them.
 */
async function notifyUsers(roleNames, { type, title, body = null, refType = null, refId = null, email = true }) {
  try {
    const users = await prisma.user.findMany({
      where: { isActive: true, role: { name: { in: roleNames } } },
      select: { id: true, email: true },
    });
    if (!users.length) return;
    await prisma.notification.createMany({
      data: users.map((u) => ({
        userId: u.id,
        type,
        title,
        body,
        refType,
        refId: refId == null ? null : Number(refId),
      })),
    });
    if (email === false) return;
    // Email mirrors the in-app notification. Individual messages (not a bulk
    // To-list) so one person's unread mail never exposes a colleague's address.
    for (const u of users) {
      if (!u.email) continue;
      await mailer.sendEmail({
        to: u.email,
        subject: title,
        text: body || title,
        meta: { type, refType, refId: refId == null ? null : Number(refId) },
      });
    }
  } catch (e) {
    console.error('[notify] failed:', e.message);
  }
}

module.exports = { notifyUsers };
