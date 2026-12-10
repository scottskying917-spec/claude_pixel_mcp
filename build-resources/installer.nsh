; Pixel Office's own uninstall step (12/9 第 1 點 S5), included by electron-builder.yml `nsis.include`.
; It asks whether to take the office's hooks and status line out of Claude Code's, agy's and Codex's settings, and if so runs
; the app's `--unsetup`, which backs each file up first and touches only the office's own entries.
; electron-updater runs the old uninstaller silently with --updated on every auto-update: then, and on any silent
; uninstall (no one to ask), it does nothing, or every update would take the hooks away.
; The exe writes its report to a file (`--out`): run from the uninstaller it has no console to print to. A failure
; (exit code not 0, or the exe would not start) says so, since the settings still hold the office's entries. It runs
; as the user the uninstaller runs as, so it only ever changes that user's settings.
!macro customUnInstall
  ${ifNot} ${isUpdated}
    ${ifNot} ${Silent}
      MessageBox MB_YESNO|MB_ICONQUESTION "要一起從 Claude Code、agy 和 Codex 的設定拿掉 Pixel Office 的 hook 和狀態列嗎？$\r$\n（會先備份原本的設定檔；你原本的狀態列會換回來）" /SD IDNO IDNO pixelOfficeKeepSettings
        Push $0
        InitPluginsDir
        ClearErrors
        ExecWait '"$INSTDIR\${APP_EXECUTABLE_FILENAME}" --unsetup --out "$PLUGINSDIR\unsetup.txt"' $0
        ${if} ${Errors}
        ${orIf} $0 != 0
          MessageBox MB_OK|MB_ICONEXCLAMATION "沒有拿掉 Pixel Office 的設定。$\r$\n請照使用說明「第一次設定」的手動步驟，自己從 ~/.claude/settings.json 和 ~/.gemini/config/hooks.json 拿掉。" /SD IDOK
        ${endIf}
        Pop $0
      pixelOfficeKeepSettings:
    ${endIf}
  ${endIf}
!macroend
