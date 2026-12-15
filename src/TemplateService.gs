/**
 * TemplateService.gs
 * Direct OOXML (.docx ZIP) population of the authoritative Certificate Format.docx template.
 * Preserves page size (A4 landscape), triple border, tables, fonts, logos, signatures, and QR anchor.
 */

var TemplateService = (function () {
  /**
   * Escapes XML special characters so arbitrary participant names cannot corrupt word/document.xml.
   * @param {string} value
   * @return {string}
   */
  function escapeXml(value) {
    return String(value === null || value === undefined ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&apos;');
  }

  /**
   * Populates a working copy of the DOCX template Blob in memory without modifying the source file.
   * @param {GoogleAppsScript.Base.Blob} templateDocxBlob
   * @param {{
   *   certificateNumber: string,
   *   dateOfIssue: string,
   *   participantName: string,
   *   ktuId: string,
   *   qrPngBlob: GoogleAppsScript.Base.Blob
   * }} payload
   * @return {GoogleAppsScript.Base.Blob} populated .docx Blob
   */
  function populateDocxTemplate(templateDocxBlob, payload) {
    if (!templateDocxBlob) {
      throw new Error('DOCX template blob is required.');
    }
    if (!payload || !payload.certificateNumber || !payload.dateOfIssue || !payload.participantName || !payload.ktuId) {
      throw new Error('Missing required certificate fields for template population.');
    }
    if (!payload.qrPngBlob) {
      throw new Error('QR code PNG blob is required for template population.');
    }

    // Apps Script Utilities.unzip requires application/zip MIME type
    var zipInput = templateDocxBlob.copyBlob().setContentType('application/zip');
    var entries = Utilities.unzip(zipInput);

    var foundDocumentXml = false;
    var foundQrImage = false;
    var updatedEntries = [];

    var P = CONFIG.TEMPLATE_PLACEHOLDERS;

    for (var i = 0; i < entries.length; i++) {
      var entry = entries[i];
      var entryName = entry.getName();

      if (entryName === 'word/document.xml') {
        foundDocumentXml = true;
        var xml = entry.getDataAsString('UTF-8');

        // Fail fast if any authoritative placeholder is missing from the template
        var requiredPlaceholders = [P.CERT_NUMBER, P.DATE_OF_ISSUE, P.PARTICIPANT_NAME, P.KTU_ID];
        var missing = requiredPlaceholders.filter(function (ph) {
          return xml.indexOf(ph) === -1;
        });
        if (missing.length > 0) {
          throw new Error('DOCX template is missing expected placeholders: ' + missing.join(', '));
        }

        xml = xml.split(P.CERT_NUMBER).join(escapeXml(payload.certificateNumber));
        xml = xml.split(P.DATE_OF_ISSUE).join(escapeXml(payload.dateOfIssue));
        xml = xml.split(P.PARTICIPANT_NAME).join(escapeXml(payload.participantName));
        xml = xml.split(P.KTU_ID).join(escapeXml(payload.ktuId));

        updatedEntries.push(Utilities.newBlob(xml, 'application/xml', entryName));
      } else if (entryName === P.QR_MEDIA_PATH) {
        foundQrImage = true;
        var qrReplacement = payload.qrPngBlob.copyBlob().setName(entryName).setContentType('image/png');
        updatedEntries.push(qrReplacement);
      } else {
        updatedEntries.push(entry);
      }
    }

    if (!foundDocumentXml) {
      throw new Error(
        'Invalid DOCX template: word/document.xml not found (file="' +
        templateDocxBlob.getName() + '", mime="' + templateDocxBlob.getContentType() +
        '", zipEntries=' + entries.length + '). If using a PDF template, ensure latest code is pushed via clasp.'
      );
    }
    if (!foundQrImage) {
      throw new Error('Invalid DOCX template: QR placeholder image (' + P.QR_MEDIA_PATH + ') not found.');
    }

    var safeName = payload.certificateNumber.replace(/\//g, '_') + '.docx';
    var zipped = Utilities.zip(updatedEntries, safeName);
    zipped.setContentType('application/vnd.openxmlformats-officedocument.wordprocessingml.document');
    return zipped;
  }

  return {
    escapeXml: escapeXml,
    populateDocxTemplate: populateDocxTemplate
  };
})();
