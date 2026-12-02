/*
 * app.js — PandaGet Desktop renderer. A download-only store showing the family's DESKTOP apps
 * for THIS machine's OS. Grouping/glow/blurb are ported verbatim from the Android store (via the
 * web store port); downloads go through the main process (verify + reveal), never the browser.
 */
"use strict";

// ─── Groups — ported verbatim from the native store's Groups.java ────────────
var GROUP_ORDER = ["GET STARTED", "WALLETS", "FINANCE & TRADING", "SHOP & SELL", "SOCIAL",
                   "GAMES", "TOOLS", "DEVELOPER", "DESKTOP", "MORE"];
var CAT_GROUP = {
  core: "GET STARTED", store: "GET STARTED",
  wallet: "WALLETS", finance: "FINANCE & TRADING", shopping: "SHOP & SELL",
  social: "SOCIAL", games: "GAMES",
  tools: "TOOLS", utilities: "TOOLS", security: "TOOLS",
  developer: "DEVELOPER", desktop: "DESKTOP"
};
function groupFor(item) {
  return CAT_GROUP[String(item.category || "").trim().toLowerCase()] || "MORE";
}

var PANDAAPPS_URL = "https://github.com/eurobuddha/minima-core-android-pandaapps/releases/latest";

var PLATFORM = "Mac";        // "Mac" | "Windows" | "Linux" — matches the catalog `source`
var APP_VERSION = "";        // this app's own running version (from app.getVersion)
var SELF_PKG = "";           // catalog packageId of THIS app on this OS
var CATALOG = null;          // { apps:[...], disclaimer }
var PENDING = null;          // a background re-check's catalog, held while a detail page is open
var LAST_CHECK = 0;          // when the catalog (and so PandaGet's own update) was last read
var RECHECK_MS = 6 * 3600 * 1000;   // same cadence as minimaCore Desktop's updater
var expanded = {};           // detail key -> show-all-versions
var dl = {};                 // packageId -> { phase, percent, savedPath, error }
var toastTimer = null;

function el(id) { return document.getElementById(id); }

function ph() { var d = document.createElement("div"); d.className = "ph"; d.textContent = "◈"; return d; }
function iconEl(item) {
  if (!item.icon) return ph();
  var img = document.createElement("img"); img.className = "ico"; img.src = item.icon; img.alt = "";
  img.onerror = function () { img.replaceWith(ph()); };
  return img;
}

function toast(msg) {
  var t = el("toast");
  t.textContent = msg; t.className = "ok"; t.style.display = "block";
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(function () { t.style.display = "none"; }, 4000);
}
function copyText(s) {
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(s).then(function () { toast("Copied."); });
  }
}

// Desktop rows for THIS os: catalog `source` equals the platform (Mac/Windows/Linux). This
// captures the desktop apps AND the PandaGet Desktop self-rows, and excludes every APK.
function desktopItems(cat) {
  var c = cat || CATALOG;
  if (!c || !Array.isArray(c.apps)) return [];
  var p = PLATFORM.toLowerCase();
  return c.apps.filter(function (a) {
    return String(a.source || "").trim().toLowerCase() === p;
  });
}

// semver-ish compare on the numeric dotted part: 1 if a>b, -1 if a<b, 0 if equal.
function cmpVersion(a, b) {
  var pa = String(a || "").split(/[.-]/).map(function (x) { return parseInt(x, 10); });
  var pb = String(b || "").split(/[.-]/).map(function (x) { return parseInt(x, 10); });
  for (var i = 0; i < Math.max(pa.length, pb.length); i++) {
    var x = isFinite(pa[i]) ? pa[i] : 0, y = isFinite(pb[i]) ? pb[i] : 0;
    if (x !== y) return x > y ? 1 : -1;
  }
  return 0;
}
// The catalog row for THIS running app (its own OS build), and whether it's newer than us.
function selfRow(cat) {
  var items = desktopItems(cat);
  for (var i = 0; i < items.length; i++) if (items[i].packageId === SELF_PKG) return { it: items[i], key: i };
  return null;
}
// An update the download step would refuse (no valid sha256) or that is not this app's own release
// asset (wrong repo, host, tag or file name; any http link) is not an available update:
// offering it would put a dead "Update" button in front of the user (minimaCore updater.js rule).
function selfUpdate(cat) {
  var s = selfRow(cat);
  if (!s || !APP_VERSION || cmpVersion(s.it.version, APP_VERSION) <= 0) return null;
  if (!/^[0-9a-f]{64}$/i.test(String(s.it.sha256 || "").trim())) return null;
  if (String(s.it.file || "") !== selfAssetUrl(s.it.version)) return null;
  return s;
}
// The ONLY file PandaGet will offer as its own update: this repo's release for that version, under the
// asset name release-desktop.sh publishes for this OS. A catalog row pointing anywhere else is not offered.
function selfAssetUrl(ver) {
  var v = String(ver || "");
  if (!/^\d+\.\d+\.\d+$/.test(v)) return null;
  var name = PLATFORM === "Mac" ? "PandaGet-" + v + "-arm64-notarized.dmg"
           : PLATFORM === "Windows" ? "PandaGet.Setup." + v + ".exe" : "PandaGet-" + v + ".AppImage";
  return "https://github.com/eurobuddha/pandaget-desktop/releases/download/v" + v + "/" + name;
}
function isSelfUpdate(item) { var u = selfUpdate(); return !!u && u.it === item; }

// ─── PandaGet's own update: the header pill + a silent 6 h re-check of the catalog ──
function setCatalog(res) { CATALOG = res; PENDING = null; LAST_CHECK = Date.now(); drawPill(); }
function drawPill() {
  var u = selfUpdate(PENDING || CATALOG), b = el("hdrUpdate");
  b.hidden = !u;
  b.textContent = u ? ("Update " + u.it.version) : "";
}
// Open PandaGet's own row: its detail page is the update card (download → verify → reveal).
function openSelf() {
  if (PENDING) setCatalog(PENDING);
  var s = selfRow();
  if (!s) { goList(); return; }
  if ((location.hash || "").replace(/^#\/?/, "") === String(s.key)) route(); else goDetail(s.key);
}
// Background: never an error in front of the user. While a detail page is open the new catalog is
// held (row keys are indices into it) and adopted on the way back to the list; the pill shows now.
function backgroundCheck() {
  window.pandaget.catalog().then(function (res) {
    if (!res || !res.ok) return;
    if (el("detailView").style.display !== "none") { PENDING = res; drawPill(); return; }
    setCatalog(res); render();
  }).catch(function () {});
}

function descText(d) { if (Array.isArray(d)) d = d.join(" "); return d ? String(d) : ""; }

// Split a changelog-style description into lead + [{version,text}] — the native store's Blurb.parse().
function blurbParse(desc) {
  var s = descText(desc).trim();
  var re = /\bv(\d+\.\d+(?:\.\d+)?):\s*/g;
  var lead = s, notes = [], m, marks = [];
  while ((m = re.exec(s)) !== null) marks.push({ idx: m.index, end: re.lastIndex, ver: m[1] });
  if (marks.length) {
    lead = s.slice(0, marks[0].idx).trim();
    for (var i = 0; i < marks.length; i++) {
      var endTxt = (i + 1 < marks.length) ? marks[i + 1].idx : s.length;
      notes.push({ version: marks[i].ver, text: s.slice(marks[i].end, endTxt).trim() });
    }
  }
  return { lead: lead, notes: notes };
}

// ─── Routing: "" list, "#/<idx>" detail ──────────────────────────────────────
function route() {
  var h = (location.hash || "").replace(/^#\/?/, "");
  if (h !== "") showDetail(h); else showList();
}
function goList() { location.hash = ""; }
function goDetail(key) { location.hash = "#/" + key; }

function showList() {
  el("detailView").style.display = "none";
  el("listView").style.display = "block";
  el("error").style.display = "none";
  if (PENDING) setCatalog(PENDING);
  if (CATALOG) render(); else load();
}

function load() {
  el("loading").style.display = "block";
  window.pandaget.catalog().then(function (res) {
    if (!res || !res.ok) { showError(res && res.error ? ("Could not reach the catalog: " + res.error) : "Could not reach the catalog."); return; }
    setCatalog(res);
    route();
  }).catch(function (e) { showError("Could not reach the catalog: " + (e && e.message || e)); });
}

function render() {
  el("loading").style.display = "none";
  el("error").style.display = "none";
  if (CATALOG.disclaimer) el("disclaimer").textContent = CATALOG.disclaimer;
  el("note").innerHTML = "<b>Desktop installers for " + PLATFORM + ".</b> Open an app, Download it — " +
    "PandaGet verifies the file against its published SHA-256 and reveals it. Install it yourself; " +
    "PandaGet installs nothing.";

  var items = desktopItems();
  var host = el("groups");
  host.innerHTML = "";
  if (!items.length) { showError("No desktop apps for " + PLATFORM + " in the catalog yet."); return; }

  // A pinned UPDATES section when a newer PandaGet Desktop than the one running is in the catalog.
  var upd = selfUpdate();
  if (upd) {
    var uh = document.createElement("div"); uh.className = "ghead"; uh.textContent = "UPDATES · 1";
    host.appendChild(uh);
    host.appendChild(rowFor(upd.it, upd.key));
  }

  var byGroup = {};
  items.forEach(function (it, i) {
    if (upd && i === upd.key) return;   // already shown in UPDATES, don't duplicate
    var g = groupFor(it);
    (byGroup[g] = byGroup[g] || []).push({ it: it, key: i });
  });
  GROUP_ORDER.forEach(function (g) {
    var l = byGroup[g];
    if (!l || !l.length) return;
    var h = document.createElement("div"); h.className = "ghead"; h.textContent = g;
    host.appendChild(h);
    l.forEach(function (e) { host.appendChild(rowFor(e.it, e.key)); });
  });
  el("subtitle").textContent = items.length + (items.length === 1 ? " app for " : " apps for ") + PLATFORM;
}

function showError(extra) {
  el("loading").style.display = "none";
  var e = el("error");
  // textContent: `extra` can carry a slice of a catalog response, which is not ours to render as HTML.
  e.textContent = (extra ? (extra + " ") : "Could not load the catalog. ");
  var r = document.createElement("a"); r.id = "retry"; r.textContent = "Try again";
  r.onclick = function () { CATALOG = null; showList(); };
  e.appendChild(r);
  e.appendChild(document.createTextNode("."));
  e.style.display = "block";
}

// ─── Rows (icon · name/state · chevron) ──────────────────────────────────────
function rowFor(item, key) {
  var r = document.createElement("div"); r.className = "row";
  r.appendChild(iconEl(item));
  var mid = document.createElement("div"); mid.className = "mid";
  var nm = document.createElement("div"); nm.className = "name"; nm.textContent = item.name || "App";
  if (item.highlight) {
    r.className += " hot";
    var hb = document.createElement("span"); hb.className = "hotchip"; hb.textContent = item.highlight;
    nm.appendChild(hb);
  }
  mid.appendChild(nm);
  var st = document.createElement("div"); st.className = "state";
  var d = dl[item.packageId];
  var isSelf = item.packageId === SELF_PKG && APP_VERSION;
  if (d && d.phase === "saved") { st.className = "state saved"; st.textContent = "Saved to Downloads"; }
  else if (d && d.phase === "downloading") { st.textContent = "Downloading… " + (d.percent || 0) + "%"; }
  else if (isSelfUpdate(item)) {
    st.className = "state upd"; st.textContent = "Update available → v" + item.version + " (you have v" + APP_VERSION + ")";
  }
  else if (isSelf && cmpVersion(item.version, APP_VERSION) <= 0) { st.className = "state saved"; st.textContent = "Installed · v" + APP_VERSION + " · up to date"; }
  else { st.textContent = "v" + (item.version || "?") + "  ·  " + (item.source || "Desktop"); }
  mid.appendChild(st);
  r.appendChild(mid);
  var ch = document.createElement("span"); ch.className = "chev"; ch.textContent = "›";
  r.appendChild(ch);
  r.onclick = function () { goDetail(key); };
  return r;
}

// ─── Detail view ─────────────────────────────────────────────────────────────
function showDetail(key) {
  if (!CATALOG) { load(); return; }
  var item = desktopItems()[parseInt(key, 10)];
  if (!item) { showList(); return; }
  el("listView").style.display = "none";
  el("detailView").style.display = "block";
  el("dtitle").textContent = item.name || "App";
  el("backBtn").onclick = function () { goList(); };
  renderDetail(item, key);
}

function renderDetail(item, key) {
  var body = el("detailBody");
  body.innerHTML = "";

  var hero = document.createElement("div"); hero.className = "hero";
  hero.appendChild(iconEl(item));
  var hc = document.createElement("div");
  var hn = document.createElement("div"); hn.className = "hname"; hn.textContent = item.name || "App";
  if (item.highlight) {
    var hhb = document.createElement("span"); hhb.className = "hotchip"; hhb.textContent = item.highlight;
    hn.appendChild(hhb);
  }
  hc.appendChild(hn);
  var hv = document.createElement("div"); hv.className = "hver";
  hv.textContent = "v" + (item.version || "?") + (item.category ? ("  ·  " + item.category) : "");
  hc.appendChild(hv);
  if (item.source) { var hs = document.createElement("div"); hs.className = "hsrc"; hs.textContent = item.source; hc.appendChild(hs); }
  hero.appendChild(hc);
  body.appendChild(hero);

  // ── Action area (Download → verify → reveal) ──
  if (item.file) body.appendChild(actionArea(item, key));

  if (item.repo && /^https?:\/\//i.test(item.repo)) {
    var src = document.createElement("button");
    src.className = "sbtn"; src.textContent = "View source code  ↗";
    src.onclick = function () { window.pandaget.openExternal(item.repo); };
    body.appendChild(src);
  }

  var b = blurbParse(item.description);
  if (b.lead) {
    body.appendChild(sectionHead("About"));
    var p = document.createElement("div"); p.className = "para"; p.textContent = b.lead;
    body.appendChild(p);
  }
  if (b.notes.length) {
    body.appendChild(sectionHead("What's new"));
    var showAll = !!expanded[key];
    var shown = showAll ? b.notes : b.notes.slice(0, 2);
    shown.forEach(function (n) {
      var w = document.createElement("div"); w.className = "vnote";
      var vl = document.createElement("div"); vl.className = "vlabel"; vl.textContent = "v" + n.version;
      w.appendChild(vl);
      var tx = document.createElement("div"); tx.className = "para"; tx.textContent = n.text;
      w.appendChild(tx);
      body.appendChild(w);
    });
    if (!showAll && b.notes.length > 2) {
      var more = document.createElement("button"); more.className = "showall";
      more.textContent = "Show all " + b.notes.length + " versions  ⌄";
      more.onclick = function () { expanded[key] = true; renderDetail(item, key); };
      body.appendChild(more);
    }
  }

  body.appendChild(sectionHead("Details"));
  var t = document.createElement("div"); t.className = "dtable";
  detailRow(t, "Version", "v" + (item.version || "?") + (item.versionCode ? (" (" + item.versionCode + ")") : ""));
  if (item.category) detailRow(t, "Category", item.category);
  detailRow(t, "Publisher", item.source || "PandaGet");
  if (item.packageId) detailRow(t, "Package", item.packageId, true);
  if (item.sha256) detailRow(t, "SHA-256", item.sha256, true, true);   // full value, never truncated
  if (item.file) { try { detailRow(t, "Host", new URL(item.file).hostname); } catch (e) {} }
  body.appendChild(t);
}

function actionArea(item, key) {
  var wrap = document.createElement("div");
  var d = dl[item.packageId] || {};
  var f = String(item.file).toLowerCase();
  var kind = f.indexOf(".dmg") >= 0 ? "installer (.dmg)"
           : f.indexOf(".appimage") >= 0 ? "app (.AppImage)"
           : f.indexOf(".exe") >= 0 ? "installer (.exe)" : "file";

  if (d.phase === "downloading") {
    var btn = document.createElement("button"); btn.className = "abtn"; btn.disabled = true;
    btn.textContent = "Downloading… " + (d.percent || 0) + "%";
    wrap.appendChild(btn);
    var bar = document.createElement("div"); bar.className = "pbar";
    var fill = document.createElement("span"); fill.style.width = (d.percent || 0) + "%";
    bar.appendChild(fill); wrap.appendChild(bar);
    return wrap;
  }

  if (d.phase === "saved" && d.savedPath) {
    var reveal = document.createElement("button"); reveal.className = "abtn"; reveal.textContent = "Reveal in " + revealName();
    reveal.onclick = function () { window.pandaget.reveal(d.savedPath); };
    wrap.appendChild(reveal);
    var open = document.createElement("button"); open.className = "sbtn";
    open.textContent = process_isMac() ? "Open the .dmg" : "Open the " + kind;
    open.onclick = function () { window.pandaget.open(d.savedPath); };
    wrap.appendChild(open);
    var redl = document.createElement("button"); redl.className = "sbtn"; redl.textContent = "Download again";
    redl.onclick = function () { startDownload(item, key); };
    wrap.appendChild(redl);
    var s = document.createElement("div"); s.className = "stateline saved";
    s.textContent = (item.packageId === SELF_PKG)
      ? "Saved & verified — open it and replace PandaGet to finish updating."
      : "Saved & verified — open it to install. PandaGet installs nothing itself.";
    wrap.appendChild(s);
    return wrap;
  }

  var isSelf = item.packageId === SELF_PKG && APP_VERSION;
  var isUpd = isSelfUpdate(item);
  // A NEWER PandaGet row that failed the pin (wrong repo/host/name, bad sha256) gets no download
  // button at all: only the update card, which says why it is not offered.
  if (isSelf && !isUpd && cmpVersion(item.version, APP_VERSION) > 0) {
    wrap.appendChild(updateCard(item, false));
    return wrap;
  }
  var dbtn = document.createElement("button"); dbtn.className = "abtn";
  dbtn.textContent = isUpd ? ("Update to v" + item.version) : (isSelf ? ("Re-download v" + item.version) : ("Download for " + PLATFORM));
  dbtn.onclick = function () { startDownload(item, key); };
  wrap.appendChild(dbtn);
  var line = document.createElement("div"); line.className = "stateline";
  if (isUpd) {
    line.textContent = "You have v" + APP_VERSION + ". Downloads the new " + kind
      + " (verified against its SHA-256), then reveals it — open it and replace PandaGet to finish updating.";
  } else {
    line.textContent = item.sha256
      ? "Downloads the " + kind + " to your Downloads folder — verified against its SHA-256, then revealed."
      : "Downloads the " + kind + " to your Downloads folder, then reveals it.";
  }
  wrap.appendChild(line);
  if (d.phase === "error" && d.error) {
    var err = document.createElement("div"); err.className = "stateline err"; err.textContent = d.error;
    wrap.appendChild(err);
  }
  if (isSelf) wrap.appendChild(updateCard(item, isUpd));
  return wrap;
}

// PandaGet's own row doubles as its update card (this app has no Settings screen): where it stands
// against the catalog, and a "Check now" that re-reads the catalog on demand.
function updateCard(item, isUpd) {
  var box = document.createElement("div");
  var chk = document.createElement("button"); chk.className = "sbtn"; chk.textContent = "Check for updates";
  var st = document.createElement("div"); st.className = "stateline";
  var when = LAST_CHECK ? " (checked " + new Date(LAST_CHECK).toLocaleTimeString() + ")" : "";
  st.textContent = isUpd ? ("A newer PandaGet is in the catalog" + when + ".")
    : cmpVersion(item.version, APP_VERSION) > 0 ? ("v" + item.version + " is listed, but not as PandaGet's own release asset with a valid SHA-256, so it is not offered" + when + ".")
    : ("You run the newest build, v" + APP_VERSION + when + ".");
  chk.onclick = function () {
    chk.disabled = true; st.className = "stateline"; st.textContent = "Checking…";
    window.pandaget.catalog().then(function (res) {
      if (!res || !res.ok) throw new Error((res && res.error) || "network error");
      setCatalog(res);
      openSelf();
    }).catch(function (e) {
      chk.disabled = false; st.className = "stateline err";
      st.textContent = "Could not read the catalog (" + ((e && e.message) || e) + "). Running v" + APP_VERSION + ".";
    });
  };
  box.appendChild(chk); box.appendChild(st);
  return box;
}

function startDownload(item, key) {
  dl[item.packageId] = { phase: "downloading", percent: 0 };
  renderDetail(item, key);
  window.pandaget.download(item).then(function (res) {
    if (!res || !res.ok) { dl[item.packageId] = { phase: "error", error: (res && res.error) || "Download failed" }; }
    else { dl[item.packageId] = { phase: "saved", savedPath: res.savedPath }; }
    if (isCurrentDetail(key)) renderDetail(item, key);
  });
}

function isCurrentDetail(key) {
  return el("detailView").style.display !== "none" &&
         (location.hash || "").replace(/^#\/?/, "") === String(key);
}
function process_isMac() { return PLATFORM === "Mac"; }
function revealName() { return PLATFORM === "Mac" ? "Finder" : PLATFORM === "Windows" ? "Explorer" : "Files"; }

function sectionHead(txt) { var h = document.createElement("div"); h.className = "shead"; h.textContent = txt; return h; }
function detailRow(table, label, value, mono, copyable) {
  var r = document.createElement("div"); r.className = "drow";
  var k = document.createElement("div"); k.className = "k"; k.textContent = label; r.appendChild(k);
  var v = document.createElement("div"); v.className = "v" + (mono ? " mono" : "");
  v.textContent = value; r.appendChild(v);           // full value, never truncated
  if (copyable) {
    var c = document.createElement("span"); c.className = "copy"; c.textContent = "COPY";
    r.style.cursor = "pointer";
    r.onclick = function () { copyText(value); };
    r.appendChild(c);
  }
  table.appendChild(r);
}

// ─── Live download progress from main ─────────────────────────────────────────
window.pandaget.onProgress(function (u) {
  if (!u || !u.packageId) return;
  var prev = dl[u.packageId] || {};
  if (u.phase === "downloading") dl[u.packageId] = { phase: "downloading", percent: u.percent || 0 };
  else if (u.phase === "saved") dl[u.packageId] = { phase: "saved", savedPath: u.savedPath };
  else if (u.phase === "error") dl[u.packageId] = { phase: "error", error: u.error };
  // refresh whichever view is showing this app
  var det = el("detailView").style.display !== "none";
  if (det) {
    var key = (location.hash || "").replace(/^#\/?/, "");
    var item = CATALOG ? desktopItems()[parseInt(key, 10)] : null;
    if (item && item.packageId === u.packageId) renderDetail(item, key);
  } else if (CATALOG) {
    render();
  }
});

// ─── Refresh — re-fetch the catalog on demand ────────────────────────────────
function refreshCatalog() {
  var btn = el("refreshBtn");
  if (btn) btn.classList.add("spin");
  window.pandaget.catalog().then(function (res) {
    if (btn) btn.classList.remove("spin");
    if (res && res.ok) {
      setCatalog(res);
      if ((location.hash || "") !== "") location.hash = "";   // back to list (fires route → render)
      else showList();
      toast("Catalog refreshed.");
    } else {
      toast("Couldn't refresh — " + ((res && res.error) || "network error"));
    }
  }).catch(function () { if (btn) btn.classList.remove("spin"); toast("Couldn't refresh."); });
}

// ─── Boot ─────────────────────────────────────────────────────────────────────
el("phoneLink").onclick = function () { window.pandaget.openExternal(PANDAAPPS_URL); };
el("refreshBtn").onclick = refreshCatalog;
el("hdrUpdate").onclick = openSelf;
window.addEventListener("hashchange", route);
Promise.all([window.pandaget.platform(), window.pandaget.appVersion()]).then(function (r) {
  PLATFORM = r[0] || "Mac";
  APP_VERSION = r[1] || "";
  SELF_PKG = "com.eurobuddha.pandaget.desktop." + (PLATFORM === "Mac" ? "mac" : PLATFORM === "Windows" ? "win" : "linux");
  if (APP_VERSION) el("hdrVer").textContent = "v" + APP_VERSION;
  load();
  setInterval(backgroundCheck, RECHECK_MS);
});
