/**
 * SpreadsheetService.gs
 * Non-destructive header-based access layer for Form Responses and managed auxiliary sheets
 * (Certificate Registry, Audit Log, Admin Notes).
 */

var SpreadsheetService = (function () {
  /**
   * Opens the configured spreadsheet by Script Property SPREADSHEET_ID (or active spreadsheet if bound).
   * @return {GoogleAppsScript.Spreadsheet.Spreadsheet}
   */
  function getSpreadsheet() {
    var ssId = getScriptProp(CONFIG.PROP_KEYS.SPREADSHEET_ID, '');
    if (ssId && ssId.indexOf('YOUR_') !== 0) {
      return SpreadsheetApp.openById(ssId);
    }
    var active = SpreadsheetApp.getActiveSpreadsheet();
    if (!active) {
      throw new Error('Spreadsheet not configured. Set Script Property SPREADSHEET_ID.');
    }
    return active;
  }

  /**
   * Builds a normalized-header -> 1-based column index map for a sheet.
   * Detects duplicate headers.
   * @param {GoogleAppsScript.Spreadsheet.Sheet} sheet
   * @param {string[]} expectedHeaders
   * @return {{ map: Object<string, number>, rawHeaders: string[] }}
   */
  function buildHeaderMap(sheet, expectedHeaders) {
    if (!sheet) {
      throw new Error('Target sheet is null or does not exist.');
    }
    var lastCol = sheet.getLastColumn();
    if (lastCol < 1) {
      throw new Error('Sheet "' + sheet.getName() + '" has no header row.');
    }

    var rawHeaders = sheet.getRange(1, 1, 1, lastCol).getValues()[0];
    var normalizedToCols = {};
    for (var i = 0; i < rawHeaders.length; i++) {
      var norm = normalizeHeader_(rawHeaders[i]);
      if (!norm) continue;
      if (!normalizedToCols[norm]) {
        normalizedToCols[norm] = [];
      }
      normalizedToCols[norm].push(i + 1);
    }

    var missing = [];
    var ambiguous = [];
    var resolved = {};

    for (var j = 0; j < expectedHeaders.length; j++) {
      var expected = expectedHeaders[j];
      var expectedNorm = normalizeHeader_(expected);
      var cols = normalizedToCols[expectedNorm];
      if (!cols || cols.length === 0) {
        missing.push(expected);
      } else if (cols.length > 1) {
        ambiguous.push(expected + ' (columns ' + cols.join(', ') + ')');
      } else {
        resolved[expected] = cols[0];
      }
    }

    if (missing.length > 0 || ambiguous.length > 0) {
      var parts = ['Schema validation failed for sheet "' + sheet.getName() + '".'];
      if (missing.length > 0) {
        parts.push('Missing headers: ' + missing.join('; ') + '.');
      }
      if (ambiguous.length > 0) {
        parts.push('Ambiguous duplicate headers: ' + ambiguous.join('; ') + '.');
      }
      throw new Error(parts.join(' '));
    }

    return {
      map: resolved,
      rawHeaders: rawHeaders.map(function (h) { return String(h); })
    };
  }

  /**
   * Gets the Form Responses sheet and validates all 14 required headers.
   * @return {{ sheet: GoogleAppsScript.Spreadsheet.Sheet, colMap: Object<string, number> }}
   */
  function getValidatedFormResponsesSheet() {
    var ss = getSpreadsheet();
    var sheet = ss.getSheetByName(CONFIG.SHEETS.FORM_RESPONSES);
    if (!sheet) {
      throw new Error('Required sheet "' + CONFIG.SHEETS.FORM_RESPONSES + '" was not found.');
    }
    var headerInfo = buildHeaderMap(sheet, getRequiredFormHeaders());
    return { sheet: sheet, colMap: headerInfo.map };
  }

  /**
   * Ensures a managed auxiliary sheet exists with its expected headers.
   * Never touches Form Responses.
   * @param {string} sheetName
   * @param {string[]} headers
   * @return {{ sheet: GoogleAppsScript.Spreadsheet.Sheet, colMap: Object<string, number> }}
   */
  function ensureManagedSheet(sheetName, headers) {
    if (sheetName === CONFIG.SHEETS.FORM_RESPONSES) {
      throw new Error('Refusing to auto-create or modify Form Responses sheet.');
    }
    var ss = getSpreadsheet();
    var sheet = ss.getSheetByName(sheetName);
    if (!sheet) {
      sheet = ss.insertSheet(sheetName);
      sheet.getRange(1, 1, 1, headers.length).setValues([headers]);
      sheet.setFrozenRows(1);
    } else if (sheet.getLastRow() === 0) {
      sheet.getRange(1, 1, 1, headers.length).setValues([headers]);
      sheet.setFrozenRows(1);
    }
    var headerInfo = buildHeaderMap(sheet, headers);
    return { sheet: sheet, colMap: headerInfo.map };
  }

  /**
   * Safely extracts a Google Drive File ID from a Drive URL, or returns '' if unextractable.
   * @param {string} url
   * @return {string}
   */
  function extractDriveFileIdFromUrl(url) {
    var str = normalizeCellText_(url);
    if (!str) return '';
    var patterns = [
      /\/file\/d\/([A-Za-z0-9_-]{10,})/,
      /[?&]id=([A-Za-z0-9_-]{10,})/,
      /\/d\/([A-Za-z0-9_-]{10,})/
    ];
    for (var i = 0; i < patterns.length; i++) {
      var m = str.match(patterns[i]);
      if (m && m[1]) return m[1];
    }
    return '';
  }

  /**
   * Safely and idempotently migrates an existing legacy Certificate Registry sheet to the canonical schema:
   * - Creates a full timestamped backup sheet before mutating anything.
   * - Renames mapped legacy headers in-place without touching row data.
   * - Preserves additional legacy columns (e.g. Mobile Number, Response Row).
   * - Appends missing canonical columns without creating duplicates.
   * - Safely extracts PDF File ID from existing Drive URLs and derives Source Row Key from
   *   Email + KTU ID + Batch ID (only when blank and all 3 fields exist).
   * - Never invents historical values, never overwrites existing data, never modifies Form Responses.
   * @return {Object} migration report
   */
  function migrateCertificateRegistrySchema() {
    var ss = getSpreadsheet();
    var sheet = ss.getSheetByName(CONFIG.SHEETS.REGISTRY);
    if (!sheet || sheet.getLastRow() === 0 || sheet.getLastColumn() === 0) {
      return {
        migrated: false,
        alreadyCanonical: false,
        reason: 'Certificate Registry sheet does not exist yet or is empty.',
        backupSheetName: null,
        renamedHeaders: [],
        addedHeaders: [],
        preservedExtraHeaders: [],
        rowsScanned: 0,
        pdfFileIdsExtracted: 0,
        sourceRowKeysDerived: 0,
        warnings: []
      };
    }

    var lock = LockService.getScriptLock();
    lock.waitLock(CONFIG.LOCK_WAIT_MS);
    try {
      var lastCol = sheet.getLastColumn();
      var rawHeaders = sheet.getRange(1, 1, 1, lastCol).getValues()[0];
      var normalizedHeaders = rawHeaders.map(function (h) { return normalizeHeader_(h); });

      var canonicalSet = {};
      CONFIG.REGISTRY_HEADERS.forEach(function (h) { canonicalSet[normalizeHeader_(h)] = h; });

      var legacyMap = {};
      Object.keys(CONFIG.LEGACY_REGISTRY_HEADER_MAP).forEach(function (legacyName) {
        legacyMap[normalizeHeader_(legacyName)] = CONFIG.LEGACY_REGISTRY_HEADER_MAP[legacyName];
      });

      var existingNormSet = {};
      normalizedHeaders.forEach(function (nh) {
        if (nh) existingNormSet[nh] = true;
      });

      var renames = [];
      var targetAfterRename = {};

      for (var c = 0; c < normalizedHeaders.length; c++) {
        var nh = normalizedHeaders[c];
        if (!nh) continue;
        if (legacyMap[nh]) {
          var targetCanonical = legacyMap[nh];
          var targetNorm = normalizeHeader_(targetCanonical);
          if (existingNormSet[targetNorm] || targetAfterRename[targetNorm]) {
            throw new Error(
              'Ambiguous Certificate Registry migration: both legacy header "' +
              rawHeaders[c] + '" and canonical header "' + targetCanonical + '" exist.'
            );
          }
          renames.push({ col: c + 1, from: String(rawHeaders[c]), to: targetCanonical });
          targetAfterRename[targetNorm] = true;
        } else {
          targetAfterRename[nh] = true;
        }
      }

      var columnsToAdd = [];
      CONFIG.REGISTRY_HEADERS.forEach(function (canonicalHeader) {
        var norm = normalizeHeader_(canonicalHeader);
        if (!targetAfterRename[norm]) {
          columnsToAdd.push(canonicalHeader);
        }
      });

      var preservedExtraHeaders = [];
      normalizedHeaders.forEach(function (nh, idx) {
        if (!nh) return;
        var mapped = legacyMap[nh] ? normalizeHeader_(legacyMap[nh]) : nh;
        if (!canonicalSet[mapped]) {
          preservedExtraHeaders.push(String(rawHeaders[idx]));
        }
      });

      var dataRowsCount = Math.max(0, sheet.getLastRow() - 1);

      // Idempotent short-circuit: already canonical
      if (renames.length === 0 && columnsToAdd.length === 0) {
        buildHeaderMap(sheet, CONFIG.REGISTRY_HEADERS);
        return {
          migrated: false,
          alreadyCanonical: true,
          backupSheetName: null,
          renamedHeaders: [],
          addedHeaders: [],
          preservedExtraHeaders: preservedExtraHeaders,
          rowsScanned: dataRowsCount,
          pdfFileIdsExtracted: 0,
          sourceRowKeysDerived: 0,
          warnings: []
        };
      }

      // 1. Create full backup sheet before modifying Certificate Registry
      var backupStamp = Utilities.formatDate(new Date(), CONFIG.TIMEZONE, 'yyyyMMdd_HHmmss');
      var backupName = CONFIG.SHEETS.REGISTRY + ' Backup ' + backupStamp;
      var suffix = 1;
      while (ss.getSheetByName(backupName)) {
        backupName = CONFIG.SHEETS.REGISTRY + ' Backup ' + backupStamp + '_' + (suffix++);
      }
      var backupSheet = sheet.copyTo(ss);
      backupSheet.setName(backupName);

      // 2. Rename legacy headers in-place (preserves all existing column data)
      for (var r = 0; r < renames.length; r++) {
        sheet.getRange(1, renames[r].col).setValue(renames[r].to);
      }

      // 3. Append missing canonical headers to Row 1 (no duplicates)
      if (columnsToAdd.length > 0) {
        sheet.getRange(1, lastCol + 1, 1, columnsToAdd.length).setValues([columnsToAdd]);
      }

      // 4. Validate resulting canonical headers
      var ctx = buildHeaderMap(sheet, CONFIG.REGISTRY_HEADERS);

      // 5. Safe non-destructive backfill for existing rows (PDF File ID & Source Row Key only)
      var pdfFileIdsExtracted = 0;
      var sourceRowKeysDerived = 0;
      var warnings = [];

      if (dataRowsCount > 0) {
        var newLastCol = sheet.getLastColumn();
        var values = sheet.getRange(2, 1, dataRowsCount, newLastCol).getValues();

        var pdfUrlCol = ctx.map['PDF URL'];
        var pdfFileIdCol = ctx.map['PDF File ID'];
        var emailCol = ctx.map['Email'];
        var ktuCol = ctx.map['KTU ID'];
        var batchCol = ctx.map['Batch ID'];
        var sourceKeyCol = ctx.map['Source Row Key'];
        var validityCol = ctx.map['Validity Status'];

        for (var i = 0; i < values.length; i++) {
          var rowVals = values[i];
          var sheetRow = i + 2;

          var existingPdfId = normalizeCellText_(rowVals[pdfFileIdCol - 1]);
          var pdfUrl = normalizeCellText_(rowVals[pdfUrlCol - 1]);
          if (!existingPdfId && pdfUrl) {
            var extractedId = extractDriveFileIdFromUrl(pdfUrl);
            if (extractedId) {
              sheet.getRange(sheetRow, pdfFileIdCol).setValue(extractedId);
              pdfFileIdsExtracted++;
            }
          }

          var existingSourceKey = normalizeCellText_(rowVals[sourceKeyCol - 1]);
          if (!existingSourceKey) {
            var email = normalizeCellText_(rowVals[emailCol - 1]);
            var ktuId = normalizeCellText_(rowVals[ktuCol - 1]);
            var batchId = normalizeCellText_(rowVals[batchCol - 1]);
            if (email && ktuId && batchId) {
              sheet.getRange(sheetRow, sourceKeyCol).setValue(buildSourceRowKey(email, ktuId, batchId));
              sourceRowKeysDerived++;
            }
          }

          var validity = normalizeCellText_(rowVals[validityCol - 1]);
          if (validity && validity !== CONFIG.VALIDITY_STATUS.ACTIVE && validity !== CONFIG.VALIDITY_STATUS.REVOKED) {
            warnings.push('Row ' + sheetRow + ' has non-canonical Validity Status "' + validity + '" (preserved untouched).');
          }
        }
      }

      return {
        migrated: true,
        alreadyCanonical: false,
        backupSheetName: backupName,
        renamedHeaders: renames,
        addedHeaders: columnsToAdd,
        preservedExtraHeaders: preservedExtraHeaders,
        rowsScanned: dataRowsCount,
        pdfFileIdsExtracted: pdfFileIdsExtracted,
        sourceRowKeysDerived: sourceRowKeysDerived,
        warnings: warnings
      };
    } finally {
      lock.releaseLock();
    }
  }

  /**
   * Initializes all managed auxiliary sheets, safely migrates legacy Certificate Registry if present,
   * and validates Form Responses (14 exact headers, untouched).
   * @return {Object}
   */
  function initializeSheets() {
    getValidatedFormResponsesSheet();
    var migrationReport = migrateCertificateRegistrySchema();
    ensureManagedSheet(CONFIG.SHEETS.REGISTRY, CONFIG.REGISTRY_HEADERS);
    ensureManagedSheet(CONFIG.SHEETS.AUDIT_LOG, CONFIG.AUDIT_HEADERS);
    ensureManagedSheet(CONFIG.SHEETS.ADMIN_NOTES, CONFIG.ADMIN_NOTES_HEADERS);
    return {
      valid: true,
      formHeadersCount: getRequiredFormHeaders().length,
      migration: migrationReport,
      sheetsReady: [
        CONFIG.SHEETS.FORM_RESPONSES,
        CONFIG.SHEETS.REGISTRY,
        CONFIG.SHEETS.AUDIT_LOG,
        CONFIG.SHEETS.ADMIN_NOTES
      ]
    };
  }

  /**
   * Maps a raw Form Responses row array into a structured participant object.
   * @param {Array} rowValues
   * @param {Object<string, number>} colMap
   * @param {number} rowNumber 1-based sheet row
   * @return {Object}
   */
  function mapFormRow_(rowValues, colMap, rowNumber) {
    var H = CONFIG.FORM_HEADERS;
    var get = function (header) {
      return rowValues[colMap[header] - 1];
    };
    var email = normalizeCellText_(get(H.EMAIL));
    var name = normalizeCellText_(get(H.NAME));
    var ktuId = normalizeCellText_(get(H.KTU_ID)).toUpperCase();
    var batchId = normalizeCellText_(get(H.BATCH_ID));
    var approval = normalizeCellText_(get(H.APPROVAL_STATUS)) || CONFIG.APPROVAL_STATUS.PENDING;
    var genStatus = normalizeCellText_(get(H.GENERATION_STATUS)) || CONFIG.GENERATION_STATUS.NOT_GENERATED;

    return {
      rowNumber: rowNumber,
      sourceRowKey: buildSourceRowKey(email, ktuId, batchId),
      timestamp: get(H.TIMESTAMP) instanceof Date ? formatIsoTimestamp(get(H.TIMESTAMP)) : normalizeCellText_(get(H.TIMESTAMP)),
      email: email,
      name: name,
      ktuId: ktuId,
      mobile: normalizeCellText_(get(H.MOBILE)),
      batchId: batchId,
      evidenceUrl: normalizeCellText_(get(H.EVIDENCE)),
      approvalStatus: approval,
      certificateNumber: normalizeCellText_(get(H.CERT_NUMBER)),
      dateOfIssue: get(H.DATE_OF_ISSUE) instanceof Date ? formatIssueDate(get(H.DATE_OF_ISSUE)) : normalizeCellText_(get(H.DATE_OF_ISSUE)),
      pdfUrl: normalizeCellText_(get(H.PDF_URL)),
      generationStatus: genStatus,
      generatedAt: get(H.GENERATED_AT) instanceof Date ? formatIsoTimestamp(get(H.GENERATED_AT)) : normalizeCellText_(get(H.GENERATED_AT)),
      lastError: normalizeCellText_(get(H.LAST_ERROR))
    };
  }

  /**
   * Reads all participant rows from Form Responses.
   * @return {Object[]}
   */
  function getAllParticipants() {
    var ctx = getValidatedFormResponsesSheet();
    var lastRow = ctx.sheet.getLastRow();
    if (lastRow < 2) return [];
    var lastCol = ctx.sheet.getLastColumn();
    var values = ctx.sheet.getRange(2, 1, lastRow - 1, lastCol).getValues();
    var results = [];
    for (var i = 0; i < values.length; i++) {
      var row = values[i];
      var hasAnyContent = row.some(function (cell) {
        return normalizeCellText_(cell) !== '';
      });
      if (!hasAnyContent) continue;
      results.push(mapFormRow_(row, ctx.colMap, i + 2));
    }
    return results;
  }

  /**
   * Reads a single participant by 1-based row number in Form Responses.
   * @param {number} rowNumber
   * @return {Object}
   */
  function getParticipantByRow(rowNumber) {
    if (!rowNumber || rowNumber < 2) {
      throw new Error('Invalid Form Responses row number: ' + rowNumber);
    }
    var ctx = getValidatedFormResponsesSheet();
    if (rowNumber > ctx.sheet.getLastRow()) {
      throw new Error('Participant row not found: ' + rowNumber);
    }
    var row = ctx.sheet.getRange(rowNumber, 1, 1, ctx.sheet.getLastColumn()).getValues()[0];
    return mapFormRow_(row, ctx.colMap, rowNumber);
  }

  /**
   * Updates specific header-named fields on a Form Responses row without touching other columns.
   * @param {number} rowNumber 1-based row index
   * @param {Object<string, *>} updates map of exact Form Responses header -> value
   */
  function updateParticipantFields(rowNumber, updates) {
    var ctx = getValidatedFormResponsesSheet();
    var keys = Object.keys(updates);
    for (var i = 0; i < keys.length; i++) {
      var header = keys[i];
      var col = ctx.colMap[header];
      if (!col) {
        throw new Error('Attempted to update unknown Form Responses header: ' + header);
      }
      ctx.sheet.getRange(rowNumber, col).setValue(updates[header]);
    }
  }

  /**
   * Maps a Certificate Registry row into an object.
   * @param {Array} rowValues
   * @param {Object<string, number>} colMap
   * @param {number} rowNumber
   * @return {Object}
   */
  function mapRegistryRow_(rowValues, colMap, rowNumber) {
    var get = function (h) {
      var val = rowValues[colMap[h] - 1];
      if (val instanceof Date) {
        return h === 'Issue Date' ? formatIssueDate(val) : formatIsoTimestamp(val);
      }
      return normalizeCellText_(val);
    };
    return {
      rowNumber: rowNumber,
      certificateNumber: get('Certificate Number'),
      verificationToken: get('Verification Token'),
      participantName: get('Participant Name'),
      ktuId: get('KTU ID'),
      batchId: get('Batch ID'),
      email: get('Email'),
      issueDate: get('Issue Date'),
      pdfFileId: get('PDF File ID'),
      pdfUrl: get('PDF URL'),
      validityStatus: get('Validity Status'),
      emailStatus: get('Email Status'),
      generatedAt: get('Generated At'),
      generatedBy: get('Generated By'),
      revokedAt: get('Revoked At'),
      revokedBy: get('Revoked By'),
      revocationReason: get('Revocation Reason'),
      sourceRowKey: get('Source Row Key')
    };
  }

  /**
   * Reads all Certificate Registry entries.
   * @return {Object[]}
   */
  function getAllRegistryEntries() {
    var ctx = ensureManagedSheet(CONFIG.SHEETS.REGISTRY, CONFIG.REGISTRY_HEADERS);
    var lastRow = ctx.sheet.getLastRow();
    if (lastRow < 2) return [];
    var values = ctx.sheet.getRange(2, 1, lastRow - 1, ctx.sheet.getLastColumn()).getValues();
    var entries = [];
    for (var i = 0; i < values.length; i++) {
      var certNo = normalizeCellText_(values[i][ctx.colMap['Certificate Number'] - 1]);
      if (!certNo) continue;
      entries.push(mapRegistryRow_(values[i], ctx.colMap, i + 2));
    }
    return entries;
  }

  /**
   * Finds a Certificate Registry entry by Certificate Number.
   * @param {string} certNumber
   * @return {Object|null}
   */
  function findRegistryByCertNumber(certNumber) {
    var target = normalizeCellText_(certNumber);
    if (!target) return null;
    var entries = getAllRegistryEntries();
    for (var i = 0; i < entries.length; i++) {
      if (entries[i].certificateNumber === target) {
        return entries[i];
      }
    }
    return null;
  }

  /**
   * Finds an ACTIVE Certificate Registry entry by Source Row Key.
   * @param {string} sourceRowKey
   * @return {Object|null}
   */
  function findActiveRegistryBySourceKey(sourceRowKey) {
    if (!sourceRowKey) return null;
    var entries = getAllRegistryEntries();
    for (var i = 0; i < entries.length; i++) {
      if (entries[i].sourceRowKey === sourceRowKey && entries[i].validityStatus === CONFIG.VALIDITY_STATUS.ACTIVE) {
        return entries[i];
      }
    }
    return null;
  }

  /**
   * Appends a new Certificate Registry record using header-based ordering.
   * @param {Object} record
   */
  function appendRegistryEntry(record) {
    var ctx = ensureManagedSheet(CONFIG.SHEETS.REGISTRY, CONFIG.REGISTRY_HEADERS);
    var lastCol = ctx.sheet.getLastColumn();
    var row = new Array(lastCol);
    for (var i = 0; i < lastCol; i++) row[i] = '';

    var mapping = {
      'Certificate Number': record.certificateNumber || '',
      'Verification Token': record.verificationToken || '',
      'Participant Name': record.participantName || '',
      'KTU ID': record.ktuId || '',
      'Batch ID': record.batchId || '',
      'Email': record.email || '',
      'Issue Date': record.issueDate || '',
      'PDF File ID': record.pdfFileId || '',
      'PDF URL': record.pdfUrl || '',
      'Validity Status': record.validityStatus || CONFIG.VALIDITY_STATUS.ACTIVE,
      'Email Status': record.emailStatus || CONFIG.EMAIL_STATUS.PENDING,
      'Generated At': record.generatedAt || formatIsoTimestamp(),
      'Generated By': record.generatedBy || '',
      'Revoked At': record.revokedAt || '',
      'Revoked By': record.revokedBy || '',
      'Revocation Reason': record.revocationReason || '',
      'Source Row Key': record.sourceRowKey || ''
    };

    Object.keys(mapping).forEach(function (header) {
      row[ctx.colMap[header] - 1] = mapping[header];
    });
    ctx.sheet.appendRow(row);
  }

  /**
   * Updates specific fields on a Certificate Registry row.
   * @param {number} rowNumber
   * @param {Object<string, *>} updates
   */
  function updateRegistryFields(rowNumber, updates) {
    var ctx = ensureManagedSheet(CONFIG.SHEETS.REGISTRY, CONFIG.REGISTRY_HEADERS);
    Object.keys(updates).forEach(function (header) {
      var col = ctx.colMap[header];
      if (!col) {
        throw new Error('Unknown Certificate Registry header: ' + header);
      }
      ctx.sheet.getRange(rowNumber, col).setValue(updates[header]);
    });
  }

  /**
   * Reads all Admin Notes indexed by Source Row Key (latest note wins).
   * @return {Object<string, { note: string, updatedAt: string, updatedBy: string }>}
   */
  function getAdminNotesMap() {
    var ctx = ensureManagedSheet(CONFIG.SHEETS.ADMIN_NOTES, CONFIG.ADMIN_NOTES_HEADERS);
    var lastRow = ctx.sheet.getLastRow();
    var map = {};
    if (lastRow < 2) return map;
    var values = ctx.sheet.getRange(2, 1, lastRow - 1, ctx.sheet.getLastColumn()).getValues();
    for (var i = 0; i < values.length; i++) {
      var key = normalizeCellText_(values[i][ctx.colMap['Source Row Key'] - 1]);
      if (!key) continue;
      map[key] = {
        note: normalizeCellText_(values[i][ctx.colMap['Note'] - 1]),
        updatedAt: normalizeCellText_(values[i][ctx.colMap['Updated At'] - 1]),
        updatedBy: normalizeCellText_(values[i][ctx.colMap['Updated By'] - 1])
      };
    }
    return map;
  }

  /**
   * Saves an internal administrative note for a participant without modifying Form Responses.
   * @param {string} sourceRowKey
   * @param {string} note
   * @param {string} actor
   */
  function saveAdminNote(sourceRowKey, note, actor) {
    var ctx = ensureManagedSheet(CONFIG.SHEETS.ADMIN_NOTES, CONFIG.ADMIN_NOTES_HEADERS);
    var lastCol = ctx.sheet.getLastColumn();
    var row = new Array(lastCol);
    for (var i = 0; i < lastCol; i++) row[i] = '';
    row[ctx.colMap['Source Row Key'] - 1] = sourceRowKey;
    row[ctx.colMap['Updated At'] - 1] = formatIsoTimestamp();
    row[ctx.colMap['Updated By'] - 1] = actor || 'SYSTEM';
    row[ctx.colMap['Note'] - 1] = normalizeCellText_(note);
    ctx.sheet.appendRow(row);
  }

  /**
   * Appends a sanitized audit row to Audit Log.
   * @param {Object} entry
   */
  function appendAuditRow(entry) {
    var ctx = ensureManagedSheet(CONFIG.SHEETS.AUDIT_LOG, CONFIG.AUDIT_HEADERS);
    var lastCol = ctx.sheet.getLastColumn();
    var row = new Array(lastCol);
    for (var i = 0; i < lastCol; i++) row[i] = '';
    row[ctx.colMap['Timestamp'] - 1] = entry.timestamp || formatIsoTimestamp();
    row[ctx.colMap['Actor'] - 1] = entry.actor || 'SYSTEM';
    row[ctx.colMap['Action'] - 1] = entry.action || '';
    row[ctx.colMap['Participant Reference'] - 1] = entry.participantRef || '';
    row[ctx.colMap['Certificate Number'] - 1] = entry.certificateNumber || '';
    row[ctx.colMap['Batch'] - 1] = entry.batch || '';
    row[ctx.colMap['Status'] - 1] = entry.status || '';
    row[ctx.colMap['Details'] - 1] = entry.details || '';
    ctx.sheet.appendRow(row);
  }

  return {
    getSpreadsheet: getSpreadsheet,
    buildHeaderMap: buildHeaderMap,
    getValidatedFormResponsesSheet: getValidatedFormResponsesSheet,
    ensureManagedSheet: ensureManagedSheet,
    extractDriveFileIdFromUrl: extractDriveFileIdFromUrl,
    migrateCertificateRegistrySchema: migrateCertificateRegistrySchema,
    initializeSheets: initializeSheets,
    getAllParticipants: getAllParticipants,
    getParticipantByRow: getParticipantByRow,
    updateParticipantFields: updateParticipantFields,
    getAllRegistryEntries: getAllRegistryEntries,
    findRegistryByCertNumber: findRegistryByCertNumber,
    findActiveRegistryBySourceKey: findActiveRegistryBySourceKey,
    appendRegistryEntry: appendRegistryEntry,
    updateRegistryFields: updateRegistryFields,
    getAdminNotesMap: getAdminNotesMap,
    saveAdminNote: saveAdminNote,
    appendAuditRow: appendAuditRow
  };
})();
