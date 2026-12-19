/**
 * tests/run-tests.js
 * Automated test suite covering all 20 required scenarios for the
 * CET IIC OSM Certificate Management & Verification System.
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { createGasTestEnv, unzipBuffer } = require('./gas-mocks');

const tests = [];
function test(name, fn) {
  tests.push({ name, fn });
}

function addParticipantRow(env, overrides = {}) {
  const sheet = env.ss.getSheetByName('Form Responses');
  const row = [
    overrides.timestamp || '2026-12-14T10:00:00+05:30',
    overrides.email !== undefined ? overrides.email : 'alice@cet.ac.in',
    overrides.name !== undefined ? overrides.name : 'Alice Thomas',
    overrides.ktuId !== undefined ? overrides.ktuId : 'TVE22CS001',
    overrides.mobile !== undefined ? overrides.mobile : '9876543210',
    overrides.batchId !== undefined ? overrides.batchId : 'OSM-CET Batch 1',
    overrides.evidence !== undefined ? overrides.evidence : 'https://drive.google.com/file/d/evidence1/view',
    overrides.approvalStatus !== undefined ? overrides.approvalStatus : '',
    overrides.certNo || '',
    overrides.issueDate || '',
    overrides.pdfUrl || '',
    overrides.genStatus || '',
    overrides.generatedAt || '',
    overrides.lastError || ''
  ];
  sheet.appendRow(row);
  return sheet.getLastRow();
}

// 1. New form submission
test('1. New form submission defaults to Pending / NOT_GENERATED and logs audit event', () => {
  const env = createGasTestEnv();
  env.ctx.initializeSystem();
  const rowNum = addParticipantRow(env, { approvalStatus: '', genStatus: '' });
  env.ctx.onFormSubmit({ range: { getRow: () => rowNum } });

  const p = env.ctx.SpreadsheetService.getParticipantByRow(rowNum);
  assert.strictEqual(p.approvalStatus, 'Pending');
  assert.strictEqual(p.generationStatus, 'NOT_GENERATED');

  const auditRows = env.ss.getSheetByName('Audit Log')._rows;
  assert.ok(auditRows.some((r) => r[2] === 'FORM_SUBMISSION_DETECTED'));
});

// 2. Missing required fields
test('2. Missing required fields rejects generation without allocating certificate number', () => {
  const env = createGasTestEnv();
  env.ctx.initializeSystem();
  const rowNum = addParticipantRow(env, { name: '', approvalStatus: 'Approved' });

  assert.throws(() => env.ctx.CertificateService.generateCertificateForRow(rowNum, 'admin@cet.ac.in'), /Missing required participant fields/);
  assert.strictEqual(env.propsStore.get('CERT_SEQUENCE_COUNTER'), undefined);
  const p = env.ctx.SpreadsheetService.getParticipantByRow(rowNum);
  assert.ok(p.lastError.includes('Name (As you Required in the Certificte)'));
});

// 3. Missing spreadsheet headers
test('3. Missing or duplicate Form Responses headers fail fast with clear error', () => {
  const env = createGasTestEnv();
  const brokenHeaders = env.FORM_HEADERS_14.filter((h) => h !== 'KTU ID');
  env.ss.addSheet('Form Responses', [brokenHeaders]);

  assert.throws(() => env.ctx.SpreadsheetService.getValidatedFormResponsesSheet(), /Missing headers: KTU ID/);

  // Whitespace normalization should still succeed when headers have extra spaces
  const paddedHeaders = env.FORM_HEADERS_14.map((h) => '  ' + h + '  ');
  env.ss.addSheet('Form Responses', [paddedHeaders]);
  const validated = env.ctx.SpreadsheetService.getValidatedFormResponsesSheet();
  assert.strictEqual(Object.keys(validated.colMap).length, 14);
});

// 4. Invalid batch ID
test('4. Invalid Batch ID is rejected before numbering or PDF creation', () => {
  const env = createGasTestEnv();
  env.ctx.initializeSystem();
  const rowNum = addParticipantRow(env, { batchId: 'OSM-CET Batch 99', approvalStatus: 'Approved' });

  assert.throws(() => env.ctx.CertificateService.generateCertificateForRow(rowNum, 'admin@cet.ac.in'), /Invalid Batch ID/);
  assert.strictEqual(env.ctx.SpreadsheetService.getAllRegistryEntries().length, 0);
});

// 5. Pending participant cannot receive a certificate
test('5. Pending participant cannot receive a certificate', () => {
  const env = createGasTestEnv();
  env.ctx.initializeSystem();
  const rowNum = addParticipantRow(env, { approvalStatus: 'Pending' });

  assert.throws(() => env.ctx.CertificateService.generateCertificateForRow(rowNum, 'admin@cet.ac.in'), /must be "Approved"/);
  assert.strictEqual(env.sentEmails.length, 0);
});

// 6. Rejected participant cannot receive a certificate
test('6. Rejected participant cannot receive a certificate', () => {
  const env = createGasTestEnv();
  env.ctx.initializeSystem();
  const rowNum = addParticipantRow(env, { approvalStatus: 'Pending' });
  env.ctx.ApprovalService.setApprovalStatus(rowNum, 'Rejected', 'Incomplete hours', 'admin@cet.ac.in');

  assert.throws(() => env.ctx.CertificateService.generateCertificateForRow(rowNum, 'admin@cet.ac.in'), /must be "Approved"/);
  assert.strictEqual(env.sentEmails.length, 0);
});

// 7. Approved participant can receive a certificate
test('7. Approved participant receives certificate, Drive PDF, Registry entry, and Email', () => {
  const env = createGasTestEnv();
  env.ctx.initializeSystem();
  const rowNum = addParticipantRow(env, { approvalStatus: 'Pending' });
  env.ctx.ApprovalService.setApprovalStatus(rowNum, 'Approved', 'Verified 100 hrs', 'admin@cet.ac.in');

  const res = env.ctx.CertificateService.generateCertificateForRow(rowNum, 'admin@cet.ac.in');
  assert.strictEqual(res.ok, true);
  assert.strictEqual(res.certificateNumber, 'CET/IIC/OSM/2026/0001');
  assert.strictEqual(res.generationStatus, 'GENERATED');
  assert.strictEqual(res.emailSent, true);
  assert.strictEqual(env.sentEmails.length, 1);
  assert.strictEqual(env.sentEmails[0].recipient, 'alice@cet.ac.in');
  assert.strictEqual(env.sentEmails[0].options.attachments.length, 1);
});

// 8. Duplicate certificate-generation request
test('8. Duplicate generation request is idempotent and does not issue a second certificate', () => {
  const env = createGasTestEnv();
  env.ctx.initializeSystem();
  const rowNum = addParticipantRow(env, { approvalStatus: 'Approved' });

  const first = env.ctx.CertificateService.generateCertificateForRow(rowNum, 'admin@cet.ac.in');
  const second = env.ctx.CertificateService.generateCertificateForRow(rowNum, 'admin@cet.ac.in');

  assert.strictEqual(second.alreadyIssued, true);
  assert.strictEqual(second.certificateNumber, first.certificateNumber);
  assert.strictEqual(env.ctx.SpreadsheetService.getAllRegistryEntries().length, 1);
  assert.strictEqual(env.sentEmails.length, 1);
});

// 9. Simultaneous certificate-generation requests (LockService protection)
test('9. Simultaneous generation requests acquire ScriptLock and produce unique sequential numbers', () => {
  const env = createGasTestEnv();
  env.ctx.initializeSystem();
  const row1 = addParticipantRow(env, { email: 'p1@cet.ac.in', name: 'Student One', ktuId: 'TVE22CS011', approvalStatus: 'Approved' });
  const row2 = addParticipantRow(env, { email: 'p2@cet.ac.in', name: 'Student Two', ktuId: 'TVE22CS012', approvalStatus: 'Approved' });

  const beforeLocks = env.getLockAcquisitions();
  const r1 = env.ctx.CertificateService.generateCertificateForRow(row1, 'admin@cet.ac.in');
  const r2 = env.ctx.CertificateService.generateCertificateForRow(row2, 'admin@cet.ac.in');

  assert.ok(env.getLockAcquisitions() >= beforeLocks + 2);
  assert.strictEqual(r1.certificateNumber, 'CET/IIC/OSM/2026/0001');
  assert.strictEqual(r2.certificateNumber, 'CET/IIC/OSM/2026/0002');
});

// 10. Unique sequential numbering across both batches (never restarts)
test('10. Global numbering continues seamlessly across OSM-CET Batch 1 and OSM-CET Batch 2', () => {
  const env = createGasTestEnv();
  env.ctx.initializeSystem();
  const b1 = addParticipantRow(env, { email: 'b1@cet.ac.in', name: 'Batch One User', ktuId: 'TVE22CS101', batchId: 'OSM-CET Batch 1', approvalStatus: 'Approved' });
  const b2 = addParticipantRow(env, { email: 'b2@cet.ac.in', name: 'Batch Two User', ktuId: 'TVE22CS201', batchId: 'OSM-CET Batch 2', approvalStatus: 'Approved' });

  const res1 = env.ctx.CertificateService.generateCertificateForRow(b1, 'admin@cet.ac.in');
  const res2 = env.ctx.CertificateService.generateCertificateForRow(b2, 'admin@cet.ac.in');

  assert.strictEqual(res1.certificateNumber, 'CET/IIC/OSM/2026/0001');
  assert.strictEqual(res2.certificateNumber, 'CET/IIC/OSM/2026/0002');
});

// 11. DOCX template processing (real Certificate Format.docx!)
test('11. Real Certificate Format.docx OOXML population preserves layout, XML-escapes text, and swaps QR PNG', () => {
  const env = createGasTestEnv();
  const origDocxBuf = fs.readFileSync(path.join(__dirname, '..', 'Certificate Format.docx'));
  const origEntries = new Map(unzipBuffer(origDocxBuf).map((e) => [e.name, e.data]));

  const qrBlob = env.ctx.QrCodeService.generateQrPngBlob('https://script.google.com/macros/s/MOCK/exec?id=CET%2FIIC%2FOSM%2F2026%2F0001&token=abc123');
  const templateBlob = env.ctx.DriveService.getTemplateBlob();
  const populated = env.ctx.TemplateService.populateDocxTemplate(templateBlob, {
    certificateNumber: 'CET/IIC/OSM/2026/0001',
    dateOfIssue: '14/12/2026',
    participantName: 'Rohan & Meera <CET>',
    ktuId: 'TVE22CS042',
    qrPngBlob: qrBlob
  });

  const outEntries = new Map(unzipBuffer(populated.getBuffer()).map((e) => [e.name, e.data]));
  const docXml = outEntries.get('word/document.xml').toString('utf8');

  // Dynamic values replaced and XML-escaped
  assert.ok(docXml.includes('CET/IIC/OSM/2026/0001'));
  assert.ok(docXml.includes('14/12/2026'));
  assert.ok(docXml.includes('Rohan &amp; Meera &lt;CET&gt;'));
  assert.ok(docXml.includes('TVE22CS042'));
  assert.ok(!docXml.includes('[PARTICIPANT FULL NAME]'));
  assert.ok(!docXml.includes('[KTU Register No.]'));
  assert.ok(!docXml.includes('[DD/MM/YYYY]'));
  assert.ok(!docXml.includes('[XXXX]'));

  // Authoritative design preserved (triple page border + fixed text + logos/signatures)
  assert.ok(docXml.includes('w:val="triple"'));
  assert.ok(docXml.includes('COLLEGE OF ENGINEERING TRIVANDRUM (CET)'));
  assert.ok(Buffer.compare(outEntries.get('word/media/image1.png'), origEntries.get('word/media/image1.png')) === 0);
  assert.ok(Buffer.compare(outEntries.get('word/media/image2.png'), origEntries.get('word/media/image2.png')) === 0);
  assert.ok(Buffer.compare(outEntries.get('word/media/image3.jpeg'), origEntries.get('word/media/image3.jpeg')) === 0);
  assert.ok(Buffer.compare(outEntries.get('word/media/image5.jpeg'), origEntries.get('word/media/image5.jpeg')) === 0);

  // QR placeholder image4.png replaced with valid PNG
  const newQr = outEntries.get('word/media/image4.png');
  assert.ok(Buffer.compare(newQr, origEntries.get('word/media/image4.png')) !== 0);
  assert.deepStrictEqual(Array.from(newQr.subarray(0, 8)), [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
});

// 12. PDF generation and temporary file cleanup
test('12. PDF generation stores PDF in batch folder and trashes temporary DOCX', () => {
  const env = createGasTestEnv();
  env.ctx.initializeSystem();
  const rowNum = addParticipantRow(env, { batchId: 'OSM-CET Batch 2', approvalStatus: 'Approved' });
  env.ctx.CertificateService.generateCertificateForRow(rowNum, 'admin@cet.ac.in');

  const reg = env.ctx.SpreadsheetService.findRegistryByCertNumber('CET/IIC/OSM/2026/0001');
  const pdfFile = env.drive.files.get(reg.pdfFileId);
  assert.ok(pdfFile && !pdfFile.isTrashed());
  assert.strictEqual(pdfFile.folderId, env.propsStore.get('BATCH_2_FOLDER_ID'));

  // Temporary populated docx should be trashed
  const trashedDocx = [...env.drive.files.values()].filter((f) => f.name.endsWith('.docx') && f.id !== env.drive.templateFileId);
  assert.ok(trashedDocx.length >= 1);
  assert.ok(trashedDocx.every((f) => f.isTrashed()));
});

// 13. QR code generation (pure JS, valid PNG header + IHDR/IDAT/IEND)
test('13. Pure-JS QR code PNG generator produces valid PNG for long Apps Script verification URLs', () => {
  const env = createGasTestEnv();
  const longUrl = 'https://script.google.com/macros/s/AKfycbx1234567890abcdefghijklmnopqrstuvwxyz/exec?id=CET%2FIIC%2FOSM%2F2026%2F0042&token=aBcDeFgHiJkLmNoPqRsTuVwXyZ0123456789_-abcde';
  const blob = env.ctx.QrCodeService.generateQrPngBlob(longUrl);
  const buf = blob.getBuffer();

  assert.strictEqual(blob.getContentType(), 'image/png');
  assert.deepStrictEqual(Array.from(buf.subarray(0, 8)), [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  assert.ok(buf.includes(Buffer.from('IHDR')));
  assert.ok(buf.includes(Buffer.from('IDAT')));
  assert.ok(buf.includes(Buffer.from('IEND')));
});

// 14. Valid certificate verification & strict PII redaction
test('14. Valid certificate verification returns VALID with zero PII or token leakage', () => {
  const env = createGasTestEnv();
  env.ctx.initializeSystem();
  const rowNum = addParticipantRow(env, { approvalStatus: 'Approved' });
  env.ctx.CertificateService.generateCertificateForRow(rowNum, 'admin@cet.ac.in');

  const reg = env.ctx.SpreadsheetService.findRegistryByCertNumber('CET/IIC/OSM/2026/0001');
  const result = env.ctx.VerificationService.verifyCertificate(reg.certificateNumber, reg.verificationToken);

  assert.strictEqual(result.status, 'VALID');
  assert.strictEqual(result.certificate.participantName, 'Alice Thomas');
  assert.strictEqual(result.certificate.ktuId, 'TVE22CS001');
  assert.strictEqual(result.certificate.batchId, 'OSM-CET Batch 1');

  const serialized = JSON.stringify(result);
  assert.ok(!serialized.includes(reg.verificationToken), 'Token must never appear in verification payload');
  assert.ok(!serialized.includes('alice@cet.ac.in'), 'Email must never appear in verification payload');
  assert.ok(!serialized.includes('9876543210'), 'Mobile must never appear in verification payload');
  assert.ok(!serialized.includes(reg.pdfFileId), 'Internal PDF File ID must never appear in verification payload');
});

// 15. Invalid verification token
test('15. Invalid verification token returns NOT_VERIFIED without exposing details', () => {
  const env = createGasTestEnv();
  env.ctx.initializeSystem();
  const rowNum = addParticipantRow(env, { approvalStatus: 'Approved' });
  env.ctx.CertificateService.generateCertificateForRow(rowNum, 'admin@cet.ac.in');

  const result = env.ctx.VerificationService.verifyCertificate('CET/IIC/OSM/2026/0001', 'WRONG_TOKEN_VALUE');
  assert.strictEqual(result.status, 'NOT_VERIFIED');
  assert.strictEqual(result.certificate, null);
});

// 16. Revoked certificate verification & non-reuse of revoked number
test('16. Revoked certificate shows REVOKED publicly and its number is never reused', () => {
  const env = createGasTestEnv();
  env.ctx.initializeSystem();
  const row1 = addParticipantRow(env, { email: 'r1@cet.ac.in', name: 'Revoked User', ktuId: 'TVE22CS301', approvalStatus: 'Approved' });
  const row2 = addParticipantRow(env, { email: 'r2@cet.ac.in', name: 'Next User', ktuId: 'TVE22CS302', approvalStatus: 'Approved' });

  env.ctx.CertificateService.generateCertificateForRow(row1, 'admin@cet.ac.in');
  const reg1 = env.ctx.SpreadsheetService.findRegistryByCertNumber('CET/IIC/OSM/2026/0001');

  env.ctx.CertificateService.revokeCertificate('CET/IIC/OSM/2026/0001', 'Duplicate attendance entry', 'admin@cet.ac.in');

  const verifyRevoked = env.ctx.VerificationService.verifyCertificate(reg1.certificateNumber, reg1.verificationToken);
  assert.strictEqual(verifyRevoked.status, 'REVOKED');
  assert.strictEqual(env.ctx.SpreadsheetService.getParticipantByRow(row1).generationStatus, 'REVOKED');

  // Next issued certificate MUST be 0002, never 0001
  const res2 = env.ctx.CertificateService.generateCertificateForRow(row2, 'admin@cet.ac.in');
  assert.strictEqual(res2.certificateNumber, 'CET/IIC/OSM/2026/0002');
});

// 17. Email delivery failure
test('17. Email delivery failure marks EMAIL_FAILED while preserving PDF and Registry record', () => {
  const env = createGasTestEnv();
  env.ctx.initializeSystem();
  const rowNum = addParticipantRow(env, { approvalStatus: 'Approved' });
  env.setFailEmailNext(true);

  const res = env.ctx.CertificateService.generateCertificateForRow(rowNum, 'admin@cet.ac.in');
  assert.strictEqual(res.ok, true);
  assert.strictEqual(res.generationStatus, 'EMAIL_FAILED');
  assert.strictEqual(res.emailSent, false);

  const p = env.ctx.SpreadsheetService.getParticipantByRow(rowNum);
  assert.strictEqual(p.generationStatus, 'EMAIL_FAILED');
  assert.strictEqual(p.certificateNumber, 'CET/IIC/OSM/2026/0001');
  assert.ok(p.pdfUrl.includes('drive.google.com'));
});

// 18. Email retry without certificate regeneration
test('18. Retrying failed email sends existing PDF without regenerating or allocating a new number', () => {
  const env = createGasTestEnv();
  env.ctx.initializeSystem();
  const rowNum = addParticipantRow(env, { approvalStatus: 'Approved' });
  env.setFailEmailNext(true);
  env.ctx.CertificateService.generateCertificateForRow(rowNum, 'admin@cet.ac.in');

  const regBefore = env.ctx.SpreadsheetService.findRegistryByCertNumber('CET/IIC/OSM/2026/0001');
  env.setFailEmailNext(false);
  const retryRes = env.ctx.EmailService.retryEmailForRow(rowNum, 'admin@cet.ac.in');

  assert.strictEqual(retryRes.sent, true);
  assert.strictEqual(env.ctx.SpreadsheetService.getAllRegistryEntries().length, 1);
  assert.strictEqual(env.ctx.SpreadsheetService.getParticipantByRow(rowNum).generationStatus, 'GENERATED');
  assert.strictEqual(env.ctx.SpreadsheetService.findRegistryByCertNumber('CET/IIC/OSM/2026/0001').pdfFileId, regBefore.pdfFileId);
  assert.strictEqual(env.sentEmails.length, 1);
});

// 19. Interrupted generation recovery
test('19. RecoveryService reconciles stuck GENERATING rows and registry-to-response drift', () => {
  const env = createGasTestEnv();
  env.ctx.initializeSystem();

  // Case A: Row stuck in GENERATING from 30 mins ago with no registry record
  const oldTs = new Date(Date.now() - 30 * 60 * 1000).toISOString();
  const stuckRow = addParticipantRow(env, {
    email: 'stuck@cet.ac.in',
    ktuId: 'TVE22CS401',
    approvalStatus: 'Approved',
    genStatus: 'GENERATING',
    generatedAt: oldTs
  });

  // Case B: Registry record exists but Form Responses was never updated (crash mid-write)
  const driftRow = addParticipantRow(env, {
    email: 'drift@cet.ac.in',
    name: 'Drift Student',
    ktuId: 'TVE22CS402',
    batchId: 'OSM-CET Batch 1',
    approvalStatus: 'Approved',
    genStatus: 'GENERATING',
    generatedAt: oldTs
  });
  env.ctx.SpreadsheetService.appendRegistryEntry({
    certificateNumber: 'CET/IIC/OSM/2026/0005',
    verificationToken: 'token_drift_12345678901234567890',
    participantName: 'Drift Student',
    ktuId: 'TVE22CS402',
    batchId: 'OSM-CET Batch 1',
    email: 'drift@cet.ac.in',
    issueDate: '14/12/2026',
    pdfFileId: 'file_999',
    pdfUrl: 'https://drive.google.com/file/d/file_999/view',
    validityStatus: 'ACTIVE',
    emailStatus: 'SENT',
    generatedAt: oldTs,
    generatedBy: 'admin@cet.ac.in',
    sourceRowKey: env.ctx.buildSourceRowKey('drift@cet.ac.in', 'TVE22CS402', 'OSM-CET Batch 1')
  });

  const summary = env.ctx.RecoveryService.reconcile('admin@cet.ac.in');
  assert.strictEqual(summary.resetStaleInProgress, 1);
  assert.strictEqual(summary.syncedFromRegistry, 1);
  assert.strictEqual(summary.sequenceUpdatedTo, 5);
  assert.strictEqual(env.ctx.SpreadsheetService.getParticipantByRow(stuckRow).generationStatus, 'FAILED');
  assert.strictEqual(env.ctx.SpreadsheetService.getParticipantByRow(driftRow).generationStatus, 'GENERATED');
  assert.strictEqual(env.ctx.SpreadsheetService.getParticipantByRow(driftRow).certificateNumber, 'CET/IIC/OSM/2026/0005');
});

// 20. Audit logging & admin endpoint security isolation
test('20. Audit log redacts tokens/mobile numbers and public VERIFY mode blocks admin RPCs', () => {
  const env = createGasTestEnv();
  env.ctx.initializeSystem();

  // Verify token redaction in AuditService
  env.ctx.AuditService.logEvent({
    actor: 'admin@cet.ac.in',
    action: 'TEST_EVENT',
    details: 'Verify link https://example.com/exec?id=1&token=SUPER_SECRET_TOKEN_123456'
  });
  const auditRows = env.ss.getSheetByName('Audit Log')._rows;
  const lastAudit = auditRows[auditRows.length - 1];
  assert.ok(!lastAudit[7].includes('SUPER_SECRET_TOKEN_123456'));
  assert.ok(lastAudit[7].includes('[REDACTED]'));

  // Verify APP_MODE=VERIFY blocks admin RPCs
  env.propsStore.set('APP_MODE', 'VERIFY');
  assert.throws(() => env.ctx.adminGetDashboardData('ALL'), /Administrative functions are disabled/);

  // Verify unauthorized email is rejected even in ADMIN mode
  env.propsStore.set('APP_MODE', 'ADMIN');
  env.setActiveUserEmail('intruder@example.com');
  assert.throws(() => env.ctx.adminGetDashboardData('ALL'), /Access denied/);
});

// 21. Legacy 13-column Certificate Registry schema migration with backup, preservation, and idempotency
test('21. Legacy 13-column Certificate Registry migrates safely with backup, data preservation, and idempotency', () => {
  const env = createGasTestEnv();

  // Seed legacy Certificate Registry with the exact 13 headers from production
  const legacyHeaders = [
    'Certificate No.',
    'Verification Token',
    'Participant Name',
    'KTU ID',
    'Batch ID',
    'Email Address',
    'Mobile Number',
    'Date of Issue',
    'Status',
    'Certificate PDF URL',
    'Response Row',
    'Created At',
    'Revoked At'
  ];
  const row1 = [
    'CET/IIC/OSM/2026/0001',
    'existing_token_AAA111222333444',
    'Aarav Nair',
    'TVE22CS009',
    'OSM-CET Batch 1',
    'aarav@cet.ac.in',
    '9876543210',
    '10/12/2026',
    'ACTIVE',
    'https://drive.google.com/file/d/1AbCdEfGhIjKlMnOpQrStUv/view?usp=drivesdk',
    2,
    '2026-12-10T11:00:00+05:30',
    ''
  ];
  const row2 = [
    'CET/IIC/OSM/2026/0002',
    'existing_token_BBB555666777888',
    'Diya Menon',
    'TVE22CS010',
    'OSM-CET Batch 2',
    'diya@cet.ac.in',
    '9123456780',
    '11/12/2026',
    'REVOKED',
    'https://example.com/non-drive-url',
    3,
    '2026-12-11T12:00:00+05:30',
    '2026-12-12T09:30:00+05:30'
  ];

  env.ss.addSheet('Certificate Registry', [legacyHeaders, row1, row2]);

  // Run initializeSystem()
  const initRes1 = env.ctx.initializeSystem();
  assert.strictEqual(initRes1.valid, true);
  assert.strictEqual(initRes1.migration.migrated, true);
  assert.strictEqual(initRes1.migration.renamedHeaders.length, 6);
  assert.strictEqual(initRes1.migration.addedHeaders.length, 6);
  assert.deepStrictEqual(Array.from(initRes1.migration.preservedExtraHeaders), ['Mobile Number', 'Response Row']);
  assert.strictEqual(initRes1.migration.rowsScanned, 2);
  assert.strictEqual(initRes1.migration.pdfFileIdsExtracted, 1);
  assert.strictEqual(initRes1.migration.sourceRowKeysDerived, 2);

  // Backup sheet exists and holds exact pre-migration headers & data
  const backupSheet = env.ss.getSheetByName(initRes1.migration.backupSheetName);
  assert.ok(backupSheet, 'Backup sheet must be created before migration');
  assert.deepStrictEqual(backupSheet._rows[0], legacyHeaders);
  assert.deepStrictEqual(backupSheet._rows[1], row1);
  assert.deepStrictEqual(backupSheet._rows[2], row2);

  // Verify migrated records remain 100% intact and canonical
  const entries = env.ctx.SpreadsheetService.getAllRegistryEntries();
  assert.strictEqual(entries.length, 2);
  assert.strictEqual(entries[0].certificateNumber, 'CET/IIC/OSM/2026/0001');
  assert.strictEqual(entries[0].verificationToken, 'existing_token_AAA111222333444');
  assert.strictEqual(entries[0].email, 'aarav@cet.ac.in');
  assert.strictEqual(entries[0].issueDate, '10/12/2026');
  assert.strictEqual(entries[0].validityStatus, 'ACTIVE');
  assert.strictEqual(entries[0].pdfFileId, '1AbCdEfGhIjKlMnOpQrStUv');
  assert.strictEqual(entries[0].sourceRowKey, 'aarav@cet.ac.in|TVE22CS009|OSM-CET Batch 1');
  assert.strictEqual(entries[0].emailStatus, ''); // NOT invented
  assert.strictEqual(entries[0].generatedBy, ''); // NOT invented

  assert.strictEqual(entries[1].certificateNumber, 'CET/IIC/OSM/2026/0002');
  assert.strictEqual(entries[1].validityStatus, 'REVOKED');
  assert.strictEqual(entries[1].revokedAt, '2026-12-12T09:30:00+05:30');
  assert.strictEqual(entries[1].pdfFileId, ''); // Unextractable URL left blank
  assert.strictEqual(entries[1].revocationReason, ''); // NOT invented

  // Verify Mobile Number and Response Row were preserved in the sheet
  const migratedSheet = env.ss.getSheetByName('Certificate Registry');
  const colCountAfterFirst = migratedSheet.getLastColumn();
  assert.strictEqual(colCountAfterFirst, 19); // 13 existing + 6 added
  assert.strictEqual(migratedSheet._rows[1][6], '9876543210');
  assert.strictEqual(migratedSheet._rows[1][10], 2);

  // Verify existing records verify properly through VerificationService
  const v1 = env.ctx.VerificationService.verifyCertificate('CET/IIC/OSM/2026/0001', 'existing_token_AAA111222333444');
  assert.strictEqual(v1.status, 'VALID');
  const v2 = env.ctx.VerificationService.verifyCertificate('CET/IIC/OSM/2026/0002', 'existing_token_BBB555666777888');
  assert.strictEqual(v2.status, 'REVOKED');

  // Idempotency: running initializeSystem() again creates NO duplicate columns and NO second backup
  const sheetCountBefore = env.ss._sheets.size;
  const initRes2 = env.ctx.initializeSystem();
  assert.strictEqual(initRes2.valid, true);
  assert.strictEqual(initRes2.migration.migrated, false);
  assert.strictEqual(initRes2.migration.alreadyCanonical, true);
  assert.strictEqual(migratedSheet.getLastColumn(), colCountAfterFirst);
  assert.strictEqual(env.ss._sheets.size, sheetCountBefore);

  // Zero emails sent and Form Responses headers untouched
  assert.strictEqual(env.sentEmails.length, 0);
  assert.deepStrictEqual(env.ss.getSheetByName('Form Responses')._rows[0], env.FORM_HEADERS_14);
});

// 22. Safe diagnostic conversion test (no emails, no sequence mutation, temp cleanup verified)
test('22. runPdfConversionDiagnostic converts real DOCX via Drive API v3 without touching sheets, counter, or email', () => {
  const env = createGasTestEnv();
  env.ctx.initializeSystem();

  const diag = env.ctx.runPdfConversionDiagnostic('OSM-CET Batch 1');
  assert.strictEqual(diag.ok, true);
  assert.strictEqual(diag.pdfMimeType, 'application/pdf');
  assert.ok(diag.pdfSizeBytes > 16);
  assert.strictEqual(env.sentEmails.length, 0);
  assert.strictEqual(env.propsStore.get('CERT_SEQUENCE_COUNTER'), undefined);
  assert.strictEqual(env.ctx.SpreadsheetService.getAllRegistryEntries().length, 0);

  // Both temp .docx and temp Google Doc must be trashed; final diagnostic PDF remains active
  const pdfFile = env.drive.files.get(diag.pdfFileId);
  assert.ok(pdfFile && !pdfFile.isTrashed());
  const tempFiles = [...env.drive.files.values()].filter(
    (f) => f.id !== env.drive.templateFileId && f.id !== diag.pdfFileId
  );
  assert.ok(tempFiles.length >= 2, 'Expected temp .docx and temp Google Doc to be created');
  assert.ok(tempFiles.every((f) => f.isTrashed()), 'All temporary conversion files must be trashed');
});

// 23. Failed conversion reserves participant number and retry reuses it without burning another number
test('23. Failed PDF conversion reserves certificate number on row and retry reuses it without burning a new number', () => {
  const env = createGasTestEnv();
  env.ctx.initializeSystem();
  const rowNum = addParticipantRow(env, { approvalStatus: 'Approved' });

  // Simulate Drive API v3 failure on first attempt
  env.drive.setFailNextDriveCopy(true);
  assert.throws(() => env.ctx.CertificateService.generateCertificateForRow(rowNum, 'admin@cet.ac.in'), /Simulated Drive API v3/);

  const afterFail = env.ctx.SpreadsheetService.getParticipantByRow(rowNum);
  assert.strictEqual(afterFail.generationStatus, 'FAILED');
  assert.strictEqual(afterFail.certificateNumber, 'CET/IIC/OSM/2026/0001');
  assert.strictEqual(env.propsStore.get('CERT_SEQUENCE_COUNTER'), '1');

  // Temporary .docx must still be cleaned up even on failure
  const nonTemplateFiles = [...env.drive.files.values()].filter((f) => f.id !== env.drive.templateFileId);
  assert.ok(nonTemplateFiles.every((f) => f.isTrashed()));

  // Retry succeeds and reuses CET/IIC/OSM/2026/0001 without incrementing counter to 2
  const retryRes = env.ctx.CertificateService.generateCertificateForRow(rowNum, 'admin@cet.ac.in');
  assert.strictEqual(retryRes.ok, true);
  assert.strictEqual(retryRes.certificateNumber, 'CET/IIC/OSM/2026/0001');
  assert.strictEqual(retryRes.generationStatus, 'GENERATED');
  assert.strictEqual(env.propsStore.get('CERT_SEQUENCE_COUNTER'), '1');
  assert.strictEqual(env.sentEmails.length, 1);
});

// 24. Google-Docs-compatible template variant works seamlessly with TemplateService (when present)
test('24. Google-Docs-compatible DOCX variant populates cleanly if present in templates/', () => {
  const gdocsPath = path.join(__dirname, '..', 'templates', 'Certificate Format - Google Docs Compatible.docx');
  if (!fs.existsSync(gdocsPath)) {
    return; // Optional variant removed after switching to direct PDF stamping
  }
  const env = createGasTestEnv();
  const origBuf = fs.readFileSync(path.join(__dirname, '..', 'Certificate Format.docx'));
  const origEntries = new Map(unzipBuffer(origBuf).map((e) => [e.name, e.data]));

  const gdocsBuf = fs.readFileSync(gdocsPath);
  const gdocsBlob = env.ctx.Utilities.newBlob(
    Array.from(gdocsBuf).map((b) => (b > 127 ? b - 256 : b)),
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'Certificate Format - Google Docs Compatible.docx'
  );

  const qrBlob = env.ctx.QrCodeService.generateQrPngBlob('https://script.google.com/macros/s/MOCK/exec?id=CET%2FIIC%2FOSM%2F2026%2F0007&token=xyz789');
  const populated = env.ctx.TemplateService.populateDocxTemplate(gdocsBlob, {
    certificateNumber: 'CET/IIC/OSM/2026/0007',
    dateOfIssue: '14/12/2026',
    participantName: 'Ananya S & Team',
    ktuId: 'TVE22EC007',
    qrPngBlob: qrBlob
  });

  const outEntries = new Map(unzipBuffer(populated.getBuffer()).map((e) => [e.name, e.data]));
  const docXml = outEntries.get('word/document.xml').toString('utf8');

  // Dynamic fields populated
  assert.ok(docXml.includes('CET/IIC/OSM/2026/0007'));
  assert.ok(docXml.includes('14/12/2026'));
  assert.ok(docXml.includes('Ananya S &amp; Team'));
  assert.ok(docXml.includes('TVE22EC007'));

  // Google Docs compatible double navy table border + A4 landscape + inline images (0 anchors)
  assert.ok(docXml.includes('w:sz="24" w:space="0" w:color="1B365D"'));
  assert.ok(docXml.includes('w:sz="10" w:space="0" w:color="1B365D"'));
  assert.ok(docXml.includes('w:w="16834" w:h="11909" w:orient="landscape"'));
  assert.ok(!docXml.includes('<wp:anchor'), 'Should use inline drawings for deterministic Google Docs placement');
  assert.ok(!docXml.includes('<w:pgBorders'), 'Word-only pgBorders replaced with table border frame');

  // Original logos & signatures preserved byte-for-byte; QR swapped with valid PNG
  assert.ok(Buffer.compare(outEntries.get('word/media/image1.png'), origEntries.get('word/media/image1.png')) === 0);
  assert.ok(Buffer.compare(outEntries.get('word/media/image2.png'), origEntries.get('word/media/image2.png')) === 0);
  assert.ok(Buffer.compare(outEntries.get('word/media/image3.jpeg'), origEntries.get('word/media/image3.jpeg')) === 0);
  assert.ok(Buffer.compare(outEntries.get('word/media/image5.jpeg'), origEntries.get('word/media/image5.jpeg')) === 0);
  const newQr = outEntries.get('word/media/image4.png');
  assert.deepStrictEqual(Array.from(newQr.subarray(0, 8)), [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
});

// 25. Direct PDF template stamping (Certificate Format - One Page.pdf) end-to-end
test('25. Direct PDF template stamping issues pixel-faithful PDF with zero Drive conversion or temp files', () => {
  const env = createGasTestEnv();
  env.ctx.initializeSystem();

  // Upload Certificate Format - One Page.pdf to mock Drive and set TEMPLATE_FILE_ID
  const pdfPath = path.join(__dirname, '..', 'templates', 'Certificate Format - One Page.pdf');
  const pdfBuf = fs.readFileSync(pdfPath);
  const pdfBlob = env.ctx.Utilities.newBlob(
    Array.from(pdfBuf).map((b) => (b > 127 ? b - 256 : b)),
    'application/pdf',
    'Certificate Format - One Page.pdf'
  );
  const uploadedTpl = env.drive.DriveApp.getRootFolder().createFile(pdfBlob);
  env.propsStore.set('TEMPLATE_FILE_ID', uploadedTpl.getId());

  // Make Drive.Files.copy fail if called — proves PDF template mode never uses Drive conversion!
  env.drive.setFailNextDriveCopy(true);

  const diag = env.ctx.runPdfConversionDiagnostic('OSM-CET Batch 1');
  assert.strictEqual(diag.ok, true);
  assert.strictEqual(diag.mode, 'PDF_DIRECT_STAMP');
  assert.strictEqual(diag.pdfMimeType, 'application/pdf');
  assert.ok(diag.pdfSizeBytes > pdfBuf.length);

  // Full participant issuance using PDF template
  const rowNum = addParticipantRow(env, { name: 'Aarav Krishnan Nair', ktuId: 'TVE22CS042', approvalStatus: 'Approved' });
  const res = env.ctx.CertificateService.generateCertificateForRow(rowNum, 'admin@cet.ac.in');
  assert.strictEqual(res.ok, true);
  assert.strictEqual(res.certificateNumber, 'CET/IIC/OSM/2026/0001');
  assert.strictEqual(res.generationStatus, 'GENERATED');
  assert.strictEqual(env.sentEmails.length, 1);

  const reg = env.ctx.SpreadsheetService.findRegistryByCertNumber('CET/IIC/OSM/2026/0001');
  const storedPdf = env.drive.files.get(reg.pdfFileId);
  const storedStr = storedPdf.getBlob().getBuffer().toString('latin1');
  assert.ok(storedStr.startsWith('%PDF-'));
  assert.ok(storedStr.includes('Certificate No.: CET/IIC/OSM/2026/0001'));
  assert.ok(storedStr.includes('Aarav Krishnan Nair'));
  assert.ok(storedStr.includes('TVE22CS042'));
  assert.ok(storedStr.includes('/ImQR'));
});

// ---- Runner ----
let passed = 0;
let failed = 0;
for (const t of tests) {
  try {
    t.fn();
    console.log('PASS:', t.name);
    passed++;
  } catch (err) {
    console.error('FAIL:', t.name);
    console.error('  ', err && err.stack ? err.stack : err);
    failed++;
  }
}

console.log(`\nSummary: ${passed}/${tests.length} tests passed, ${failed} failed.`);
process.exit(failed > 0 ? 1 : 0);
