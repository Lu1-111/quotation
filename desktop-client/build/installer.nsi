; 可知星域桌面客户端 NSIS 安装脚本（单遍原生编译，内建完整卸载向导与运行检测）
Var newStartMenuLink
Var oldStartMenuLink
Var newDesktopLink
Var oldDesktopLink
Var oldShortcutName
Var oldMenuDirectory

!include "common.nsh"
!include "MUI2.nsh"
!include "multiUser.nsh"

; 精确按可执行文件名检测旧实例，避免 electron-builder 默认 PowerShell 前缀匹配误伤安装包自身或同名目录进程
!macro customCheckAppRunning
  nsExec::Exec `"$CmdPath" /C tasklist /FI "USERNAME eq %USERNAME%" /FI "IMAGENAME eq ${APP_EXECUTABLE_FILENAME}" /FO CSV /NH | "$SYSDIR\findstr.exe" /B /I /C:"\"${APP_EXECUTABLE_FILENAME}\""`
  Pop $R0
  ${if} $R0 == 0
    MessageBox MB_OKCANCEL|MB_ICONEXCLAMATION "$(appRunning)" /SD IDOK IDOK +2
    Quit
    nsExec::Exec `"$SYSDIR\taskkill.exe" /IM "${APP_EXECUTABLE_FILENAME}" /T /F`
    Pop $0
    Sleep 500
  ${endIf}
!macroend

!include "allowOnlyOneInstallerInstance.nsh"

RequestExecutionLevel user

Var appExe
Var launchLink

!include "assistedInstaller.nsh"

; 同时注册卸载向导页面（MUI2 要求位于 addLangs 之前）
!insertmacro MUI_UNPAGE_WELCOME
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_UNPAGE_FINISH

!insertmacro addLangs

Function .onInit
  Call setInstallSectionSpaceRequired

  SetOutPath $INSTDIR
  ${LogSet} on

  !insertmacro check64BitAndSetRegView
  ${IfNot} ${UAC_IsInnerInstance}
    !insertmacro ALLOW_ONLY_ONE_INSTALLER_INSTANCE
  ${EndIf}

  !insertmacro initMultiUser
FunctionEnd

!include "installUtil.nsh"
!include "installer.nsh"

Section "install" INSTALL_SECTION_ID
  InitPluginsDir

  ${IfNot} ${Silent}
    SetDetailsPrint none
  ${endif}

  StrCpy $appExe "$INSTDIR\${APP_EXECUTABLE_FILENAME}"

  # must be called before uninstallOldVersion
  !insertmacro setLinkVars

  ${ifNot} ${UAC_IsInnerInstance}
    !insertmacro CHECK_APP_RUNNING
  ${endif}

  Var /GLOBAL keepShortcuts
  StrCpy $keepShortcuts "false"
  !insertMacro setIsTryToKeepShortcuts
  ${if} $isTryToKeepShortcuts == "true"
    ReadRegStr $R1 SHELL_CONTEXT "${INSTALL_REGISTRY_KEY}" KeepShortcuts
    ${if} $R1 == "true"
    ${andIf} ${FileExists} "$appExe"
      StrCpy $keepShortcuts "true"
    ${endIf}
  ${endif}

  !insertmacro uninstallOldVersion SHELL_CONTEXT
  !insertmacro handleUninstallResult SHELL_CONTEXT

  SetOutPath $INSTDIR

  ; 安装前先探测目标目录是否可写：避免从低完整性目录直接运行安装包时，
  ; 因 Windows MIC 拒绝写入目标路径而被 7z 解压步骤误报成「无法关闭」。
  ClearErrors
  CreateDirectory "$INSTDIR"
  FileOpen $R8 "$INSTDIR\.__write_test__.tmp" w
  IfErrors 0 write_probe_ok
    MessageBox MB_OK|MB_ICONSTOP "无法写入安装目录：$\r$\n$INSTDIR$\r$\n$\r$\n原因：当前安装程序运行在低完整性目录中，被 Windows 拒绝写入该路径（或目标目录无写入权限）。$\r$\n$\r$\n解决方法：请先将安装包「复制」（不要剪切）到普通目录（例如 C:\Users\...\Downloads 下载目录），再双击运行安装。"
    Abort
  write_probe_ok:
  FileClose $R8
  Delete "$INSTDIR\.__write_test__.tmp"

  !ifdef UNINSTALLER_ICON
    File /oname=uninstallerIcon.ico "${UNINSTALLER_ICON}"
  !endif

  ; 解压内嵌应用包并由 NSIS 原生写入卸载程序
  !insertmacro extractEmbeddedAppPackage
  !insertmacro copyFile "$EXEPATH" "$LOCALAPPDATA\${APP_INSTALLER_STORE_FILE}"
  WriteUninstaller "$INSTDIR\${UNINSTALL_FILENAME}"

  !insertmacro registryAddInstallInfo
  !insertmacro addStartMenuLink $keepShortcuts
  !insertmacro addDesktopLink $keepShortcuts

  ${if} ${FileExists} "$newStartMenuLink"
    StrCpy $launchLink "$newStartMenuLink"
  ${else}
    StrCpy $launchLink "$INSTDIR\${APP_EXECUTABLE_FILENAME}"
  ${endIf}

  ${if} ${isForceRun}
  ${andIf} ${Silent}
    HideWindow
    !insertmacro StartApp
  ${endIf}
SectionEnd

Function setInstallSectionSpaceRequired
  !insertmacro setSpaceRequired ${INSTALL_SECTION_ID}
FunctionEnd

; ---------------- 卸载逻辑（单遍 NSIS 兼容：所有调用均使用 un. 前缀或内建指令） ----------------

Function un.checkAppRunning
  nsExec::Exec '"$SYSDIR\taskkill.exe" /IM "${APP_EXECUTABLE_FILENAME}" /T /F'
  Pop $0
  Sleep 400
FunctionEnd

Function un.onInit
  SetRegView 64
  SetShellVarContext current
  SetOutPath $INSTDIR
  ${LogSet} on
FunctionEnd

!ifndef UNINSTALL_SECTION_NAME
  !define UNINSTALL_SECTION_NAME "Uninstall"
!endif

Section "un.${UNINSTALL_SECTION_NAME}"
  SectionIn RO
  SetRegView 64
  SetShellVarContext current

  Call un.checkAppRunning

  SetOutPath $TEMP
  RMDir /r "$INSTDIR"

  WinShell::UninstAppUserModelId "${APP_ID}"

  !ifndef DO_NOT_CREATE_DESKTOP_SHORTCUT
    WinShell::UninstShortcut "$DESKTOP\${SHORTCUT_NAME}.lnk"
    Delete "$DESKTOP\${SHORTCUT_NAME}.lnk"
  !endif

  !ifndef DO_NOT_CREATE_START_MENU_SHORTCUT
    WinShell::UninstShortcut "$SMPROGRAMS\${SHORTCUT_NAME}.lnk"
    Delete "$SMPROGRAMS\${SHORTCUT_NAME}.lnk"
    ReadRegStr $R1 HKCU "${INSTALL_REGISTRY_KEY}" MenuDirectory
    ${ifNot} $R1 == ""
      RMDir /r "$SMPROGRAMS\$R1"
    ${endIf}
  !endif

  System::Call 'shell32::SHChangeNotify(i, i, i, i) v (0x08000000, 0, 0, 0)'

  DeleteRegKey HKCU "${UNINSTALL_REGISTRY_KEY}"
  !ifdef UNINSTALL_REGISTRY_KEY_2
    DeleteRegKey HKCU "${UNINSTALL_REGISTRY_KEY_2}"
  !endif
  DeleteRegKey HKCU "${INSTALL_REGISTRY_KEY}"
SectionEnd
