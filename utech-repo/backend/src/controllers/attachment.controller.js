'use strict';
const fs = require('fs');
const path = require('path');
const multer = require('multer');
const { v4: uuid } = require('uuid');
const prisma = require('../config/prisma');
const env = require('../config/env');
const HttpError = require('../utils/httpError');
const { audit } = require('../utils/audit');
const { assertAttachmentAccess } = require('../utils/attachmentAccess');
const { lockJobcard } = require('../utils/transactionLocks');

const ALLOWED_REF_TYPES = new Set([
  'JOBCARD', 'INVOICE', 'DISPATCH', 'JOBWORK', 'GRN', 'QUALITY', 'PROJECT', 'ASSIGNMENT', 'TASK',
]);
const MAX_PER_RECORD = 100;

// Extension and client-declared MIME must agree. These checks do not inspect
// file signatures or scan for malware; uploads still require operational scanning.
const ALLOWED_FILE_TYPES = {
  '.pdf': ['application/pdf'],
  '.png': ['image/png'],
  '.jpg': ['image/jpeg'],
  '.jpeg': ['image/jpeg'],
  '.webp': ['image/webp'],
  '.gif': ['image/gif'],
  '.doc': ['application/msword'],
  '.docx': ['application/vnd.openxmlformats-officedocument.wordprocessingml.document'],
  '.xls': ['application/vnd.ms-excel'],
  '.xlsx': ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'],
  '.txt': ['text/plain'],
  '.csv': ['text/csv', 'application/csv'],
};

// server-derived content type for downloads — never the client-supplied mime
const MIME_BY_EXT = Object.fromEntries(
  Object.entries(ALLOWED_FILE_TYPES).map(([ext, mimes]) => [ext, mimes[0]])
);

// ensure upload dir exists
const baseDir = path.resolve(env.UPLOAD_DIR);
if (!fs.existsSync(baseDir)) fs.mkdirSync(baseDir, { recursive: true });

const storage = multer.diskStorage({
  destination: (_req, _file, cb) => cb(null, baseDir),
  filename: (_req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    cb(null, `${uuid()}${ext}`);
  },
});

const upload = multer({
  storage,
  limits: { fileSize: env.MAX_UPLOAD_MB * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    const mime = String(file.mimetype || '').toLowerCase();
    const allowedMimes = ALLOWED_FILE_TYPES[ext];
    if (!allowedMimes || !allowedMimes.includes(mime)) {
      return cb(new HttpError(400, `File type not allowed (${ext || 'no extension'} / ${mime || 'unknown mime'})`));
    }
    return cb(null, true);
  },
});

// --- handlers ---

function parsePositiveId(value, label) {
  const raw = String(value ?? '');
  if (!/^[1-9]\d*$/.test(raw) || !Number.isSafeInteger(Number(raw))) {
    throw new HttpError(400, `Invalid ${label}`);
  }
  return Number(raw);
}

function cleanupUploadedFiles(files) {
  for (const file of files || []) {
    if (!file || !file.path) continue;
    try { fs.unlinkSync(file.path); } catch (_) { /* ignore cleanup failures */ }
  }
}

async function uploadFiles(req, res) {
  const { refType, refId } = req.params;
  const files = req.files || [];
  let recordRefId;
  let persisted = false;

  try {
    if (!ALLOWED_REF_TYPES.has(refType)) throw new HttpError(400, 'Invalid refType');
    recordRefId = parsePositiveId(refId, 'record ID');
    await assertAttachmentAccess(req.user, refType, recordRefId, 'update');

    const lineId = req.body.lineId ? parsePositiveId(req.body.lineId, 'line ID') : null;
    const category = req.body.category || null;
    if (lineId && refType === 'JOBCARD') {
      const line = await prisma.jobcardLine.findUnique({ where: { id: lineId } });
      if (!line || line.jobcardId !== recordRefId) {
        throw new HttpError(400, 'Invalid lineId for this jobcard');
      }
    }

    // enforce per-record limit
    const existing = await prisma.attachment.count({ where: { refType, refId: recordRefId } });
    if (existing + files.length > MAX_PER_RECORD) {
      throw new HttpError(400, `Per-record attachment limit (${MAX_PER_RECORD}) exceeded`);
    }

    // The transaction is atomic for metadata; if any metadata write fails,
    // remove every disk file written by multer so retries cannot accumulate
    // unreachable uploads.
    const created = await prisma.$transaction(
      files.map((file) =>
        prisma.attachment.create({
          data: {
            refType, refId: recordRefId, lineId, category,
            filename: file.originalname,
            storedName: file.filename,
            mimeType: file.mimetype,
            size: file.size,
            uploadedById: req.user ? req.user.id : null,
          },
        })
      )
    );
    persisted = true;
    await audit(req, 'upload', `Attachment:${refType}`, recordRefId, { count: created.length });
    res.status(201).json(created);
  } catch (error) {
    if (!persisted) cleanupUploadedFiles(files);
    throw error;
  }
}

async function listFor(req, res) {
  const { refType, refId } = req.params;
  if (!ALLOWED_REF_TYPES.has(refType)) throw new HttpError(400, 'Invalid refType');
  const recordRefId = parsePositiveId(refId, 'record ID');
  await assertAttachmentAccess(req.user, refType, recordRefId, 'read');
  const items = await prisma.attachment.findMany({
    where: { refType, refId: recordRefId },
    orderBy: { createdAt: 'desc' },
  });
  res.json(items);
}

async function downloadOne(req, res) {
  const id = parsePositiveId(req.params.id, 'attachment ID');
  const a = await prisma.attachment.findUnique({ where: { id } });
  if (!a) throw new HttpError(404, 'Attachment not found');
  await assertAttachmentAccess(req.user, a.refType, a.refId, 'read');
  const filePath = path.join(baseDir, a.storedName);
  if (!fs.existsSync(filePath)) throw new HttpError(404, 'File missing on disk');
  const ext = path.extname(a.storedName || '').toLowerCase();
  res.setHeader('Content-Type', MIME_BY_EXT[ext] || 'application/octet-stream');
  // attachment disposition + a sanitized, server-derived filename — the
  // stored original name is user input and must never be trusted
  const safeName = path.basename(a.filename || 'download')
    .replace(/[^A-Za-z0-9._-]+/g, '_')
    .slice(0, 120) || 'download';
  res.setHeader('Content-Disposition', `attachment; filename="${safeName}"`);
  const stream = fs.createReadStream(filePath);
  stream.on('error', (err) => {
    // client aborts / disk errors must not crash the process mid-stream
    console.error('[attachment] stream error:', err.message);
    if (!res.headersSent) res.status(500).json({ error: 'Internal Server Error', message: 'Failed to stream attachment' });
    else res.destroy();
  });
  stream.pipe(res);
}

async function deleteOne(req, res) {
  const id = parsePositiveId(req.params.id, 'attachment ID');
  const a = await prisma.attachment.findUnique({ where: { id } });
  if (!a) throw new HttpError(404, 'Attachment not found');
  await assertAttachmentAccess(req.user, a.refType, a.refId, 'update');

  // Re-read assignments while holding the same parent lock used by creation
  // and reopening; never delete work that appeared after a stale pre-check.
  await prisma.$transaction(async (tx) => {
    if (a.refType === 'JOBCARD') await lockJobcard(tx, a.refId);
    await tx.$queryRaw`SELECT \`id\` FROM \`Attachment\` WHERE \`id\` = ${id} FOR UPDATE`;
    const current = await tx.attachment.findUnique({ where: { id } });
    if (!current) throw new HttpError(404, 'Attachment not found');
    await assertAttachmentAccess(req.user, current.refType, current.refId, 'update', tx);
    const assignments = await tx.assignment.findMany({ where: { attachmentId: id }, select: { id: true, status: true } });
    const open = assignments.filter((x) => !['COMPLETED', 'CANCELLED'].includes(x.status));
    if (open.length) throw new HttpError(400, `${open.length} assignment(s) on this file are still open — finish or cancel them before deleting it`);
    if (assignments.length) await tx.assignment.deleteMany({ where: { id: { in: assignments.map((row) => row.id) } } });
    // If another non-jobcard assignment appeared, the FK prevents a silent
    // broad deletion of that new work.
    await tx.attachment.delete({ where: { id } });
  }, { isolationLevel: 'ReadCommitted' });
  try { fs.unlinkSync(path.join(baseDir, a.storedName)); } catch (_) { /* file may already be gone */ }
  await audit(req, 'delete', `Attachment:${a.refType}`, a.refId, { filename: a.filename });
  res.json({ ok: true });
}

module.exports = { upload, uploadFiles, listFor, downloadOne, deleteOne };
