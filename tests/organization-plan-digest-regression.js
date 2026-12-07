'use strict';
const { resolveRuntimePath } = require('./support/runtime-paths.js');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const vm = require('node:vm');
const modulePath = resolveRuntimePath('KnowledgeBasePlanDigest.js');
const source = fs.readFileSync(modulePath, 'utf8');
const digest = require(modulePath);
let checks = 0;
const same = (actual, expected) => { assert.equal(actual, expected); checks += 1; };
const expected = text => crypto.createHash('sha256').update(text, 'utf8').digest('hex');
const vectors = ['', 'abc', '中文测度 μ 𝒜 𝕂 ℝ ℂ ∞', 'a\0b\r\nc\t', 'é', 'e\u0301', '\uFEFF标题',
  '\u007F\u0080\u07FF\u0800\uD7FF\uE000\uFFFF\u{10000}\u{10FFFF}',
  JSON.stringify({ escaped: '\uD800', other: '\uDC00', paired: '𝒜', n: -0, a: [false, 0, true, 1] }),
  ...[1, 55, 56, 63, 64, 65, 127, 128, 129, 255, 256, 257].map(size => 'x'.repeat(size)),
];
const malformed = ['\uD800', '\uDC00', 'a\uD800z', '\uDBFF\uD800', '\uDFFF\uD800', '\uD800\uD800\uDC00'];
const invalidTypes = [null, undefined, false, 0, 1, NaN, {}, [], new String('abc')];

function assertAPI(api) {
  same(Object.isFrozen(api), true);
  assert.deepEqual(Array.from(Object.keys(api)).sort(), ['backendName', 'lastTiming', 'ready', 'sha256']); checks += 1;
  for (const name of ['backendName', 'lastTiming']) {
    const descriptor = Object.getOwnPropertyDescriptor(api, name);
    same(typeof descriptor.get, 'function'); same(descriptor.set, undefined); same(descriptor.configurable, false);
  }
  same(api.ready(), api.ready());
  for (const input of invalidTypes) { assert.throws(() => api.sha256(input), /knowledgebase-sha256-string-required/); checks += 1; }
}
function checkValues(api, values) {
  for (const text of values) {
    const result = api.sha256(text); same(typeof result, 'string'); same(result, expected(text));
    same(api.lastTiming.utf16Length, text.length); same(api.lastTiming.utf8Length, Buffer.byteLength(text));
    same(api.lastTiming.completed, true); same(Object.isFrozen(api.lastTiming), true);
  }
  for (const text of malformed) { assert.throws(() => api.sha256(text), /URI malformed/); checks += 1; }
}
function loadContext(options = {}) {
  const sandbox = Object.create(null); let foreignReads = 0;
  for (const name of ['CryptoJS', 'MNUtil', 'window', 'self', 'global', 'crypto', 'define', 'require']) {
    Object.defineProperty(sandbox, name, { configurable: false, enumerable: true, get() { foreignReads += 1; throw new Error('foreign-access:' + name); } });
  }
  if (options.wasm !== 'default') sandbox.WebAssembly = options.wasm;
  if (options.encoder) sandbox.TextEncoder = options.encoder;
  const nodeModule = { exports: {} }; if (options.commonJS) sandbox.module = nodeModule;
  if (options.error) sandbox.expectedFailure = options.error;
  vm.createContext(sandbox);
  let input = source;
  if (options.inject) input = input.replace('  var localCrypto = privateRoot.CryptoJS;', options.inject + '\n  var localCrypto = privateRoot.CryptoJS;');
  vm.runInContext(input, sandbox, { filename: modulePath });
  return { api: options.commonJS ? nodeModule.exports : sandbox.KnowledgeBasePlanDigest, sandbox, foreignReads: () => foreignReads };
}
async function main() {
  assertAPI(digest);
  same(digest.backendName, 'crypto-js@4.2.0');
  checkValues(digest, vectors.slice(0, 9));
  same(digest.lastTiming.utf8Ms, null); same(digest.lastTiming.digestIncludesUtf8, true);
  same(await digest.ready(), true); same(digest.backendName, 'hash-wasm@4.12.0');
  checkValues(digest, [...vectors, 'a'.repeat(1_000_000), JSON.stringify({ title: '中文𝒜'.repeat(262_144) })]);
  same(digest.lastTiming.digestIncludesUtf8, false);
  assert.ok(digest.lastTiming.utf8Ms >= 0 && digest.lastTiming.digestMs >= 0 && digest.lastTiming.totalMs >= digest.lastTiming.utf8Ms + digest.lastTiming.digestMs); checks += 1;
  assert.notEqual(digest.sha256('é'), digest.sha256('e\u0301')); checks += 1;
  for (let index = 0; index < 50; index += 1) same(digest.sha256(vectors[index % vectors.length] + index), expected(vectors[index % vectors.length] + index));

  for (const commonJS of [false, true]) {
    const isolated = loadContext({ wasm: 'default', commonJS });
    same(vm.runInContext('typeof TextEncoder', isolated.sandbox), 'undefined');
    same(vm.runInContext('typeof Buffer', isolated.sandbox), 'undefined');
    same(vm.runInContext('typeof atob', isolated.sandbox), 'undefined');
    assertAPI(isolated.api); checkValues(isolated.api, vectors.slice(0, 9));
    same(await isolated.api.ready(), true); same(isolated.api.backendName, 'hash-wasm@4.12.0');
    checkValues(isolated.api, [...vectors, JSON.stringify({ title: '中文𝒜'.repeat(262_144) })]);
    same(isolated.foreignReads(), 0);
    for (const name of ['CryptoJS', 'MNUtil']) same(typeof Object.getOwnPropertyDescriptor(isolated.sandbox, name).get, 'function');
    // Deterministic valid Unicode samples exercise the strict no-DOM encoder.
    for (let seed = 0; seed < 80; seed += 1) {
      let text = '';
      for (let part = 0; part < 40; part += 1) {
        let point = ((seed + 1) * 104729 + part * 15485863) % 0x110000;
        if (point >= 0xD800 && point <= 0xDFFF) point = 0xE000;
        text += String.fromCodePoint(point);
      }
      same(isolated.api.sha256(text), expected(text));
    }
  }
  const absent = loadContext({ wasm: undefined });
  same(await absent.api.ready(), false); same(absent.api.backendName, 'crypto-js@4.2.0'); checkValues(absent.api, vectors);
  const unavailable = loadContext({ wasm: { compile() { return Promise.reject(new Error('host wasm disabled')); }, instantiate() { throw Error('must not instantiate'); } } });
  same(await unavailable.api.ready(), false); same(unavailable.api.backendName, 'crypto-js@4.2.0'); checkValues(unavailable.api, vectors.slice(0, 9));

  for (const inject of [
    'privateRoot.hashwasm.createSHA256 = function () { throw expectedFailure; };',
    'privateRoot.hashwasm.createSHA256 = function () { return Promise.resolve({}); };',
    'privateRoot.hashwasm.createSHA256 = function () { return Promise.resolve({ digestSize:32, init:function(){}, update:function(){}, digest:function(){return "0".repeat(64);} }); };',
  ]) {
    const error = new Error('upstream initialization failure');
    const broken = loadContext({ wasm: 'default', inject, error });
    let first; try { await broken.api.ready(); assert.fail('broken backend became ready'); } catch (failure) { first = failure; checks += 1; }
    assert.throws(() => broken.api.sha256('abc'), failure => failure === first); checks += 1;
    same(broken.api.backendName, 'hash-wasm@4.12.0/failed');
    if (inject.includes('throw expectedFailure')) same(first, error);
  }
  assert.throws(() => loadContext({ wasm: 'default', inject: 'privateRoot.hashwasm.createSHA256 = null;' }), /wasm-sha256-interface-invalid/); checks += 1;
  for (const method of ['init', 'update', 'digest', 'invalidHex']) {
    const error = new Error('ready wasm call failed: ' + method);
    const inject = `var originalFactory=privateRoot.hashwasm.createSHA256; privateRoot.hashwasm.createSHA256=function(){return originalFactory().then(function(h){var calls=0, original=h.${method === 'invalidHex' ? 'digest' : method};h.${method === 'invalidHex' ? 'digest' : method}=function(){if(++calls>2){${method === 'invalidHex' ? 'return "G".repeat(64);' : 'throw expectedFailure;'}}return original.apply(h,arguments);};return h;});};`;
    const broken = loadContext({ wasm: 'default', inject, error });
    same(await broken.api.ready(), true);
    for (let call = 0; call < 2; call += 1) { assert.throws(() => broken.api.sha256('abc'), method === 'invalidHex' ? /invalid-result/ : failure => failure === error); checks += 1; }
    same(broken.api.backendName, 'hash-wasm@4.12.0'); same(broken.api.lastTiming.completed, false);
  }
  let recursiveAPI, recurse = true;
  class ReentrantEncoder { encode(text) { if (recurse) recursiveAPI.sha256('nested'); return new TextEncoder().encode(text); } }
  const reentrant = loadContext({ wasm: 'default', encoder: ReentrantEncoder }); recursiveAPI = reentrant.api;
  same(await reentrant.api.ready(), true);
  assert.throws(() => reentrant.api.sha256('abc'), /sha256-reentrant/); checks += 1;
  same(reentrant.api.backendName, 'hash-wasm@4.12.0'); recurse = false; same(reentrant.api.sha256('abc'), expected('abc'));

  function segment(start, end, hash) {
    const begin = source.indexOf(start) + start.length, finish = source.indexOf(end, begin);
    assert.ok(begin >= start.length && finish > begin); checks += 1; same(expected(source.slice(begin, finish)), hash);
  }
  segment('/* BEGIN CRYPTO-JS 4.2.0 core.js */\n', '\n/* END CRYPTO-JS 4.2.0 core.js */', '2638bdd7224472f801890636d42df16c144ca46c84229ef3087190d21f935daf');
  segment('/* BEGIN CRYPTO-JS 4.2.0 sha256.js */\n', '\n/* END CRYPTO-JS 4.2.0 sha256.js */', 'd8074f23cbd27aa6c2f231b8bdad34bbd8d49c7e47ffa0d7cd07a2c4d1d3c798');
  segment(' * BEGIN UPSTREAM LICENSE\n', ' * END UPSTREAM LICENSE', 'f729d14b7e1bf8adca0dcc38b93b929d14d53fcd5db56c3d1c9b2daa7aa69396');
  segment('/* BEGIN HASH-WASM 4.12.0 LICENSE\n', 'END HASH-WASM 4.12.0 LICENSE */', 'c14dea172f72f2714284a0ac2ab1b00b5352a01409d58255a46227ffc541debd');
  segment('/* BEGIN HASH-WASM SHA256 C ATTRIBUTION */\n', '\n/* END HASH-WASM SHA256 C ATTRIBUTION */', '23987a37d7ba40f91a7d27aa6c60380e9c35a5e1f3f8122d724178d4bb52134d');
  segment('/* BEGIN HASH-WASM 4.12.0 sha256.umd.min.js */\n', '\n/* END HASH-WASM 4.12.0 sha256.umd.min.js */', 'ed7f5896b41aba98909ab143264c5b2ae5c81abf2e47f08dd2d1c0d02ce623de');
  console.log(`Organization plan private digest: ${checks} checks passed (real WASM and CryptoJS)`);
}
main().catch(error => { console.error(error); process.exitCode = 1; });
