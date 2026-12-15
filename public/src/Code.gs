/**
 * public/src/Code.gs
 * Entrypoints for the isolated Public Certificate Verification Web Application.
 * Strictly read-only: contains ZERO administrative, approval, generation, email, or mutation functions.
 */

/**
 * HTML Service partial include helper (whitelisted to verification/ files only).
 * @param {string} filename
 * @return {string}
 */
function include(filename) {
  var allowed = {
    'verification/Verify.css': true,
    'verification/Verify.js': true
  };
  if (!allowed[filename]) {
    throw new Error('Unauthorized template include.');
  }
  return HtmlService.createHtmlOutputFromFile(filename).getContent();
}

/**
 * Public HTTP GET entrypoint.
 * - Without query params: renders the Certificate Verification landing page.
 * - With ?id=... (from QR code): performs server-side verification immediately
 *   and embeds ONLY the approved public result.
 * @param {Object} e
 * @return {GoogleAppsScript.HTML.HtmlOutput}
 */
function doGet(e) {
  var params = (e && e.parameter) || {};
  var rawId = normalizePublicText_(params.id);

  var initialState = {
    hasQuery: false,
    prefillCertNumber: rawId.slice(0, PUBLIC_CONFIG.LIMITS.MAX_CERT_NO_LEN),
    result: null
  };

  if (rawId) {
    initialState.hasQuery = true;
    try {
      initialState.result = PublicVerificationService.verifyCertificate(rawId);
    } catch (err) {
      initialState.result = {
        status: 'NOT_VERIFIED',
        message: 'Verification service is temporarily unavailable. Please try again later.',
        certificate: null
      };
    }
  }

  var tpl = HtmlService.createTemplateFromFile('verification/Verify');
  tpl.initialStateJson = JSON.stringify(initialState).replace(/</g, '\\u003c');
  return tpl
    .evaluate()
    .setTitle('Certificate Verification — CET Innovation Centre (CET IIC)')
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL)
    .addMetaTag('viewport', 'width=device-width, initial-scale=1');
}

/**
 * Public server-side verification RPC invoked from the manual verification form.
 * Never returns internal spreadsheet details or stack traces.
 * @param {string} certificateNumber
 * @return {{ status: 'VALID'|'REVOKED'|'NOT_VERIFIED', message: string, certificate: Object|null }}
 */
function verifyCertificatePublic(certificateNumber) {
  try {
    return PublicVerificationService.verifyCertificate(certificateNumber);
  } catch (err) {
    return {
      status: 'NOT_VERIFIED',
      message: 'Verification service is temporarily unavailable. Please try again later.',
      certificate: null
    };
  }
}
