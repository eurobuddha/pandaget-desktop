// main/catalog.js: the source of the sha256 every download is checked against, read automatically at
// launch and every 6 h. A redirect must not reach http (the local node RPC included) and a response
// must not grow without bound. Loads the real module in a vm with stub electron/https; no network.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');
const { Readable } = require('node:stream');

const GOOD = JSON.stringify({ apps: [{ packageId: 'x' }] });
function load(routes) {
  const seen = [];
  const https = { get(url, opts, cb) {
    seen.push(String(url));
    const r = routes[String(url)] || { status: 404 };
    const req = new EventEmitter(); req.destroy = e => req.emit('error', e);
    setImmediate(() => {
      const res = Readable.from(r.body != null ? [Buffer.from(r.body)] : []);
      res.statusCode = r.status || 200; res.headers = r.headers || {};
      cb(res);
    });
    return req;
  } };
  const ctx = { module: { exports: {} }, URL, Buffer, require(n) {
    return n === 'electron' ? { app: { getVersion: () => 'test' } } : n === 'https' ? https : require(n);
  } };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../main/catalog.js'), 'utf8'), ctx);
  return { fetchCatalog: ctx.module.exports.fetchCatalog, seen };
}
const API = 'https://api.github.com/repos/eurobuddha/minima-core-apks/contents/apks.json';
const RAW = 'https://raw.githubusercontent.com/eurobuddha/minima-core-apks/main/apks.json';

test('a 302 to the local node RPC is refused, never requested, and the next source answers', async () => {
  const LOOP = 'http://127.0.0.1:9005/send?address=0xFF&amount=1';
  const c = load({ [API]: { status: 302, headers: { location: LOOP } }, [RAW]: { body: GOOD } });
  const got = await c.fetchCatalog();
  assert.equal(got.source, RAW);
  assert.ok(!c.seen.includes(LOOP), 'the loopback hop was never requested');
});

test('a catalog response over 16 MB is cut off and the next source answers', async () => {
  // A VALID catalog, just too big: without the cap it would parse and win as the first source.
  const huge = '{"apps":[],"pad":"' + 'x'.repeat(16 * 1024 * 1024) + '"}';
  const c = load({ [API]: { body: huge }, [RAW]: { body: GOOD } });
  const got = await c.fetchCatalog();
  assert.equal(got.source, RAW);
});

test('a 302 with a malformed Location rejects cleanly (no uncaught exception) and the next source answers', { timeout: 5000 }, async () => {
  const c = load({ [API]: { status: 302, headers: { location: 'https://exa mple.com/x' } }, [RAW]: { body: GOOD } });
  const got = await c.fetchCatalog();
  assert.equal(got.source, RAW);
});
