# Auto-update

The installed app looks for a new version on GitHub Releases (`electron-updater`, `publish` in `electron-builder.yml`) at each start and every 6 hours. When one is out, a banner at the bottom right says `有新版本 x.y.z，點這裡更新` and a glowing gift box with a `新版本` label stands at `{7,12}`, left of the walk from the spawn to the door. A click on the banner, a click on the box, or Enter or Space beside it downloads the update with its progress on the banner, then quits into the installer, which installs silently into the same folder and restarts the app with `--updated`. That restart opens the office on the last project with no second Claude Code. A failed check (no network, no release yet) only writes `updater.log` in userData. A failed download says why on the banner and takes a click to try again. ✕ closes the banner for that version this run; the box stays. A development checkout never checks.

## Sub-features

- `update-offer`: `update.phase` `available`, the banner with its text and a pointer cursor, the box and its pulsing glow, the `#update-box-label` 「新版本」.
- `update-box-blocks`: while the box stands the player cannot step onto `{7,12}`; one it showed up under walks off. With no update the tile is plain floor.
- `update-triggers`: the banner click and the box click (while a window is open either click only closes the window, 12/10 第 8 點), and Enter or Space beside the box or on it. A click on the box first walks the player beside it (12/9 第 6 點), then starts the update.
- `update-progress`: `downloading` with `percent`, then `installing`, whose banner takes no click.
- `update-failed`: `failed` with a plain reason (`網路連不上`, `下載的檔案驗證不過` or `下載沒有完成`), never the raw error; a click retries.
- `update-close`: ✕ hides the banner (`update.bannerShown` false) for that version while it offers or failed; a start shows the progress again.
- `update-stack`: the update banner and the find-me banner stack in `#corner-banners`, never overlapping.
- `update-isolated`: in isolated mode nothing touches the network. `<dataDir>/fake-update.json` (`{ "version": "0.2.1", "failDownloads": 1 }`) stands in for GitHub Releases, read at start; without it there is no update. A download counts up in three steps, its first `failDownloads` fail, and the install writes `<dataDir>/update-install.json` (`{ version, silent: true, runAfter: true }`) instead of quitting.

## How to get to it (user POV)

- Open the installed app while a newer release is on GitHub. Click the banner, or walk to the box and press Enter. The office closes and comes back on the new version.

## Driving it with drive.ts

- **Whole feature.** Run `D app --journey auto-update --set 'fake-update.json={"version":"0.2.1","failDownloads":1}'`. Without the file, or with `failDownloads` under 1, it stops at once with that command. It prints a `PASS` line per check and `RESULT PASS`:
  1. `update.phase` turns `available`; the banner reads `有新版本 0.2.1，點這裡更新` and takes the mouse, and the label shows. See `NN-offer.png` and the close-up `NN-box-closeup.png`.
  2. The player walks left to `{7,11}`; ArrowDown only turns it to face the box.
  3. A click on the banner: `downloading` (`NN-downloading.png`), then `failed`, the banner reading `更新失敗：下載沒有完成，點這裡再試一次`, and no `update-install.json` (`NN-failed.png`).
  4. ✕ hides the banner (`update.bannerShown` false); the box and its label stay.
  5. Enter beside the box: `downloading`, then `installing`, the banner reading `正在安裝，辦公室會自動重新開啟` and taking no click, and `update-install.json` holding `{ "version": "0.2.1", "silent": true, "runAfter": true }` (`NN-installing.png`). The guards saw no real toast.
- **Proof.** `result.json`, `steps.jsonl` (each `wait-state:` with the phase it saw) and the five PNGs.

## Gotchas

- The fake is read once at start; write it with `--set` before the app opens, never with `emit:` during the run.
- The real path (GitHub, the download, the signature and sha512 checks, the silent installer, the `--updated` restart) is out of bounds for verify runs. `src/main/services/update-service.test.ts` drives electron-updater's API with a mock; `e2e-packaged/m6-packaged.spec.ts` loads electron-updater from the packaged asar.
- There is no code signing: `win.verifyUpdateCodeSignature: false` leaves `publisherName` out of `app-update.yml`, and electron-updater 6 then skips the Authenticode check and relies on `latest.yml`'s sha512.

## Manual checks (a verify run never does them)

- With 0.2.0 installed into its folder, publish a 0.2.1 (`scripts/release.ts --confirm`), start the app: the banner and box show; a click installs and the office comes back as 0.2.1 in the same folder, and the Claude Code hooks still run `Pixel Office.exe --hook` there.
- Unplug the network and start the app: no banner, and `updater.log` in `%APPDATA%\claude-pixel-office\` says why.
