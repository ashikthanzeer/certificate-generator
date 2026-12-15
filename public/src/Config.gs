/**
 * public/src/Config.gs
 * Strictly read-only configuration for the isolated Public Certificate Verification Web App.
 * Contains zero Admin configuration, zero Drive IDs, and zero write helpers.
 */

var PUBLIC_CONFIG = {
  INSTITUTION_TITLE: 'College of Engineering Trivandrum (CET)',
  CENTRE_NAME: 'CET Innovation Centre (CET IIC)',
  COUNCIL_NAME: "Institution's Innovation Council (IIC)",
  PROGRAM_NAME: '100-Hour OpenStreetMap (OSM) Student Leadership & Master Trainer Camp',
  CERTIFICATE_TYPE: 'Certificate of Completion of Leadership Camp',
  TIMEZONE: 'Asia/Kolkata',
  REGISTRY_SHEET_NAME: 'Certificate Registry',

  /**
   * Minimal canonical Certificate Registry columns required for public verification.
   * Private fields (Email, Mobile Number, PDF File ID, PDF URL, Admin Notes, etc.)
   * are intentionally never read or returned.
   */
  REQUIRED_REGISTRY_HEADERS: {
    CERT_NUMBER: 'Certificate Number',
    NAME: 'Participant Name',
    KTU_ID: 'KTU ID',
    BATCH_ID: 'Batch ID',
    ISSUE_DATE: 'Issue Date',
    VALIDITY_STATUS: 'Validity Status',
    REVOKED_AT: 'Revoked At'
  },

  VALIDITY_STATUS: {
    ACTIVE: 'ACTIVE',
    REVOKED: 'REVOKED'
  },

  PROP_KEYS: {
    SPREADSHEET_ID: 'SPREADSHEET_ID',
    SHOW_KTU_ID_PUBLIC: 'SHOW_KTU_ID_PUBLIC'
  },

  LIMITS: {
    MAX_CERT_NO_LEN: 80
  }
};

function normalizePublicHeader_(text) {
  return String(text === null || text === undefined ? '' : text)
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizePublicText_(val) {
  return String(val === null || val === undefined ? '' : val).trim();
}

function getPublicProp_(key, defaultValue) {
  var val = PropertiesService.getScriptProperties().getProperty(key);
  if (val === null || val === undefined || String(val).trim() === '') {
    return defaultValue !== undefined ? defaultValue : '';
  }
  return String(val).trim();
}

function formatPublicDate_(val) {
  if (val instanceof Date) {
    return Utilities.formatDate(val, PUBLIC_CONFIG.TIMEZONE, 'dd/MM/yyyy');
  }
  return normalizePublicText_(val);
}

function formatPublicTimestamp_(val) {
  if (val instanceof Date) {
    return Utilities.formatDate(val, PUBLIC_CONFIG.TIMEZONE, 'dd/MM/yyyy HH:mm');
  }
  return normalizePublicText_(val);
}
