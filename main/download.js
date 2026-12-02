/*
 * download.js — download a desktop installer, verify its SHA-256, reveal it. Never install.
 *
 * The Panda promise on every platform: stream the file to a .part, hash while streaming, and
 * only rename .part → final AFTER the size and the mandatory sha256 gate
 * pass — a partial or tampered file never becomes the real installer. Then reveal it in the OS
 * file manager; the user installs it themselves (drag a .dmg, run an .exe, chmod+run an
 * .AppImage). Mirrors Android ApkDownloader.java + ApkExporter.java. No silent install exists.
 *
 * Progress is pushed to the window on "pg:progress" as { packageId, percent, phase, error, savedPath }.
 */
const { app, shell } = require("electron");
const https = require("https");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const activeDestinations = new Set();
// No desktop installer in the family is near this; it bounds a transfer that declares no length.
const MAX_BYTES = 1024 * 1024 * 1024;

// PandaGet's OWN installer may come from exactly one place: this repo's release for that version,
// under the asset name release-desktop.sh publishes for this OS. The renderer applies the same pin
// before it offers an update; this is the second guard, so the renderer is not the only one.
const SELF_PKG_PREFIX = "com.eurobuddha.pandaget.desktop.";
function selfAssetUrl(ver, platform = process.platform) {
  const v = String(ver || "");
  if (!/^\d+\.\d+\.\d+$/.test(v)) return null;
  const name = platform === "darwin" ? "PandaGet-" + v + "-arm64-notarized.dmg"
             : platform === "win32" ? "PandaGet.Setup." + v + ".exe" : "PandaGet-" + v + ".AppImage";
  return "https://github.com/eurobuddha/pandaget-desktop/releases/download/v" + v + "/" + name;
}
function isSelfAsset(row, url) {
  return String(row.packageId || "").startsWith(SELF_PKG_PREFIX) || /^PandaGet[-. ]/i.test(path.basename(url.pathname));
}

function hex(buf) { return buf.toString("hex"); }

/** GET with redirect following; streams body chunks to onData. Resolves on 200 end. */
function stream(url, { timeout = 15 * 60_000, maxRedirects = 6 } = {}, onResponse) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    // Checked on EVERY hop: a redirect is a new URL, and one 302 to http:// must not downgrade the
    // transfer of an installer (same rule as minimaCore Desktop's updater.js).
    if (u.protocol !== "https:") { reject(new Error("refusing a non-https download")); return; }
    const req = https.get(u, {
      headers: { "User-Agent": "PandaGet-Desktop/" + app.getVersion(), Accept: "*/*" },
      timeout
    }, res => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && maxRedirects > 0) {
        res.resume();
        // A malformed Location throws in new URL(); inside this response callback that would escape the
        // promise as an uncaught exception. Redirects are followed before onResponse opens the .part,
        // so no write stream exists yet and a plain reject cannot race a file open.
        let next;
        try { next = new URL(res.headers.location, url).toString(); } catch (e) { reject(new Error("bad redirect from the download host")); return; }
        stream(next, { timeout, maxRedirects: maxRedirects - 1 }, onResponse).then(resolve, reject);
        return;
      }
      if (res.statusCode !== 200) { res.resume(); return reject(new Error("HTTP " + res.statusCode)); }
      onResponse(res, resolve, reject);
    });
    req.on("timeout", () => req.destroy(new Error("timeout")));
    req.on("error", reject);
  });
}

/**
 * Download `row.file`, verify against `row.sha256`, save into ~/Downloads.
 * `emit(update)` is called with progress objects. Returns the saved absolute path.
 */
async function downloadInstaller(row, emit) {
  const url = String(row.file || "");
  const u = new URL(url);
  if (u.protocol !== "https:") throw new Error("refusing a non-https download");
  if (isSelfAsset(row, u) && url !== selfAssetUrl(row.version)) {
    throw new Error("Refusing: this is not PandaGet's own release asset for v" + (row.version || "?"));
  }

  const dir = app.getPath("downloads");
  fs.mkdirSync(dir, { recursive: true });
  const name = path.basename(u.pathname) || (String(row.name || "download").replace(/[^\w.-]+/g, "-"));
  const dest = path.join(dir, name);
  const want = String(row.sha256 || "").toLowerCase().trim();
  if (!/^[0-9a-f]{64}$/.test(want)) throw new Error("The catalog carries no valid SHA-256 for this installer");
  if (activeDestinations.has(dest)) throw new Error("This installer is already downloading");
  activeDestinations.add(dest);
  try {
    const part = dest + ".part";

    const md = crypto.createHash("sha256");
    let got = 0, total = 0, lastPct = -1;

    emit({ packageId: row.packageId, percent: 0, phase: "downloading" });

    await stream(url, {}, (res, resolve, reject) => {
      total = parseInt(res.headers["content-length"] || "0", 10) || 0;
      if (total > MAX_BYTES) { res.destroy(); reject(new Error("Refusing an installer over 1 GB")); return; }
      // Never write more than the server declared (or the hard cap when it declared nothing).
      const limit = total > 0 ? total : MAX_BYTES;
      const out = fs.createWriteStream(part);
      // Reject only once the write stream has CLOSED. createWriteStream opens the file asynchronously;
      // rejecting earlier let the caller's unlink(.part) run before the open, which then created an
      // empty .part in Downloads after the cleanup.
      let failed = false;
      const fail = err => {
        if (failed) return;
        failed = true;
        res.destroy();
        if (out.closed) { reject(err); return; }
        out.once("close", () => reject(err));
        out.destroy();
      };
      res.on("data", chunk => {
        if (failed) return;
        if (got + chunk.length > limit) {
          fail(new Error("Download is larger than " + (total > 0 ? "its declared size" : "1 GB") + " — aborted"));
          return;
        }
        if (!out.write(chunk)) res.pause();
        md.update(chunk);
        got += chunk.length;
        if (total > 0) {
          const pct = Math.floor((got / total) * 100);
          if (pct !== lastPct) { lastPct = pct; emit({ packageId: row.packageId, percent: pct, phase: "downloading" }); }
        }
      });
      out.on("drain", () => res.resume());
      res.on("end", () => out.end(resolve));
      res.on("error", fail);
      out.on("error", fail);
    }).catch(err => { try { fs.unlinkSync(part); } catch (e) {} throw err; });

    // --- integrity gates: a partial or tampered file never becomes the real installer ---
    try {
      if (got === 0) throw new Error("Empty download");
      if (total > 0 && got !== total) throw new Error("Incomplete (" + got + "/" + total + " bytes)");
      const actual = hex(md.digest());
      if (actual !== want) throw new Error("Checksum mismatch — download may be corrupt or tampered");
    } catch (e) {
      try { fs.unlinkSync(part); } catch (_) {}
      throw e;
    }

    fs.renameSync(part, dest);
    emit({ packageId: row.packageId, percent: 100, phase: "saved", savedPath: dest });
    shell.showItemInFolder(dest);   // revealed, not opened — the user installs it themselves
    return dest;
  } finally {
    activeDestinations.delete(dest);
  }
}

module.exports = { downloadInstaller, selfAssetUrl };
