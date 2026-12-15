/**
 * EmailService.gs
 * Institutional email delivery with PDF attachment, verification link, daily quota protection,
 * duplicate-send guard, and independent retry without certificate regeneration.
 */

var EmailService = (function () {
  /**
   * Builds configurable institutional email subject, plain-text body, and HTML body.
   * @param {Object} registryRecord
   * @param {string} verifyUrl
   * @return {{ subject: string, plainBody: string, htmlBody: string }}
   */
  function buildEmailContent(registryRecord, verifyUrl) {
    var subjectTemplate = getScriptProp(
      CONFIG.PROP_KEYS.EMAIL_SUBJECT_TEMPLATE,
      CONFIG.DEFAULTS.EMAIL_SUBJECT_TEMPLATE
    );
    var subject = subjectTemplate
      .replace(/\{\{CERT_NUMBER\}\}/g, registryRecord.certificateNumber)
      .replace(/\{\{PARTICIPANT_NAME\}\}/g, registryRecord.participantName)
      .replace(/\{\{BATCH_ID\}\}/g, registryRecord.batchId);

    var safeName = escapeHtml_(registryRecord.participantName);
    var safeCertNo = escapeHtml_(registryRecord.certificateNumber);
    var safeBatch = escapeHtml_(registryRecord.batchId);
    var safeDate = escapeHtml_(registryRecord.issueDate);
    var safeUrl = escapeHtml_(verifyUrl);

    var plainBody = [
      'Dear ' + registryRecord.participantName + ',',
      '',
      'Congratulations on successfully completing the ' + CONFIG.PROGRAM_NAME + '.',
      '',
      'Please find your official ' + CONFIG.CERTIFICATE_TYPE + ' attached as a PDF.',
      '',
      'Certificate Details:',
      '- Certificate Number: ' + registryRecord.certificateNumber,
      '- Batch: ' + registryRecord.batchId,
      '- Date of Issue: ' + registryRecord.issueDate,
      '- Public Verification Link: ' + verifyUrl,
      '',
      'You or any verifying institution can scan the QR code on the certificate or open the verification link above to confirm authenticity.',
      '',
      'Warm regards,',
      CONFIG.DEFAULTS.EMAIL_SENDER_NAME,
      'College of Engineering Trivandrum (CET)'
    ].join('\n');

    var htmlBody = [
      '<div style="font-family: Arial, Helvetica, sans-serif; color: #222; max-width: 640px; margin: 0 auto; border: 1px solid #d9e2ec; border-radius: 6px; overflow: hidden;">',
      '  <div style="background: #1B365D; color: #ffffff; padding: 20px 24px; border-bottom: 4px solid #D99B26;">',
      '    <div style="font-size: 16px; font-weight: bold;">CET Innovation Centre (CET IIC)</div>',
      '    <div style="font-size: 13px; color: #FFD166; margin-top: 4px;">' + escapeHtml_(CONFIG.PROGRAM_NAME) + '</div>',
      '  </div>',
      '  <div style="padding: 24px; line-height: 1.6;">',
      '    <p>Dear <strong>' + safeName + '</strong>,</p>',
      '    <p>Congratulations on successfully completing the <strong>' + escapeHtml_(CONFIG.PROGRAM_NAME) + '</strong>. Please find your official <strong>' + escapeHtml_(CONFIG.CERTIFICATE_TYPE) + '</strong> attached to this email.</p>',
      '    <table style="width: 100%; border-collapse: collapse; margin: 16px 0; background: #f4f7fb; border: 1px solid #d9e2ec;">',
      '      <tr><td style="padding: 8px 12px; font-weight: bold; color: #1B365D;">Certificate Number</td><td style="padding: 8px 12px;">' + safeCertNo + '</td></tr>',
      '      <tr><td style="padding: 8px 12px; font-weight: bold; color: #1B365D;">Batch</td><td style="padding: 8px 12px;">' + safeBatch + '</td></tr>',
      '      <tr><td style="padding: 8px 12px; font-weight: bold; color: #1B365D;">Date of Issue</td><td style="padding: 8px 12px;">' + safeDate + '</td></tr>',
      '    </table>',
      '    <p>You can verify this certificate online at any time using the link below or by scanning the QR code printed on the certificate:</p>',
      '    <p style="margin: 18px 0;"><a href="' + safeUrl + '" style="display: inline-block; background: #157347; color: #ffffff; text-decoration: none; padding: 10px 18px; border-radius: 4px; font-weight: bold;">Verify Certificate Online</a></p>',
      '    <p style="font-size: 12px; color: #555; word-break: break-all;">Verification URL: ' + safeUrl + '</p>',
      '    <hr style="border: none; border-top: 1px solid #e2e8f0; margin: 20px 0;">',
      '    <p style="font-size: 13px; color: #444;">Warm regards,<br><strong>' + escapeHtml_(getScriptProp(CONFIG.PROP_KEYS.EMAIL_SENDER_NAME, CONFIG.DEFAULTS.EMAIL_SENDER_NAME)) + '</strong><br>College of Engineering Trivandrum (CET)</p>',
      '  </div>',
      '</div>'
    ].join('\n');

    return { subject: subject, plainBody: plainBody, htmlBody: htmlBody };
  }

  function escapeHtml_(str) {
    return String(str === null || str === undefined ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  /**
   * Sends the certificate email for a given Certificate Registry record and updates statuses.
   * @param {Object} registryRecord
   * @param {number|null} formRowNumber
   * @param {{ actor?: string, isRetry?: boolean, force?: boolean }=} options
   * @return {{ sent: boolean, error?: string }}
   */
  function sendCertificateEmail(registryRecord, formRowNumber, options) {
    var opts = options || {};
    var actor = opts.actor || 'SYSTEM';

    if (!registryRecord || !registryRecord.certificateNumber) {
      throw new Error('Valid Certificate Registry record is required to send email.');
    }
    if (registryRecord.validityStatus !== CONFIG.VALIDITY_STATUS.ACTIVE) {
      throw new Error('Cannot email a non-active or revoked certificate: ' + registryRecord.certificateNumber);
    }
    if (registryRecord.emailStatus === CONFIG.EMAIL_STATUS.SENT && !opts.force) {
      return { sent: true, skippedDuplicate: true };
    }

    try {
      var remaining = MailApp.getRemainingDailyQuota();
      if (remaining < 1) {
        throw new Error('Daily email quota exhausted (remaining: 0). Retry email delivery later.');
      }

      var pdfBlob = DriveService.getPdfBlobById(registryRecord.pdfFileId);
      var verifyUrl = VerificationService.buildVerificationUrl(
        registryRecord.certificateNumber,
        registryRecord.verificationToken
      );
      var content = buildEmailContent(registryRecord, verifyUrl);

      var mailOptions = {
        name: getScriptProp(CONFIG.PROP_KEYS.EMAIL_SENDER_NAME, CONFIG.DEFAULTS.EMAIL_SENDER_NAME),
        htmlBody: content.htmlBody,
        attachments: [pdfBlob]
      };
      var replyTo = getScriptProp(CONFIG.PROP_KEYS.EMAIL_REPLY_TO, '');
      if (replyTo) {
        mailOptions.replyTo = replyTo;
      }

      MailApp.sendEmail(registryRecord.email, content.subject, content.plainBody, mailOptions);

      // Mark Registry email status = SENT
      if (registryRecord.rowNumber) {
        SpreadsheetService.updateRegistryFields(registryRecord.rowNumber, {
          'Email Status': CONFIG.EMAIL_STATUS.SENT
        });
      }

      // Ensure Form Responses row shows GENERATED and clears Last Error
      if (formRowNumber) {
        var formUpdates = {};
        formUpdates[CONFIG.FORM_HEADERS.GENERATION_STATUS] = CONFIG.GENERATION_STATUS.GENERATED;
        formUpdates[CONFIG.FORM_HEADERS.LAST_ERROR] = '';
        SpreadsheetService.updateParticipantFields(formRowNumber, formUpdates);
      }

      AuditService.logEvent({
        actor: actor,
        action: opts.isRetry ? AuditService.ACTIONS.EMAIL_RETRIED : AuditService.ACTIONS.EMAIL_SENT,
        participantRef: (formRowNumber ? 'Row ' + formRowNumber + ' / ' : '') + registryRecord.ktuId,
        certificateNumber: registryRecord.certificateNumber,
        batch: registryRecord.batchId,
        status: 'SUCCESS',
        details: (opts.isRetry ? 'Retried email' : 'Email') + ' delivered to ' + registryRecord.email
      });

      return { sent: true };
    } catch (err) {
      var errMsg = 'Email delivery failed: ' + (err && err.message ? err.message : String(err));

      if (registryRecord.rowNumber) {
        SpreadsheetService.updateRegistryFields(registryRecord.rowNumber, {
          'Email Status': CONFIG.EMAIL_STATUS.FAILED
        });
      }
      if (formRowNumber) {
        var failUpdates = {};
        failUpdates[CONFIG.FORM_HEADERS.GENERATION_STATUS] = CONFIG.GENERATION_STATUS.EMAIL_FAILED;
        failUpdates[CONFIG.FORM_HEADERS.LAST_ERROR] = errMsg;
        SpreadsheetService.updateParticipantFields(formRowNumber, failUpdates);
      }

      AuditService.logEvent({
        actor: actor,
        action: AuditService.ACTIONS.EMAIL_FAILED,
        participantRef: (formRowNumber ? 'Row ' + formRowNumber + ' / ' : '') + registryRecord.ktuId,
        certificateNumber: registryRecord.certificateNumber,
        batch: registryRecord.batchId,
        status: 'FAILURE',
        details: errMsg
      });

      return { sent: false, error: errMsg };
    }
  }

  /**
   * Retries email delivery independently using the existing PDF and Registry record (never regenerates PDF).
   * @param {number} formRowNumber
   * @param {string=} actor
   * @return {Object}
   */
  function retryEmailForRow(formRowNumber, actor) {
    var participant = SpreadsheetService.getParticipantByRow(formRowNumber);
    if (participant.approvalStatus !== CONFIG.APPROVAL_STATUS.APPROVED) {
      throw new Error('Cannot send certificate email to an unapproved participant.');
    }
    if (participant.generationStatus === CONFIG.GENERATION_STATUS.REVOKED) {
      throw new Error('Cannot send email for a revoked certificate.');
    }
    if (!participant.certificateNumber) {
      throw new Error('No issued certificate found for this participant. Generate the certificate first.');
    }

    var record = SpreadsheetService.findRegistryByCertNumber(participant.certificateNumber);
    if (!record) {
      throw new Error('Certificate Registry entry not found for ' + participant.certificateNumber);
    }

    return sendCertificateEmail(record, formRowNumber, {
      actor: actor || 'ADMIN',
      isRetry: true,
      force: false
    });
  }

  return {
    buildEmailContent: buildEmailContent,
    sendCertificateEmail: sendCertificateEmail,
    retryEmailForRow: retryEmailForRow
  };
})();
