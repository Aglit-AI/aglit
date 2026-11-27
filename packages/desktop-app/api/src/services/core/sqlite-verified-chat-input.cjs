const { createHash } = require('node:crypto');
const { isAbsolute } = require('node:path');

const dispatchId = target => JSON.stringify(['verified-input', ...target]);

module.exports = function createVerifiedChatInputStorage(database, runTransaction) {
  database.exec(`
    CREATE TABLE IF NOT EXISTS verified_chat_input (
      employee_id TEXT NOT NULL,
      session_id TEXT NOT NULL,
      message_id TEXT NOT NULL,
      digest TEXT NOT NULL,
      pending_input TEXT,
      accepted_at INTEGER NOT NULL,
      PRIMARY KEY (employee_id, session_id, message_id)
    );
    CREATE INDEX IF NOT EXISTS verified_chat_input_pending
      ON verified_chat_input(accepted_at, employee_id, session_id, message_id)
      WHERE pending_input IS NOT NULL;
  `);
  const insert = database.prepare(`INSERT INTO verified_chat_input
    (employee_id, session_id, message_id, digest, pending_input, accepted_at)
    VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING`);
  const read = database.prepare(`SELECT digest, accepted_at, pending_input FROM verified_chat_input
    WHERE employee_id = ? AND session_id = ? AND message_id = ?`);
  const pending = database.prepare(`SELECT * FROM verified_chat_input
    WHERE pending_input IS NOT NULL ORDER BY accepted_at, employee_id, session_id, message_id
    LIMIT ?`);
  const acknowledge = database.prepare(`UPDATE verified_chat_input SET pending_input = NULL
    WHERE employee_id = ? AND session_id = ? AND message_id = ? AND digest = ?
      AND pending_input IS NOT NULL`);
  const prepareFollowUp = database.prepare(`INSERT INTO chat_follow_up_dispatch
    (id, session_id, payload, available_at, created_at) VALUES (?, ?, ?, ?, ?)`);
  const deleteFollowUp = database.prepare('DELETE FROM chat_follow_up_dispatch WHERE id = ?');
  const finish = runTransaction((target, digest) => {
    if (acknowledge.run(...target, digest).changes !== 1) return false;
    deleteFollowUp.run(dispatchId(target));
    return true;
  });
  const admit = runTransaction((target, digest, input, sessionPath) => {
    const acceptedAt = Date.now();
    if (insert.run(...target, digest, input, acceptedAt).changes) {
      if (sessionPath !== undefined) {
        const [employeeId, sessionId, messageId] = target;
        prepareFollowUp.run(
          dispatchId(target),
          sessionId,
          JSON.stringify({ employeeId, sessionId, sessionPath, messageId, userInitiated: true, verifiedInput: true }),
          acceptedAt,
          acceptedAt
        );
      }
      return { status: 'accepted', digest, acceptedAt };
    }
    const original = read.get(...target);
    if (original.digest !== digest) return { status: 'conflict' };
    return { status: 'duplicate', digest, acceptedAt: original.accepted_at };
  });

  return (action, payload) => {
    if (action === 'chat.verified-input.list-pending') {
      if (!Number.isSafeInteger(payload.limit) || payload.limit < 1 || payload.limit > 100) {
        throw Error('Bounded verified input limit required');
      }
      return pending.all(payload.limit);
    }
    const { employeeId, sessionId, messageId } = payload;
    const target = [employeeId, sessionId, messageId];
    if (target.some(value => typeof value !== 'string' || !value || value.length > 256 ||
        value.trim() !== value || /[\u0000-\u001f\u007f]/.test(value))) {
      throw Error('Bound verified input identity required');
    }
    if (action === 'chat.verified-input.read') {
      const receipt = read.get(...target);
      return receipt ? { digest: receipt.digest, acceptedAt: receipt.accepted_at, pending: receipt.pending_input !== null } : null;
    }
    if (action === 'chat.verified-input.read-pending') {
      const receipt = read.get(...target);
      return typeof receipt?.pending_input === 'string'
        ? { digest: receipt.digest, acceptedAt: receipt.accepted_at, input: receipt.pending_input }
        : null;
    }
    if (action === 'chat.verified-input.acknowledge') {
      if (typeof payload.digest !== 'string' || !/^[a-f0-9]{64}$/.test(payload.digest)) {
        throw Error('Verified input digest required');
      }
      return finish(target, payload.digest);
    }
    if (action !== 'chat.verified-input.admit') throw Error('Unknown verified input operation');
    const { input, followUpSessionPath } = payload;
    if (typeof input !== 'string' || !input || Buffer.byteLength(input) > 256 * 1024) {
      throw Error('Bound verified input required');
    }
    if (followUpSessionPath !== undefined && (typeof followUpSessionPath !== 'string' ||
        followUpSessionPath.length > 4096 || followUpSessionPath.includes('\0') || !isAbsolute(followUpSessionPath))) {
      throw Error('Canonical follow-up session path required');
    }
    const digest = createHash('sha256')
      .update(JSON.stringify([...target, input, followUpSessionPath ?? null]))
      .digest('hex');
    return admit(target, digest, input, followUpSessionPath);
  };
};
