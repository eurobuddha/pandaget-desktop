# PandaGet Desktop

A **download-only store** for the Minima family's **desktop** apps (minimaCore Desktop,
MinimaClassic Desktop, miniMall Studio). PandaGet Desktop detects your OS, lists the installers
built for it, downloads the one you pick, **verifies its SHA-256**, and reveals it in your file
manager. It installs nothing itself — you install the file the same way you would any download.

The desktop sibling of the Android **PandaGet**: same catalog, same verify-before-install ethos,
same reason to exist (a store that can't install anything can't misbehave).

## How it works
- Reads the same `apks.json` the Android stores read, via the main process (GitHub API → raw CDN
  → IPFS fallbacks — see `main/catalog.js`).
- Shows only rows whose catalog `source` matches your platform (`Mac` / `Windows` / `Linux`).
- Download streams to `~/Downloads`, hashing as it goes; a partial or hash-mismatched file is
  discarded and never revealed (`main/download.js`).
- The renderer (`renderer/`) is plain HTML/CSS/JS, ported from the family's web store front, with
  the PandaApps theme, grouping, and glowing "Recommended" card.

## Download integrity

Version 0.1.3 requires a valid catalog SHA-256 before downloading. Transfers targeting the same
filename cannot overlap; failures preserve an existing installer and allow retry. The stream
respects disk backpressure. Since 0.1.4 every hop of the catalog and installer transfers, redirects
included, must be https, so loopback (a local node's RPC) is never reachable. Since 0.1.5 a download
may not exceed its declared content-length (1 GB hard cap) and a catalog response is capped at 16 MB. `npm test` checks these cases without contacting a live server.

## Updating PandaGet itself

PandaGet updates itself from its own catalog row (`com.eurobuddha.pandaget.desktop.mac|win|linux`).
It has no separate feed. Since 0.1.4 it works like minimaCore Desktop's updater:
- the header shows a `v<version>` pill, plus an **Update &lt;version&gt;** pill when the catalog has a
  newer build with a valid SHA-256 whose file is exactly this repo's release asset for that
  version (`PandaGet-<v>-arm64-notarized.dmg`, `PandaGet.Setup.<v>.exe`, `PandaGet-<v>.AppImage`
  under `github.com/eurobuddha/pandaget-desktop/releases/download/v<v>/`); any other row is not
  offered and gets no download button, and since 0.1.6 the main process refuses to download a
  PandaGet installer from anywhere else as well;
- the pill opens PandaGet's own row, which acts as the update card: **Update to v…** downloads,
  verifies and reveals the installer, and **Check for updates** reads the catalog again;
- the catalog is read again every 6 hours in the background. A failed background check stays
  silent.

Nothing installs itself. You open the revealed installer and replace PandaGet.

## Build
```
npm ci
npm run dist:mac:signed   # mac: build + notarize DMG + verify (needs the `minimadesk` keychain profile)
npm run dist:win          # Windows nsis .exe (unsigned)
npm run dist:linux        # Linux AppImage
```
`dist:mac:signed` requires the "Developer ID Application: … (Z4JD286WF4)" cert in the login
keychain and the `minimadesk` notarytool keychain profile — the same setup as `minimaDesk` and
`minimacore-desktop`. `scripts/verify-mac.sh` proves the DMG installs cleanly on any Mac.

CI (`.github/workflows/desktop-build.yml`) builds all three platforms on a `v*` tag and signs mac
when the repo secrets exist; otherwise the locally-signed mac DMG is uploaded over CI's.

## Release (one command, all three platforms)
After bumping `package.json` and `npm run dist:mac:signed`, run:
```
scripts/release-desktop.sh <ver> "release notes"
```
It tags `v<ver>`, waits for the CI matrix (mac/win/linux), uploads the signed Mac DMG over CI's,
then bumps the three PandaGet Desktop rows of the PandaApps catalog (`../minima-core-apks`, via its
`publish-app.py`) and pushes — exiting non-zero unless all three rows end up at `<ver>`. PandaGet
Desktop self-updates from that catalog, so there is no separate update feed to maintain. Same family
rule as `minimacore-desktop` / `minimaDesk`'s `release-desktop.sh`.

## Distribution
Installers are GitHub Release assets on this repo; the three catalog rows (PandaGet Desktop
Mac/Windows/Linux) in `desktop/minima-core-apks/apks.json` point at them, each with a SHA-256.

Windows `.exe` is unsigned (SmartScreen will warn); the Linux AppImage needs no signing; the mac
DMG is signed + notarized.

## License
MIT © 2026 eurobuddha
