/**
 * scripts/build-gdocs-template.js
 * Generates a Google-Docs-compatible variant of Certificate Format.docx:
 *  - Leaves the original Certificate Format.docx 100% untouched.
 *  - Replaces Word-only <w:pgBorders> (stripped by Google Docs) with a crisp double-framed
 *    navy (#1B365D) outer border table that Google Docs preserves during PDF export.
 *  - Normalizes Table 1 width (18910 -> 15250 twips) so it never overflows the frame.
 *  - Converts the 3 floating wp:anchor images (CET crest, IIC logo, QR code) to centered
 *    wp:inline drawings inside their exact table cells for deterministic Google Docs placement.
 *  - Preserves all fixed text, fonts, colors, sizes, signatures, logos, and all 4 dynamic placeholders.
 */

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { unzipBuffer } = require('../tests/gas-mocks');

// Minimal CRC32 + ZIP writer (identical to tests/gas-mocks.js)
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function zipEntries(entries) {
  const localParts = [];
  const cdParts = [];
  let offset = 0;
  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, 'utf8');
    const rawBuf = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(entry.data);
    const compBuf = zlib.deflateRawSync(rawBuf);
    const crc = crc32(rawBuf);

    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4);
    lh.writeUInt16LE(8, 8);
    lh.writeUInt32LE(crc, 14);
    lh.writeUInt32LE(compBuf.length, 18);
    lh.writeUInt32LE(rawBuf.length, 22);
    lh.writeUInt16LE(nameBuf.length, 26);
    localParts.push(lh, nameBuf, compBuf);

    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(20, 4);
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(8, 10);
    cd.writeUInt32LE(crc, 16);
    cd.writeUInt32LE(compBuf.length, 20);
    cd.writeUInt32LE(rawBuf.length, 24);
    cd.writeUInt16LE(nameBuf.length, 28);
    cd.writeUInt32LE(offset, 42);
    cdParts.push(cd, nameBuf);

    offset += lh.length + nameBuf.length + compBuf.length;
  }
  const cdBuf = Buffer.concat(cdParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...localParts, cdBuf, eocd]);
}

function makeInlineDrawing(rId, cx, cy, docPrId, name) {
  return (
    '<w:drawing>' +
      '<wp:inline distT="0" distB="0" distL="0" distR="0">' +
        `<wp:extent cx="${cx}" cy="${cy}"/>` +
        '<wp:effectExtent l="0" t="0" r="0" b="0"/>' +
        `<wp:docPr id="${docPrId}" name="${name}"/>` +
        '<wp:cNvGraphicFramePr><a:graphicFrameLocks xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" noChangeAspect="1"/></wp:cNvGraphicFramePr>' +
        '<a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">' +
          '<a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">' +
            '<pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture">' +
              `<pic:nvPicPr><pic:cNvPr id="0" name="${name}"/><pic:cNvPicPr><a:picLocks noChangeAspect="1" noChangeArrowheads="1"/></pic:cNvPicPr></pic:nvPicPr>` +
              `<pic:blipFill><a:blip r:embed="${rId}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>` +
              `<pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr>` +
            '</pic:pic>' +
          '</a:graphicData>' +
        '</a:graphic>' +
      '</wp:inline>' +
    '</w:drawing>'
  );
}

function build() {
  const repoRoot = path.resolve(__dirname, '..');
  const srcPath = path.join(repoRoot, 'Certificate Format.docx');
  const outDir = path.join(repoRoot, 'templates');
  const outPath = path.join(outDir, 'Certificate Format - Google Docs Compatible.docx');

  const srcBuf = fs.readFileSync(srcPath);
  const entries = unzipBuffer(srcBuf);

  const updatedEntries = entries.map((entry) => {
    if (entry.name !== 'word/document.xml') {
      return entry;
    }

    let xml = entry.data.toString('utf8');
    const bodyMatch = xml.match(/<w:body>([\s\S]*)<\/w:body>/);
    if (!bodyMatch) throw new Error('Missing <w:body> in document.xml');

    const fullBody = bodyMatch[1];
    const sectMatch = fullBody.match(/<w:sectPr[\s\S]*<\/w:sectPr>/);
    if (!sectMatch) throw new Error('Missing <w:sectPr> in document.xml');

    // Keep everything up to the end of Table 3 (trim empty trailing tab paragraphs that would push page 2)
    const innerBeforeSect = fullBody.replace(sectMatch[0], '');
    const lastTblEnd = innerBeforeSect.lastIndexOf('</w:tbl>') + '</w:tbl>'.length;
    let contentXml = innerBeforeSect.slice(0, lastTblEnd);

    // 1. Normalize Table 1 width from 18910 -> 15250 twips so it fits cleanly inside the double border frame
    contentXml = contentXml
      .replace('<w:tblW w:w="18910" w:type="dxa"/>', '<w:tblW w:w="15250" w:type="dxa"/>')
      .replace(
        '<w:tblGrid><w:gridCol w:w="4558"/><w:gridCol w:w="9269"/><w:gridCol w:w="5083"/></w:tblGrid>',
        '<w:tblGrid><w:gridCol w:w="2800"/><w:gridCol w:w="9650"/><w:gridCol w:w="2800"/></w:tblGrid>'
      )
      .replace('<w:tcW w:w="4558" w:type="dxa"/>', '<w:tcW w:w="2800" w:type="dxa"/>')
      .replace('<w:tcW w:w="9269" w:type="dxa"/>', '<w:tcW w:w="9650" w:type="dxa"/>')
      .replace('<w:tcW w:w="5083" w:type="dxa"/>', '<w:tcW w:w="2800" w:type="dxa"/>');

    // Clean up leading spaces/hanging indent on CET title that was compensating for floating logo offset
    contentXml = contentXml
      .replace('<w:ind w:hanging="1556"/>', '')
      .replace('<w:t xml:space="preserve">                          </w:t>', '<w:t></w:t>');

    // 2. Convert the 3 wp:anchor drawings (CET crest rId8, IIC logo rId9, QR code rId11) to centered wp:inline
    const anchorDrawings = [...contentXml.matchAll(/<w:drawing><wp:anchor[\s\S]*?<\/wp:anchor><\/w:drawing>/g)];
    for (const m of anchorDrawings) {
      const raw = m[0];
      const embedMatch = raw.match(/r:embed="(rId\d+)"/);
      const extMatch = raw.match(/<wp:extent cx="(\d+)" cy="(\d+)"/);
      if (!embedMatch || !extMatch) continue;
      const rId = embedMatch[1];
      const cx = extMatch[1];
      const cy = extMatch[2];
      const label = rId === 'rId8' ? 'CET Crest' : rId === 'rId9' ? 'IIC Logo' : 'Verification QR Code';
      const docPrId = rId === 'rId8' ? '101' : rId === 'rId9' ? '102' : '103';
      contentXml = contentXml.replace(raw, makeInlineDrawing(rId, cx, cy, docPrId, label));
    }

    // Center the QR code paragraph in Table 3 center cell
    contentXml = contentXml.replace(
      /(<w:tc><w:tcPr><w:tcW w:w="5080" w:type="dxa"\/><\/w:tcPr><w:p\b[^>]*><w:pPr>[\s\S]*?)<w:jc w:val="both"\/>/,
      '$1<w:jc w:val="center"/>'
    );

    // Tiny spacer paragraph required by OOXML after a table inside a cell/body
    const tinyPara = '<w:p><w:pPr><w:spacing w:before="0" w:after="0" w:line="20" w:lineRule="exact"/><w:rPr><w:sz w:val="2"/><w:szCs w:val="2"/></w:rPr></w:pPr></w:p>';

    // 3. Wrap content in a double-framed navy (#1B365D) table border (preserved by Google Docs PDF export)
    const innerFrame =
      '<w:tbl>' +
        '<w:tblPr>' +
          '<w:tblW w:w="15650" w:type="dxa"/>' +
          '<w:jc w:val="center"/>' +
          '<w:tblBorders>' +
            '<w:top w:val="single" w:sz="10" w:space="0" w:color="1B365D"/>' +
            '<w:left w:val="single" w:sz="10" w:space="0" w:color="1B365D"/>' +
            '<w:bottom w:val="single" w:sz="10" w:space="0" w:color="1B365D"/>' +
            '<w:right w:val="single" w:sz="10" w:space="0" w:color="1B365D"/>' +
          '</w:tblBorders>' +
          '<w:tblCellMar><w:top w:w="140" w:type="dxa"/><w:left w:w="180" w:type="dxa"/><w:bottom w:w="120" w:type="dxa"/><w:right w:w="180" w:type="dxa"/></w:tblCellMar>' +
          '<w:tblLayout w:type="fixed"/>' +
        '</w:tblPr>' +
        '<w:tblGrid><w:gridCol w:w="15650"/></w:tblGrid>' +
        '<w:tr><w:tc>' +
          '<w:tcPr><w:tcW w:w="15650" w:type="dxa"/></w:tcPr>' +
          contentXml +
          tinyPara +
        '</w:tc></w:tr>' +
      '</w:tbl>';

    const outerFrame =
      '<w:tbl>' +
        '<w:tblPr>' +
          '<w:tblW w:w="15950" w:type="dxa"/>' +
          '<w:jc w:val="center"/>' +
          '<w:tblBorders>' +
            '<w:top w:val="single" w:sz="24" w:space="0" w:color="1B365D"/>' +
            '<w:left w:val="single" w:sz="24" w:space="0" w:color="1B365D"/>' +
            '<w:bottom w:val="single" w:sz="24" w:space="0" w:color="1B365D"/>' +
            '<w:right w:val="single" w:sz="24" w:space="0" w:color="1B365D"/>' +
          '</w:tblBorders>' +
          '<w:tblCellMar><w:top w:w="60" w:type="dxa"/><w:left w:w="60" w:type="dxa"/><w:bottom w:w="60" w:type="dxa"/><w:right w:w="60" w:type="dxa"/></w:tblCellMar>' +
          '<w:tblLayout w:type="fixed"/>' +
        '</w:tblPr>' +
        '<w:tblGrid><w:gridCol w:w="15950"/></w:tblGrid>' +
        '<w:tr><w:tc>' +
          '<w:tcPr><w:tcW w:w="15950" w:type="dxa"/></w:tcPr>' +
          innerFrame +
          tinyPara +
        '</w:tc></w:tr>' +
      '</w:tbl>';

    // 4. Update section margins to 400 twips top/bottom, 440 twips left/right (A4 landscape 16834x11909 preserved)
    // and remove Word-only <w:pgBorders> so Word and Google Docs render the exact same double-framed border.
    const newSectPr =
      '<w:sectPr>' +
        '<w:pgSz w:w="16834" w:h="11909" w:orient="landscape"/>' +
        '<w:pgMar w:top="400" w:right="440" w:bottom="400" w:left="440" w:header="360" w:footer="360" w:gutter="0"/>' +
        '<w:cols w:space="720"/>' +
        '<w:docGrid w:linePitch="360"/>' +
      '</w:sectPr>';

    const newXml = xml.replace(/<w:body>[\s\S]*<\/w:body>/, `<w:body>${outerFrame}${tinyPara}${newSectPr}</w:body>`);
    return { name: entry.name, data: Buffer.from(newXml, 'utf8') };
  });

  if (!fs.existsSync(outDir)) fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(outPath, zipEntries(updatedEntries));
  console.log('Generated Google-Docs-compatible template at:', outPath);
}

build();
