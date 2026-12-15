/**
 * VerificationService.gs
 * Cryptographically secure verification token generation, constant-time validation,
 * and strict PII-redacted public certificate verification.
 */

var VerificationService = (function () {
  /**
   * Ensures a persistent 256-bit TOKEN_SALT exists in Script Properties.
   * @return {string}
   */
  function getOrCreateTokenSalt_() {
    var existing = getScriptProp(CONFIG.PROP_KEYS.TOKEN_SALT, '');
    if (existing && existing.length >= 24) return existing;
    var seed = Utilities.getUuid() + ':' + Utilities.getUuid() + ':' + Date.now() + ':' + Math.random();
    var digest = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, seed);
    var salt = Utilities.base64EncodeWebSafe(digest).replace(/=+$/, '');
    setScriptProp(CONFIG.PROP_KEYS.TOKEN_SALT, salt);
    return salt;
  }

  /**
   * Generates a 256-bit cryptographically unpredictable, URL-safe verification token.
   * @param {string} certificateNumber
   * @return {string}
   */
  function generateVerificationToken(certificateNumber) {
    var salt = getOrCreateTokenSalt_();
    var entropy = [
      certificateNumber || '',
      Utilities.getUuid(),
      Utilities.getUuid(),
      String(Date.now()),
      String(Math.random()),
      salt
    ].join('|');
    var digest = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, entropy);
    return Utilities.base64EncodeWebSafe(digest).replace(/=+$/, '');
  }

  /**
   * Builds the public verification URL encoded inside the certificate QR code and email.
   * @param {string} certificateNumber
   * @param {string} token
   * @return {string}
   */
  function buildVerificationUrl(certificateNumber, token) {
    var baseUrl = requireScriptProp(CONFIG.PROP_KEYS.VERIFICATION_BASE_URL);
    var separator = baseUrl.indexOf('?') === -1 ? '?' : '&';
    return (
      baseUrl +
      separator +
      'id=' + encodeURIComponent(certificateNumber) +
      '&token=' + encodeURIComponent(token)
    );
  }

  /**
   * Constant-time string comparison to avoid timing side-channel leaks.
   * @param {string} a
   * @param {string} b
   * @return {boolean}
   */
  function constantTimeEquals(a, b) {
    var strA = String(a || '');
    var strB = String(b || '');
    var maxLen = Math.max(strA.length, strB.length);
    var diff = strA.length ^ strB.length;
    for (var i = 0; i < maxLen; i++) {
      var codeA = i < strA.length ? strA.charCodeAt(i) : 0;
      var codeB = i < strB.length ? strB.charCodeAt(i) : 0;
      diff |= (codeA ^ codeB);
    }
    return diff === 0 && strA.length > 0;
  }

  /**
   * Publicly verifies a certificate by Certificate Number + Verification Token against Certificate Registry.
   * NEVER exposes verification token, email, mobile number, Drive IDs, or internal metadata.
   * @param {string} certificateNumber
   * @param {string} token
   * @return {{ status: 'VALID'|'REVOKED'|'NOT_VERIFIED', message: string, certificate: Object|null }}
   */
  function verifyCertificate(certificateNumber, token) {
    var cleanId = normalizeCellText_(certificateNumber);
    var cleanToken = normalizeCellText_(token);

    if (!cleanId || !cleanToken) {
      return {
        status: 'NOT_VERIFIED',
        message: 'Certificate could not be verified. Please scan a valid QR code or check the verification link.',
        certificate: null
      };
    }

    var record = SpreadsheetService.findRegistryByCertNumber(cleanId);
    if (!record || !constantTimeEquals(record.verificationToken, cleanToken)) {
      return {
        status: 'NOT_VERIFIED',
        message: 'Certificate could not be verified. The certificate number or verification token is invalid.',
        certificate: null
      };
    }

    var showKtu = getScriptProp(CONFIG.PROP_KEYS.SHOW_KTU_ID_PUBLIC, String(CONFIG.DEFAULTS.SHOW_KTU_ID_PUBLIC)).toLowerCase() !== 'false';

    var publicPayload = {
      certificateNumber: record.certificateNumber,
      participantName: record.participantName,
      ktuId: showKtu ? record.ktuId : null,
      batchId: record.batchId,
      issueDate: record.issueDate,
      certificateType: CONFIG.CERTIFICATE_TYPE,
      programName: CONFIG.PROGRAM_NAME,
      institution: CONFIG.INSTITUTION_NAME
    };

    if (record.validityStatus === CONFIG.VALIDITY_STATUS.REVOKED) {
      publicPayload.revokedAt = record.revokedAt || '';
      return {
        status: 'REVOKED',
        message: 'This certificate has been revoked by the issuing authority.',
        certificate: publicPayload
      };
    }

    if (record.validityStatus === CONFIG.VALIDITY_STATUS.ACTIVE) {
      return {
        status: 'VALID',
        message: 'This certificate is authentic and currently valid.',
        certificate: publicPayload
      };
    }

    return {
      status: 'NOT_VERIFIED',
      message: 'Certificate status could not be confirmed.',
      certificate: null
    };
  }

  return {
    generateVerificationToken: generateVerificationToken,
    buildVerificationUrl: buildVerificationUrl,
    constantTimeEquals: constantTimeEquals,
    verifyCertificate: verifyCertificate
  };
})();
