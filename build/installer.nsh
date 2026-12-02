; Source-owned NSIS lifecycle guards for pinned electron-builder 26.18.0.
; Keep stock registry, shortcut, elevation and update behavior. One machine scope.
!macro customHeader
  !ifndef BUILD_UNINSTALLER
    Var ommPreviousDir
  !endif
!macroend

; Match only the game executable, never the uninstaller's own process or a path
; prefix. Refuse running games instead of force-closing them. 603 = not found.
!macro customCheckAppRunning
  nsProcess::_FindProcess /NOUNLOAD "${APP_EXECUTABLE_FILENAME}"
  Pop $R8
  nsProcess::_Unload
  StrCmp $R8 "603" omm_game_closed
  MessageBox MB_ICONSTOP|MB_OK "Close One More Move before installing or uninstalling. If it is already closed, the process check failed; retry." /SD IDOK
  SetErrorLevel 1
  Quit
  omm_game_closed:
  !ifndef BUILD_UNINSTALLER
    ; The parent installer must not hold the old directory as its CWD
    ; while ExecWait runs the old uninstaller.
    SetOutPath "$TEMP"
  !endif
!macroend

!macro customInit
  ; Do not automatically migrate a legacy per-user registration using a different
  ; uninstaller. The owner must remove that copy first.
  ReadRegStr $R8 HKCU "${INSTALL_REGISTRY_KEY}" InstallLocation
  StrCmp $R8 "" 0 omm_install_scope_conflict
  ReadRegStr $R8 HKCU "${UNINSTALL_REGISTRY_KEY}" UninstallString
  StrCmp $R8 "" omm_install_scope_ok
  omm_install_scope_conflict:
  MessageBox MB_ICONSTOP|MB_OK "A per-user One More Move installation is registered. Remove it first, then run this all-users installer. Saved scores are not removed by this installer." /SD IDOK
  SetErrorLevel 1
  Quit
  omm_install_scope_ok:
  ; Capture before the old uninstaller can remove its registry entries.
  ; Do not use stock function-local declarations before their definition.
  ReadRegStr $ommPreviousDir HKLM "${INSTALL_REGISTRY_KEY}" InstallLocation
  ClearErrors
  ; The stock .onInit sets OUTDIR to INSTDIR before resolving the registry.
  ; Release it now; installSection sets OUTDIR back after old-version removal.
  SetOutPath "$TEMP"
!macroend

; Replace the stock failure dialog (which lacks a silent default). Never
; proceed to overwrite a registered installation if old removal failed.
!macro customUnInstallCheck
  IfErrors omm_old_remove_failed
  StrCmp $R0 "0" 0 omm_old_remove_failed
  StrCmp $ommPreviousDir "" omm_old_remove_ok
  IfFileExists "$ommPreviousDir\${APP_EXECUTABLE_FILENAME}" omm_old_remove_failed
  IfFileExists "$ommPreviousDir\resources\app.asar" omm_old_remove_failed
  Goto omm_old_remove_ok
  omm_old_remove_failed:
  DetailPrint "Old-version removal failed (exit $R0)."
  MessageBox MB_ICONSTOP|MB_OK "One More Move could not remove the previous installation. Close the game and verify the registered installation before retrying." /SD IDOK
  SetErrorLevel 2
  Quit
  omm_old_remove_ok:
!macroend

!macro customUnInit
  ; initMultiUser may otherwise fall back to Program Files after a lost key.
  ReadRegStr $R8 HKLM "${INSTALL_REGISTRY_KEY}" InstallLocation
  StrCmp $R8 "" omm_uninstall_invalid
  StrCmp $R8 $INSTDIR 0 omm_uninstall_invalid
  ; Stock un.onInit sets OUTDIR to the original uninstall target before
  ; initMultiUser resolves INSTDIR from the registry. Refuse a redirected target.
  GetFullPathName $R8 "$INSTDIR"
  GetFullPathName $R9 "$OUTDIR"
  StrCmp $R8 $R9 0 omm_uninstall_invalid
  IfFileExists "$INSTDIR\${APP_EXECUTABLE_FILENAME}" 0 omm_uninstall_invalid
  IfFileExists "$INSTDIR\resources\app.asar" omm_uninstall_valid omm_uninstall_invalid
  omm_uninstall_invalid:
  MessageBox MB_ICONSTOP|MB_OK "One More Move cannot verify its registered installation. Repair using the matching installer and directory before uninstalling. No files have been removed." /SD IDOK
  SetErrorLevel 1
  Quit
  omm_uninstall_valid:
!macroend

; Preserve the stock update staging/rollback procedure. Unlike the stock
; final RMDir, require actual directory removal BEFORE registry/shortcut cleanup.
!macro customRemoveFiles
  ${if} ${isUpdated}
    CreateDirectory "$PLUGINSDIR\old-install"
    Push ""
    Call un.atomicRMDir
    Pop $R0
    ${if} $R0 != 0
      DetailPrint "File is busy, aborting: $R0"
      Push ""
      Call un.restoreFiles
      Pop $R0
      SetErrorLevel 1
      MessageBox MB_ICONSTOP|MB_OK "One More Move is busy. Close the game and retry." /SD IDOK
      SetErrorLevel 1
      Quit
    ${endif}
  ${endif}
  SetOutPath $TEMP
  ClearErrors
  RMDir /r "$INSTDIR"
  IfFileExists "$INSTDIR\*.*" 0 omm_files_removed
  DetailPrint "Removal incomplete: $INSTDIR"
  SetErrorLevel 1
  ; During an upgrade, restore the staged payload if directory removal failed.
  ${if} ${isUpdated}
    Push ""
    Call un.restoreFiles
    Pop $R0
  ${endif}
  MessageBox MB_ICONSTOP|MB_OK "One More Move could not remove its installation directory. Registration has been retained; close the game and retry, or repair the same directory first." /SD IDOK
  SetErrorLevel 1
  Quit
  omm_files_removed:
!macroend
