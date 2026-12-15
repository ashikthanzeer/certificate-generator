/**
 * AuditService.gs
 * Append-only audit logging with strict redaction of verification tokens and sensitive PII.
 */

var AuditService = (function () {
  var ACTIONS = {
    FORM_SUBMISSION_DETECTED: 'FORM_SUBMISSION_DETECTED',
    APPROVAL_GRANTED: 'APPROVAL_GRANTED',
    APPLICATION_REJECTED: 'APPLICATION_REJECTED',
    ADMIN_NOTE_UPDATED: 'ADMIN_NOTE_UPDATED',
    GENERATION_INITIATED: 'GENERATION_INITIATED',
    CERTIFICATE_GENERATED: 'CERTIFICATE_GENERATED',
    GENERATION_FAILED: 'GENERATION_FAILED',
    GENERATION_RETRIED: 'GENERATION_RETRIED',
    EMAIL_SENT: 'EMAIL_SENT',
    EMAIL_FAILED: 'EMAIL_FAILED',
    EMAIL_RETRIED: 'EMAIL_RETRIED',
    CERTIFICATE_REVOKED: 'CERTIFICATE_REVOKED',
    RECOVERY_RUN: 'RECOVERY_RUN',
    REGISTRY_SCHEMA_MIGRATED: 'REGISTRY_SCHEMA_MIGRATED',
    SYSTEM_INITIALIZED: 'SYSTEM_INITIALIZED',
    UNAUTHORIZED_ACCESS: 'UNAUTHORIZED_ACCESS'
  };

  /**
   * Sanitizes log detail strings so verification tokens or query-string tokens are never persisted.
   * @param {string} text
   * @return {string}
   */
  function sanitizeDetails_(text) {
    var str = String(text === null || text === undefined ? '' : text);
    // Redact any ?token=... or &token=... values
    str = str.replace(/([?&]token=)[^&\s]+/gi, '$1[REDACTED]');
    // Redact explicit "token: ..." patterns
    str = str.replace(/(token\s*[:=]\s*)[A-Za-z0-9_\-]{12,}/gi, '$1[REDACTED]');
    return str.slice(0, 1000);
  }

  /**
   * Builds a non-PII participant reference (Row + KTU ID). Never includes mobile numbers.
   * @param {Object} participant
   * @return {string}
   */
  function buildParticipantRef(participant) {
    if (!participant) return '';
    var parts = [];
    if (participant.rowNumber) parts.push('Row ' + participant.rowNumber);
    if (participant.ktuId) parts.push(participant.ktuId);
    return parts.join(' / ');
  }

  /**
   * Writes an audit event to the Audit Log sheet.
   * @param {Object} params
   */
  function logEvent(params) {
    var p = params || {};
    SpreadsheetService.appendAuditRow({
      timestamp: formatIsoTimestamp(),
      actor: p.actor || 'SYSTEM',
      action: p.action || 'UNKNOWN',
      participantRef: p.participantRef || '',
      certificateNumber: p.certificateNumber || '',
      batch: p.batch || '',
      status: p.status || 'SUCCESS',
      details: sanitizeDetails_(p.details || '')
    });
  }

  return {
    ACTIONS: ACTIONS,
    buildParticipantRef: buildParticipantRef,
    sanitizeDetails_: sanitizeDetails_,
    logEvent: logEvent
  };
})();
