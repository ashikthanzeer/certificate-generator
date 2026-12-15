/**
 * DriveService.gs
 * Manages Drive folder hierarchy, untouched template loading, DOCX-to-PDF conversion,
 * temporary file cleanup, and batch-organized PDF storage.
 */

var DriveService = (function () {
  /**
   * Finds or creates a named child folder inside a parent Drive folder.
   * @param {GoogleAppsScript.Drive.Folder} parentFolder
   * @param {string} folderName
   * @return {GoogleAppsScript.Drive.Folder}
   */
  function getOrCreateSubfolder_(parentFolder, folderName) {
    var iter = parentFolder.getFoldersByName(folderName);
    if (iter.hasNext()) {
      return iter.next();
    }
    return parentFolder.createFolder(folderName);
  }

  /**
   * Provisions the recommended Drive directory tree under the configured ROOT_FOLDER_ID
   * (or creates it in My Drive if rootFolderId is omitted) and saves folder IDs to Script Properties.
   * @param {string=} parentFolderId
   * @return {Object}
   */
  function setupDriveFolders(parentFolderId) {
    var parent = parentFolderId
      ? DriveApp.getFolderById(parentFolderId)
      : DriveApp.getRootFolder();

    var rootFolder = getOrCreateSubfolder_(parent, CONFIG.DRIVE_FOLDERS.ROOT_NAME);
    var templatesFolder = getOrCreateSubfolder_(rootFolder, CONFIG.DRIVE_FOLDERS.TEMPLATES);
    var generatedFolder = getOrCreateSubfolder_(rootFolder, CONFIG.DRIVE_FOLDERS.GENERATED);
    var batch1Folder = getOrCreateSubfolder_(generatedFolder, CONFIG.BATCHES.BATCH_1);
    var batch2Folder = getOrCreateSubfolder_(generatedFolder, CONFIG.BATCHES.BATCH_2);
    var logsFolder = getOrCreateSubfolder_(rootFolder, CONFIG.DRIVE_FOLDERS.LOGS);

    setScriptProp(CONFIG.PROP_KEYS.ROOT_FOLDER_ID, rootFolder.getId());
    setScriptProp(CONFIG.PROP_KEYS.BATCH_1_FOLDER_ID, batch1Folder.getId());
    setScriptProp(CONFIG.PROP_KEYS.BATCH_2_FOLDER_ID, batch2Folder.getId());

    return {
      rootFolderId: rootFolder.getId(),
      templatesFolderId: templatesFolder.getId(),
      generatedFolderId: generatedFolder.getId(),
      batch1FolderId: batch1Folder.getId(),
      batch2FolderId: batch2Folder.getId(),
      logsFolderId: logsFolder.getId()
    };
  }

  /**
   * Resolves the target Drive folder for a given supported Batch ID.
   * @param {string} batchId
   * @return {GoogleAppsScript.Drive.Folder}
   */
  function getBatchFolder(batchId) {
    if (!isValidBatchId(batchId)) {
      throw new Error('Unsupported Batch ID for Drive storage: ' + batchId);
    }
    var propKey = batchId === CONFIG.BATCHES.BATCH_1
      ? CONFIG.PROP_KEYS.BATCH_1_FOLDER_ID
      : CONFIG.PROP_KEYS.BATCH_2_FOLDER_ID;
    var folderId = requireScriptProp(propKey);
    return DriveApp.getFolderById(folderId);
  }

  /**
   * Reads the authoritative certificate template file from Drive as a Blob without modifying it.
   * Supports both PDF templates (preferred: Certificate Format - One Page.pdf) and raw DOCX templates.
   * @return {GoogleAppsScript.Base.Blob}
   */
  function getTemplateBlob() {
    var templateFileId = requireScriptProp(CONFIG.PROP_KEYS.TEMPLATE_FILE_ID);
    var file = DriveApp.getFileById(templateFileId);
    var mime = file.getMimeType();
    if (mime === 'application/vnd.google-apps.document') {
      throw new Error(
        'TEMPLATE_FILE_ID points to a Google Doc. Upload Certificate Format - One Page.pdf (recommended) or a raw .docx file.'
      );
    }
    return file.getBlob();
  }

  /**
   * Detects whether a template Blob is a PDF via MIME type, filename, or %PDF- magic bytes.
   * @param {GoogleAppsScript.Base.Blob} blob
   * @return {boolean}
   */
  function isPdfBlob(blob) {
    if (!blob) return false;
    if (blob.getContentType() === 'application/pdf') return true;
    if (/\.pdf$/i.test(blob.getName() || '')) return true;
    var bytes = blob.getBytes();
    return (
      bytes &&
      bytes.length >= 5 &&
      bytes[0] === 0x25 &&
      bytes[1] === 0x50 &&
      bytes[2] === 0x44 &&
      bytes[3] === 0x46 &&
      bytes[4] === 0x2d
    );
  }

  /**
   * Validates and stores an already-rendered PDF Blob directly into the batch's Google Drive folder
   * without any Drive API conversion or temporary files.
   * @param {GoogleAppsScript.Base.Blob} pdfBlob
   * @param {string} pdfFileName
   * @param {string} batchId
   * @return {{ fileId: string, url: string, name: string, sizeBytes: number, mimeType: string }}
   */
  function storePdfBlob(pdfBlob, pdfFileName, batchId) {
    var pdfMeta = validatePdfBlob_(pdfBlob);
    var batchFolder = getBatchFolder(batchId);
    var finalBlob = pdfBlob.copyBlob().setName(pdfFileName).setContentType('application/pdf');
    var pdfFile = batchFolder.createFile(finalBlob);
    return {
      fileId: pdfFile.getId(),
      url: pdfFile.getUrl(),
      name: pdfFile.getName(),
      sizeBytes: pdfMeta.bytesLength,
      mimeType: pdfMeta.mimeType
    };
  }

  /**
   * Builds a clean, collision-free PDF filename for a certificate.
   * @param {string} certificateNumber
   * @param {string} ktuId
   * @return {string}
   */
  function buildPdfFileName(certificateNumber, ktuId) {
    var safeCert = String(certificateNumber || '').replace(/[^A-Za-z0-9_-]/g, '_');
    var safeKtu = String(ktuId || '').replace(/[^A-Za-z0-9_-]/g, '_');
    return safeCert + '_' + safeKtu + '.pdf';
  }

  /**
   * Validates that an exported PDF Blob is non-empty, has application/pdf MIME type,
   * and begins with the %PDF- magic header. Forces immediate materialization of lazy Apps Script blobs.
   * @param {GoogleAppsScript.Base.Blob} blob
   * @return {{ bytesLength: number, mimeType: string }}
   */
  function validatePdfBlob_(blob) {
    if (!blob) {
      throw new Error('PDF export returned a null blob.');
    }
    var bytes = blob.getBytes();
    if (!bytes || bytes.length < 16) {
      throw new Error('Exported PDF is empty or truncated (bytes: ' + (bytes ? bytes.length : 0) + ').');
    }
    // Check %PDF- header (0x25 0x50 0x44 0x46 0x2D)
    if (
      bytes[0] !== 0x25 ||
      bytes[1] !== 0x50 ||
      bytes[2] !== 0x44 ||
      bytes[3] !== 0x46 ||
      bytes[4] !== 0x2d
    ) {
      throw new Error('Exported blob is not a valid PDF document (missing %PDF- signature).');
    }
    var mimeType = blob.getContentType();
    if (mimeType && mimeType !== 'application/pdf') {
      throw new Error('Unexpected exported MIME type: ' + mimeType + ' (expected application/pdf).');
    }
    return { bytesLength: bytes.length, mimeType: 'application/pdf' };
  }

  /**
   * Converts a populated .docx Blob into a validated PDF stored in the batch's Google Drive folder.
   *
   * Strategy (Drive API v3 Server-Side Import -> Verified Google Doc -> Materialized PDF Export):
   *  1. Upload populated .docx to a uniquely named temporary file in the batch folder.
   *  2. Import it server-side into a temporary Google Docs document via Drive.Files.copy()
   *     with mimeType='application/vnd.google-apps.document' and supportsAllDrives=true.
   *  3. Verify the imported file's MIME type is strictly 'application/vnd.google-apps.document'.
   *  4. Export the Google Doc to PDF, immediately materialize & validate (%PDF- header, non-zero size).
   *  5. Save the validated PDF into the batch folder and trash all temporary files in finally.
   *
   * @param {GoogleAppsScript.Base.Blob} populatedDocxBlob
   * @param {string} pdfFileName
   * @param {string} batchId
   * @return {{ fileId: string, url: string, name: string, sizeBytes: number, mimeType: string }}
   */
  function convertAndStorePdf(populatedDocxBlob, pdfFileName, batchId) {
    if (!populatedDocxBlob) {
      throw new Error('Populated DOCX blob is required for PDF conversion.');
    }
    if (typeof Drive === 'undefined' || !Drive.Files || typeof Drive.Files.copy !== 'function') {
      throw new Error(
        'Google Drive API v3 Advanced Service is not enabled. Enable "Drive API (v3)" under Services in Apps Script.'
      );
    }

    var batchFolder = getBatchFolder(batchId);
    var uniqueSuffix = Utilities.getUuid().slice(0, 8);
    var tempBaseName = pdfFileName.replace(/\.pdf$/i, '') + '_tmp_' + uniqueSuffix;
    var tempDocxFile = null;
    var tempGoogleDocId = null;

    try {
      // 1. Upload populated DOCX as a uniquely named temporary file
      var docxUploadBlob = populatedDocxBlob
        .copyBlob()
        .setName(tempBaseName + '.docx')
        .setContentType('application/vnd.openxmlformats-officedocument.wordprocessingml.document');
      tempDocxFile = batchFolder.createFile(docxUploadBlob);

      // 2. Server-side import from Drive DOCX -> temporary Google Docs document (Drive API v3)
      var imported = Drive.Files.copy(
        {
          name: tempBaseName + '_gdoc',
          mimeType: 'application/vnd.google-apps.document',
          parents: [batchFolder.getId()]
        },
        tempDocxFile.getId(),
        {
          supportsAllDrives: true,
          fields: 'id,name,mimeType'
        }
      );

      if (!imported || !imported.id) {
        throw new Error('Drive API v3 DOCX import failed: no file ID returned.');
      }
      tempGoogleDocId = imported.id;

      // 3. Strictly verify the imported file is a native Google Docs document before PDF export
      if (imported.mimeType !== 'application/vnd.google-apps.document') {
        throw new Error(
          'Drive DOCX import did not produce a Google Docs document (actual mimeType: ' +
          (imported.mimeType || 'unknown') + ').'
        );
      }

      // 4. Export Google Doc as PDF and immediately materialize + validate bytes
      var rawPdfBlob = DriveApp.getFileById(tempGoogleDocId).getAs('application/pdf');
      var pdfMeta = validatePdfBlob_(rawPdfBlob);
      rawPdfBlob.setName(pdfFileName);

      // 5. Store validated PDF in the batch folder
      var pdfFile = batchFolder.createFile(rawPdfBlob);

      return {
        fileId: pdfFile.getId(),
        url: pdfFile.getUrl(),
        name: pdfFile.getName(),
        sizeBytes: pdfMeta.bytesLength,
        mimeType: pdfMeta.mimeType
      };
    } finally {
      if (tempDocxFile) {
        try { tempDocxFile.setTrashed(true); } catch (ignore1) {}
      }
      if (tempGoogleDocId) {
        try { DriveApp.getFileById(tempGoogleDocId).setTrashed(true); } catch (ignore2) {}
      }
    }
  }

  /**
   * Fetches an existing PDF Blob from Drive by File ID (used for independent email retries).
   * @param {string} fileId
   * @return {GoogleAppsScript.Base.Blob}
   */
  function getPdfBlobById(fileId) {
    if (!fileId) throw new Error('PDF File ID is required.');
    return DriveApp.getFileById(fileId).getBlob();
  }

  return {
    setupDriveFolders: setupDriveFolders,
    getBatchFolder: getBatchFolder,
    getTemplateBlob: getTemplateBlob,
    isPdfBlob: isPdfBlob,
    buildPdfFileName: buildPdfFileName,
    storePdfBlob: storePdfBlob,
    convertAndStorePdf: convertAndStorePdf,
    getPdfBlobById: getPdfBlobById
  };
})();
