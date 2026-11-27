'use strict';

const mailer = require('../services/mailer');

// Admin view of what the ERP actually emailed. In outbox mode (no SMTP
// configured) this is the delivery record; with SMTP it shows the recent
// fallback entries for failed sends.
async function list(req, res) {
  const limit = Math.min(Number(req.query.limit) || 100, 200);
  res.json({ status: mailer.mailStatus(), emails: mailer.readOutbox(limit) });
}

async function status(req, res) {
  res.json(mailer.mailStatus());
}

// Replay is deliberately not offered: re-sending a message that may already
// have been delivered needs the SMTP provider's own history, not a local file.

module.exports = { list, status };
