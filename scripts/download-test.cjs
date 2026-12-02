// Reuses the sibling minimaCore Desktop updater-test.cjs Electron/HTTPS stubs.
// Real file writes, no live network, installer launches, or user Downloads access.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');
const { Readable } = require('node:stream');

function fixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pandaget-download-review-'));
  const requests = [], revealed = [];
  const electron = { app: { getVersion: () => 'test', getPath: () => dir },
    shell: { showItemInFolder: p => revealed.push(p) } };
  const https = { get(url, opts, cb) {
    const req = new EventEmitter();
    req.destroy = e => req.emit('error', e);
    requests.push({ url: String(url), respond(body, headers) {
      const res = Readable.from([Buffer.from(body)]);
      res.statusCode = 200;
      res.headers = headers || { 'content-length': String(Buffer.byteLength(body)) };
      cb(res);
    }, fail(err) {
      // headers arrive, one chunk is written, then the connection drops
      const res = new Readable({ read() {} });
      res.statusCode = 200;
      res.headers = { 'content-length': '1000' };
      cb(res);
      res.push(Buffer.from('partial'));
      setImmediate(() => res.destroy(err));
    }, redirect(location) {
      const res = Readable.from([]);
      res.statusCode = 302;
      res.headers = { location };
      cb(res);
    } });
    return req;
  } };
  const context = { module: { exports: {} }, URL, process, require(name) {
    return name === 'electron' ? electron : name === 'https' ? https : require(name);
  } };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../main/download.js'), 'utf8'), context);
  return { dir, requests, revealed, download: context.module.exports.downloadInstaller,
    selfAssetUrl: context.module.exports.selfAssetUrl };
}
const settle = () => new Promise(r => setTimeout(r, 150));
// Occupy every libuv threadpool thread so the write stream's open() is queued behind them. That makes
// the 0.1.5 race deterministic: the abort's cleanup unlink ran before the open, which then created
// a stray .part. (The reviewer hit it 2 runs in 5 under load; jammed, it happens every time.)
const jamThreadpool = () => Promise.all(Array.from({ length: Number(process.env.UV_THREADPOOL_SIZE || 4) * 2 },
  () => new Promise(r => crypto.pbkdf2('x', 'y', 200000, 64, 'sha512', r))));
const digest = b => crypto.createHash('sha256').update(b).digest('hex');
const row = (body, host = 'one.example') => ({ file: `https://${host}/App-1.2.3.dmg`, packageId: host, sha256: digest(body) });

test('same destination cannot be written by overlapping transfers; retry works after completion', async () => {
  const f = fixture();
  const first = f.download(row('first'), () => {});
  await assert.rejects(f.download(row('second', 'two.example'), () => {}), /already downloading/);
  assert.equal(f.requests.length, 1);
  f.requests[0].respond('first');
  const saved = await first;
  assert.equal(fs.readFileSync(saved, 'utf8'), 'first');
  const retry = f.download(row('second'), () => {});
  f.requests[1].respond('second');
  await retry;
  assert.equal(fs.readFileSync(saved, 'utf8'), 'second');
  assert.equal(f.revealed.length, 2);
});

test('missing or malformed checksum rejects before network or file writes', async () => {
  const f = fixture();
  for (const sha256 of ['', 'abc', 'g'.repeat(64)]) {
    await assert.rejects(f.download({ ...row('ok'), sha256 }, () => {}), /SHA-256/);
  }
  assert.equal(f.requests.length, 0);
  assert.deepEqual(fs.readdirSync(f.dir), []);
});

test('checksum failure preserves an existing installer and releases destination for retry', async () => {
  const f = fixture(), dest = path.join(f.dir, 'App-1.2.3.dmg');
  fs.writeFileSync(dest, 'existing');
  const failed = f.download(row('expected'), () => {});
  f.requests[0].respond('wrong');
  await assert.rejects(failed, /Checksum mismatch/);
  assert.equal(fs.readFileSync(dest, 'utf8'), 'existing');
  assert.equal(fs.existsSync(dest + '.part'), false);
  assert.equal(f.revealed.length, 0);
  const retry = f.download(row('expected'), () => {});
  f.requests[1].respond('expected');
  await retry;
  assert.equal(fs.readFileSync(dest, 'utf8'), 'expected');
});

test('large payload survives write-stream backpressure and is verified on disk', async () => {
  const f = fixture(), payload = Buffer.alloc(2 * 1024 * 1024, 97);
  const pending = f.download(row(payload), () => {});
  f.requests[0].respond(payload);
  const saved = await pending;
  assert.equal(digest(fs.readFileSync(saved)), digest(payload));
});

test('a redirect to http:// cannot downgrade the installer transfer; nothing saved or revealed', { timeout: 5000 }, async () => {
  const f = fixture();
  const pending = f.download(row('payload'), () => {});
  f.requests[0].redirect('http://evil.example/App-1.2.3.dmg');
  await assert.rejects(pending, /non-https/);
  assert.equal(f.requests.length, 1, 'the http hop was never requested');
  assert.deepEqual(fs.readdirSync(f.dir), []);
  assert.equal(f.revealed.length, 0);
});

test('a 302 to the local node RPC (http://127.0.0.1) is refused and never requested', { timeout: 5000 }, async () => {
  const f = fixture();
  const pending = f.download(row('payload'), () => {});
  f.requests[0].redirect('http://127.0.0.1:9005/send?address=0xFF&amount=1');
  await assert.rejects(pending, /non-https/);
  assert.equal(f.requests.length, 1, 'the loopback hop was never requested');
  assert.deepEqual(fs.readdirSync(f.dir), []);
});

test('a body larger than its declared content-length is aborted; nothing saved or revealed', { timeout: 15000 }, async () => {
  const f = fixture();
  const pending = f.download(row('far more bytes than declared'), () => {});
  const jam = jamThreadpool();
  f.requests[0].respond('far more bytes than declared', { 'content-length': '4' });
  await assert.rejects(pending, /declared size/);
  await jam; await settle();   // the write stream's async open must not recreate the .part after cleanup
  assert.deepEqual(fs.readdirSync(f.dir), []);
  assert.equal(f.revealed.length, 0);
});

test('a declared size over the 1 GB hard cap is refused before anything is written', { timeout: 5000 }, async () => {
  const f = fixture();
  const pending = f.download(row('x'), () => {});
  f.requests[0].respond('x', { 'content-length': String(1024 * 1024 * 1024 + 1) });
  await assert.rejects(pending, /over 1 GB/);
  assert.deepEqual(fs.readdirSync(f.dir), []);
});

test('a connection dropped mid-body leaves no stray .part behind', { timeout: 15000 }, async () => {
  const f = fixture();
  const pending = f.download(row('whatever'), () => {});
  const jam = jamThreadpool();
  f.requests[0].fail(new Error('socket hang up'));
  await assert.rejects(pending, /socket hang up/);
  await jam; await settle();
  assert.deepEqual(fs.readdirSync(f.dir), []);
  assert.equal(f.revealed.length, 0);
});

test('a PandaGet self row is downloaded ONLY from its pinned release asset (main-side guard)', { timeout: 5000 }, async () => {
  const f = fixture();
  const sha256 = digest('x');
  for (const bad of [
    { packageId: 'com.eurobuddha.pandaget.desktop.mac', version: '0.1.9', file: 'https://evil.example/PandaGet-0.1.9-arm64-notarized.dmg' },
    { packageId: 'com.eurobuddha.pandaget.desktop.mac', version: '0.1.9', file: 'https://github.com/someone/pandaget-desktop/releases/download/v0.1.9/PandaGet-0.1.9-arm64-notarized.dmg' },
    { packageId: 'not.pandaget', version: '0.1.9', file: 'https://evil.example/PandaGet-0.1.9-arm64-notarized.dmg' },
  ]) {
    await assert.rejects(f.download({ ...bad, sha256 }, () => {}), /not PandaGet's own release asset/, bad.file);
  }
  assert.equal(f.requests.length, 0, 'nothing was requested');
  const good = f.download({ packageId: 'com.eurobuddha.pandaget.desktop.mac', version: '0.1.9', file: f.selfAssetUrl('0.1.9'), sha256 }, () => {});
  assert.equal(f.requests.length, 1, 'the pinned asset is fetched');
  f.requests[0].respond('x');
  await good;
});


test('an installer 302 with a malformed Location rejects cleanly; no uncaught exception, no .part', { timeout: 5000 }, async () => {
  const f = fixture();
  const pending = f.download(row('payload'), () => {});
  setImmediate(() => f.requests[0].redirect('https://exa mple.com/x'));   // async, like a real response
  await assert.rejects(pending, /bad redirect/);
  await settle();
  assert.equal(f.requests.length, 1);
  assert.deepEqual(fs.readdirSync(f.dir), []);
  assert.equal(f.revealed.length, 0);
});
