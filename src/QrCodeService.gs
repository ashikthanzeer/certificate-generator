/**
 * QrCodeService.gs
 * Self-contained pure-JavaScript QR Code (ISO/IEC 18004, Byte Mode, EC Level M, Versions 1-14)
 * and PNG Blob generator for Google Apps Script V8.
 * Zero external HTTP calls: verification URLs and tokens never leave Apps Script.
 */

var QrCodeService = (function () {
  // Error Correction Level M block tables for Versions 1..14
  // Each entry: [totalDataCodewords, ecCodewordsPerBlock, group1Blocks, group1DataCW, group2Blocks, group2DataCW]
  var EC_M_TABLE = {
    1:  [16,  10, 1, 16, 0, 0],
    2:  [28,  16, 1, 28, 0, 0],
    3:  [44,  26, 1, 44, 0, 0],
    4:  [64,  18, 2, 32, 0, 0],
    5:  [86,  24, 2, 43, 0, 0],
    6:  [108, 16, 4, 27, 0, 0],
    7:  [124, 18, 4, 31, 0, 0],
    8:  [154, 22, 2, 38, 2, 39],
    9:  [182, 22, 3, 36, 2, 37],
    10: [216, 26, 4, 43, 1, 44],
    11: [254, 30, 1, 50, 4, 51],
    12: [290, 22, 6, 36, 2, 37],
    13: [334, 22, 8, 37, 1, 38],
    14: [365, 24, 4, 40, 5, 41]
  };

  // Alignment pattern center coordinates per version (1..14)
  var ALIGNMENT_POSITIONS = {
    1:  [],
    2:  [6, 18],
    3:  [6, 22],
    4:  [6, 26],
    5:  [6, 30],
    6:  [6, 34],
    7:  [6, 22, 38],
    8:  [6, 24, 42],
    9:  [6, 26, 46],
    10: [6, 28, 50],
    11: [6, 30, 54],
    12: [6, 32, 58],
    13: [6, 34, 62],
    14: [6, 26, 46, 66]
  };

  // Precompute GF(256) exp/log tables (primitive polynomial 0x11d)
  var GF_EXP = new Array(512);
  var GF_LOG = new Array(256);
  (function initGF() {
    var x = 1;
    for (var i = 0; i < 255; i++) {
      GF_EXP[i] = x;
      GF_LOG[x] = i;
      x <<= 1;
      if (x & 0x100) x ^= 0x11d;
    }
    for (var j = 255; j < 512; j++) {
      GF_EXP[j] = GF_EXP[j - 255];
    }
  })();

  function gfMul_(a, b) {
    if (a === 0 || b === 0) return 0;
    return GF_EXP[GF_LOG[a] + GF_LOG[b]];
  }

  function rsGeneratorPoly_(degree) {
    var poly = [1];
    for (var i = 0; i < degree; i++) {
      var next = new Array(poly.length + 1).fill(0);
      var factor = GF_EXP[i];
      for (var j = 0; j < poly.length; j++) {
        next[j] ^= poly[j];
        next[j + 1] ^= gfMul_(poly[j], factor);
      }
      poly = next;
    }
    return poly;
  }

  function rsComputeRemainder_(data, ecLen) {
    var gen = rsGeneratorPoly_(ecLen);
    var res = new Array(ecLen).fill(0);
    for (var i = 0; i < data.length; i++) {
      var factor = data[i] ^ res[0];
      res.shift();
      res.push(0);
      for (var j = 0; j < ecLen; j++) {
        res[j] ^= gfMul_(gen[j + 1], factor);
      }
    }
    return res;
  }

  function utf8Bytes_(str) {
    var bytes = [];
    for (var i = 0; i < str.length; i++) {
      var code = str.charCodeAt(i);
      if (code < 0x80) {
        bytes.push(code);
      } else if (code < 0x800) {
        bytes.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
      } else {
        bytes.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
      }
    }
    return bytes;
  }

  function selectVersion_(byteLength) {
    for (var v = 1; v <= 14; v++) {
      var totalDataCW = EC_M_TABLE[v][0];
      var countBits = v <= 9 ? 8 : 16;
      var requiredBits = 4 + countBits + byteLength * 8;
      if (requiredBits <= totalDataCW * 8) {
        return v;
      }
    }
    throw new Error('QR payload too long (' + byteLength + ' bytes). Max supported is 362 bytes.');
  }

  function encodeDataCodewords_(bytes, version) {
    var totalDataCW = EC_M_TABLE[version][0];
    var totalBits = totalDataCW * 8;
    var bits = [];
    var pushBits = function (val, len) {
      for (var i = len - 1; i >= 0; i--) {
        bits.push((val >>> i) & 1);
      }
    };

    // Byte mode indicator (0100)
    pushBits(0x4, 4);
    // Character count indicator
    pushBits(bytes.length, version <= 9 ? 8 : 16);
    // Data bytes
    for (var i = 0; i < bytes.length; i++) {
      pushBits(bytes[i], 8);
    }
    // Terminator (up to 4 zero bits)
    var termLen = Math.min(4, totalBits - bits.length);
    pushBits(0, termLen);
    // Byte alignment
    while (bits.length % 8 !== 0) bits.push(0);

    var codewords = [];
    for (var b = 0; b < bits.length; b += 8) {
      var cw = 0;
      for (var k = 0; k < 8; k++) cw = (cw << 1) | bits[b + k];
      codewords.push(cw);
    }

    var padBytes = [0xec, 0x11];
    var pIdx = 0;
    while (codewords.length < totalDataCW) {
      codewords.push(padBytes[pIdx % 2]);
      pIdx++;
    }
    return codewords;
  }

  function interleaveBlocks_(dataCW, version) {
    var spec = EC_M_TABLE[version];
    var ecLen = spec[1];
    var g1Count = spec[2];
    var g1DataLen = spec[3];
    var g2Count = spec[4];
    var g2DataLen = spec[5];

    var dataBlocks = [];
    var ecBlocks = [];
    var offset = 0;

    for (var i = 0; i < g1Count; i++) {
      var blk1 = dataCW.slice(offset, offset + g1DataLen);
      offset += g1DataLen;
      dataBlocks.push(blk1);
      ecBlocks.push(rsComputeRemainder_(blk1, ecLen));
    }
    for (var j = 0; j < g2Count; j++) {
      var blk2 = dataCW.slice(offset, offset + g2DataLen);
      offset += g2DataLen;
      dataBlocks.push(blk2);
      ecBlocks.push(rsComputeRemainder_(blk2, ecLen));
    }

    var result = [];
    var maxDataLen = Math.max(g1DataLen, g2DataLen);
    for (var col = 0; col < maxDataLen; col++) {
      for (var b1 = 0; b1 < dataBlocks.length; b1++) {
        if (col < dataBlocks[b1].length) result.push(dataBlocks[b1][col]);
      }
    }
    for (var ecCol = 0; ecCol < ecLen; ecCol++) {
      for (var b2 = 0; b2 < ecBlocks.length; b2++) {
        result.push(ecBlocks[b2][ecCol]);
      }
    }
    return result;
  }

  function createMatrix_(size) {
    var m = new Array(size);
    var f = new Array(size);
    for (var y = 0; y < size; y++) {
      m[y] = new Array(size).fill(false);
      f[y] = new Array(size).fill(false);
    }
    return { modules: m, isFunction: f, size: size };
  }

  function setFunctionModule_(grid, x, y, dark) {
    if (x < 0 || y < 0 || x >= grid.size || y >= grid.size) return;
    grid.modules[y][x] = !!dark;
    grid.isFunction[y][x] = true;
  }

  function drawFinderPattern_(grid, cx, cy) {
    for (var dy = -4; dy <= 4; dy++) {
      for (var dx = -4; dx <= 4; dx++) {
        var dist = Math.max(Math.abs(dx), Math.abs(dy));
        var x = cx + dx;
        var y = cy + dy;
        if (x >= 0 && y >= 0 && x < grid.size && y < grid.size) {
          var dark = dist !== 2 && dist !== 4;
          setFunctionModule_(grid, x, y, dark);
        }
      }
    }
  }

  function drawAlignmentPattern_(grid, cx, cy) {
    for (var dy = -2; dy <= 2; dy++) {
      for (var dx = -2; dx <= 2; dx++) {
        var dist = Math.max(Math.abs(dx), Math.abs(dy));
        setFunctionModule_(grid, cx + dx, cy + dy, dist !== 1);
      }
    }
  }

  function drawVersionBits_(grid, version) {
    if (version < 7) return;
    var rem = version;
    for (var i = 0; i < 12; i++) {
      rem = (rem << 1) ^ ((rem >>> 11) * 0x1f25);
    }
    var bits = (version << 12) | rem;
    for (var k = 0; k < 18; k++) {
      var dark = ((bits >>> k) & 1) !== 0;
      var a = grid.size - 11 + (k % 3);
      var b = Math.floor(k / 3);
      setFunctionModule_(grid, a, b, dark);
      setFunctionModule_(grid, b, a, dark);
    }
  }

  function drawFormatBits_(grid, maskPattern) {
    // EC Level M = 00
    var data = (0 << 3) | maskPattern;
    var rem = data;
    for (var i = 0; i < 10; i++) {
      rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
    }
    var bits = ((data << 10) | rem) ^ 0x5412;

    for (var j = 0; j <= 5; j++) setFunctionModule_(grid, 8, j, ((bits >>> j) & 1) !== 0);
    setFunctionModule_(grid, 8, 7, ((bits >>> 6) & 1) !== 0);
    setFunctionModule_(grid, 8, 8, ((bits >>> 7) & 1) !== 0);
    setFunctionModule_(grid, 7, 8, ((bits >>> 8) & 1) !== 0);
    for (var k = 9; k < 15; k++) setFunctionModule_(grid, 14 - k, 8, ((bits >>> k) & 1) !== 0);

    for (var m = 0; m < 8; m++) setFunctionModule_(grid, grid.size - 1 - m, 8, ((bits >>> m) & 1) !== 0);
    for (var n = 8; n < 15; n++) setFunctionModule_(grid, 8, grid.size - 15 + n, ((bits >>> n) & 1) !== 0);
    setFunctionModule_(grid, 8, grid.size - 8, true);
  }

  function drawFunctionPatterns_(grid, version) {
    var size = grid.size;
    // Timing patterns
    for (var i = 0; i < size; i++) {
      setFunctionModule_(grid, 6, i, i % 2 === 0);
      setFunctionModule_(grid, i, 6, i % 2 === 0);
    }
    // Finder patterns
    drawFinderPattern_(grid, 3, 3);
    drawFinderPattern_(grid, size - 4, 3);
    drawFinderPattern_(grid, 3, size - 4);
    // Alignment patterns
    var pos = ALIGNMENT_POSITIONS[version];
    for (var a = 0; a < pos.length; a++) {
      for (var b = 0; b < pos.length; b++) {
        if (
          (a === 0 && b === 0) ||
          (a === 0 && b === pos.length - 1) ||
          (a === pos.length - 1 && b === 0)
        ) {
          continue;
        }
        drawAlignmentPattern_(grid, pos[a], pos[b]);
      }
    }
    // Reserve format & version areas
    drawFormatBits_(grid, 0);
    drawVersionBits_(grid, version);
  }

  function placeCodewords_(grid, codewords) {
    var size = grid.size;
    var bitIdx = 0;
    var totalBits = codewords.length * 8;
    for (var right = size - 1; right >= 1; right -= 2) {
      if (right === 6) right = 5;
      for (var vert = 0; vert < size; vert++) {
        for (var j = 0; j < 2; j++) {
          var x = right - j;
          var upward = ((right + 1) & 2) === 0;
          var y = upward ? size - 1 - vert : vert;
          if (!grid.isFunction[y][x]) {
            var dark = false;
            if (bitIdx < totalBits) {
              dark = ((codewords[bitIdx >>> 3] >>> (7 - (bitIdx & 7))) & 1) !== 0;
              bitIdx++;
            }
            grid.modules[y][x] = dark;
          }
        }
      }
    }
  }

  function applyMask_(grid, mask) {
    var size = grid.size;
    for (var y = 0; y < size; y++) {
      for (var x = 0; x < size; x++) {
        if (grid.isFunction[y][x]) continue;
        var invert = false;
        switch (mask) {
          case 0: invert = (x + y) % 2 === 0; break;
          case 1: invert = y % 2 === 0; break;
          case 2: invert = x % 3 === 0; break;
          case 3: invert = (x + y) % 3 === 0; break;
          case 4: invert = (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0; break;
          case 5: invert = ((x * y) % 2 + (x * y) % 3) === 0; break;
          case 6: invert = ((x * y) % 2 + (x * y) % 3) % 2 === 0; break;
          case 7: invert = ((x + y) % 2 + (x * y) % 3) % 2 === 0; break;
        }
        if (invert) grid.modules[y][x] = !grid.modules[y][x];
      }
    }
  }

  function computePenalty_(grid) {
    var size = grid.size;
    var penalty = 0;
    // Rule 1: adjacent modules in row/col
    for (var y = 0; y < size; y++) {
      var runColor = grid.modules[y][0];
      var runLen = 1;
      for (var x = 1; x < size; x++) {
        if (grid.modules[y][x] === runColor) {
          runLen++;
          if (runLen === 5) penalty += 3;
          else if (runLen > 5) penalty += 1;
        } else {
          runColor = grid.modules[y][x];
          runLen = 1;
        }
      }
    }
    for (var cx = 0; cx < size; cx++) {
      var cRunColor = grid.modules[0][cx];
      var cRunLen = 1;
      for (var cy = 1; cy < size; cy++) {
        if (grid.modules[cy][cx] === cRunColor) {
          cRunLen++;
          if (cRunLen === 5) penalty += 3;
          else if (cRunLen > 5) penalty += 1;
        } else {
          cRunColor = grid.modules[cy][cx];
          cRunLen = 1;
        }
      }
    }
    // Rule 2: 2x2 blocks
    for (var by = 0; by < size - 1; by++) {
      for (var bx = 0; bx < size - 1; bx++) {
        var c = grid.modules[by][bx];
        if (
          c === grid.modules[by][bx + 1] &&
          c === grid.modules[by + 1][bx] &&
          c === grid.modules[by + 1][bx + 1]
        ) {
          penalty += 3;
        }
      }
    }
    return penalty;
  }

  /**
   * Generates a 2D boolean QR module matrix for the given text.
   * @param {string} text
   * @return {boolean[][]}
   */
  function generateMatrix(text) {
    var str = String(text || '');
    if (!str) throw new Error('QR code content cannot be empty.');
    var bytes = utf8Bytes_(str);
    var version = selectVersion_(bytes.length);
    var dataCW = encodeDataCodewords_(bytes, version);
    var allCW = interleaveBlocks_(dataCW, version);

    var size = version * 4 + 17;
    var grid = createMatrix_(size);
    drawFunctionPatterns_(grid, version);
    placeCodewords_(grid, allCW);

    var bestMask = 0;
    var bestPenalty = Infinity;
    for (var mask = 0; mask < 8; mask++) {
      applyMask_(grid, mask);
      drawFormatBits_(grid, mask);
      var penalty = computePenalty_(grid);
      if (penalty < bestPenalty) {
        bestPenalty = penalty;
        bestMask = mask;
      }
      applyMask_(grid, mask); // undo
    }
    applyMask_(grid, bestMask);
    drawFormatBits_(grid, bestMask);
    return grid.modules;
  }

  // ---- Minimal RFC-compliant PNG encoder (grayscale 1-channel, stored zlib blocks) ----

  var CRC_TABLE = (function () {
    var table = new Array(256);
    for (var n = 0; n < 256; n++) {
      var c = n;
      for (var k = 0; k < 8; k++) {
        c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
      }
      table[n] = c >>> 0;
    }
    return table;
  })();

  function crc32_(bytes) {
    var c = 0xffffffff;
    for (var i = 0; i < bytes.length; i++) {
      c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
    }
    return (c ^ 0xffffffff) >>> 0;
  }

  function adler32_(bytes) {
    var a = 1;
    var b = 0;
    var MOD = 65521;
    for (var i = 0; i < bytes.length; i++) {
      a = (a + bytes[i]) % MOD;
      b = (b + a) % MOD;
    }
    return ((b << 16) | a) >>> 0;
  }

  function pushUint32BE_(arr, val) {
    arr.push((val >>> 24) & 0xff, (val >>> 16) & 0xff, (val >>> 8) & 0xff, val & 0xff);
  }

  function makePngChunk_(typeStr, dataBytes) {
    var chunk = [];
    pushUint32BE_(chunk, dataBytes.length);
    var typeAndData = [
      typeStr.charCodeAt(0),
      typeStr.charCodeAt(1),
      typeStr.charCodeAt(2),
      typeStr.charCodeAt(3)
    ].concat(dataBytes);
    for (var i = 0; i < typeAndData.length; i++) chunk.push(typeAndData[i]);
    pushUint32BE_(chunk, crc32_(typeAndData));
    return chunk;
  }

  function zlibStore_(rawBytes) {
    var out = [0x78, 0x01]; // zlib header (deflate, no preset dict, fastest)
    var pos = 0;
    var maxBlock = 65535;
    while (pos < rawBytes.length) {
      var len = Math.min(maxBlock, rawBytes.length - pos);
      var isFinal = (pos + len) >= rawBytes.length ? 1 : 0;
      var nlen = (~len) & 0xffff;
      out.push(isFinal);
      out.push(len & 0xff, (len >>> 8) & 0xff);
      out.push(nlen & 0xff, (nlen >>> 8) & 0xff);
      for (var i = 0; i < len; i++) {
        out.push(rawBytes[pos + i]);
      }
      pos += len;
    }
    pushUint32BE_(out, adler32_(rawBytes));
    return out;
  }

  /**
   * Renders a QR module matrix into a crisp black-and-white PNG Blob (1-bit depth, grayscale).
   * @param {boolean[][]} matrix
   * @param {number=} scale pixels per module (default 6)
   * @param {number=} quietZone quiet zone modules on each side (default 4)
   * @return {GoogleAppsScript.Base.Blob}
   */
  function renderMatrixToPngBlob(matrix, scale, quietZone) {
    var pxScale = scale || 6;
    var border = quietZone !== undefined ? quietZone : 4;
    var modCount = matrix.length;
    var imgSize = (modCount + border * 2) * pxScale;
    var rowBytes = Math.ceil(imgSize / 8);

    // Build filtered scanlines (filter type 0 = None, 1-bit grayscale: 0=black, 1=white)
    var raw = [];
    for (var y = 0; y < imgSize; y++) {
      raw.push(0); // filter byte
      var modY = Math.floor(y / pxScale) - border;
      for (var byteCol = 0; byteCol < rowBytes; byteCol++) {
        var packed = 0;
        for (var bit = 0; bit < 8; bit++) {
          var x = byteCol * 8 + bit;
          var isWhite = 1;
          if (x < imgSize) {
            var modX = Math.floor(x / pxScale) - border;
            if (modY >= 0 && modY < modCount && modX >= 0 && modX < modCount && matrix[modY][modX]) {
              isWhite = 0; // dark module = black
            }
          }
          packed = (packed << 1) | isWhite;
        }
        raw.push(packed);
      }
    }

    var png = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]; // PNG signature
    var ihdr = [];
    pushUint32BE_(ihdr, imgSize);
    pushUint32BE_(ihdr, imgSize);
    ihdr.push(1, 0, 0, 0, 0); // bitDepth=1, colorType=0 (Grayscale), compression=0, filter=0, interlace=0
    png = png.concat(makePngChunk_('IHDR', ihdr));
    png = png.concat(makePngChunk_('IDAT', zlibStore_(raw)));
    png = png.concat(makePngChunk_('IEND', []));

    // Convert unsigned 0..255 to signed -128..127 bytes expected by Apps Script Utilities.newBlob
    var signed = new Array(png.length);
    for (var i = 0; i < png.length; i++) {
      signed[i] = png[i] > 127 ? png[i] - 256 : png[i];
    }
    return Utilities.newBlob(signed, 'image/png', 'qr-code.png');
  }

  /**
   * High-level helper: encodes URL/text into a PNG Blob.
   * @param {string} url
   * @return {GoogleAppsScript.Base.Blob}
   */
  function generateQrPngBlob(url) {
    var matrix = generateMatrix(url);
    return renderMatrixToPngBlob(matrix, 6, 4);
  }

  return {
    generateMatrix: generateMatrix,
    renderMatrixToPngBlob: renderMatrixToPngBlob,
    generateQrPngBlob: generateQrPngBlob
  };
})();
