/**
 * public/src/VerificationService.gs
 * Strictly read-only server-side certificate verification by Certificate Number against Certificate Registry.
 * - Uses header-based column resolution (never fixed column indices).
 * - Never reads Verification Token, Email, Mobile Number, PDF File ID, PDF URL, or internal metadata.
 * - Does NOT expose KTU ID by default (requires explicit SHOW_KTU_ID_PUBLIC=true).
 */

var PublicVerificationService = (function () {
  /**
   * Resolves required canonical column indices (0-based) from Certificate Registry row 1.
   * @param {Array} headerRow
   * @return {Object<string, number>}
   */
  function resolveRegistryColumns_(headerRow) {
    var normalizedIndex = {};
    for (var i = 0; i < headerRow.length; i++) {
      var norm = normalizePublicHeader_(headerRow[i]);
      if (norm && normalizedIndex[norm] === undefined) {
        normalizedIndex[norm] = i;
      }
    }

    var H = PUBLIC_CONFIG.REQUIRED_REGISTRY_HEADERS;
    var requiredKeys = ['CERT_NUMBER', 'NAME', 'BATCH_ID', 'ISSUE_DATE', 'VALIDITY_STATUS'];
    var cols = {};

    for (var k = 0; k < requiredKeys.length; k++) {
      var key = requiredKeys[k];
      var expectedName = normalizePublicHeader_(H[key]);
      if (normalizedIndex[expectedName] === undefined) {
        throw new Error('Registry schema configuration error.');
      }
      cols[key] = normalizedIndex[expectedName];
    }

    var ktuIdx = normalizedIndex[normalizePublicHeader_(H.KTU_ID)];
    var revokedIdx = normalizedIndex[normalizePublicHeader_(H.REVOKED_AT)];
    cols.KTU_ID = ktuIdx !== undefined ? ktuIdx : -1;
    cols.REVOKED_AT = revokedIdx !== undefined ? revokedIdx : -1;

    return cols;
  }

  /**
   * Performs a read-only lookup for a single matching certificate in Certificate Registry.
   * Extracts only the minimal public fields required for verification.
   * @param {string} certificateNumber
   * @return {Object|null}
   */
  function findMinimalRecord_(certificateNumber) {
    var ssId = getPublicProp_(PUBLIC_CONFIG.PROP_KEYS.SPREADSHEET_ID, '');
    if (!ssId || ssId.indexOf('YOUR_') === 0) {
      throw new Error('Verification service is not configured.');
    }

    var ss = SpreadsheetApp.openById(ssId);
    var sheet = ss.getSheetByName(PUBLIC_CONFIG.REGISTRY_SHEET_NAME);
    if (!sheet || sheet.getLastRow() < 2 || sheet.getLastColumn() < 1) {
      return null;
    }

    var lastRow = sheet.getLastRow();
    var lastCol = sheet.getLastColumn();
    var allValues = sheet.getRange(1, 1, lastRow, lastCol).getValues();
    var cols = resolveRegistryColumns_(allValues[0]);
    var targetUpper = certificateNumber.toUpperCase();

    for (var r = 1; r < allValues.length; r++) {
      var row = allValues[r];
      var rowCertNo = normalizePublicText_(row[cols.CERT_NUMBER]);
      if (rowCertNo && rowCertNo.toUpperCase() === targetUpper) {
        return {
          certificateNumber: rowCertNo,
          participantName: normalizePublicText_(row[cols.NAME]),
          ktuId: cols.KTU_ID !== -1 ? normalizePublicText_(row[cols.KTU_ID]) : '',
          batchId: normalizePublicText_(row[cols.BATCH_ID]),
          issueDate: formatPublicDate_(row[cols.ISSUE_DATE]),
          validityStatus: normalizePublicText_(row[cols.VALIDITY_STATUS]).toUpperCase(),
          revokedAt: cols.REVOKED_AT !== -1 ? formatPublicTimestamp_(row[cols.REVOKED_AT]) : ''
        };
      }
    }
    return null;
  }

  /**
   * Verifies a certificate by Certificate Number server-side.
   * Always returns a strictly controlled, PII-free response object.
   * @param {string} rawCertNumber
   * @return {{ status: 'VALID'|'REVOKED'|'NOT_VERIFIED', message: string, certificate: Object|null }}
   */
  function verifyCertificate(rawCertNumber) {
    if (typeof rawCertNumber !== 'string' && rawCertNumber !== undefined && rawCertNumber !== null) {
      rawCertNumber = String(rawCertNumber);
    }

    var certNumber = normalizePublicText_(rawCertNumber);

    if (!certNumber || certNumber.length > PUBLIC_CONFIG.LIMITS.MAX_CERT_NO_LEN) {
      return {
        status: 'NOT_VERIFIED',
        message: 'No matching certificate could be verified. Please enter a valid Certificate Number.',
        certificate: null
      };
    }

    var record = findMinimalRecord_(certNumber);
    if (!record) {
      return {
        status: 'NOT_VERIFIED',
        message: 'No matching certificate could be verified. Please check the Certificate Number and try again.',
        certificate: null
      };
    }

    // Do NOT expose KTU ID by default unless explicitly enabled via SHOW_KTU_ID_PUBLIC=true
    var showKtu = getPublicProp_(PUBLIC_CONFIG.PROP_KEYS.SHOW_KTU_ID_PUBLIC, 'false').toLowerCase() === 'true';

    var publicCertificate = {
      certificateNumber: record.certificateNumber,
      participantName: record.participantName,
      issueDate: record.issueDate,
      batchId: record.batchId,
      certificateType: PUBLIC_CONFIG.CERTIFICATE_TYPE,
      programName: PUBLIC_CONFIG.PROGRAM_NAME,
      institution: PUBLIC_CONFIG.CENTRE_NAME + ', ' + PUBLIC_CONFIG.INSTITUTION_TITLE
    };
    if (showKtu && record.ktuId) {
      publicCertificate.ktuId = record.ktuId;
    }

    if (record.validityStatus === PUBLIC_CONFIG.VALIDITY_STATUS.ACTIVE) {
      publicCertificate.validityStatus = 'VALID';
      return {
        status: 'VALID',
        message: 'This certificate is authentic and currently valid.',
        certificate: publicCertificate
      };
    }

    if (record.validityStatus === PUBLIC_CONFIG.VALIDITY_STATUS.REVOKED) {
      publicCertificate.validityStatus = 'REVOKED';
      if (record.revokedAt) {
        publicCertificate.revokedAt = record.revokedAt;
      }
      return {
        status: 'REVOKED',
        message: 'This certificate was issued by CET IIC but has subsequently been revoked.',
        certificate: publicCertificate
      };
    }

    return {
      status: 'NOT_VERIFIED',
      message: 'No matching certificate could be verified.',
      certificate: null
    };
  }

  return {
    verifyCertificate: verifyCertificate
  };
})();
