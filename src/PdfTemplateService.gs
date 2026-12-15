/**
 * PdfTemplateService.gs
 * Pure-JavaScript PDF incremental-update stamper for Certificate Format - One Page.pdf.
 * Zero external libraries, zero Drive API conversion, zero temporary files.
 * Preserves 100% of the authoritative PDF design (A4 landscape, triple navy border,
 * logos, signatures, typography) while stamping dynamic fields and a razor-sharp 1-bit QR XObject.
 */

var PdfTemplateService = (function () {
  // Exact A4 landscape layout coordinates (in PDF points, origin bottom-left)
  // measured directly from Certificate Format - One Page.pdf (MediaBox 841.89 x 595.30 pt)
  var LAYOUT = {
    CENTER_X: 420.945,
    BAR_BG_RGB: '0.917647 0.945098 0.972549', // #EAF1F8
    NAVY_RGB: '0.105882 0.211765 0.364706',   // #1B365D
    GREEN_RGB: '0.082353 0.450980 0.278431',  // #157347
    GRAY_RGB: '0.266667 0.266667 0.266667',   // #444444
    WHITE_RGB: '1 1 1',

    CERT_NO: { coverX: 40.5, coverY: 528.0, coverW: 260.0, coverH: 13.0, textX: 43.8, textY: 531.203, fontSize: 9.5 },
    ISSUE_DATE: { coverX: 610.0, coverY: 528.0, coverW: 191.5, coverH: 13.0, rightX: 798.0, textY: 531.203, fontSize: 9.5 },
    NAME: { coverX: 60.0, coverY: 318.0, coverW: 722.0, coverH: 22.0, textY: 323.353, fontSize: 16, minFontSize: 11.5, maxWidth: 680 },
    KTU: { coverX: 200.0, coverY: 299.5, coverW: 442.0, coverH: 17.5, textY: 304.453, fontSize: 12 },
    QR: { coverX: 361.0, coverY: 94.0, coverW: 80.5, coverH: 79.0, x: 364.2, y: 96.5, size: 74.0 }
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
   * Stamps dynamic participant fields and a freshly generated QR code onto a copy of the
   * authoritative PDF template via a standards-compliant PDF incremental update.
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

    // 2. Locate Page 1 object (strictly bounded within a single obj..endobj block)
    var pageMatch = baseLatin1.match(/\b(\d+)\s+0\s+obj\s*(<<(?:(?!endobj)[\s\S])*?\/Type\s*\/Page\b(?!s)(?:(?!endobj)[\s\S])*?>>)\s*endobj/);
    if (!pageMatch) {
      throw new Error('Could not locate Page 1 object in PDF template.');
    }
    var pageObjId = parseInt(pageMatch[1], 10);
    var pageDict = pageMatch[2];

    var resRefMatch = pageDict.match(/\/Resources\s+(\d+)\s+0\s+R/);
    if (!resRefMatch) {
      throw new Error('Could not locate /Resources indirect reference on Page 1.');
    }
    var resObjId = parseInt(resRefMatch[1], 10);
    var resObjRegex = new RegExp('\\b' + resObjId + '\\s+0\\s+obj\\s*(<<(?:(?!endobj)[\\s\\S])*?>>)\\s*endobj');
    var resMatch = baseLatin1.match(resObjRegex);
    if (!resMatch) {
      throw new Error('Could not locate Resources object ' + resObjId + ' in PDF template.');
    }
    var resDict = resMatch[1];

    var fontRefMatch = resDict.match(/\/Font\s+(\d+)\s+0\s+R/);
    if (!fontRefMatch) {
      throw new Error('Could not locate /Font indirect reference inside Resources object.');
    }
    var fontObjId = parseInt(fontRefMatch[1], 10);
    var fontObjRegex = new RegExp('\\b' + fontObjId + '\\s+0\\s+obj\\s*(<<(?:(?!endobj)[\\s\\S])*?>>)\\s*endobj');
    var fontMatch = baseLatin1.match(fontObjRegex);
    if (!fontMatch) {
      throw new Error('Could not locate Font dictionary object ' + fontObjId + ' in PDF template.');
    }
    var fontDict = fontMatch[1];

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

    // 6. Build updated Page, Resources, and Font dictionaries
    var updatedPageDict = pageDict;
    if (/\/Contents\s*\[/.test(updatedPageDict)) {
      updatedPageDict = updatedPageDict.replace(/(\/Contents\s*\[[^\]]*)\]/, '$1 ' + overlayStreamId + ' 0 R]');
    } else if (/\/Contents\s+\d+\s+\d+\s+R/.test(updatedPageDict)) {
      updatedPageDict = updatedPageDict.replace(/(\/Contents\s+)(\d+\s+\d+\s+R)/, '$1[$2 ' + overlayStreamId + ' 0 R]');
    } else {
      throw new Error('Could not locate /Contents entry on Page 1.');
    }

    var updatedResDict = resDict;
    if (/\/XObject\s*<</.test(updatedResDict)) {
      updatedResDict = updatedResDict.replace(/(\/XObject\s*<<)/, '$1/ImQR ' + qrImgId + ' 0 R ');
    } else {
      updatedResDict = updatedResDict.replace(/>>\s*$/, '/XObject<</ImQR ' + qrImgId + ' 0 R>>>>');
    }

    var updatedFontDict = fontDict.replace(
      />>\s*$/,
      ' /FHelv ' + fontHelvId + ' 0 R /FHelvB ' + fontHelvBId + ' 0 R /FTimesB ' + fontTimesBId + ' 0 R >>'
    );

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
    appendObj(resObjId, updatedResDict);
    appendObj(fontObjId, updatedFontDict);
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
