# Packaging (M6)

`npm run dist` runs the release privacy scan, builds, draws the icon, and has electron-builder (`electron-builder.yml`) write the NSIS installer, its `.blockmap` and `latest.yml` to `release/`, with `--publish never`. There is no portable build. The app is named Pixel Office; its `appId` equals `APP_USER_MODEL_ID`, so the installer's Start Menu shortcut carries the id the toasts use. The package holds only `dist/` (without `art-src/`), `dist-electron/` (without tests), `package.json`, and the runtime `node_modules` (electron-updater and what it needs). The installer also writes `resources/app-update.yml`, which names the GitHub repo the app updates from (`auto-update.md`).

## Sub-features

- `packaged-launch`: a packaged app with no mode flag runs the launch (`startMode`): `--project`, else the last project, else (the first start only) the folder dialog; then Claude Code in Windows Terminal, then the office. `electron .` in a checkout still opens the office only.
- `second-double-click`: with the office open, another double-click only brings it to the front: the single-instance lock comes first, before any dialog or terminal. The project switches with a click on its name.
- `userdata-pinned`: userData stays `%APPDATA%\claude-pixel-office` (not `%APPDATA%\Pixel Office`), so the app and the hook share `events.jsonl`, `launcher.json`, `controller.json` and `updater.log`.
- `hook-mode`: `Pixel Office.exe --hook` reads one hook payload from stdin, records it like `pixel-hook.js`, prints nothing but the console's line break and exits 0 in about 60 ms, before any window, lock or setting. It never loads electron-updater.
- `setup-packaged` (12/9 第 1 點): the one-click setup's status line runs the exe as node on `resources/app.asar/dist-electron/hook/pixel-statusline.js`, through Git Bash and PowerShell, with one line out and no blank first row. `--unsetup --out` takes the office's entries out of the isolated home. The installer includes `build-resources/installer.nsh`, whose `customUnInstall` asks before it runs `--unsetup`, and does nothing on an update (`${isUpdated}`) or a silent uninstall. See [setup](./setup.md).
- `hook-snippet-file`: an installed start writes `hook-snippet.json` next to `events.jsonl`: every office event runs the exe with `["--hook"]`, exec form, async, 5 s.
- `update-feed`: `release/win-unpacked/resources/app-update.yml` names `provider: github`, the owner and the repo, and has no `publisherName` (`win.verifyUpdateCodeSignature: false`); `release/latest.yml` names the version in `package.json`.
- `release-script`: `node scripts/release.ts` is a dry run: it checks the git tree is clean and at `origin/main`, the `gh` account is the `publish.owner`, the version is above the newest GitHub release (none counts), runs `npm run dist`, and checks the three files and `latest.yml`. Only `--confirm` uploads them with `gh release create v<version>`. `GH_CONFIG_DIR` comes from the caller's environment.
- `privacy-scan`: `npm run privacy-scan` fails on tracked local-only paths, the runner's home folder or login, real emails, key shapes (the tests' fake keys excepted), denylisted terms, and non-noreply commit identities. Hits print masked.

## Proof

- **Unit:** `src/shared/start-mode.test.ts`, `src/shared/launcher.test.ts`, `src/shared/hook-snippet.test.ts`, `src/main/services/update-service.test.ts`, `scripts/release.test.ts`, `scripts/privacy-scan.test.ts`, `scripts/build-icon.test.ts`.
- **Packaged e2e:** `npm run e2e:packaged` packs `release/win-unpacked`, then `e2e-packaged/m6-packaged.spec.ts` checks the asar contents (only runtime packages in `node_modules`), the no-flag launch through the fake terminal with `--project` and with the last project, the fake update ending in its install record, electron-updater loading from the asar, `hook-snippet.json`, the `--hook` command with only Windows on PATH, `--doctor --out`, the one-click setup's status line timing (Git Bash and PowerShell) and wrapping, `--unsetup --out`, and the NSIS include. `npm run pack` writes no `app-update.yml`; only `npm run dist` does.
- `drive.ts` drives `electron .` from the checkout, not the packaged exe, so no journey covers packaging.

## Manual checks (a verify run never does them)

- Install `release/Pixel-Office-Setup-<version>.exe`, double-click the shortcut, pick a folder: Windows Terminal runs `claude` there and the office opens. Close it and double-click again: no dialog, the same project.
- Upgrading from 0.1.0 (no updater): run the 0.2.0 setup once by hand. The folder page is filled in with the folder 0.1.0 went to (`InstallLocation` in the registry); keep it, so the Claude Code hooks still find `Pixel Office.exe` there. Later versions arrive through the banner.
- A toast names the app Pixel Office, not Electron, and a click on it in the Action Center brings the office forward.
- Run the one-click setup (or paste `hook-snippet.json` into Claude Code's settings by hand): the office shows live activity from the installed app, and Opus's quota from the status line.
- Uninstall from Windows Settings: the uninstaller asks whether to take the office out of Claude Code's and agy's settings, and 是 restores them, with backups. Never run this from a verify run.
- Not verifiable on this machine (decision 8): SmartScreen on an unsigned download, a fresh Windows account, a user folder with non-ASCII characters, a PC without Node or Git beyond the PATH-stripped hook test.
