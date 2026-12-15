/**
 * ApprovalService.gs
 * Participant review lifecycle, batch/status filtering, search, internal notes, and approval transitions.
 */

var ApprovalService = (function () {
  /**
   * Lists participants with merged internal admin notes and optional filters.
   * @param {Object=} filters { batchId, approvalStatus, generationStatus, query }
   * @return {Object[]}
   */
  function listParticipants(filters) {
    var f = filters || {};
    var participants = SpreadsheetService.getAllParticipants();
    var notesMap = SpreadsheetService.getAdminNotesMap();

    var batchFilter = normalizeCellText_(f.batchId);
    var approvalFilter = normalizeCellText_(f.approvalStatus);
    var genFilter = normalizeCellText_(f.generationStatus);
    var query = normalizeCellText_(f.query).toLowerCase();

    return participants
      .map(function (p) {
        var noteRec = notesMap[p.sourceRowKey];
        p.adminNote = noteRec ? noteRec.note : '';
        p.adminNoteUpdatedAt = noteRec ? noteRec.updatedAt : '';
        p.adminNoteUpdatedBy = noteRec ? noteRec.updatedBy : '';
        return p;
      })
      .filter(function (p) {
        if (batchFilter && batchFilter !== 'ALL' && p.batchId !== batchFilter) return false;
        if (approvalFilter && approvalFilter !== 'ALL' && p.approvalStatus !== approvalFilter) return false;
        if (genFilter && genFilter !== 'ALL' && p.generationStatus !== genFilter) return false;
        if (query) {
          var haystack = [p.name, p.ktuId, p.email, p.certificateNumber, p.batchId].join(' ').toLowerCase();
          if (haystack.indexOf(query) === -1) return false;
        }
        return true;
      });
  }

  /**
   * Computes dashboard summary statistics (overall or batch-filtered).
   * @param {string=} batchId
   * @return {Object}
   */
  function getDashboardStats(batchId) {
    var participants = listParticipants(batchId && batchId !== 'ALL' ? { batchId: batchId } : {});
    var stats = {
      totalSubmissions: participants.length,
      pending: 0,
      approved: 0,
      rejected: 0,
      generated: 0,
      emailFailed: 0,
      failed: 0,
      revoked: 0,
      byBatch: {}
    };

    getSupportedBatches().forEach(function (b) {
      stats.byBatch[b] = {
        total: 0,
        pending: 0,
        approved: 0,
        rejected: 0,
        generated: 0,
        emailFailed: 0,
        revoked: 0
      };
    });

    participants.forEach(function (p) {
      if (p.approvalStatus === CONFIG.APPROVAL_STATUS.APPROVED) stats.approved++;
      else if (p.approvalStatus === CONFIG.APPROVAL_STATUS.REJECTED) stats.rejected++;
      else stats.pending++;

      if (p.generationStatus === CONFIG.GENERATION_STATUS.GENERATED) stats.generated++;
      else if (p.generationStatus === CONFIG.GENERATION_STATUS.EMAIL_FAILED) stats.emailFailed++;
      else if (p.generationStatus === CONFIG.GENERATION_STATUS.FAILED) stats.failed++;
      else if (p.generationStatus === CONFIG.GENERATION_STATUS.REVOKED) stats.revoked++;

      if (!stats.byBatch[p.batchId]) {
        stats.byBatch[p.batchId] = {
          total: 0,
          pending: 0,
          approved: 0,
          rejected: 0,
          generated: 0,
          emailFailed: 0,
          revoked: 0
        };
      }
      var bStat = stats.byBatch[p.batchId];
      bStat.total++;
      if (p.approvalStatus === CONFIG.APPROVAL_STATUS.APPROVED) bStat.approved++;
      else if (p.approvalStatus === CONFIG.APPROVAL_STATUS.REJECTED) bStat.rejected++;
      else bStat.pending++;

      if (p.generationStatus === CONFIG.GENERATION_STATUS.GENERATED) bStat.generated++;
      else if (p.generationStatus === CONFIG.GENERATION_STATUS.EMAIL_FAILED) bStat.emailFailed++;
      else if (p.generationStatus === CONFIG.GENERATION_STATUS.REVOKED) bStat.revoked++;
    });

    return stats;
  }

  /**
   * Updates a participant's approval status (Approved / Rejected / Pending) with optional internal note.
   * @param {number} rowNumber
   * @param {string} newStatus
   * @param {string=} note
   * @param {string=} actor
   * @return {Object}
   */
  function setApprovalStatus(rowNumber, newStatus, note, actor) {
    var allowed = [
      CONFIG.APPROVAL_STATUS.PENDING,
      CONFIG.APPROVAL_STATUS.APPROVED,
      CONFIG.APPROVAL_STATUS.REJECTED
    ];
    if (allowed.indexOf(newStatus) === -1) {
      throw new Error('Invalid Approval Status: ' + newStatus);
    }

    var lock = LockService.getScriptLock();
    lock.waitLock(CONFIG.LOCK_WAIT_MS);
    try {
      var participant = SpreadsheetService.getParticipantByRow(rowNumber);

      // Do not allow rejecting a participant who already has an ACTIVE issued certificate without revoking first
      if (
        newStatus === CONFIG.APPROVAL_STATUS.REJECTED &&
        (participant.generationStatus === CONFIG.GENERATION_STATUS.GENERATED ||
          participant.generationStatus === CONFIG.GENERATION_STATUS.EMAIL_FAILED)
      ) {
        throw new Error('Cannot reject a participant with an active issued certificate. Revoke the certificate first.');
      }

      var updates = {};
      updates[CONFIG.FORM_HEADERS.APPROVAL_STATUS] = newStatus;
      if (!participant.generationStatus) {
        updates[CONFIG.FORM_HEADERS.GENERATION_STATUS] = CONFIG.GENERATION_STATUS.NOT_GENERATED;
      }
      SpreadsheetService.updateParticipantFields(rowNumber, updates);

      var cleanNote = normalizeCellText_(note);
      if (cleanNote) {
        SpreadsheetService.saveAdminNote(participant.sourceRowKey, cleanNote, actor);
      }

      var action = AuditService.ACTIONS.ADMIN_NOTE_UPDATED;
      if (newStatus === CONFIG.APPROVAL_STATUS.APPROVED) action = AuditService.ACTIONS.APPROVAL_GRANTED;
      else if (newStatus === CONFIG.APPROVAL_STATUS.REJECTED) action = AuditService.ACTIONS.APPLICATION_REJECTED;

      AuditService.logEvent({
        actor: actor || 'ADMIN',
        action: action,
        participantRef: AuditService.buildParticipantRef(participant),
        certificateNumber: participant.certificateNumber,
        batch: participant.batchId,
        status: 'SUCCESS',
        details: 'Status set to ' + newStatus + (cleanNote ? ' | Note: ' + cleanNote : '')
      });

      return SpreadsheetService.getParticipantByRow(rowNumber);
    } finally {
      lock.releaseLock();
    }
  }

  /**
   * Saves an internal administrative note for a participant without altering approval status.
   * @param {number} rowNumber
   * @param {string} note
   * @param {string=} actor
   * @return {{ ok: boolean }}
   */
  function addInternalNote(rowNumber, note, actor) {
    var cleanNote = normalizeCellText_(note);
    if (!cleanNote) {
      throw new Error('Administrative note cannot be empty.');
    }
    var participant = SpreadsheetService.getParticipantByRow(rowNumber);
    SpreadsheetService.saveAdminNote(participant.sourceRowKey, cleanNote, actor);

    AuditService.logEvent({
      actor: actor || 'ADMIN',
      action: AuditService.ACTIONS.ADMIN_NOTE_UPDATED,
      participantRef: AuditService.buildParticipantRef(participant),
      certificateNumber: participant.certificateNumber,
      batch: participant.batchId,
      status: 'SUCCESS',
      details: 'Internal note added: ' + cleanNote
    });

    return { ok: true };
  }

  return {
    listParticipants: listParticipants,
    getDashboardStats: getDashboardStats,
    setApprovalStatus: setApprovalStatus,
    addInternalNote: addInternalNote
  };
})();
