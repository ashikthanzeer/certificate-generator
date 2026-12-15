/**
 * CertificateService.gs
 * Orchestrates idempotent certificate issuance, state transitions, batch processing, and revocation.
 */

var CertificateService = (function () {
  var EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

  /**
   * Validates that a participant row is approved and has all required fields before issuance.
   * @param {Object} participant
   */
  function validateParticipantForIssuance_(participant) {
    if (!participant) {
      throw new Error('Participant record is missing.');
    }
    if (participant.approvalStatus !== CONFIG.APPROVAL_STATUS.APPROVED) {
      throw new Error(
        'Certificate generation rejected: participant Approval Status is "' +
        participant.approvalStatus + '" (must be "Approved").'
      );
    }
    var missing = [];
    if (!participant.name) missing.push(CONFIG.FORM_HEADERS.NAME);
    if (!participant.ktuId) missing.push(CONFIG.FORM_HEADERS.KTU_ID);
    if (!participant.email) missing.push(CONFIG.FORM_HEADERS.EMAIL);
    if (!participant.batchId) missing.push(CONFIG.FORM_HEADERS.BATCH_ID);
    if (missing.length > 0) {
      throw new Error('Missing required participant fields: ' + missing.join(', '));
    }
    if (!EMAIL_REGEX.test(participant.email)) {
      throw new Error('Invalid participant email address: ' + participant.email);
    }
    if (!isValidBatchId(participant.batchId)) {
      throw new Error(
        'Invalid Batch ID "' + participant.batchId + '". Supported batches: ' + getSupportedBatches().join(', ')
      );
    }
  }

  /**
   * Generates, stores, registers, and emails a certificate for an approved Form Responses row.
   * Fully idempotent and concurrency-safe under LockService.
   * @param {number} rowNumber 1-based row in Form Responses
   * @param {string=} actor admin email
   * @return {Object}
   */
  function generateCertificateForRow(rowNumber, actor) {
    var actorEmail = actor || 'ADMIN';
    var lock = LockService.getScriptLock();
    lock.waitLock(CONFIG.LOCK_WAIT_MS);

    var issuedRegistryRecord = null;
    var participant = null;

    try {
      participant = SpreadsheetService.getParticipantByRow(rowNumber);

      // Idempotency guard 1: already issued or revoked on row
      if (
        participant.generationStatus === CONFIG.GENERATION_STATUS.GENERATED ||
        participant.generationStatus === CONFIG.GENERATION_STATUS.EMAIL_FAILED
      ) {
        return {
          ok: true,
          alreadyIssued: true,
          certificateNumber: participant.certificateNumber,
          pdfUrl: participant.pdfUrl,
          generationStatus: participant.generationStatus,
          message: 'Certificate already issued (' + participant.certificateNumber + ').'
        };
      }
      if (participant.generationStatus === CONFIG.GENERATION_STATUS.REVOKED) {
        throw new Error('Certificate for this participant was revoked (' + participant.certificateNumber + ').');
      }
      if (
        participant.generationStatus === CONFIG.GENERATION_STATUS.GENERATING ||
        participant.generationStatus === CONFIG.GENERATION_STATUS.QUEUED
      ) {
        throw new Error('Certificate generation is already in progress for this participant.');
      }

      // Idempotency guard 2: check Certificate Registry by Source Row Key
      var existingActive = SpreadsheetService.findActiveRegistryBySourceKey(participant.sourceRowKey);
      if (existingActive) {
        var syncUpdates = {};
        syncUpdates[CONFIG.FORM_HEADERS.CERT_NUMBER] = existingActive.certificateNumber;
        syncUpdates[CONFIG.FORM_HEADERS.DATE_OF_ISSUE] = existingActive.issueDate;
        syncUpdates[CONFIG.FORM_HEADERS.PDF_URL] = existingActive.pdfUrl;
        syncUpdates[CONFIG.FORM_HEADERS.GENERATED_AT] = existingActive.generatedAt;
        syncUpdates[CONFIG.FORM_HEADERS.GENERATION_STATUS] =
          existingActive.emailStatus === CONFIG.EMAIL_STATUS.SENT
            ? CONFIG.GENERATION_STATUS.GENERATED
            : CONFIG.GENERATION_STATUS.EMAIL_FAILED;
        syncUpdates[CONFIG.FORM_HEADERS.LAST_ERROR] = '';
        SpreadsheetService.updateParticipantFields(rowNumber, syncUpdates);

        return {
          ok: true,
          alreadyIssued: true,
          reconciled: true,
          certificateNumber: existingActive.certificateNumber,
          pdfUrl: existingActive.pdfUrl,
          generationStatus: syncUpdates[CONFIG.FORM_HEADERS.GENERATION_STATUS],
          message: 'Existing active certificate found in registry and synchronized.'
        };
      }

      // Strict validation (must be Approved + complete fields + valid Batch ID)
      try {
        validateParticipantForIssuance_(participant);
      } catch (valErr) {
        var valUpdates = {};
        valUpdates[CONFIG.FORM_HEADERS.LAST_ERROR] = valErr.message;
        SpreadsheetService.updateParticipantFields(rowNumber, valUpdates);
        AuditService.logEvent({
          actor: actorEmail,
          action: AuditService.ACTIONS.GENERATION_FAILED,
          participantRef: AuditService.buildParticipantRef(participant),
          certificateNumber: '',
          batch: participant.batchId,
          status: 'FAILURE',
          details: valErr.message
        });
        throw valErr;
      }

      var isRetry = participant.generationStatus === CONFIG.GENERATION_STATUS.FAILED;

      // Transition: NOT_GENERATED / FAILED -> QUEUED -> GENERATING
      var qUpdates = {};
      qUpdates[CONFIG.FORM_HEADERS.GENERATION_STATUS] = CONFIG.GENERATION_STATUS.QUEUED;
      qUpdates[CONFIG.FORM_HEADERS.LAST_ERROR] = '';
      SpreadsheetService.updateParticipantFields(rowNumber, qUpdates);

      var gUpdates = {};
      gUpdates[CONFIG.FORM_HEADERS.GENERATION_STATUS] = CONFIG.GENERATION_STATUS.GENERATING;
      gUpdates[CONFIG.FORM_HEADERS.GENERATED_AT] = formatIsoTimestamp();
      SpreadsheetService.updateParticipantFields(rowNumber, gUpdates);

      AuditService.logEvent({
        actor: actorEmail,
        action: isRetry ? AuditService.ACTIONS.GENERATION_RETRIED : AuditService.ACTIONS.GENERATION_INITIATED,
        participantRef: AuditService.buildParticipantRef(participant),
        certificateNumber: '',
        batch: participant.batchId,
        status: 'SUCCESS',
        details: isRetry ? 'Retrying previously failed certificate generation' : 'Certificate generation initiated'
      });

      // Reuse this participant's own previously reserved Certificate Number on retry (if not in Registry),
      // otherwise allocate the next global sequential number and persist it immediately on the row.
      var certNumber = '';
      if (isRetry && participant.certificateNumber) {
        var existingOwner = SpreadsheetService.findRegistryByCertNumber(participant.certificateNumber);
        if (!existingOwner) {
          certNumber = participant.certificateNumber;
        }
      }
      if (!certNumber) {
        certNumber = NumberingService.allocateNextNumber({ alreadyLocked: true });
        var reserveUpdates = {};
        reserveUpdates[CONFIG.FORM_HEADERS.CERT_NUMBER] = certNumber;
        SpreadsheetService.updateParticipantFields(rowNumber, reserveUpdates);
      }

      var issueDate = formatIssueDate();
      var generatedAt = formatIsoTimestamp();
      var token = VerificationService.generateVerificationToken(certNumber);
      var verifyUrl = VerificationService.buildVerificationUrl(certNumber, token);

      // Render certificate from configured template (PDF direct stamping preferred; DOCX conversion supported)
      var templateBlob = DriveService.getTemplateBlob();
      var pdfFileName = DriveService.buildPdfFileName(certNumber, participant.ktuId);
      var storedPdf;

      if (DriveService.isPdfBlob(templateBlob)) {
        var stampedPdf = PdfTemplateService.populatePdfTemplate(templateBlob, {
          certificateNumber: certNumber,
          dateOfIssue: issueDate,
          participantName: participant.name,
          ktuId: participant.ktuId,
          verifyUrl: verifyUrl
        });
        storedPdf = DriveService.storePdfBlob(stampedPdf, pdfFileName, participant.batchId);
      } else {
        var qrPngBlob = QrCodeService.generateQrPngBlob(verifyUrl);
        var populatedDocx = TemplateService.populateDocxTemplate(templateBlob, {
          certificateNumber: certNumber,
          dateOfIssue: issueDate,
          participantName: participant.name,
          ktuId: participant.ktuId,
          qrPngBlob: qrPngBlob
        });
        storedPdf = DriveService.convertAndStorePdf(populatedDocx, pdfFileName, participant.batchId);
      }

      // Persist authoritative record in Certificate Registry FIRST
      SpreadsheetService.appendRegistryEntry({
        certificateNumber: certNumber,
        verificationToken: token,
        participantName: participant.name,
        ktuId: participant.ktuId,
        batchId: participant.batchId,
        email: participant.email,
        issueDate: issueDate,
        pdfFileId: storedPdf.fileId,
        pdfUrl: storedPdf.url,
        validityStatus: CONFIG.VALIDITY_STATUS.ACTIVE,
        emailStatus: CONFIG.EMAIL_STATUS.PENDING,
        generatedAt: generatedAt,
        generatedBy: actorEmail,
        sourceRowKey: participant.sourceRowKey
      });

      // Update Form Responses row
      var doneUpdates = {};
      doneUpdates[CONFIG.FORM_HEADERS.CERT_NUMBER] = certNumber;
      doneUpdates[CONFIG.FORM_HEADERS.DATE_OF_ISSUE] = issueDate;
      doneUpdates[CONFIG.FORM_HEADERS.PDF_URL] = storedPdf.url;
      doneUpdates[CONFIG.FORM_HEADERS.GENERATION_STATUS] = CONFIG.GENERATION_STATUS.GENERATED;
      doneUpdates[CONFIG.FORM_HEADERS.GENERATED_AT] = generatedAt;
      doneUpdates[CONFIG.FORM_HEADERS.LAST_ERROR] = '';
      SpreadsheetService.updateParticipantFields(rowNumber, doneUpdates);

      AuditService.logEvent({
        actor: actorEmail,
        action: AuditService.ACTIONS.CERTIFICATE_GENERATED,
        participantRef: AuditService.buildParticipantRef(participant),
        certificateNumber: certNumber,
        batch: participant.batchId,
        status: 'SUCCESS',
        details: 'PDF generated and registered (' + storedPdf.name + ')'
      });

      issuedRegistryRecord = SpreadsheetService.findRegistryByCertNumber(certNumber);
    } catch (err) {
      // Only mark FAILED if we had entered QUEUED/GENERATING and haven't registered a certificate
      if (participant && !issuedRegistryRecord) {
        try {
          var latest = SpreadsheetService.getParticipantByRow(rowNumber);
          if (
            latest.generationStatus === CONFIG.GENERATION_STATUS.QUEUED ||
            latest.generationStatus === CONFIG.GENERATION_STATUS.GENERATING
          ) {
            var failUpdates = {};
            failUpdates[CONFIG.FORM_HEADERS.GENERATION_STATUS] = CONFIG.GENERATION_STATUS.FAILED;
            failUpdates[CONFIG.FORM_HEADERS.LAST_ERROR] = err.message || String(err);
            SpreadsheetService.updateParticipantFields(rowNumber, failUpdates);
            AuditService.logEvent({
              actor: actorEmail,
              action: AuditService.ACTIONS.GENERATION_FAILED,
              participantRef: AuditService.buildParticipantRef(participant),
              certificateNumber: latest.certificateNumber,
              batch: participant.batchId,
              status: 'FAILURE',
              details: err.message || String(err)
            });
          }
        } catch (ignore) {}
      }
      throw err;
    } finally {
      lock.releaseLock();
    }

    // Send email OUTSIDE the global ScriptLock so slow Gmail calls do not block other issuances
    var emailResult = EmailService.sendCertificateEmail(issuedRegistryRecord, rowNumber, {
      actor: actorEmail,
      isRetry: false
    });

    return {
      ok: true,
      alreadyIssued: false,
      certificateNumber: issuedRegistryRecord.certificateNumber,
      dateOfIssue: issuedRegistryRecord.issueDate,
      pdfUrl: issuedRegistryRecord.pdfUrl,
      generationStatus: emailResult.sent
        ? CONFIG.GENERATION_STATUS.GENERATED
        : CONFIG.GENERATION_STATUS.EMAIL_FAILED,
      emailSent: emailResult.sent,
      emailError: emailResult.error || ''
    };
  }

  /**
   * Generates certificates for up to CONFIG.MAX_BATCH_PER_RUN approved, unissued participants.
   * Bounded to stay safely within Apps Script 6-minute execution limit.
   * @param {string=} batchId optional filter
   * @param {string=} actor
   * @return {{ processed: number, succeeded: number, emailFailed: number, failed: number, results: Object[] }}
   */
  function generatePendingApprovedBatch(batchId, actor) {
    var participants = ApprovalService.listParticipants({
      batchId: batchId || 'ALL',
      approvalStatus: CONFIG.APPROVAL_STATUS.APPROVED
    }).filter(function (p) {
      return (
        p.generationStatus === CONFIG.GENERATION_STATUS.NOT_GENERATED ||
        p.generationStatus === CONFIG.GENERATION_STATUS.FAILED
      );
    });

    var limit = Math.min(participants.length, CONFIG.MAX_BATCH_PER_RUN);
    var summary = { processed: 0, succeeded: 0, emailFailed: 0, failed: 0, remaining: Math.max(0, participants.length - limit), results: [] };

    for (var i = 0; i < limit; i++) {
      var p = participants[i];
      summary.processed++;
      try {
        var res = generateCertificateForRow(p.rowNumber, actor);
        if (res.generationStatus === CONFIG.GENERATION_STATUS.EMAIL_FAILED) {
          summary.emailFailed++;
        } else {
          summary.succeeded++;
        }
        summary.results.push({ rowNumber: p.rowNumber, ok: true, certificateNumber: res.certificateNumber, status: res.generationStatus });
      } catch (err) {
        summary.failed++;
        summary.results.push({ rowNumber: p.rowNumber, ok: false, error: err.message || String(err) });
      }
    }
    return summary;
  }

  /**
   * Revokes an issued certificate. Never reuses the certificate number.
   * @param {string} certificateNumber
   * @param {string} reason
   * @param {string=} actor
   * @return {{ ok: boolean, certificateNumber: string, status: string }}
   */
  function revokeCertificate(certificateNumber, reason, actor) {
    var cleanCertNo = normalizeCellText_(certificateNumber);
    var cleanReason = normalizeCellText_(reason);
    var actorEmail = actor || 'ADMIN';

    if (!cleanCertNo) throw new Error('Certificate Number is required for revocation.');
    if (!cleanReason) throw new Error('A revocation reason is mandatory.');

    var lock = LockService.getScriptLock();
    lock.waitLock(CONFIG.LOCK_WAIT_MS);
    try {
      var record = SpreadsheetService.findRegistryByCertNumber(cleanCertNo);
      if (!record) {
        throw new Error('Certificate not found in Certificate Registry: ' + cleanCertNo);
      }
      if (record.validityStatus === CONFIG.VALIDITY_STATUS.REVOKED) {
        return { ok: true, alreadyRevoked: true, certificateNumber: cleanCertNo, status: CONFIG.VALIDITY_STATUS.REVOKED };
      }

      var revokedAt = formatIsoTimestamp();
      SpreadsheetService.updateRegistryFields(record.rowNumber, {
        'Validity Status': CONFIG.VALIDITY_STATUS.REVOKED,
        'Revoked At': revokedAt,
        'Revoked By': actorEmail,
        'Revocation Reason': cleanReason
      });

      // Update corresponding Form Responses row if found
      var participants = SpreadsheetService.getAllParticipants();
      var matchedRow = null;
      for (var i = 0; i < participants.length; i++) {
        if (
          participants[i].certificateNumber === cleanCertNo ||
          participants[i].sourceRowKey === record.sourceRowKey
        ) {
          matchedRow = participants[i].rowNumber;
          var updates = {};
          updates[CONFIG.FORM_HEADERS.GENERATION_STATUS] = CONFIG.GENERATION_STATUS.REVOKED;
          updates[CONFIG.FORM_HEADERS.LAST_ERROR] = 'Revoked: ' + cleanReason;
          SpreadsheetService.updateParticipantFields(matchedRow, updates);
          break;
        }
      }

      AuditService.logEvent({
        actor: actorEmail,
        action: AuditService.ACTIONS.CERTIFICATE_REVOKED,
        participantRef: (matchedRow ? 'Row ' + matchedRow + ' / ' : '') + record.ktuId,
        certificateNumber: cleanCertNo,
        batch: record.batchId,
        status: 'SUCCESS',
        details: 'Revoked. Reason: ' + cleanReason
      });

      return { ok: true, certificateNumber: cleanCertNo, revokedAt: revokedAt, status: CONFIG.VALIDITY_STATUS.REVOKED };
    } finally {
      lock.releaseLock();
    }
  }

  /**
   * Lists certificates from Certificate Registry for Admin Management (redacts Verification Token).
   * @param {Object=} filters { batchId, validityStatus, query }
   * @return {Object[]}
   */
  function listCertificates(filters) {
    var f = filters || {};
    var entries = SpreadsheetService.getAllRegistryEntries();
    var batchFilter = normalizeCellText_(f.batchId);
    var statusFilter = normalizeCellText_(f.validityStatus);
    var query = normalizeCellText_(f.query).toLowerCase();

    return entries
      .filter(function (c) {
        if (batchFilter && batchFilter !== 'ALL' && c.batchId !== batchFilter) return false;
        if (statusFilter && statusFilter !== 'ALL' && c.validityStatus !== statusFilter) return false;
        if (query) {
          var hay = [c.certificateNumber, c.participantName, c.ktuId, c.email, c.batchId].join(' ').toLowerCase();
          if (hay.indexOf(query) === -1) return false;
        }
        return true;
      })
      .map(function (c) {
        // Never send raw Verification Token to Admin browser UI
        return {
          certificateNumber: c.certificateNumber,
          participantName: c.participantName,
          ktuId: c.ktuId,
          batchId: c.batchId,
          email: c.email,
          issueDate: c.issueDate,
          pdfUrl: c.pdfUrl,
          validityStatus: c.validityStatus,
          emailStatus: c.emailStatus,
          generatedAt: c.generatedAt,
          generatedBy: c.generatedBy,
          revokedAt: c.revokedAt,
          revokedBy: c.revokedBy,
          revocationReason: c.revocationReason
        };
      });
  }

  return {
    generateCertificateForRow: generateCertificateForRow,
    generatePendingApprovedBatch: generatePendingApprovedBatch,
    revokeCertificate: revokeCertificate,
    listCertificates: listCertificates
  };
})();
