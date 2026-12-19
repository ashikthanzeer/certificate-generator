/**
 * PdfTemplateService.gs
 * Pure-JavaScript PDF incremental-update stamper for Certificate Format - One Page.pdf.
 * Zero external libraries, zero Drive API conversion, zero temporary files.
 * Preserves 100% of the authoritative PDF design (A4 landscape, triple navy border,
 * logos, signatures, typography) while stamping dynamic fields and a razor-sharp 1-bit QR XObject.
 */

var PdfTemplateService = (function () {
  // Exact A4 landscape layout coordinates (in PDF points, origin bottom-left)
  // measured directly from templates/Certificate Format - One Page.pdf (MediaBox 841.75 x 595.5 pt)
  var LAYOUT = {
    CENTER_X: 420.875,
    BAR_BG_RGB: '0.917647 0.945098 0.972549', // #EAF1F8
    NAVY_RGB: '0.105882 0.211765 0.364706',   // #1B365D
    GREEN_RGB: '0.082353 0.450980 0.278431',  // #157347
    GRAY_RGB: '0.266667 0.266667 0.266667',   // #444444
    WHITE_RGB: '1 1 1',

    CERT_NO: { coverX: 40.5, coverY: 527.5, coverW: 260.0, coverH: 12.2, textX: 43.525, textY: 531.22, fontSize: 9.5 },
    ISSUE_DATE: { coverX: 610.0, coverY: 527.5, coverW: 191.5, coverH: 12.2, rightX: 798.22, textY: 531.22, fontSize: 9.5 },
    NAME: { coverX: 60.0, coverY: 308.0, coverW: 722.0, coverH: 22.0, textY: 312.88, fontSize: 16, minFontSize: 11.5, maxWidth: 680 },
    KTU: { coverX: 200.0, coverY: 287.5, coverW: 442.0, coverH: 17.0, textY: 292.38, fontSize: 12 },
    QR: { coverX: 350.0, coverY: 77.5, coverW: 102.0, coverH: 100.5, x: 354.0, y: 80.5, size: 94.0 }
  };

  // Approximate character width ratios (em units) for standard PDF Type1 fonts
  function estimateTextWidth_(text, fontSize, style) {
    var str = String(text || '');
    var wide = 'MW@%#';
    var narrow = "ilIjtfr1.,:;!'|()[] ";
    var sum = 0;
    var baseFactor = style === 'times-bold' ? 0.56 : style === 'helv-bold' ? 0.57 : 0.53;
    for (var i = 0; i < str.length; i++) {
      var ch = str.charAt(i);
      if (ch === ' ') sum += 0.28;
      else if (wide.indexOf(ch) !== -1) sum += 0.86;
      else if (narrow.indexOf(ch) !== -1) sum += 0.30;
      else if (ch >= 'A' && ch <= 'Z') sum += baseFactor + 0.12;
      else sum += baseFactor;
    }
    return sum * fontSize;
  }

  /**
   * Escapes a string for PDF literal string syntax (...) using WinAnsi-safe ASCII characters.
   * @param {string} text
   * @return {string}
   */
  function escapePdfString_(text) {
    return String(text === null || text === undefined ? '' : text)
      .replace(/[^\x20-\x7E]/g, ' ')
      .replace(/\\/g, '\\\\')
      .replace(/\(/g, '\\(')
      .replace(/\)/g, '\\)');
  }

  /**
   * Converts unsigned byte array (0..255) to Latin-1 binary string.
   * @param {number[]} bytes
   * @return {string}
   */
  function signedBytesToLatin1_(signedBytes) {
    var chunks = [];
    var chunkSize = 8192;
    for (var i = 0; i < signedBytes.length; i += chunkSize) {
      var end = Math.min(i + chunkSize, signedBytes.length);
      var chars = new Array(end - i);
      for (var j = i; j < end; j++) {
        var b = signedBytes[j];
        chars[j - i] = String.fromCharCode(b < 0 ? b + 256 : b);
      }
      chunks.push(chars.join(''));
    }
    return chunks.join('');
  }

  /**
   * Converts a Latin-1 binary string back into signed bytes (-128..127) for Utilities.newBlob().
   * @param {string} str
   * @return {number[]}
   */
  function latin1ToSignedBytes_(str) {
    var out = new Array(str.length);
    for (var i = 0; i < str.length; i++) {
      var code = str.charCodeAt(i) & 0xff;
      out[i] = code > 127 ? code - 256 : code;
    }
    return out;
  }

  /**
   * Builds raw 1-bit grayscale packed image bytes for a QR boolean matrix (1=white, 0=black).
   * @param {boolean[][]} matrix
   * @param {number} quietZone
   * @return {{ width: number, height: number, rawLatin1: string }}
   */
  function buildQrImageStream_(matrix, quietZone) {
    var border = quietZone !== undefined ? quietZone : 2;
    var modCount = matrix.length;
    var size = modCount + border * 2;
    var rowBytes = Math.ceil(size / 8);
    var chars = [];

    for (var y = 0; y < size; y++) {
      var my = y - border;
      for (var byteCol = 0; byteCol < rowBytes; byteCol++) {
        var packed = 0;
        for (var bit = 0; bit < 8; bit++) {
          var x = byteCol * 8 + bit;
          var isWhite = 1;
          if (x < size) {
            var mx = x - border;
            if (my >= 0 && my < modCount && mx >= 0 && mx < modCount && matrix[my][mx]) {
              isWhite = 0; // dark module = black
            }
          }
          packed = (packed << 1) | isWhite;
        }
        chars.push(String.fromCharCode(packed));
      }
    }

    return {
      width: size,
      height: size,
      rawLatin1: chars.join('')
    };
  }

  /**
   * Formats a 10-digit zero-padded xref byte offset.
   * @param {number} offset
   * @return {string}
   */
  function padOffset_(offset) {
    var s = String(offset);
    while (s.length < 10) s = '0' + s;
    return s;
  }

  /**
   * Finds the matching closing ">>" index for a PDF dictionary starting at startIdx ("<<").
   * @param {string} str
   * @param {number} startIdx
   * @return {number} index just past the closing ">>", or -1 if unbalanced
   */
  function findBalancedDictEnd_(str, startIdx) {
    var depth = 0;
    for (var i = startIdx; i < str.length - 1; i++) {
      var c0 = str.charCodeAt(i);
      var c1 = str.charCodeAt(i + 1);
      if (c0 === 0x3c && c1 === 0x3c) { // <<
        depth++;
        i++;
      } else if (c0 === 0x3e && c1 === 0x3e) { // >>
        depth--;
        i++;
        if (depth === 0) return i + 1;
      }
    }
    return -1;
  }

  /**
   * Finds a PDF indirect object's balanced dictionary body by object ID.
   * @param {string} pdfStr
   * @param {number} objId
   * @return {string|null}
   */
  function readObjectDict_(pdfStr, objId) {
    var re = new RegExp('\\b' + objId + '\\s+0\\s+obj\\s*<<');
    var m = re.exec(pdfStr);
    if (!m) return null;
    var dictStart = m.index + m[0].length - 2;
    var dictEnd = findBalancedDictEnd_(pdfStr, dictStart);
    if (dictEnd === -1) return null;
    return pdfStr.slice(dictStart, dictEnd);
  }

  /**
   * Locates Page 1's object ID and full balanced dictionary (handles nested inline dicts).
   * @param {string} pdfStr
   * @return {{ objId: number, dict: string }|null}
   */
  function findFirstPageObject_(pdfStr) {
    var objRe = /\b(\d+)\s+0\s+obj\s*<</g;
    var m;
    while ((m = objRe.exec(pdfStr)) !== null) {
      var dictStart = m.index + m[0].length - 2;
      var dictEnd = findBalancedDictEnd_(pdfStr, dictStart);
      if (dictEnd === -1) continue;
      var dict = pdfStr.slice(dictStart, dictEnd);
      if (/\/Type\s*\/Page\b(?!s)/.test(dict)) {
        return { objId: parseInt(m[1], 10), dict: dict };
      }
    }
    return null;
  }

  /**
   * Extracts a named sub-dictionary entry from a PDF dictionary (supports BOTH inline <<...>> and indirect N 0 R).
   * @param {string} dict
   * @param {string} keyName e.g. 'Resources', 'Font', 'XObject'
   * @return {{ kind: 'indirect'|'inline'|'missing', objId?: number, start?: number, end?: number, dict?: string }}
   */
  function findDictEntry_(dict, keyName) {
    var refRe = new RegExp('\\/' + keyName + '\\s+(\\d+)\\s+0\\s+R\\b');
    var refMatch = refRe.exec(dict);
    if (refMatch) {
      return { kind: 'indirect', objId: parseInt(refMatch[1], 10) };
    }
    var inlineRe = new RegExp('\\/' + keyName + '\\s*<<');
    var inlineMatch = inlineRe.exec(dict);
    if (inlineMatch) {
      var start = inlineMatch.index + inlineMatch[0].length - 2;
      var end = findBalancedDictEnd_(dict, start);
      if (end !== -1) {
        return { kind: 'inline', start: start, end: end, dict: dict.slice(start, end) };
      }
    }
    return { kind: 'missing' };
  }

  /**
   * Stamps dynamic participant fields and a freshly generated QR code onto a copy of the
   * authoritative PDF template via a standards-compliant PDF incremental update.
   * Supports both indirect (Google Docs / PDF.js) and inline (Microsoft Word) /Resources, /Font, and /XObject dicts.
   * @param {GoogleAppsScript.Base.Blob} templatePdfBlob
   * @param {{
   *   certificateNumber: string,
   *   dateOfIssue: string,
   *   participantName: string,
   *   ktuId: string,
   *   verifyUrl: string
   * }} payload
   * @return {GoogleAppsScript.Base.Blob}
   */
  function populatePdfTemplate(templatePdfBlob, payload) {
    if (!templatePdfBlob) throw new Error('PDF template blob is required.');
    if (!payload || !payload.certificateNumber || !payload.dateOfIssue || !payload.participantName || !payload.ktuId || !payload.verifyUrl) {
      throw new Error('Missing required certificate fields for PDF template stamping.');
    }

    var baseLatin1 = signedBytesToLatin1_(templatePdfBlob.getBytes());
    if (baseLatin1.indexOf('%PDF-') !== 0) {
      throw new Error('Template file is not a valid PDF (missing %PDF- header).');
    }

    // 1. Parse final startxref and trailer dictionary
    var startXrefMatches = baseLatin1.match(/startxref\s+(\d+)\s+%%EOF/g);
    if (!startXrefMatches || startXrefMatches.length === 0) {
      throw new Error('PDF template is missing a standard startxref / %%EOF trailer.');
    }
    var lastStartXrefBlock = startXrefMatches[startXrefMatches.length - 1];
    var prevStartXref = parseInt(lastStartXrefBlock.match(/startxref\s+(\d+)/)[1], 10);

    var trailerIdx = baseLatin1.lastIndexOf('trailer');
    if (trailerIdx === -1) {
      throw new Error('PDF template uses an unsupported xref-only structure without a trailer dictionary.');
    }
    var trailerChunk = baseLatin1.slice(trailerIdx);
    var sizeMatch = trailerChunk.match(/\/Size\s+(\d+)/);
    var rootMatch = trailerChunk.match(/\/Root\s+(\d+\s+\d+\s+R)/);
    if (!sizeMatch || !rootMatch) {
      throw new Error('Could not parse /Size and /Root from PDF template trailer.');
    }
    var nextObjId = parseInt(sizeMatch[1], 10);
    var rootRef = rootMatch[1];

    // 2. Locate Page 1 object (supports nested inline /Resources, /Font, and /XObject dicts)
    var pageInfo = findFirstPageObject_(baseLatin1);
    if (!pageInfo) {
      throw new Error('Could not locate Page 1 object in PDF template.');
    }
    var pageObjId = pageInfo.objId;
    var pageDict = pageInfo.dict;

    var resEntry = findDictEntry_(pageDict, 'Resources');
    if (resEntry.kind === 'missing') {
      throw new Error('Could not locate /Resources dictionary on Page 1.');
    }
    var resObjId = resEntry.kind === 'indirect' ? resEntry.objId : null;
    var resDict = resEntry.kind === 'indirect' ? readObjectDict_(baseLatin1, resObjId) : resEntry.dict;
    if (!resDict) {
      throw new Error('Could not read /Resources dictionary for Page 1.');
    }

    var fontEntry = findDictEntry_(resDict, 'Font');
    var fontObjId = fontEntry.kind === 'indirect' ? fontEntry.objId : null;
    var fontDict = fontEntry.kind === 'indirect' ? readObjectDict_(baseLatin1, fontObjId) : (fontEntry.kind === 'inline' ? fontEntry.dict : null);

    // 3. Allocate new object IDs for standard fonts, QR 1-bit XObject, and overlay content stream
    var fontHelvId = nextObjId++;
    var fontHelvBId = nextObjId++;
    var fontTimesBId = nextObjId++;
    var qrImgId = nextObjId++;
    var overlayStreamId = nextObjId++;
    var newSize = nextObjId;

    // 4. Generate QR 1-bit image stream directly from QrCodeService matrix
    var qrMatrix = QrCodeService.generateMatrix(payload.verifyUrl);
    var qrImg = buildQrImageStream_(qrMatrix, 2);

    // 5. Build overlay content stream
    var certText = 'Certificate No.: ' + payload.certificateNumber;
    var dateText = 'Date of Issue: ' + payload.dateOfIssue;
    var dateWidth = estimateTextWidth_(dateText, LAYOUT.ISSUE_DATE.fontSize, 'helv-bold');
    var dateX = Math.max(LAYOUT.ISSUE_DATE.coverX + 4, LAYOUT.ISSUE_DATE.rightX - dateWidth);

    var nameFontSize = LAYOUT.NAME.fontSize;
    var nameWidth = estimateTextWidth_(payload.participantName, nameFontSize, 'times-bold');
    while (nameWidth > LAYOUT.NAME.maxWidth && nameFontSize > LAYOUT.NAME.minFontSize) {
      nameFontSize -= 0.5;
      nameWidth = estimateTextWidth_(payload.participantName, nameFontSize, 'times-bold');
    }
    var nameX = LAYOUT.CENTER_X - nameWidth / 2;

    var ktuPrefix = 'Register No.: ';
    var ktuPrefixW = estimateTextWidth_(ktuPrefix, LAYOUT.KTU.fontSize, 'helv');
    var ktuValW = estimateTextWidth_(payload.ktuId, LAYOUT.KTU.fontSize, 'helv-bold');
    var ktuStartX = LAYOUT.CENTER_X - (ktuPrefixW + ktuValW) / 2;

    var ops = [
      'q',
      // Cover Certificate No. area with top-bar #EAF1F8 and draw value
      LAYOUT.BAR_BG_RGB + ' rg',
      [LAYOUT.CERT_NO.coverX, LAYOUT.CERT_NO.coverY, LAYOUT.CERT_NO.coverW, LAYOUT.CERT_NO.coverH].join(' ') + ' re f',
      LAYOUT.NAVY_RGB + ' rg',
      'BT /FHelvB ' + LAYOUT.CERT_NO.fontSize + ' Tf ' + LAYOUT.CERT_NO.textX.toFixed(2) + ' ' + LAYOUT.CERT_NO.textY.toFixed(3) + ' Td (' + escapePdfString_(certText) + ') Tj ET',

      // Cover Date of Issue area with top-bar #EAF1F8 and draw right-aligned value
      LAYOUT.BAR_BG_RGB + ' rg',
      [LAYOUT.ISSUE_DATE.coverX, LAYOUT.ISSUE_DATE.coverY, LAYOUT.ISSUE_DATE.coverW, LAYOUT.ISSUE_DATE.coverH].join(' ') + ' re f',
      LAYOUT.NAVY_RGB + ' rg',
      'BT /FHelvB ' + LAYOUT.ISSUE_DATE.fontSize + ' Tf ' + dateX.toFixed(2) + ' ' + LAYOUT.ISSUE_DATE.textY.toFixed(3) + ' Td (' + escapePdfString_(dateText) + ') Tj ET',

      // Cover Participant Name area with white and draw centered serif bold name
      LAYOUT.WHITE_RGB + ' rg',
      [LAYOUT.NAME.coverX, LAYOUT.NAME.coverY, LAYOUT.NAME.coverW, LAYOUT.NAME.coverH].join(' ') + ' re f',
      LAYOUT.GREEN_RGB + ' rg',
      'BT /FTimesB ' + nameFontSize.toFixed(1) + ' Tf ' + nameX.toFixed(2) + ' ' + LAYOUT.NAME.textY.toFixed(3) + ' Td (' + escapePdfString_(payload.participantName) + ') Tj ET',

      // Cover Register No. area with white and draw centered label + KTU ID
      LAYOUT.WHITE_RGB + ' rg',
      [LAYOUT.KTU.coverX, LAYOUT.KTU.coverY, LAYOUT.KTU.coverW, LAYOUT.KTU.coverH].join(' ') + ' re f',
      LAYOUT.GRAY_RGB + ' rg',
      'BT /FHelv ' + LAYOUT.KTU.fontSize + ' Tf ' + ktuStartX.toFixed(2) + ' ' + LAYOUT.KTU.textY.toFixed(3) + ' Td (' + escapePdfString_(ktuPrefix) + ') Tj ET',
      LAYOUT.NAVY_RGB + ' rg',
      'BT /FHelvB ' + LAYOUT.KTU.fontSize + ' Tf ' + (ktuStartX + ktuPrefixW).toFixed(2) + ' ' + LAYOUT.KTU.textY.toFixed(3) + ' Td (' + escapePdfString_(payload.ktuId) + ') Tj ET',

      // Cover placeholder QR image with white and draw crisp 1-bit QR Image XObject
      LAYOUT.WHITE_RGB + ' rg',
      [LAYOUT.QR.coverX, LAYOUT.QR.coverY, LAYOUT.QR.coverW, LAYOUT.QR.coverH].join(' ') + ' re f',
      'q ' + LAYOUT.QR.size + ' 0 0 ' + LAYOUT.QR.size + ' ' + LAYOUT.QR.x + ' ' + LAYOUT.QR.y + ' cm /ImQR Do Q',
      'Q'
    ].join('\n');

    // 6. Build updated Page, Resources, Font, and XObject dictionaries (handling inline OR indirect)
    var updatedPageDict = pageDict;
    if (/\/Contents\s*\[/.test(updatedPageDict)) {
      updatedPageDict = updatedPageDict.replace(/(\/Contents\s*\[[^\]]*)\]/, '$1 ' + overlayStreamId + ' 0 R]');
    } else if (/\/Contents\s+\d+\s+\d+\s+R/.test(updatedPageDict)) {
      updatedPageDict = updatedPageDict.replace(/(\/Contents\s+)(\d+\s+\d+\s+R)/, '$1[$2 ' + overlayStreamId + ' 0 R]');
    } else {
      throw new Error('Could not locate /Contents entry on Page 1.');
    }

    var fontAdditions = ' /FHelv ' + fontHelvId + ' 0 R /FHelvB ' + fontHelvBId + ' 0 R /FTimesB ' + fontTimesBId + ' 0 R ';
    var updatedResDict = resDict;
    var updatedFontDict = null;

    if (fontEntry.kind === 'indirect') {
      updatedFontDict = fontDict.replace(/>>\s*$/, fontAdditions + '>>');
    } else if (fontEntry.kind === 'inline') {
      var newInlineFont = fontEntry.dict.replace(/>>\s*$/, fontAdditions + '>>');
      updatedResDict = updatedResDict.slice(0, fontEntry.start) + newInlineFont + updatedResDict.slice(fontEntry.end);
    } else {
      updatedResDict = updatedResDict.replace(/>>\s*$/, ' /Font<<' + fontAdditions + '>>>>');
    }

    var xobjEntry = findDictEntry_(updatedResDict, 'XObject');
    var updatedXobjDict = null;
    var xobjObjId = null;
    if (xobjEntry.kind === 'indirect') {
      xobjObjId = xobjEntry.objId;
      var origXobj = readObjectDict_(baseLatin1, xobjObjId);
      updatedXobjDict = origXobj ? origXobj.replace(/>>\s*$/, ' /ImQR ' + qrImgId + ' 0 R >>') : null;
    } else if (xobjEntry.kind === 'inline') {
      var newInlineXobj = xobjEntry.dict.replace(/>>\s*$/, ' /ImQR ' + qrImgId + ' 0 R >>');
      updatedResDict = updatedResDict.slice(0, xobjEntry.start) + newInlineXobj + updatedResDict.slice(xobjEntry.end);
    } else {
      updatedResDict = updatedResDict.replace(/>>\s*$/, ' /XObject<</ImQR ' + qrImgId + ' 0 R>>>>');
    }

    if (resEntry.kind === 'inline') {
      var refreshedResEntry = findDictEntry_(updatedPageDict, 'Resources');
      updatedPageDict = updatedPageDict.slice(0, refreshedResEntry.start) + updatedResDict + updatedPageDict.slice(refreshedResEntry.end);
    }

    // 7. Assemble incremental update bytes with exact xref offsets
    var appendParts = [];
    var currentOffset = baseLatin1.length;
    if (baseLatin1.charAt(baseLatin1.length - 1) !== '\n') {
      appendParts.push('\n');
      currentOffset += 1;
    }

    var xrefEntries = [];
    function appendObj(id, body) {
      xrefEntries.push({ id: id, offset: currentOffset });
      var chunk = id + ' 0 obj\n' + body + '\nendobj\n';
      appendParts.push(chunk);
      currentOffset += chunk.length;
    }

    appendObj(pageObjId, updatedPageDict);
    if (resEntry.kind === 'indirect') {
      appendObj(resObjId, updatedResDict);
    }
    if (fontEntry.kind === 'indirect' && updatedFontDict) {
      appendObj(fontObjId, updatedFontDict);
    }
    if (xobjEntry.kind === 'indirect' && updatedXobjDict) {
      appendObj(xobjObjId, updatedXobjDict);
    }
    appendObj(fontHelvId, '<</Type/Font/Subtype/Type1/BaseFont/Helvetica/Encoding/WinAnsiEncoding>>');
    appendObj(fontHelvBId, '<</Type/Font/Subtype/Type1/BaseFont/Helvetica-Bold/Encoding/WinAnsiEncoding>>');
    appendObj(fontTimesBId, '<</Type/Font/Subtype/Type1/BaseFont/Times-Bold/Encoding/WinAnsiEncoding>>');
    appendObj(
      qrImgId,
      '<</Type/XObject/Subtype/Image/Width ' + qrImg.width +
      '/Height ' + qrImg.height +
      '/ColorSpace/DeviceGray/BitsPerComponent 1/Interpolate false/Length ' + qrImg.rawLatin1.length +
      '>>\nstream\n' + qrImg.rawLatin1 + '\nendstream'
    );
    appendObj(
      overlayStreamId,
      '<</Length ' + ops.length + '>>\nstream\n' + ops + '\nendstream'
    );

    // Sort xref entries by object id and emit standard incremental xref subsections
    xrefEntries.sort(function (a, b) { return a.id - b.id; });
    var xrefOffset = currentOffset;
    var xrefLines = ['xref'];
    for (var i = 0; i < xrefEntries.length; i++) {
      xrefLines.push(xrefEntries[i].id + ' 1');
      xrefLines.push(padOffset_(xrefEntries[i].offset) + ' 00000 n ');
    }
    xrefLines.push('trailer');
    xrefLines.push('<< /Size ' + newSize + ' /Root ' + rootRef + ' /Prev ' + prevStartXref + ' >>');
    xrefLines.push('startxref');
    xrefLines.push(String(xrefOffset));
    xrefLines.push('%%EOF\n');

    var finalLatin1 = baseLatin1 + appendParts.join('') + xrefLines.join('\n');
    var safeName = payload.certificateNumber.replace(/\//g, '_') + '.pdf';
    return Utilities.newBlob(latin1ToSignedBytes_(finalLatin1), 'application/pdf', safeName);
  }

  return {
    populatePdfTemplate: populatePdfTemplate
  };
})();
