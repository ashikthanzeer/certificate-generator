/**
 * Code.gs
 * Apps Script entrypoints: web app routing (strict Admin vs. Public Verification separation),
 * installable triggers, system initialization, and server-side authorized Admin RPCs.
 */

/**
 * Validates the 14 existing Form Responses headers, safely migrates a legacy
 * Certificate Registry schema if present (creating a backup first), and initializes auxiliary sheets.
 * Safe to run repeatedly (idempotent). Never modifies Form Responses, generates certificates, or sends emails.
 * @return {Object}
 */
function initializeSystem() {
  var result = SpreadsheetService.initializeSheets();
  var actor = getCurrentUserEmail_() || 'SETUP';
  if (result.migration && result.migration.migrated) {
    AuditService.logEvent({
      actor: actor,
      action: AuditService.ACTIONS.REGISTRY_SCHEMA_MIGRATED,
      participantRef: '',
      certificateNumber: '',
      batch: '',
      status: 'SUCCESS',
      details:
        'Backup: ' + result.migration.backupSheetName +
        ' | Renamed: ' + result.migration.renamedHeaders.length +
        ' | Added: ' + result.migration.addedHeaders.length +
        ' | Rows: ' + result.migration.rowsScanned +
        ' | PDF IDs extracted: ' + result.migration.pdfFileIdsExtracted +
        ' | Source Row Keys derived: ' + result.migration.sourceRowKeysDerived
    });
  }
  AuditService.logEvent({
    actor: actor,
    action: AuditService.ACTIONS.SYSTEM_INITIALIZED,
    participantRef: '',
    certificateNumber: '',
    batch: '',
    status: 'SUCCESS',
    details: 'Validated 14 Form Responses headers and ensured auxiliary sheets.'
  });
  return result;
}

/**
 * Standalone entrypoint to migrate a legacy Certificate Registry sheet to the canonical schema.
 * Creates a timestamped backup first and is idempotent on repeated executions.
 * @return {Object}
 */
function migrateCertificateRegistry() {
  var report = SpreadsheetService.migrateCertificateRegistrySchema();
  if (report.migrated) {
    SpreadsheetService.ensureManagedSheet(CONFIG.SHEETS.AUDIT_LOG, CONFIG.AUDIT_HEADERS);
    AuditService.logEvent({
      actor: getCurrentUserEmail_() || 'SETUP',
      action: AuditService.ACTIONS.REGISTRY_SCHEMA_MIGRATED,
      participantRef: '',
      certificateNumber: '',
      batch: '',
      status: 'SUCCESS',
      details:
        'Backup: ' + report.backupSheetName +
        ' | Renamed: ' + report.renamedHeaders.length +
        ' | Added: ' + report.addedHeaders.length +
        ' | Rows: ' + report.rowsScanned +
        ' | PDF IDs extracted: ' + report.pdfFileIdsExtracted +
        ' | Source Row Keys derived: ' + report.sourceRowKeysDerived
    });
  }
  return report;
}

/**
 * Helper to provision the Drive folder structure from the Apps Script editor.
 * @param {string=} parentFolderId
 * @return {Object}
 */
function setupDriveStructure(parentFolderId) {
  return DriveService.setupDriveFolders(parentFolderId);
}

/**
 * Safe, non-destructive diagnostic function for testing DOCX-to-PDF conversion in Apps Script.
 * Does NOT modify Form Responses, Certificate Registry, CERT_SEQUENCE_COUNTER, or send emails.
 * Does NOT modify Certificate Format.docx.
 * Generates a clearly marked diagnostic PDF in the target batch folder for visual inspection.
 * @param {string=} batchId defaults to 'OSM-CET Batch 1'
 * @return {Object}
 */
function runPdfConversionDiagnostic(batchId) {
  var targetBatch = batchId && isValidBatchId(batchId) ? batchId : CONFIG.BATCHES.BATCH_1;
  var diagCertNo = CONFIG.CERT_PREFIX + 'DIAG';
  var diagDate = formatIssueDate();
  var diagUrl =
    getScriptProp(CONFIG.PROP_KEYS.VERIFICATION_BASE_URL, 'https://example.invalid/verify') +
    '?id=' + encodeURIComponent(diagCertNo) + '&token=DIAGNOSTIC_ONLY';

  var templateBlob = DriveService.getTemplateBlob();
  var diagPdfName = 'DIAGNOSTIC_TEST_' + Utilities.getUuid().slice(0, 8) + '.pdf';
  var isPdfTemplate = DriveService.isPdfBlob(templateBlob);
  var storedPdf;

  if (isPdfTemplate) {
    var stampedPdf = PdfTemplateService.populatePdfTemplate(templateBlob, {
      certificateNumber: diagCertNo,
      dateOfIssue: diagDate,
      participantName: 'DIAGNOSTIC TEST PARTICIPANT',
      ktuId: 'DIAG000000',
      verifyUrl: diagUrl
    });
    storedPdf = DriveService.storePdfBlob(stampedPdf, diagPdfName, targetBatch);
  } else {
    var qrBlob = QrCodeService.generateQrPngBlob(diagUrl);
    var populatedDocx = TemplateService.populateDocxTemplate(templateBlob, {
      certificateNumber: diagCertNo,
      dateOfIssue: diagDate,
      participantName: 'DIAGNOSTIC TEST PARTICIPANT',
      ktuId: 'DIAG000000',
      qrPngBlob: qrBlob
    });
    storedPdf = DriveService.convertAndStorePdf(populatedDocx, diagPdfName, targetBatch);
  }

  return {
    ok: true,
    mode: isPdfTemplate ? 'PDF_DIRECT_STAMP' : 'DOCX_DRIVE_CONVERT',
    batchId: targetBatch,
    templateMimeType: templateBlob.getContentType(),
    pdfFileId: storedPdf.fileId,
    pdfUrl: storedPdf.url,
    pdfName: storedPdf.name,
    pdfSizeBytes: storedPdf.sizeBytes,
    pdfMimeType: storedPdf.mimeType,
    sideEffects: 'None (Form Responses, Certificate Registry, sequence counter, and email were NOT touched).',
    nextStep: 'Open pdfUrl to visually verify A4 landscape layout, navy triple page border, logos, signatures, typography, and QR placement, then trash the diagnostic PDF.'
  };
}

/**
 * Installable onFormSubmit trigger handler.
 * Sets default Approval Status = Pending and Generation Status = NOT_GENERATED on new rows
 * without modifying any form-collected fields. Safe against duplicate trigger invocations.
 * @param {Object} e Apps Script form submit event
 */
function onFormSubmit(e) {
  var lock = LockService.getScriptLock();
  lock.waitLock(CONFIG.LOCK_WAIT_MS);
  try {
    var ctx = SpreadsheetService.getValidatedFormResponsesSheet();
    var rowNumber = e && e.range ? e.range.getRow() : ctx.sheet.getLastRow();
    if (!rowNumber || rowNumber < 2) return;

    var participant = SpreadsheetService.getParticipantByRow(rowNumber);
    var updates = {};
    var rawRow = ctx.sheet.getRange(rowNumber, 1, 1, ctx.sheet.getLastColumn()).getValues()[0];
    var rawApproval = normalizeCellText_(rawRow[ctx.colMap[CONFIG.FORM_HEADERS.APPROVAL_STATUS] - 1]);
    var rawGenStatus = normalizeCellText_(rawRow[ctx.colMap[CONFIG.FORM_HEADERS.GENERATION_STATUS] - 1]);

    if (!rawApproval) {
      updates[CONFIG.FORM_HEADERS.APPROVAL_STATUS] = CONFIG.APPROVAL_STATUS.PENDING;
    }
    if (!rawGenStatus) {
      updates[CONFIG.FORM_HEADERS.GENERATION_STATUS] = CONFIG.GENERATION_STATUS.NOT_GENERATED;
    }

    if (Object.keys(updates).length > 0) {
      SpreadsheetService.updateParticipantFields(rowNumber, updates);
      AuditService.logEvent({
        actor: 'SYSTEM',
        action: AuditService.ACTIONS.FORM_SUBMISSION_DETECTED,
        participantRef: AuditService.buildParticipantRef(participant),
        certificateNumber: '',
        batch: participant.batchId,
        status: 'SUCCESS',
        details: 'New form submission initialized to Pending / NOT_GENERATED.'
      });
    }
  } finally {
    lock.releaseLock();
  }
}

/**
 * Safely returns the active user's email when available.
 * @return {string}
 */
function getCurrentUserEmail_() {
  try {
    if (typeof Session !== 'undefined' && Session.getActiveUser) {
      return normalizeCellText_(Session.getActiveUser().getEmail()).toLowerCase();
    }
  } catch (ignore) {}
  return '';
}

/**
 * Enforces strict separation between Public Verification deployment and Admin Dashboard deployment,
 * and validates the caller's email against Script Property ADMIN_EMAILS.
 * @return {string} authorized admin email
 */
function assertAuthorizedAdmin() {
  var appMode = getScriptProp(CONFIG.PROP_KEYS.APP_MODE, CONFIG.DEFAULTS.APP_MODE).toUpperCase();
  var email = getCurrentUserEmail_();

  if (appMode !== 'ADMIN') {
    AuditService.logEvent({
      actor: email || 'ANONYMOUS',
      action: AuditService.ACTIONS.UNAUTHORIZED_ACCESS,
      participantRef: '',
      certificateNumber: '',
      batch: '',
      status: 'FAILURE',
      details: 'Blocked administrative call on non-ADMIN deployment (APP_MODE=' + appMode + ').'
    });
    throw new Error('Administrative functions are disabled on this deployment.');
  }

  var rawAllowlist = getScriptProp(CONFIG.PROP_KEYS.ADMIN_EMAILS, '');
  var allowlist = rawAllowlist
    .split(',')
    .map(function (item) { return normalizeCellText_(item).toLowerCase(); })
    .filter(function (item) { return item !== ''; });

  if (!email || allowlist.indexOf(email) === -1) {
    AuditService.logEvent({
      actor: email || 'ANONYMOUS',
      action: AuditService.ACTIONS.UNAUTHORIZED_ACCESS,
      participantRef: '',
      certificateNumber: '',
      batch: '',
      status: 'FAILURE',
      details: 'Unauthorized admin access attempt.'
    });
    throw new Error('Access denied. Your account is not authorized to administer CET IIC certificates.');
  }

  return email;
}

/**
 * HTML Service partial include helper.
 * @param {string} filename
 * @return {string}
 */
function include(filename) {
  return HtmlService.createHtmlOutputFromFile(filename).getContent();
}

/**
 * Web App HTTP GET entrypoint.
 * - APP_MODE=VERIFY (default): Serves public certificate verification page ONLY.
 * - APP_MODE=ADMIN: Validates authorized admin and serves Administrative Dashboard.
 * @param {Object} e
 * @return {GoogleAppsScript.HTML.HtmlOutput}
 */
function doGet(e) {
  var appMode = getScriptProp(CONFIG.PROP_KEYS.APP_MODE, CONFIG.DEFAULTS.APP_MODE).toUpperCase();
  var params = (e && e.parameter) || {};

  if (appMode === 'ADMIN') {
    try {
      var adminEmail = assertAuthorizedAdmin();
      var adminTpl = HtmlService.createTemplateFromFile('admin/Admin');
      adminTpl.adminEmail = adminEmail;
      adminTpl.programName = CONFIG.PROGRAM_NAME;
      return adminTpl
        .evaluate()
        .setTitle('CET IIC OSM Certificate Management — Admin Dashboard')
        .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.DEFAULT)
        .addMetaTag('viewport', 'width=device-width, initial-scale=1');
    } catch (authErr) {
      return HtmlService.createHtmlOutput(
        '<!DOCTYPE html><html><body style="font-family:sans-serif;padding:40px;color:#1B365D;">' +
        '<h2>Access Denied</h2><p>' +
        String(authErr.message || 'Unauthorized').replace(/</g, '&lt;').replace(/>/g, '&gt;') +
        '</p></body></html>'
      ).setTitle('Access Denied');
    }
  }

  // Public Verification Mode (no Google login required, zero admin exposure)
  var certId = params.id || '';
  var token = params.token || '';
  var verificationResult = VerificationService.verifyCertificate(certId, token);

  var verifyTpl = HtmlService.createTemplateFromFile('verification/Verify');
  verifyTpl.resultJson = JSON.stringify(verificationResult);
  return verifyTpl
    .evaluate()
    .setTitle('CET IIC Certificate Verification')
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL)
    .addMetaTag('viewport', 'width=device-width, initial-scale=1');
}

// ============================================================================
// Authorized Administrative Server RPCs (invoked via google.script.run)
// ============================================================================

function adminGetDashboardData(batchFilter) {
  var admin = assertAuthorizedAdmin();
  return {
    adminEmail: admin,
    batches: getSupportedBatches(),
    stats: ApprovalService.getDashboardStats(batchFilter || 'ALL'),
    participants: ApprovalService.listParticipants({ batchId: batchFilter || 'ALL' }),
    certificates: CertificateService.listCertificates({ batchId: batchFilter || 'ALL' }),
    remainingEmailQuota: typeof MailApp !== 'undefined' && MailApp.getRemainingDailyQuota ? MailApp.getRemainingDailyQuota() : null
  };
}

function adminSetApprovalStatus(rowNumber, newStatus, note) {
  var admin = assertAuthorizedAdmin();
  return ApprovalService.setApprovalStatus(Number(rowNumber), String(newStatus), note || '', admin);
}

function adminAddNote(rowNumber, note) {
  var admin = assertAuthorizedAdmin();
  return ApprovalService.addInternalNote(Number(rowNumber), String(note), admin);
}

function adminGenerateCertificate(rowNumber) {
  var admin = assertAuthorizedAdmin();
  return CertificateService.generateCertificateForRow(Number(rowNumber), admin);
}

function adminGeneratePendingBatch(batchId) {
  var admin = assertAuthorizedAdmin();
  return CertificateService.generatePendingApprovedBatch(batchId || 'ALL', admin);
}

function adminRetryEmail(rowNumber) {
  var admin = assertAuthorizedAdmin();
  return EmailService.retryEmailForRow(Number(rowNumber), admin);
}

function adminRevokeCertificate(certificateNumber, reason) {
  var admin = assertAuthorizedAdmin();
  return CertificateService.revokeCertificate(String(certificateNumber), String(reason), admin);
}

function adminRunReconciliation() {
  var admin = assertAuthorizedAdmin();
  return RecoveryService.reconcile(admin);
}

/**
 * Exports a formula-injection-safe CSV string for participants in the selected batch.
 * @param {string=} batchId
 * @return {{ filename: string, csv: string }}
 */
function adminExportBatchCsv(batchId) {
  assertAuthorizedAdmin();
  var participants = ApprovalService.listParticipants({ batchId: batchId || 'ALL' });
  var headers = [
    'Row',
    'Timestamp',
    'Name',
    'KTU ID',
    'Email',
    'Batch ID',
    'Approval Status',
    'Certificate Number',
    'Date of Issue',
    'Generation Status',
    'Generated At',
    'Certificate PDF URL',
    'Last Error',
    'Admin Note'
  ];

  var csvEscape = function (val) {
    var str = String(val === null || val === undefined ? '' : val);
    // Neutralize spreadsheet formula injection (=, +, -, @, tab, CR)
    if (/^[=+\-@\t\r]/.test(str)) {
      str = "'" + str;
    }
    return '"' + str.replace(/"/g, '""') + '"';
  };

  var lines = [headers.map(csvEscape).join(',')];
  participants.forEach(function (p) {
    lines.push(
      [
        p.rowNumber,
        p.timestamp,
        p.name,
        p.ktuId,
        p.email,
        p.batchId,
        p.approvalStatus,
        p.certificateNumber,
        p.dateOfIssue,
        p.generationStatus,
        p.generatedAt,
        p.pdfUrl,
        p.lastError,
        p.adminNote
      ].map(csvEscape).join(',')
    );
  });

  var slug = (batchId && batchId !== 'ALL' ? batchId : 'ALL_BATCHES').replace(/[^A-Za-z0-9_-]/g, '_');
  return {
    filename: 'CET_IIC_OSM_Report_' + slug + '.csv',
    csv: lines.join('\r\n')
  };
}
