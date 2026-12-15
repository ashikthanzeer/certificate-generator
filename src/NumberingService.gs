/**
 * NumberingService.gs
 * Concurrency-safe global sequential certificate number allocation (CET/IIC/OSM/2026/NNNN).
 * Shared across OSM-CET Batch 1 and OSM-CET Batch 2; never resets and never reuses numbers.
 */

var NumberingService = (function () {
  /**
   * Parses the integer sequence suffix from a certificate number, or returns 0 if invalid.
   * @param {string} certNumber
   * @return {number}
   */
  function parseSequenceNumber(certNumber) {
    var str = normalizeCellText_(certNumber);
    if (str.indexOf(CONFIG.CERT_PREFIX) !== 0) return 0;
    var suffix = str.slice(CONFIG.CERT_PREFIX.length);
    if (!/^\d+$/.test(suffix)) return 0;
    var parsed = parseInt(suffix, 10);
    return isNaN(parsed) ? 0 : parsed;
  }

  /**
   * Formats an integer sequence into CET/IIC/OSM/2026/NNNN.
   * @param {number} seq
   * @return {string}
   */
  function formatCertificateNumber(seq) {
    var s = String(seq);
    while (s.length < CONFIG.CERT_SEQ_PAD) {
      s = '0' + s;
    }
    return CONFIG.CERT_PREFIX + s;
  }

  /**
   * Scans Certificate Registry (including REVOKED entries) to find the highest ever issued sequence.
   * @return {number}
   */
  function getMaxRegistrySequence_() {
    var entries = SpreadsheetService.getAllRegistryEntries();
    var maxSeq = 0;
    for (var i = 0; i < entries.length; i++) {
      var seq = parseSequenceNumber(entries[i].certificateNumber);
      if (seq > maxSeq) maxSeq = seq;
    }
    return maxSeq;
  }

  /**
   * Allocates the next globally unique, sequential certificate number.
   * Acquires ScriptLock unless caller already holds it (pass { alreadyLocked: true }).
   * @param {{ alreadyLocked?: boolean }=} options
   * @return {string}
   */
  function allocateNextNumber(options) {
    var opts = options || {};
    var lock = null;
    if (!opts.alreadyLocked) {
      lock = LockService.getScriptLock();
      lock.waitLock(CONFIG.LOCK_WAIT_MS);
    }
    try {
      var propRaw = getScriptProp(CONFIG.PROP_KEYS.CERT_SEQUENCE_COUNTER, '0');
      var propSeq = parseInt(propRaw, 10);
      if (isNaN(propSeq) || propSeq < 0) propSeq = 0;

      // Cross-check against Certificate Registry (active AND revoked) so numbers are never reused
      var registryMax = getMaxRegistrySequence_();
      var currentMax = Math.max(propSeq, registryMax);
      var nextSeq = currentMax + 1;

      setScriptProp(CONFIG.PROP_KEYS.CERT_SEQUENCE_COUNTER, String(nextSeq));
      return formatCertificateNumber(nextSeq);
    } finally {
      if (lock) {
        lock.releaseLock();
      }
    }
  }

  return {
    parseSequenceNumber: parseSequenceNumber,
    formatCertificateNumber: formatCertificateNumber,
    allocateNextNumber: allocateNextNumber
  };
})();
