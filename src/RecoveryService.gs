/**
 * RecoveryService.gs
 * Detects and safely reconciles inconsistent states caused by Apps Script timeouts,
 * partial Drive/Sheet failures, or duplicate trigger executions.
 */

var RecoveryService = (function () {
  /**
   * Runs reconciliation across Form Responses and Certificate Registry.
   * @param {string=} actor
   * @param {{ staleMinutes?: number }=} options
   * @return {Object}
   */
  function reconcile(actor, options) {
    var actorEmail = actor || 'SYSTEM';
    var opts = options || {};
    var staleMinutes = opts.staleMinutes !== undefined ? opts.staleMinutes : CONFIG.STALE_LOCK_MINUTES;
    var staleThresholdMs = staleMinutes * 60 * 1000;
    var nowMs = Date.now();

    var lock = LockService.getScriptLock();
    lock.waitLock(CONFIG.LOCK_WAIT_MS);
    try {
      var participants = SpreadsheetService.getAllParticipants();
      var registryEntries = SpreadsheetService.getAllRegistryEntries();

      var registryBySourceKey = {};
      var registryByCertNo = {};
      registryEntries.forEach(function (entry) {
        if (entry.certificateNumber) registryByCertNo[entry.certificateNumber] = entry;
        if (entry.sourceRowKey && entry.validityStatus === CONFIG.VALIDITY_STATUS.ACTIVE) {
          registryBySourceKey[entry.sourceRowKey] = entry;
        }
      });

      var summary = {
        syncedFromRegistry: 0,
        resetStaleInProgress: 0,
        emailFailedPendingRetry: 0,
        sequenceUpdatedTo: null,
        details: []
      };

      // 1. Ensure sequence counter in PropertiesService is at least max issued in Registry
      var maxSeq = 0;
      registryEntries.forEach(function (entry) {
        var s = NumberingService.parseSequenceNumber(entry.certificateNumber);
        if (s > maxSeq) maxSeq = s;
      });
      var currentPropSeq = parseInt(getScriptProp(CONFIG.PROP_KEYS.CERT_SEQUENCE_COUNTER, '0'), 10) || 0;
      if (maxSeq > currentPropSeq) {
        setScriptProp(CONFIG.PROP_KEYS.CERT_SEQUENCE_COUNTER, String(maxSeq));
        summary.sequenceUpdatedTo = maxSeq;
        summary.details.push('Synchronized CERT_SEQUENCE_COUNTER to ' + maxSeq);
      }

      // 2. Reconcile Form Responses rows against Certificate Registry
      participants.forEach(function (p) {
        var matchedReg = (p.certificateNumber && registryByCertNo[p.certificateNumber]) || registryBySourceKey[p.sourceRowKey];

        if (matchedReg) {
          var desiredStatus =
            matchedReg.validityStatus === CONFIG.VALIDITY_STATUS.REVOKED
              ? CONFIG.GENERATION_STATUS.REVOKED
              : matchedReg.emailStatus === CONFIG.EMAIL_STATUS.SENT
                ? CONFIG.GENERATION_STATUS.GENERATED
                : CONFIG.GENERATION_STATUS.EMAIL_FAILED;

          var needsSync =
            p.certificateNumber !== matchedReg.certificateNumber ||
            p.pdfUrl !== matchedReg.pdfUrl ||
            p.generationStatus !== desiredStatus;

          if (needsSync) {
            var updates = {};
            updates[CONFIG.FORM_HEADERS.CERT_NUMBER] = matchedReg.certificateNumber;
            updates[CONFIG.FORM_HEADERS.DATE_OF_ISSUE] = matchedReg.issueDate;
            updates[CONFIG.FORM_HEADERS.PDF_URL] = matchedReg.pdfUrl;
            updates[CONFIG.FORM_HEADERS.GENERATED_AT] = matchedReg.generatedAt;
            updates[CONFIG.FORM_HEADERS.GENERATION_STATUS] = desiredStatus;
            if (desiredStatus === CONFIG.GENERATION_STATUS.GENERATED) {
              updates[CONFIG.FORM_HEADERS.LAST_ERROR] = '';
            }
            SpreadsheetService.updateParticipantFields(p.rowNumber, updates);
            summary.syncedFromRegistry++;
            summary.details.push('Row ' + p.rowNumber + ': synced with registry ' + matchedReg.certificateNumber + ' (' + desiredStatus + ')');
          }

          if (desiredStatus === CONFIG.GENERATION_STATUS.EMAIL_FAILED) {
            summary.emailFailedPendingRetry++;
          }
          return;
        }

        // 3. No registry record: check for stuck QUEUED or GENERATING rows
        if (
          p.generationStatus === CONFIG.GENERATION_STATUS.QUEUED ||
          p.generationStatus === CONFIG.GENERATION_STATUS.GENERATING
        ) {
          var tsMs = p.generatedAt ? Date.parse(p.generatedAt) : 0;
          var isStale = !tsMs || isNaN(tsMs) || (nowMs - tsMs >= staleThresholdMs);
          if (isStale) {
            var resetUpdates = {};
            resetUpdates[CONFIG.FORM_HEADERS.GENERATION_STATUS] = CONFIG.GENERATION_STATUS.FAILED;
            resetUpdates[CONFIG.FORM_HEADERS.LAST_ERROR] = 'Recovered from interrupted generation (timeout or partial failure). Safe to retry.';
            SpreadsheetService.updateParticipantFields(p.rowNumber, resetUpdates);
            summary.resetStaleInProgress++;
            summary.details.push('Row ' + p.rowNumber + ': reset stale ' + p.generationStatus + ' to FAILED');
          }
        }
      });

      AuditService.logEvent({
        actor: actorEmail,
        action: AuditService.ACTIONS.RECOVERY_RUN,
        participantRef: '',
        certificateNumber: '',
        batch: '',
        status: 'SUCCESS',
        details:
          'Synced: ' + summary.syncedFromRegistry +
          ', Stale resets: ' + summary.resetStaleInProgress +
          ', Email retries pending: ' + summary.emailFailedPendingRetry
      });

      return summary;
    } finally {
      lock.releaseLock();
    }
  }

  return {
    reconcile: reconcile
  };
})();
