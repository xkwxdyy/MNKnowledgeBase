// @shared-source: Tooling/public/shared-jsb/bridge-rpc-protocol.js
// @shared-tier: public
// @shared-version: 1
// @shared-sha256: d85436a339834e634afc9839826a8491c7151c630eaf9af9288eb0180be68377
// DO NOT EDIT LOCALLY
(function (root) {
  'use strict';
  function planChunks(payload, opts = {}) {
    const {maxTotalBytes = 1048576, maxChunkBytes = 32768, maxChunks = 128} = opts;
    if (typeof payload !== 'string' || ![maxTotalBytes, maxChunkBytes, maxChunks]
      .every(n => Number.isSafeInteger(n) && n > 0)) throw Error('INVALID_ARGUMENT');
    const chunks = [];
    let data = '', size = 0, totalBytes = 0, hash = 2166136261;
    function flush() {
      if (chunks.length >= maxChunks) throw Error('TOO_MANY_CHUNKS');
      chunks.push({index: chunks.length, data});
      data = '';
      size = 0;
    }
    for (const char of payload) {
      const cp = char.codePointAt(0);
      if (cp >= 0xd800 && cp <= 0xdfff) throw Error('INVALID_UTF8');
      const bytes = cp < 128 ? 1 : cp < 2048 ? 2 : cp < 65536 ? 3 : 4;
      if (bytes > maxChunkBytes || (totalBytes += bytes) > maxTotalBytes) throw Error('TOO_LARGE');
      if (size + bytes > maxChunkBytes) flush();
      hash = Math.imul(hash ^ cp, 16777619);
      size += bytes;
      data += char;
    }
    if (size || !chunks.length) flush();
    return {chunks, meta: {count: chunks.length, totalBytes, checksum: hash >>> 0}};
  }
  function reassembleChunks(chunks, meta) {
    if (!Array.isArray(chunks) || !meta || chunks.length !== meta.count) throw Error('MISSING_CHUNK');
    const ordered = new Map();
    for (const {index, data} of chunks) {
      if (!Number.isInteger(index) || index < 0 || index >= chunks.length ||
          ordered.has(index) || typeof data !== 'string') throw Error('INVALID_CHUNK');
      ordered.set(index, data);
    }
    const result = Array.from(chunks, (_, i) => ordered.get(i)).join('');
    const limit = Number.MAX_SAFE_INTEGER;
    const actual = planChunks(result, {maxTotalBytes: limit, maxChunkBytes: limit}).meta;
    if (actual.totalBytes !== meta.totalBytes || actual.checksum !== meta.checksum) throw Error('INTEGRITY');
    return result;
  }
  function normalizeErrorCode(code) {
    const key = String(code || '').trim().toUpperCase().replace(/-/g, '_');
    if (key === 'ETIMEDOUT') return 'TIMEOUT';
    return /^(TIMEOUT|INVALID_ARGUMENT|INVALID_UTF8|TOO_LARGE|TOO_MANY_CHUNKS|MISSING_CHUNK|INVALID_CHUNK|INTEGRITY|INTERNAL|UNAVAILABLE)$/.test(key) ? key : 'UNKNOWN';
  }
  function validateReceiptEnvelope(r) {
    const next = {pending: ['running', 'failed'], running: ['succeeded', 'failed']};
    return !!r && typeof r.requestId === 'string' && !!r.requestId.trim() &&
      ['pending', 'running', 'succeeded', 'failed'].includes(r.status) &&
      (r.previousStatus === undefined || (Array.isArray(next[r.previousStatus]) &&
        next[r.previousStatus].includes(r.status))) &&
      (r.status === 'failed' ? typeof r.errorCode === 'string' && !!r.errorCode.trim() &&
        r.result === undefined : r.errorCode === undefined && (r.status === 'succeeded' || r.result === undefined));
  }
  const api = {planChunks, reassembleChunks, normalizeErrorCode, validateReceiptEnvelope};
  if (typeof module !== 'undefined' && module && module.exports) module.exports = api;
  if (root && !root.MNSharedBridgeRpcProtocol) root.MNSharedBridgeRpcProtocol = api;
})(typeof globalThis === 'undefined' ? this : globalThis);
