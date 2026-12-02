// PandaGet's own update offer (renderer/app.js): the header pill, and the rule that an update the
// download step would refuse is never offered. Loads the real renderer in a vm with a stub DOM and
// a stub `window.pandaget`; no Electron, no network.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function elem() {
  return { style: {}, hidden: false, textContent: '', innerHTML: '', className: '',
    classList: { add() {}, remove() {} }, appendChild() {}, replaceWith() {}, scrollIntoView() {} };
}
function load(catalogReply) {
  const els = {};
  const document = { getElementById: id => (els[id] = els[id] || elem()), createElement: () => elem() };
  const pandaget = { platform: () => new Promise(() => {}), appVersion: () => new Promise(() => {}),
    catalog: () => Promise.resolve(catalogReply), onProgress() {} };
  const ctx = { document, window: { pandaget, addEventListener() {} }, location: { hash: '' }, navigator: {},
    setTimeout, clearTimeout, setInterval() {}, Promise, console };
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../renderer/app.js'), 'utf8'), ctx);
  ctx.PLATFORM = 'Mac'; ctx.APP_VERSION = '0.1.4'; ctx.SELF_PKG = 'com.eurobuddha.pandaget.desktop.mac';
  return { ctx, els };
}
const SHA = 'a'.repeat(64);
const self = over => ({ apps: [{ packageId: 'com.eurobuddha.pandaget.desktop.mac', source: 'Mac', version: '0.1.5',
  file: 'https://github.com/eurobuddha/pandaget-desktop/releases/download/v0.1.5/PandaGet-0.1.5-arm64-notarized.dmg',
  sha256: SHA, ...over }] });

test('a newer, hashed, https self row is offered and the pill says "Update <ver>"', () => {
  const { ctx, els } = load();
  ctx.setCatalog(self({}));
  assert.ok(ctx.selfUpdate());
  assert.equal(els.hdrUpdate.hidden, false);
  assert.equal(els.hdrUpdate.textContent, 'Update 0.1.5');
});

test('same/older version, bad sha256, http/loopback, or any file but this repo\'s own release asset is NOT offered', () => {
  const { ctx, els } = load();
  for (const over of [{ version: '0.1.4' }, { version: '0.1.3' }, { sha256: '' }, { sha256: 'abc' },
                      { sha256: 'g'.repeat(64) }, { file: 'http://example.com/PandaGet-0.1.5-arm64.dmg' },
                      { file: 'http://127.0.0.1:9005/send?amount=1' },
                      { file: 'https://github.com/someone-else/pandaget-desktop/releases/download/v0.1.5/PandaGet-0.1.5-arm64-notarized.dmg' },
                      { file: 'https://evil.example/eurobuddha/pandaget-desktop/releases/download/v0.1.5/PandaGet-0.1.5-arm64-notarized.dmg' },
                      { file: 'https://github.com/eurobuddha/pandaget-desktop/releases/download/v0.1.5/Other-0.1.5-arm64.dmg' },
                      { file: 'https://github.com/eurobuddha/pandaget-desktop/releases/download/v0.1.6/PandaGet-0.1.6-arm64-notarized.dmg' },
                      { file: 'https://github.com/eurobuddha/minimacore-desktop/releases/download/v0.1.5/PandaGet-0.1.5-arm64-notarized.dmg' }]) {
    ctx.setCatalog(self(over));
    assert.equal(ctx.selfUpdate(), null, JSON.stringify(over));
    assert.equal(els.hdrUpdate.hidden, true, JSON.stringify(over));
  }
});

test('background re-check: failure stays silent; success on a detail page is held, pill shows now', async () => {
  const quiet = load({ ok: false, error: 'offline' });
  quiet.ctx.setCatalog(self({ version: '0.1.4' }));
  quiet.ctx.backgroundCheck(); await new Promise(r => setImmediate(r));
  for (const id of ['error', 'toast']) {
    assert.notEqual(quiet.els[id] && quiet.els[id].style.display, 'block', 'a background check never surfaces an error (' + id + ')');
  }
  assert.equal(quiet.els.hdrUpdate.hidden, true);

  const { ctx, els } = load({ ok: true, ...self({}) });
  ctx.setCatalog(self({ version: '0.1.4' }));
  ctx.document.getElementById('detailView').style.display = 'block';
  const before = ctx.CATALOG;
  ctx.backgroundCheck(); await new Promise(r => setImmediate(r));
  assert.equal(ctx.CATALOG, before, 'the open detail page keeps the catalog its row keys index into');
  assert.ok(ctx.PENDING);
  assert.equal(els.hdrUpdate.textContent, 'Update 0.1.5');
});

test('the expected asset name per OS matches what release-desktop.sh publishes', () => {
  const { ctx } = load();
  const base = 'https://github.com/eurobuddha/pandaget-desktop/releases/download/v0.1.5/';
  ctx.PLATFORM = 'Mac'; assert.equal(ctx.selfAssetUrl('0.1.5'), base + 'PandaGet-0.1.5-arm64-notarized.dmg');
  ctx.PLATFORM = 'Windows'; assert.equal(ctx.selfAssetUrl('0.1.5'), base + 'PandaGet.Setup.0.1.5.exe');
  ctx.PLATFORM = 'Linux'; assert.equal(ctx.selfAssetUrl('0.1.5'), base + 'PandaGet-0.1.5.AppImage');
  assert.equal(ctx.selfAssetUrl('0.1.5/../../x'), null);
});
