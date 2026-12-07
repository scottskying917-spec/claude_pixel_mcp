# Packaging (M6)

`npm run dist` runs the release privacy scan, builds, draws the icon, and has electron-builder (`electron-builder.yml`) write an NSIS installer and a portable `.exe` to `release/`. The app is named Pixel Office; its `appId` equals `APP_USER_MODEL_ID`, so the installer's Start Menu shortcut carries the id the toasts use. The package holds only `dist/` (without `art-src/`), `dist-electron/` (without tests) and `package.json`.

## Sub-features

- `packaged-launch`: a packaged app with no mode flag runs the launch (`startMode`): the folder dialog (or `--project`), Claude Code in Windows Terminal, then the office. `electron .` in a checkout still opens the office only.
- `second-double-click`: with the office open, another double-click asks for a project and opens another Claude Code; the running office shows both projects. A cancel asks for the single-instance lock, so the open office comes to the front.
- `userdata-pinned`: userData stays `%APPDATA%\claude-pixel-office` (not `%APPDATA%\Pixel Office`), so the app and the hook share `events.jsonl`, `launcher.json` and `controller.json`.
- `hook-mode`: `Pixel Office.exe --hook` reads one hook payload from stdin, records it like `pixel-hook.js`, prints nothing but the console's line break and exits 0 in about 60 ms, before any window, lock or setting.
- `hook-snippet-file`: an installed (non-portable) start writes `hook-snippet.json` next to `events.jsonl`: every office event runs the exe with `["--hook"]`, exec form, async, 5 s. Portable builds skip it.
- `privacy-scan`: `npm run privacy-scan` fails on tracked local-only paths, the runner's home folder or login, real emails, key shapes (the tests' fake keys excepted), denylisted terms, and non-noreply commit identities. Hits print masked.

## Proof

- **Unit:** `src/shared/start-mode.test.ts`, `src/shared/hook-snippet.test.ts`, `scripts/privacy-scan.test.ts`, `scripts/build-icon.test.ts`.
- **Packaged e2e:** `npm run e2e:packaged` packs `release/win-unpacked`, then `e2e-packaged/m6-packaged.spec.ts` checks the asar contents, the no-flag launch through the fake terminal (isolated), `hook-snippet.json`, the `--hook` command with only Windows on PATH, and `--doctor --out`.
- `drive.ts` drives `electron .` from the checkout, not the packaged exe, so no journey covers packaging.

## Manual checks (a verify run never does them)

- Install `release/Pixel-Office-Setup-<version>.exe`, double-click the shortcut, pick a folder: Windows Terminal runs `claude` there and the office opens.
- A toast names the app Pixel Office, not Electron, and a click on it in the Action Center brings the office forward.
- Paste `hook-snippet.json` into Claude Code's settings: the office shows live activity from the installed app.
- Not verifiable on this machine (decision 8): SmartScreen on an unsigned download, a fresh Windows account, a user folder with non-ASCII characters, a PC without Node or Git beyond the PATH-stripped hook test.
