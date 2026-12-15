/**
 * tests/gas-mocks.js
 * Lightweight, dependency-free Google Apps Script V8 runtime mock for local Node.js testing.
 * Uses real Node crypto, zlib, and a pure-JS ZIP reader/writer so real Certificate Format.docx
 * OOXML manipulation and pure-JS QR PNG generation are exercised end-to-end.
 */

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const crypto = require('crypto');
const zlib = require('zlib');

// ---- CRC32 for ZIP writer ----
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

function unzipBuffer(buf) {
  // Locate End of Central Directory (EOCD: 0x06054b50)
  let eocdOffset = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset === -1) throw new Error('Invalid ZIP buffer: EOCD not found.');

  const totalEntries = buf.readUInt16LE(eocdOffset + 10);
  let cdOffset = buf.readUInt32LE(eocdOffset + 16);
  const entries = [];

  for (let i = 0; i < totalEntries; i++) {
    if (buf.readUInt32LE(cdOffset) !== 0x02014b50) {
      throw new Error('Invalid ZIP central directory header.');
    }
    const method = buf.readUInt16LE(cdOffset + 10);
    const compSize = buf.readUInt32LE(cdOffset + 20);
    const nameLen = buf.readUInt16LE(cdOffset + 28);
    const extraLen = buf.readUInt16LE(cdOffset + 30);
    const commentLen = buf.readUInt16LE(cdOffset + 32);
    const localHeaderOffset = buf.readUInt32LE(cdOffset + 42);
    const name = buf.toString('utf8', cdOffset + 46, cdOffset + 46 + nameLen);

    const localNameLen = buf.readUInt16LE(localHeaderOffset + 26);
    const localExtraLen = buf.readUInt16LE(localHeaderOffset + 28);
    const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
    const compData = buf.subarray(dataStart, dataStart + compSize);

    let rawData;
    if (method === 0) rawData = Buffer.from(compData);
    else if (method === 8) rawData = zlib.inflateRawSync(compData);
    else throw new Error('Unsupported ZIP compression method: ' + method);

    entries.push({ name, data: rawData });
    cdOffset += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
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

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(0, 6);
    localHeader.writeUInt16LE(8, 8); // deflate
    localHeader.writeUInt16LE(0, 10);
    localHeader.writeUInt16LE(0, 12);
    localHeader.writeUInt32LE(crc, 14);
    localHeader.writeUInt32LE(compBuf.length, 18);
    localHeader.writeUInt32LE(rawBuf.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);

    localParts.push(localHeader, nameBuf, compBuf);

    const cdHeader = Buffer.alloc(46);
    cdHeader.writeUInt32LE(0x02014b50, 0);
    cdHeader.writeUInt16LE(20, 4);
    cdHeader.writeUInt16LE(20, 6);
    cdHeader.writeUInt16LE(0, 8);
    cdHeader.writeUInt16LE(8, 10);
    cdHeader.writeUInt16LE(0, 12);
    cdHeader.writeUInt16LE(0, 14);
    cdHeader.writeUInt32LE(crc, 16);
    cdHeader.writeUInt32LE(compBuf.length, 20);
    cdHeader.writeUInt32LE(rawBuf.length, 24);
    cdHeader.writeUInt16LE(nameBuf.length, 28);
    cdHeader.writeUInt16LE(0, 30);
    cdHeader.writeUInt16LE(0, 32);
    cdHeader.writeUInt16LE(0, 34);
    cdHeader.writeUInt16LE(0, 36);
    cdHeader.writeUInt32LE(0, 38);
    cdHeader.writeUInt32LE(offset, 42);

    cdParts.push(cdHeader, nameBuf);
    offset += localHeader.length + nameBuf.length + compBuf.length;
  }

  const cdBuf = Buffer.concat(cdParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, cdBuf, eocd]);
}

// ---- Mock Blob ----
class MockBlob {
  constructor(data, contentType, name) {
    if (Buffer.isBuffer(data)) {
      this._buf = Buffer.from(data);
    } else if (Array.isArray(data)) {
      this._buf = Buffer.from(data.map((b) => (b < 0 ? b + 256 : b)));
    } else {
      this._buf = Buffer.from(String(data || ''), 'utf8');
    }
    this._contentType = contentType || 'application/octet-stream';
    this._name = name || 'blob';
  }
  getBytes() {
    return Array.from(this._buf).map((b) => (b > 127 ? b - 256 : b));
  }
  getBuffer() {
    return Buffer.from(this._buf);
  }
  getDataAsString(charset) {
    return this._buf.toString((charset || 'utf8').toLowerCase() === 'utf-8' ? 'utf8' : 'utf8');
  }
  getContentType() { return this._contentType; }
  setContentType(ct) { this._contentType = ct; return this; }
  getName() { return this._name; }
  setName(n) { this._name = n; return this; }
  copyBlob() { return new MockBlob(this._buf, this._contentType, this._name); }
}

// ---- Mock Spreadsheet ----
class MockSheet {
  constructor(name, initialRows, spreadsheet) {
    this._name = name;
    this._rows = (initialRows || []).map((r) => r.slice());
    this._frozenRows = 0;
    this._spreadsheet = spreadsheet || null;
  }
  getName() { return this._name; }
  setName(newName) {
    if (this._spreadsheet) {
      this._spreadsheet._sheets.delete(this._name);
      this._name = newName;
      this._spreadsheet._sheets.set(newName, this);
    } else {
      this._name = newName;
    }
    return this;
  }
  copyTo(targetSpreadsheet) {
    const tempName = 'Copy of ' + this._name;
    const clone = new MockSheet(tempName, this._rows, targetSpreadsheet);
    targetSpreadsheet._sheets.set(tempName, clone);
    return clone;
  }
  getLastRow() { return this._rows.length; }
  getLastColumn() {
    return this._rows.reduce((max, r) => Math.max(max, r.length), 0);
  }
  setFrozenRows(n) { this._frozenRows = n; }
  appendRow(row) { this._rows.push(row.slice()); }
  getRange(row, col, numRows = 1, numCols = 1) {
    const self = this;
    return {
      getRow: () => row,
      getValues: () => {
        const out = [];
        for (let r = 0; r < numRows; r++) {
          const src = self._rows[row - 1 + r] || [];
          const line = [];
          for (let c = 0; c < numCols; c++) {
            line.push(src[col - 1 + c] !== undefined ? src[col - 1 + c] : '');
          }
          out.push(line);
        }
        return out;
      },
      setValues: (vals) => {
        for (let r = 0; r < vals.length; r++) {
          const idx = row - 1 + r;
          while (self._rows.length <= idx) self._rows.push([]);
          for (let c = 0; c < vals[r].length; c++) {
            self._rows[idx][col - 1 + c] = vals[r][c];
          }
        }
      },
      setValue: (val) => {
        const idx = row - 1;
        while (self._rows.length <= idx) self._rows.push([]);
        self._rows[idx][col - 1] = val;
      }
    };
  }
}

class MockSpreadsheet {
  constructor(id) {
    this._id = id;
    this._sheets = new Map();
  }
  getId() { return this._id; }
  getSheetByName(name) { return this._sheets.get(name) || null; }
  insertSheet(name) {
    const s = new MockSheet(name, [], this);
    this._sheets.set(name, s);
    return s;
  }
  addSheet(name, rows) {
    const s = new MockSheet(name, rows, this);
    this._sheets.set(name, s);
    return s;
  }
}

// ---- Mock Drive ----
function createMockDrive(templateDocxPath) {
  let idSeq = 1;
  const files = new Map();
  const folders = new Map();

  let failNextDriveCopy = false;

  function makeFile(name, blob, folderId, overrideMimeType) {
    const id = 'file_' + (idSeq++);
    const mime = overrideMimeType || blob.getContentType();
    const rec = {
      id,
      name: name || blob.getName(),
      blob: blob.copyBlob(),
      mimeType: mime,
      folderId,
      trashed: false,
      getId: () => id,
      getName: () => rec.name,
      getMimeType: () => rec.mimeType,
      getUrl: () => 'https://drive.google.com/file/d/' + id + '/view',
      getBlob: () => rec.blob.copyBlob(),
      setTrashed: (flag) => { rec.trashed = !!flag; },
      isTrashed: () => rec.trashed,
      getAs: (mimeType) => {
        if (mimeType === 'application/pdf') {
          if (rec.mimeType !== 'application/vnd.google-apps.document') {
            throw new Error('Conversion from ' + rec.mimeType + ' to application/pdf failed.');
          }
          return new MockBlob('%PDF-1.4\n%MOCK-CONVERTED-FROM:' + rec.name + '\n%%EOF', 'application/pdf', rec.name.replace(/\.docx$/i, '.pdf'));
        }
        return rec.blob.copyBlob().setContentType(mimeType);
      }
    };
    files.set(id, rec);
    return rec;
  }

  function makeFolder(name, parentId) {
    const id = 'folder_' + (idSeq++);
    const rec = {
      id,
      name,
      parentId,
      getId: () => id,
      getName: () => name,
      createFolder: (childName) => makeFolder(childName, id),
      getFoldersByName: (childName) => {
        const matches = [...folders.values()].filter((f) => f.parentId === id && f.name === childName);
        let idx = 0;
        return { hasNext: () => idx < matches.length, next: () => matches[idx++] };
      },
      createFile: (blob) => makeFile(blob.getName(), blob, id)
    };
    folders.set(id, rec);
    return rec;
  }

  const root = makeFolder('My Drive', null);
  const templateBuf = fs.readFileSync(templateDocxPath);
  const templateFile = makeFile(
    'Certificate Format.docx',
    new MockBlob(templateBuf, 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'Certificate Format.docx'),
    root.getId()
  );

  const DriveApp = {
    getRootFolder: () => root,
    getFolderById: (id) => {
      if (!folders.has(id)) throw new Error('Folder not found: ' + id);
      return folders.get(id);
    },
    getFileById: (id) => {
      if (!files.has(id)) throw new Error('File not found: ' + id);
      return files.get(id);
    }
  };

  const Drive = {
    Files: {
      create: (resource, mediaBlob) => {
        const created = makeFile(resource.name, mediaBlob, (resource.parents && resource.parents[0]) || root.getId(), resource.mimeType);
        return { id: created.getId(), name: created.getName(), mimeType: created.getMimeType() };
      },
      copy: (resource, sourceFileId) => {
        if (failNextDriveCopy) {
          failNextDriveCopy = false;
          throw new Error('Simulated Drive API v3 copy/import failure');
        }
        if (!files.has(sourceFileId)) throw new Error('Source file not found for copy: ' + sourceFileId);
        const src = files.get(sourceFileId);
        const targetMime = (resource && resource.mimeType) || src.mimeType;
        const copied = makeFile(
          (resource && resource.name) || src.name,
          src.blob,
          (resource && resource.parents && resource.parents[0]) || src.folderId,
          targetMime
        );
        return { id: copied.getId(), name: copied.getName(), mimeType: copied.getMimeType() };
      }
    }
  };

  return {
    DriveApp,
    Drive,
    files,
    folders,
    templateFileId: templateFile.getId(),
    rootFolderId: root.getId(),
    setFailNextDriveCopy: (flag) => { failNextDriveCopy = !!flag; }
  };
}

// ---- Create full GAS test environment ----
function createGasTestEnv(options = {}) {
  const repoRoot = path.resolve(__dirname, '..');
  const templateDocxPath = path.join(repoRoot, 'Certificate Format.docx');
  const propsStore = new Map();
  const ss = new MockSpreadsheet('mock_ss_001');
  const drive = createMockDrive(templateDocxPath);

  const sentEmails = [];
  let emailQuota = options.emailQuota !== undefined ? options.emailQuota : 100;
  let failEmailNext = false;
  let activeUserEmail = options.activeUserEmail || 'admin@cet.ac.in';
  let lockCount = 0;
  let lockAcquisitions = 0;

  const MailApp = {
    getRemainingDailyQuota: () => emailQuota,
    sendEmail: (recipient, subject, body, opts) => {
      if (failEmailNext) {
        throw new Error('Simulated Gmail transient failure');
      }
      if (emailQuota < 1) {
        throw new Error('Quota exceeded');
      }
      emailQuota--;
      sentEmails.push({ recipient, subject, body, options: opts });
    }
  };

  const LockService = {
    getScriptLock: () => ({
      waitLock: () => {
        lockAcquisitions++;
        lockCount++;
      },
      releaseLock: () => {
        if (lockCount > 0) lockCount--;
      }
    })
  };

  const PropertiesService = {
    getScriptProperties: () => ({
      getProperty: (k) => (propsStore.has(k) ? propsStore.get(k) : null),
      setProperty: (k, v) => propsStore.set(k, String(v)),
      deleteProperty: (k) => propsStore.delete(k)
    })
  };

  const Utilities = {
    DigestAlgorithm: { SHA_256: 'SHA_256' },
    getUuid: () => crypto.randomUUID(),
    computeDigest: (algo, input) => {
      const hash = crypto.createHash('sha256').update(String(input), 'utf8').digest();
      return Array.from(hash).map((b) => (b > 127 ? b - 256 : b));
    },
    base64EncodeWebSafe: (bytes) => {
      const buf = Buffer.from(bytes.map((b) => (b < 0 ? b + 256 : b)));
      return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_');
    },
    formatDate: (date, tz, pattern) => {
      const d = date instanceof Date ? date : new Date(date);
      const pad = (n) => String(n).padStart(2, '0');
      if (pattern === 'dd/MM/yyyy') {
        return `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()}`;
      }
      if (pattern === 'yyyyMMdd_HHmmss') {
        return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}_${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
      }
      return d.toISOString();
    },
    newBlob: (data, contentType, name) => new MockBlob(data, contentType, name),
    unzip: (blob) => {
      const entries = unzipBuffer(blob.getBuffer());
      return entries.map((e) => new MockBlob(e.data, 'application/octet-stream', e.name));
    },
    zip: (blobs, name) => {
      const entries = blobs.map((b) => ({ name: b.getName(), data: b.getBuffer() }));
      return new MockBlob(zipEntries(entries), 'application/zip', name || 'archive.zip');
    }
  };

  const SpreadsheetApp = {
    openById: (id) => {
      if (id !== ss.getId()) throw new Error('Unknown Spreadsheet ID: ' + id);
      return ss;
    },
    getActiveSpreadsheet: () => ss
  };

  const Session = {
    getActiveUser: () => ({ getEmail: () => activeUserEmail })
  };

  const HtmlService = {
    XFrameOptionsMode: { DEFAULT: 'DEFAULT', ALLOWALL: 'ALLOWALL' },
    createHtmlOutput: (html) => ({
      _html: html,
      getContent: () => html,
      setTitle: function () { return this; },
      setXFrameOptionsMode: function () { return this; },
      addMetaTag: function () { return this; }
    }),
    createHtmlOutputFromFile: (file) => {
      const full = path.join(repoRoot, 'src', file + '.html');
      const content = fs.readFileSync(full, 'utf8');
      return HtmlService.createHtmlOutput(content);
    },
    createTemplateFromFile: (file) => {
      const full = path.join(repoRoot, 'src', file + '.html');
      const raw = fs.readFileSync(full, 'utf8');
      const tpl = {
        evaluate: () => {
          let rendered = raw
            .replace(/<\?!=\s*include\('([^']+)'\);\s*\?>/g, (_, inc) => HtmlService.createHtmlOutputFromFile(inc).getContent())
            .replace(/<\?!=\s*([a-zA-Z0-9_]+)\s*\?>/g, (_, key) => (tpl[key] !== undefined ? String(tpl[key]) : ''))
            .replace(/<\?=\s*([a-zA-Z0-9_]+)\s*\?>/g, (_, key) => (tpl[key] !== undefined ? String(tpl[key]) : ''));
          return HtmlService.createHtmlOutput(rendered);
        }
      };
      return tpl;
    }
  };

  const sandbox = {
    console,
    Date,
    Math,
    JSON,
    Array,
    Object,
    String,
    Number,
    Boolean,
    RegExp,
    Error,
    parseInt,
    isNaN,
    encodeURIComponent,
    decodeURIComponent,
    SpreadsheetApp,
    DriveApp: drive.DriveApp,
    Drive: drive.Drive,
    MailApp,
    LockService,
    PropertiesService,
    Utilities,
    Session,
    HtmlService
  };

  const ctx = vm.createContext(sandbox);
  const srcFiles = [
    'Config.gs',
    'SpreadsheetService.gs',
    'AuditService.gs',
    'ApprovalService.gs',
    'NumberingService.gs',
    'QrCodeService.gs',
    'TemplateService.gs',
    'PdfTemplateService.gs',
    'DriveService.gs',
    'VerificationService.gs',
    'EmailService.gs',
    'CertificateService.gs',
    'RecoveryService.gs',
    'Code.gs'
  ];

  for (const file of srcFiles) {
    const code = fs.readFileSync(path.join(repoRoot, 'src', file), 'utf8');
    vm.runInContext(code, ctx, { filename: file });
  }

  // Default valid 14-header Form Responses sheet
  const FORM_HEADERS_14 = [
    'Timestamp',
    'Email address',
    'Name (As you Required in the Certificte)',
    'KTU ID',
    'Mobile Number',
    'Batch ID',
    'Upload Screenshot showing eligibility',
    'Approval Status',
    'Certificate Number',
    'Date of Issue',
    'Certificate PDF URL',
    'Generation Status',
    'Generated At',
    'Last Error'
  ];

  ss.addSheet('Form Responses', [FORM_HEADERS_14]);

  // Configure Script Properties
  propsStore.set('SPREADSHEET_ID', ss.getId());
  propsStore.set('TEMPLATE_FILE_ID', drive.templateFileId);
  propsStore.set('VERIFICATION_BASE_URL', 'https://script.google.com/macros/s/MOCK_DEPLOY_ID/exec');
  propsStore.set('ADMIN_EMAILS', 'admin@cet.ac.in,coordinator@cet.ac.in');
  propsStore.set('APP_MODE', 'ADMIN');
  propsStore.set('SHOW_KTU_ID_PUBLIC', 'true');

  // Provision Drive folders
  ctx.setupDriveStructure(drive.rootFolderId);

  return {
    ctx,
    ss,
    drive,
    propsStore,
    sentEmails,
    FORM_HEADERS_14,
    unzipBuffer,
    setFailEmailNext: (flag) => { failEmailNext = flag; },
    setEmailQuota: (q) => { emailQuota = q; },
    setActiveUserEmail: (email) => { activeUserEmail = email; },
    getLockAcquisitions: () => lockAcquisitions
  };
}

module.exports = { createGasTestEnv, unzipBuffer };
