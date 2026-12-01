"""Independent Windows installer, generated outside the frozen application bundle."""
import json
import os
import uuid

from core.update_window import WINDOW_SCRIPT


def write_installer(install_dir, staged_dir, plan_path, root, wait_pids, exe_name, theme=None, version="", *,
                    transaction_id=None, previous_version="", plan_digest="", previous_inventory=None):
    transaction = os.path.join(root, "transactions", transaction_id or uuid.uuid4().hex)
    os.makedirs(transaction, exist_ok=bool(transaction_id))
    config = {"install_dir": install_dir, "source_dir": staged_dir, "plan_path": plan_path,
              "wait_pids": wait_pids, "exe_name": exe_name, "version": version,
              "theme": theme or {}, "id": os.path.basename(transaction), "previous_version": previous_version,
              "previous_inventory": previous_inventory, "plan_digest": plan_digest, "same_volume": bool(plan_digest)}
    with open(os.path.join(transaction, "config.json"), "w", encoding="utf-8") as handle:
        json.dump(config, handle, ensure_ascii=False)
    script = os.path.join(transaction, "install.ps1")
    with open(script, "w", encoding="utf-8-sig", newline="\r\n") as handle:
        handle.write(INSTALLER_SCRIPT)
    with open(os.path.join(transaction, "恢复说明.txt"), "w", encoding="utf-8") as handle:
        backup = os.path.dirname(staged_dir) if plan_digest else os.path.join(transaction, "backup")
        handle.write('如果安装中断，请先关闭应用，再在 PowerShell 中执行以下命令恢复本次已修改的文件。\n'
                     '恢复前请保留本目录和暂存及备份位置：' + backup + '\n'
                     'powershell.exe -NoProfile -ExecutionPolicy Bypass -STA -File "' + script + '" -Recover\n')
    return script


INSTALLER_SCRIPT = r'''param([switch]$Headless, [switch]$Recover, [switch]$Resume, [string]$TransactionRoot, [string]$ExpectedInstall, [string]$PreviewImage, [double]$PreviewScale=1)
$ErrorActionPreference = 'Stop'
# Process-local .NET handling plus extended paths: no system registry change is required.
[AppContext]::SetSwitch('Switch.System.IO.UseLegacyPathHandling', $false)
[AppContext]::SetSwitch('Switch.System.IO.BlockLongPaths', $false)
function Native-Path($path) {
 if($path.StartsWith('\\?\')) { return $path }
 $full=[IO.Path]::GetFullPath($path)
 if($full.StartsWith('\\')) { return '\\?\UNC\'+$full.Substring(2) }
 return '\\?\'+$full
}
function File-Exists($path) { return [IO.File]::Exists((Native-Path $path)) }
function Path-Exists($path) { return (File-Exists $path) -or [IO.Directory]::Exists((Native-Path $path)) }
function Remove-File($path) {
 $native=Native-Path $path
 if([IO.File]::Exists($native)) {
  [IO.File]::SetAttributes($native, ([IO.File]::GetAttributes($native) -band (-bnot [IO.FileAttributes]::ReadOnly)))
  [IO.File]::Delete($native)
 }
}
$root = if($TransactionRoot){[IO.Path]::GetFullPath($TransactionRoot)}else{$PSScriptRoot}
$script:diagnosticId = Split-Path -Leaf $root
$script:diagnosticStage = 'bootstrap'
$script:readyPublished = $false
$script:mutexCreated = $null
$script:mutexAcquired = $false
$script:mutexName = ''
$updatesRoot = Split-Path -Parent (Split-Path -Parent $root)
if((Split-Path -Leaf $updatesRoot) -eq 'desktop' -and (Split-Path -Leaf (Split-Path -Parent $updatesRoot)) -eq 'updates') { $updatesRoot=Split-Path -Parent $updatesRoot }
$script:logDataRoot = if((Split-Path -Leaf $updatesRoot) -eq 'updates') { Split-Path -Parent $updatesRoot } else { $updatesRoot }
function Write-Diagnostic($phase, $fields=@{}) {
 try {
  $stamp=[DateTimeOffset]::Now
  $event=[ordered]@{phase=$phase; transaction=$script:diagnosticId; stage=$script:diagnosticStage; diagnostic_schema=1}
  foreach($name in $fields.Keys) { $event[$name]=$fields[$name] }
  $directory=Join-Path (Join-Path $script:logDataRoot 'logs') $stamp.ToString('yyyy-MM-dd')
  [IO.Directory]::CreateDirectory($directory) | Out-Null
  $line='[{0}] [source=update pid={1}] {2}' -f $stamp.ToString('o'),$PID,($event | ConvertTo-Json -Depth 8 -Compress)
  [IO.File]::AppendAllText((Join-Path $directory ('update-'+$PID+'.log')), $line+[Environment]::NewLine, (New-Object Text.UTF8Encoding($false)))
 } catch { [Console]::Error.WriteLine('update diagnostic write failed: '+$_.Exception.Message) }
}
function Save-Json($name, $value, $durable=$false) {
 $path = Join-Path $root $name
 $temp = $path + '.' + $PID + '.tmp'
 if($durable) {
  $bytes=[Text.Encoding]::UTF8.GetBytes(($value | ConvertTo-Json -Depth 12 -Compress))
  $stream=[IO.File]::Create((Native-Path $temp))
  try { $stream.Write($bytes,0,$bytes.Length); $flush=[Diagnostics.Stopwatch]::StartNew(); $stream.Flush($true); $script:flushTicks+=$flush.ElapsedTicks } finally { $stream.Dispose() }
  [CoworkLocks]::PublishRecord((Native-Path $temp),(Native-Path $path))
  return
 }
 $value | ConvertTo-Json -Depth 12 | Set-Content -LiteralPath $temp -Encoding UTF8
 if('CoworkLocks' -as [type]){[CoworkLocks]::PublishRecord((Native-Path $temp),(Native-Path $path))}
 else{Move-Item -LiteralPath $temp -Destination $path -Force}
}
function Error-Details($record) {
 return @{error=$record.Exception.Message; error_type=$record.Exception.GetType().FullName;
  inner_error=if($record.Exception.InnerException){$record.Exception.InnerException.Message}else{''};
  error_id=$record.FullyQualifiedErrorId; script_line=$record.InvocationInfo.ScriptLineNumber; script_stack=$record.ScriptStackTrace}
}
trap {
 $failure=$_
 $details=Error-Details $failure
 $details.id=$script:diagnosticId; $details.pid=$PID; $details.stage=$script:diagnosticStage
 $details.phase=if($script:readyPublished){'runtime_failed'}else{'startup_failed'}
 $details.mutex_name=$script:mutexName; $details.mutex_created=$script:mutexCreated; $details.mutex_acquired=$script:mutexAcquired
 Write-Diagnostic $details.phase $details
 try { Save-Json 'result.json' $details } catch { Write-Diagnostic 'result_write_failed' (Error-Details $_) }
 throw $failure
}
function Process-Details($process) {
 return @{pid=[int]$process.ProcessId; parent_pid=[int]$process.ParentProcessId;
  name=$process.Name; executable=$process.ExecutablePath; created=$process.CreationDate.ToString('o'); session_id=$process.SessionId}
}
function Log-StartupProcesses {
 # A candidate is not evidence of mutex ownership. Do not record arbitrary command lines.
 try {
  $self=Get-CimInstance Win32_Process -Filter ('ProcessId='+$PID) -OperationTimeoutSec 3
  $parent=Get-CimInstance Win32_Process -Filter ('ProcessId='+$self.ParentProcessId) -OperationTimeoutSec 3
  Write-Diagnostic 'installer_process_identity' @{process=(Process-Details $self); parent=if($parent){Process-Details $parent}else{$null}; expected_app_pid=$cfg.wait_pids[0]}
  $candidates=@()
  foreach($item in @(Get-CimInstance Win32_Process -Filter "Name='powershell.exe' OR Name='pwsh.exe'" -OperationTimeoutSec 3)) {
   if($item.CommandLine -match '(?i)(?:^|\s)-File\s+(?:"([^"]+)"|(\S+))') {
    $candidateScript=if($Matches[1]){$Matches[1]}else{$Matches[2]}
    if($candidateScript -notmatch '(?i)\\transactions\\([0-9a-f]{32})\\install\.ps1$') { continue }
    $candidateTransaction=$Matches[1]
    $candidate=Process-Details $item
    $candidate.script=$candidateScript; $candidate.transaction=$candidateTransaction
    $candidates += $candidate
   }
  }
  Write-Diagnostic 'installer_process_snapshot' @{candidates=$candidates; candidates_are_mutex_owners=$false}
 } catch { Write-Diagnostic 'process_snapshot_failed' (Error-Details $_) }
}
try { [Console]::OutputEncoding=New-Object Text.UTF8Encoding($false) } catch { Write-Diagnostic 'output_encoding_failed' (Error-Details $_) }
Write-Diagnostic 'installer_start' @{pid=$PID; ps_version=$PSVersionTable.PSVersion.ToString(); clr_version=[Environment]::Version.ToString();
 os_version=[Environment]::OSVersion.VersionString; is_64bit=[Environment]::Is64BitProcess;
 apartment=[Threading.Thread]::CurrentThread.ApartmentState.ToString(); language_mode=$ExecutionContext.SessionState.LanguageMode.ToString();
 thread_id=[Threading.Thread]::CurrentThread.ManagedThreadId; headless=[bool]$Headless; recover=[bool]$Recover}
# A delayed security approval must not revive a cancelled transaction or take
# the installation mutex away from the user's subsequent attempt.
if(-not ($Recover -or $Resume) -and (Test-Path -LiteralPath (Join-Path $root 'abort.json'))) { Write-Diagnostic 'installer_cancelled'; exit 0 }
$script:diagnosticStage='assemblies'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
$script:diagnosticStage='configuration'
$cfg = Get-Content -LiteralPath (Join-Path $root 'config.json') -Raw -Encoding UTF8 | ConvertFrom-Json
$install = [IO.Path]::GetFullPath($cfg.install_dir).TrimEnd('\')
if($ExpectedInstall -and ($install -ne [IO.Path]::GetFullPath($ExpectedInstall).TrimEnd('\') -or $cfg.id -ne (Split-Path -Leaf $root))) {throw '事务与当前安装目录不匹配。'}
$source = [IO.Path]::GetFullPath($cfg.source_dir).TrimEnd('\')
$stage = [IO.Path]::GetDirectoryName($source)
$backup = if($cfg.same_volume){Join-Path $stage 'backup'}else{Join-Path $root 'backup'}
if($cfg.same_volume) {
 $stageName=[IO.Path]::GetFileName($stage)
 if($stageName -notmatch '^[a-f0-9]{32}$' -or $stage -ne (Join-Path (Join-Path $install '.cowork-update') $stageName) -or
    $source -ne (Join-Path $stage 'files') -or $cfg.plan_path -ne (Join-Path $stage 'plan.json')) {
  throw '更新暂存目录不属于当前安装。'
 }
}
Write-Diagnostic 'installer_configuration' @{install_dir=$install; version=$cfg.version; wait_pids=$cfg.wait_pids;
 theme=@{bg=$cfg.theme.bg; text=$cfg.theme.text; primary=$cfg.theme.primary; font=$cfg.theme.font; font_size=$cfg.theme.font_size; spacing=$cfg.theme.spacing}}
$script:busy = $false
$script:committed = $false
$script:mutated = $false
$script:cursor = 0
$script:written = New-Object 'System.Collections.Generic.List[string]'
$script:removed = New-Object 'System.Collections.Generic.List[string]'
$script:owned = @{}
$script:outcome = 'waiting'
$keyHash=[Security.Cryptography.SHA256]::Create()
$key=[BitConverter]::ToString($keyHash.ComputeHash([Text.Encoding]::UTF8.GetBytes($install.ToLowerInvariant()))).Replace('-','')
$keyHash.Dispose()
if(-not ($Recover -or $Resume) -and (Test-Path -LiteralPath (Join-Path $root 'abort.json'))) { Write-Diagnostic 'installer_cancelled'; exit 0 }
$script:mutexName='Local\CoworkUpdate'+$key
$script:diagnosticStage='mutex_create'
$createdNew=$false; $abandoned=$false
$mutexWatch=[Diagnostics.Stopwatch]::StartNew()
Write-Diagnostic 'mutex_acquire_start' @{mutex_name=$script:mutexName; timeout_ms=0}
$mutex=New-Object Threading.Mutex($false, $script:mutexName, [ref]$createdNew)
try {
$script:mutexCreated=$createdNew
$script:diagnosticStage='mutex_wait'
try { $acquired=$mutex.WaitOne(0) } catch [Threading.AbandonedMutexException] { $acquired=$true; $abandoned=$true }
$mutexWatch.Stop(); $script:mutexAcquired=$acquired
Write-Diagnostic 'mutex_acquire_result' @{mutex_name=$script:mutexName; created_new=$createdNew; acquired=$acquired;
 abandoned=$abandoned; elapsed_ms=$mutexWatch.Elapsed.TotalMilliseconds; thread_id=[Threading.Thread]::CurrentThread.ManagedThreadId}
Log-StartupProcesses
if(-not $acquired -and $Resume) {
 try { $event=[Threading.EventWaitHandle]::OpenExisting('Local\CoworkUpdateWake'+$key);$event.Set()|Out-Null;$event.Dispose() }
 catch [Threading.WaitHandleCannotBeOpenedException] { Write-Diagnostic 'recovery_window_starting' }
 exit 0
}
if(-not $acquired) { throw '另一个安装程序仍在运行。请先处理之前的更新窗口；若已失败，请关闭该窗口后重试。' }

$script:diagnosticStage='native_helpers'
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Collections.Generic;
public static class CoworkLocks {
 [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
 static extern bool MoveFileEx(string source, string destination, int flags);
 [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr window);
 [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr window,int command);
 [DllImport("user32.dll")] static extern IntPtr GetSystemMenu(IntPtr window, bool revert);
 [DllImport("user32.dll")] static extern uint EnableMenuItem(IntPtr menu, uint item, uint flags);
 public static void SetCloseEnabled(IntPtr window, bool enabled) {
  EnableMenuItem(GetSystemMenu(window,false),0xF060,enabled ? 0u : 1u);
 }
 [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hwnd);
 [DllImport("user32.dll")] public static extern bool FlashWindow(IntPtr hwnd, bool invert);
 public static long HashBytes;
 public static long MoveTicks;
 public static string HashFile(string path) {
  using(var input=System.IO.File.OpenRead(path))
  using(var hash=System.Security.Cryptography.SHA256.Create()) {
   string value=BitConverter.ToString(hash.ComputeHash(input)).Replace("-","").ToLowerInvariant();
   HashBytes+=input.Length;
   return value;
  }
 }
 // A reader may briefly hold the prior journal without FILE_SHARE_DELETE.
 public static void PublishRecord(string source,string destination) {
  for(int attempt=0;;attempt++) {
   try { MoveFile(source,destination,true); return; }
   catch(System.ComponentModel.Win32Exception error) {
    if(attempt>=10 || (error.NativeErrorCode!=32 && error.NativeErrorCode!=5)) throw;
    System.Threading.Thread.Sleep(25);
   }
  }
 }
 public static void MoveFile(string source, string destination, bool replace) {
  // WRITE_THROUGH, optionally REPLACE_EXISTING. COPY_ALLOWED is clear.
  long started=System.Diagnostics.Stopwatch.GetTimestamp();
  if(!MoveFileEx(source, destination, 8 | (replace ? 1 : 0)))
   throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error());
  MoveTicks+=System.Diagnostics.Stopwatch.GetTimestamp()-started;
 }
 [StructLayout(LayoutKind.Sequential)] public struct UniqueProcess { public int pid; public System.Runtime.InteropServices.ComTypes.FILETIME start; }
 [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)] public struct ProcessInfo {
  public UniqueProcess process;
  [MarshalAs(UnmanagedType.ByValTStr, SizeConst=256)] public string name;
  [MarshalAs(UnmanagedType.ByValTStr, SizeConst=64)] public string service;
  public uint type; public uint status; public uint session; [MarshalAs(UnmanagedType.Bool)] public bool restartable;
 }
 [DllImport("rstrtmgr.dll", CharSet=CharSet.Unicode)] static extern int RmStartSession(out uint session, int flags, string key);
 [DllImport("rstrtmgr.dll", CharSet=CharSet.Unicode)] static extern int RmRegisterResources(uint session, uint count, string[] files, uint apps, UniqueProcess[] processes, uint services, string[] names);
 [DllImport("rstrtmgr.dll")] static extern int RmGetList(uint session, out uint needed, ref uint count, [In, Out] ProcessInfo[] info, ref uint reasons);
 [DllImport("rstrtmgr.dll")] static extern int RmEndSession(uint session);
 public static ProcessInfo[] Find(string[] paths) {
  if(paths.Length == 0) return new ProcessInfo[0];
  uint session; int rc = RmStartSession(out session, 0, Guid.NewGuid().ToString("N"));
  if(rc != 0) throw new Exception("RmStartSession: " + rc);
  try {
   rc = RmRegisterResources(session, (uint)paths.Length, paths, 0, null, 0, null);
   if(rc != 0) throw new Exception("RmRegisterResources: " + rc);
   for(int i=0;i<4;i++) {
    uint count=0, needed=0, reasons=0;
    rc=RmGetList(session,out needed,ref count,null,ref reasons);
    if(rc==0) return new ProcessInfo[0];
    if(rc!=234) throw new Exception("RmGetList: " + rc);
    ProcessInfo[] info = new ProcessInfo[needed]; count=needed;
    rc=RmGetList(session,out needed,ref count,info,ref reasons);
    if(rc==234) continue;
    if(rc!=0) throw new Exception("RmGetList: " + rc);
    Array.Resize(ref info,(int)count); return info;
   }
   throw new Exception("Resource owners are changing; retry update.");
  } finally { RmEndSession(session); }
 }
}
'@

function Log($message) {
 $line = ('[{0}] {1}' -f (Get-Date -Format 'o'), $message)
 Write-Diagnostic 'status' @{message=$message}
 if($ui -and $ui.logs.Count -lt 200){$ui.logs.Enqueue($line)}
}
function Status($message, $percent=-1) {
 Log $message
 if($ui){$ui.progress=@{message=$message;percent=$percent;time=[DateTime]::UtcNow}}
}
function Complete-Stage($name,$watch,$count) {
 $frequency=[Diagnostics.Stopwatch]::Frequency
 Write-Diagnostic $name @{elapsed_ms=$watch.ElapsedMilliseconds; files=$count; hashed_bytes=[CoworkLocks]::HashBytes;
  move_ms=[int64](1000*[CoworkLocks]::MoveTicks/$frequency); flush_ms=[int64](1000*$script:flushTicks/$frequency)}
 [CoworkLocks]::HashBytes=0;[CoworkLocks]::MoveTicks=0;$script:flushTicks=0
 $watch.Restart()
}
function Within($path, $directory) {
 if(-not $path) { return $false }
 return [IO.Path]::GetFullPath($path).StartsWith($directory.TrimEnd('\')+'\', [StringComparison]::OrdinalIgnoreCase)
}
function App-Path($path) {
 return (Within $path $install) -and -not (Within $path (Join-Path $install 'user_data'))
}
function Assert-LocalPath($path) {
 for($part=$path; (Within $part $install); $part=[IO.Path]::GetDirectoryName($part)) {
  if((Path-Exists $part) -and ([IO.File]::GetAttributes((Native-Path $part)) -band [IO.FileAttributes]::ReparsePoint)) {
   throw ('更新路径包含链接：'+$part)
  }
 }
}
function Safe-Path($directory, $relative) {
 if([string]::IsNullOrWhiteSpace($relative) -or [IO.Path]::IsPathRooted($relative)) { throw "Unsafe update path: $relative" }
 $path=[IO.Path]::GetFullPath((Join-Path $directory $relative.Replace('/', '\')))
 if(-not (Within $path $directory) -or $relative -match '^(?i:user_data|\.cowork-update)(/|\\|$)') { throw "Unsafe update path: $relative" }
 if($cfg.same_volume) { Assert-LocalPath $path }
 return $path
}
function Move-UpdateFile($from,$to) {
 [IO.Directory]::CreateDirectory((Native-Path ([IO.Path]::GetDirectoryName($to)))) | Out-Null
 [CoworkLocks]::MoveFile((Native-Path $from),(Native-Path $to),$false)
}
function Copy-File($from, $to) {
 $nativeTo=Native-Path $to
 if([IO.Directory]::Exists($nativeTo)) { throw ('安装目标变成了目录：'+$to) }
 [IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($nativeTo)) | Out-Null
 if([IO.File]::Exists($nativeTo)) { [IO.File]::SetAttributes($nativeTo, ([IO.File]::GetAttributes($nativeTo) -band (-bnot [IO.FileAttributes]::ReadOnly))) }
 [IO.File]::Copy((Native-Path $from), $nativeTo, $true)
}
function File-Hash($path) {
 return [CoworkLocks]::HashFile((Native-Path $path))
}
function Read-Plan {
 if($cfg.same_volume) {
  Assert-LocalPath $cfg.plan_path
  if((File-Hash $cfg.plan_path) -ne $cfg.plan_digest) { throw '更新计划在准备完成后发生变化，请重新准备。' }
 }
 $plan=[IO.File]::ReadAllText((Native-Path $cfg.plan_path)) | ConvertFrom-Json
 if([int]$plan.format_version -ne 1) { throw '更新文件清单格式无效。' }
 return $plan
}
function Identity($process) {
 return $process.StartTime.ToUniversalTime().Ticks.ToString()
}
function Discover-Owned {
 $watch=[Diagnostics.Stopwatch]::StartNew()
 Write-Diagnostic 'process_discovery_start'
 $all=@(Get-CimInstance Win32_Process -OperationTimeoutSec 5)
 $exclude=@{}; $exclude[[int]$PID]=$true
 # Exclude the updater tree before considering application ownership.
 do {
  $changed=$false
  foreach($p in $all) { if($exclude.ContainsKey([int]$p.ParentProcessId) -and -not $exclude.ContainsKey([int]$p.ProcessId)) { $exclude[[int]$p.ProcessId]=$true; $changed=$true } }
 } while($changed)
 $checked=@{}; $candidates=0; $unavailable=0
 do {
  $changed=$false
  if(-not $script:committed -and -not ($Recover -or $Resume) -and (Test-Path -LiteralPath (Join-Path $root 'abort.json'))) { Write-Diagnostic 'installer_cancelled'; exit 0 }
  foreach($p in $all) {
   $id=[int]$p.ProcessId
   if($exclude.ContainsKey($id) -or $checked.ContainsKey($id)) { continue }
   if($p.ExecutablePath -eq (Join-Path $install 'deepseek-cowork.exe') -and (File-Exists (Join-Path $install 'cowork-app.exe'))){continue}
   $ownedPath=App-Path $p.ExecutablePath
   $parentKnown=$script:owned.ContainsKey([int]$p.ParentProcessId)
   if(-not ($ownedPath -or $parentKnown -or $script:owned.ContainsKey($id))) { continue }
   $checked[$id]=$true; $candidates++
   $process=Get-Process -Id $id -ErrorAction SilentlyContinue
   if(-not $process) { continue }
   try {
    $identity=Identity $process
    $known=$script:owned.ContainsKey($id) -and $script:owned[$id] -eq $identity
    if($parentKnown) {
     $parent=Get-Process -Id ([int]$p.ParentProcessId) -ErrorAction SilentlyContinue
     $parentKnown=$parent -and (Identity $parent) -eq $script:owned[[int]$p.ParentProcessId]
    }
    if($known -or $ownedPath -or $parentKnown) { $script:owned[$id]=$identity; $changed=$true }
   } catch {
    $unavailable++
    Write-Diagnostic 'process_identity_unavailable' @{process_id=$id; error=$_.Exception.Message}
    throw ('无法核验应用相关进程 '+$id+'，尚未结束该进程。'+$_.Exception.Message)
   }
  }
 } while($changed)
 Write-Diagnostic 'process_discovery_complete' @{scanned=$all.Count; candidates=$candidates; owned=$script:owned.Count; unavailable=$unavailable; elapsed_ms=$watch.Elapsed.TotalMilliseconds}
}
function Live-Owned {
 $live=@()
 foreach($id in @($script:owned.Keys)) {
  $p=Get-Process -Id $id -ErrorAction SilentlyContinue
  if($p) { try { if((Identity $p) -eq $script:owned[$id]) { $live += $p } } catch { throw "Cannot verify application process $id" } }
 }
 return $live
}
function Release-Files($paths) {
 $script:diagnosticStage='release_files'
 Status '正在关闭应用及后台任务…'
 $deadline=[DateTime]::UtcNow.AddSeconds(30)
 do {
  $live=@(Live-Owned)
  if($live.Count -eq 0) { break }
  Start-Sleep -Milliseconds 250

 } while([DateTime]::UtcNow -lt $deadline)
 # The preparation census captured descendants. Restart Manager below handles late file owners.
 foreach($p in @(Live-Owned)) {
  Log ('ending application process PID '+$p.Id+' identity '+(Identity $p))
  Stop-Process -Id $p.Id -Force -ErrorAction Stop
 }
 $deadline=[DateTime]::UtcNow.AddSeconds(10)
 # Restart Manager rejects long paths (ERROR_WRITE_FAULT), including extended spelling.
 # Its supported paths retain owner diagnostics; long paths require an exclusive read probe.
 $rmPaths=@($paths | Where-Object { $_.Length -lt 260 })
 $longPaths=@($paths | Where-Object { $_.Length -ge 260 })
 if($longPaths.Count) { Write-Diagnostic 'long_path_lock_probe' @{count=$longPaths.Count} }
 do {
  $blockers=@([CoworkLocks]::Find([string[]]$rmPaths))
  $unknown=@()
  foreach($b in $blockers) {
   $id=[int]$b.process.pid
   $p=Get-Process -Id $id -ErrorAction SilentlyContinue
   if(-not $p) { continue }
   if($p.Path -eq (Join-Path $install 'deepseek-cowork.exe') -and (File-Exists (Join-Path $install 'cowork-app.exe'))){continue}
   if(-not $script:owned.ContainsKey($id) -and $id -ne $PID) {
    # Inspect loaded modules only for actual blockers, not every process on Windows.
    try { foreach($module in $p.Modules) { if(App-Path $module.FileName) { $script:owned[$id]=Identity $p; break } } } catch { Log ('Cannot inspect blocker PID '+$id) }
   }
   $fileTime=([long]$b.process.start.dwHighDateTime -shl 32) -bor ([long]$b.process.start.dwLowDateTime -band 0xffffffffL)
   $rmIdentity=[DateTime]::FromFileTimeUtc($fileTime).Ticks.ToString()
   if($script:owned.ContainsKey($id) -and $script:owned[$id] -eq (Identity $p) -and $rmIdentity -eq (Identity $p) -and $id -ne $PID) {
    Stop-Process -Id $id -Force -ErrorAction Stop
   } else { $unknown += ($b.name+' (PID '+$id+')') }
  }
  if($unknown.Count) { throw ('请关闭占用安装文件的程序后重试：'+($unknown -join '、')) }
  if($blockers.Count -eq 0 -and @(Live-Owned).Count -eq 0) {
   foreach($path in $longPaths) {
    try { $probe=[IO.File]::Open((Native-Path $path), [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::None); $probe.Dispose() }
    catch { throw ('安装文件暂不可用，请关闭占用程序后重试：'+$path+'。'+$_.Exception.Message) }
   }
   return
  }
  Start-Sleep -Milliseconds 250
 } while([DateTime]::UtcNow -lt $deadline)
 throw '应用文件仍被占用，尚未替换文件。请关闭相关程序后重试。'
}
function Record-Transaction($phase) {
 if($cfg.same_volume) {
  Save-Json 'transaction.json' @{ id=$cfg.id; phase=$phase; cursor=$script:cursor } $true
  return
 }
 Save-Json 'transaction.json' @{ id=$cfg.id; phase=$phase; written=@($script:written.ToArray()); removed=@($script:removed.ToArray()); updated=(Get-Date -Format 'o') }
}
function Open-App {
 $exe=Join-Path $install $cfg.exe_name
 $metadata=Join-Path $install 'desktop-release.json'
 if((File-Exists $metadata) -and ((Get-Content -Raw -Encoding UTF8 -LiteralPath $metadata | ConvertFrom-Json).runtime_exe -eq 'cowork-app.exe')) {
  $exe=Join-Path $install 'cowork-app.exe'
 }
 if($cfg.exe_name -notin @('deepseek-cowork.exe','Cowork.exe')){throw '应用启动入口无效。'}
 $script:launchedAppPid=$null; $script:launchedAppExitCode=$null
 Write-Diagnostic 'relaunch_requested' @{executable=$exe; expected_version=$cfg.version}
 $receiptPath=Join-Path $root 'opened.json'
 if(Test-Path -LiteralPath $receiptPath) { Remove-Item -LiteralPath $receiptPath -Force }
 $env:COWORK_UPDATE_RECEIPT=Join-Path $root 'opened.json'
 $env:COWORK_UPDATE_ID=$cfg.id
 $originalData=$env:COWORK_APP_DATA_DIR
 if($cfg.same_volume -and (Split-Path -Leaf $updatesRoot) -eq 'updates'){$env:COWORK_APP_DATA_DIR=$script:logDataRoot}
 try { $p=Start-Process -FilePath $exe -WorkingDirectory $install -PassThru }
 finally {
  $env:COWORK_APP_DATA_DIR=$originalData
  Remove-Item Env:COWORK_UPDATE_RECEIPT -ErrorAction SilentlyContinue
  Remove-Item Env:COWORK_UPDATE_ID -ErrorAction SilentlyContinue
 }
 if(-not $p) { throw '无法启动应用。' }
 $script:launchedAppPid=$p.Id
 Write-Diagnostic 'relaunch_started' @{app_pid=$p.Id}
 return $p
}
function Wait-AppStartup($opened, $expectedVersion=$cfg.version) {
 $deadline=[DateTime]::UtcNow.AddSeconds(30)
 $exitObserved=$false
 while(-not (Test-Path -LiteralPath (Join-Path $root 'opened.json'))) {
  if($opened.HasExited -and -not $exitObserved) {
   $opened.WaitForExit(); $exitObserved=$true
   $script:launchedAppExitCode=$opened.ExitCode
   Write-Diagnostic 'relaunch_process_exited' @{app_pid=$opened.Id; exit_code=$script:launchedAppExitCode}
   if($script:launchedAppExitCode -ne 0) { throw ('应用启动进程已退出，退出码：'+$script:launchedAppExitCode+'。请查看运行日志中的启动和异常记录。') }
   # A clean duplicate launch hands its request to the actual UI owner, which
   # may still be loading. Only a matching startup receipt proves success.
  }
  if([DateTime]::UtcNow -ge $deadline) { throw '等待应用启动确认超时，请查看运行日志或重新打开应用。' }
  Start-Sleep -Milliseconds 250

 }
 $receipt=Get-Content -LiteralPath (Join-Path $root 'opened.json') -Raw -Encoding UTF8 | ConvertFrom-Json
 if($receipt.id -ne $cfg.id) { throw '应用启动确认不属于本次更新。' }
 if($receipt.version -ne $expectedVersion.TrimStart('v','V')) { throw ('应用实际启动版本为 '+$receipt.version+'，与预期版本 '+$expectedVersion+' 不一致，请获取正确构建的安装包。') }
 Write-Diagnostic 'startup_confirmed' @{app_pid=$receipt.pid; app_version=$receipt.version; launched_pid=$opened.Id}
}
function Reopen-InstalledApp {
 $script:busy=$true; $script:diagnosticStage='relaunch'
 try {
  $ui.heading='正在打开新版 Cowork'; $ui.subtitle='安装文件已通过校验，新版就绪后此窗口会自动关闭。'
  Status '正在等待新版窗口确认'
  $opened=Open-App
  Wait-AppStartup $opened
  Record-Transaction 'complete'; $script:outcome='complete'; Status '更新完成' 100
  Save-Json 'result.json' @{id=$cfg.id; phase='complete'}
  Write-Diagnostic 'install_complete'
  if($cfg.same_volume) {
   try { Assert-LocalPath $stage; [IO.Directory]::Delete((Native-Path $stage),$true) }
   catch { Write-Diagnostic 'cleanup_failed' (Error-Details $_) }
  }
  $script:busy=$false
  $ui.stop=$true
 } catch {
  $details=Error-Details $_
  $details.app_pid=$script:launchedAppPid; $details.exit_code=$script:launchedAppExitCode
  Write-Diagnostic 'relaunch_failed' $details
  $script:outcome='installed_not_opened'; Record-Transaction $script:outcome
  $details.id=$cfg.id; $details.phase=$script:outcome
  Save-Json 'result.json' $details
  Status ('应用启动未确认：'+$details.error)
  $ui.subtitle='安装文件已保留，可以重新打开应用。'; $ui.action='重新打开应用'
 } finally { $script:busy=$false }
}
function Reopen-PreviousApp {
 $script:busy=$true
 try {
  Status '正在重新打开原版本…'
  $opened=Open-App
  Wait-AppStartup $opened $cfg.previous_version
  Write-Diagnostic 'previous_version_opened' @{version=$cfg.previous_version; outcome=$script:outcome}
  $script:busy=$false
  $ui.stop=$true
 } catch {
  Write-Diagnostic 'previous_version_open_failed' (Error-Details $_)
  Status ('原版本未能确认打开：'+$_.Exception.Message)
  $ui.action='打开原版本'
 } finally { $script:busy=$false }
}
function Verify-Restored($plan) {
 foreach($item in @($plan.modified)+@($plan.deleted)) {
  $file=Safe-Path $install $item.path
  if(-not (File-Exists $file) -or (File-Hash $file) -ne $item.before_sha256){throw ('原版本文件校验失败：'+$item.path)}
 }
 foreach($item in @($plan.added)){
  if(Path-Exists (Safe-Path $install $item.path)){throw ('新增文件尚未撤回：'+$item.path)}
 }
 $inventory=Safe-Path $install 'desktop-files.json'
 $expected=$cfg.previous_inventory
 if(-not $expected){
  foreach($item in @($plan.modified)+@($plan.deleted)){if($item.path -eq 'desktop-files.json'){$expected=$item.before_sha256}}
 }
 if(-not $expected -and -not (File-Exists $inventory)){
  $script:recoveryNote='本次更新涉及的文件已恢复。';return
 }
 if(-not $expected -or -not (File-Exists $inventory) -or (File-Hash $inventory) -ne $expected){throw '原版本文件清单无法核验。'}
 $manifest=[IO.File]::ReadAllText((Native-Path $inventory))|ConvertFrom-Json
 if($manifest.schema_version -ne 1 -or -not $manifest.files){throw '原版本文件清单格式无效。'}
 foreach($entry in $manifest.files.psobject.Properties){
  $file=Safe-Path $install $entry.Name
  if(-not (File-Exists $file) -or (File-Hash $file) -ne $entry.Value.sha256){throw ('原版本清单校验失败：'+$entry.Name)}
 }
 $script:recoveryNote='原版本文件已核验。'
}
function Test-RollbackOriginals($operations, $cursor) {
  if($null -eq $cursor -or $cursor -lt 0 -or $cursor -gt $operations.Count) { return $false }
  for($i=0; $i -lt $cursor; $i++) {
   $item=$operations[$i]
   if($item.before_sha256) {
    $found=$false
    foreach($folder in @($backup,$install)){
     try { $found=(File-Hash (Safe-Path $folder $item.path)) -eq $item.before_sha256 }
     catch [IO.FileNotFoundException] { continue }
     catch [IO.DirectoryNotFoundException] { continue }
     if($found){break}
    }
    if(-not $found){return $false}
   }
  }
  return $true
}
function Rollback($plan) {
 Status '正在恢复原版本…'
 if($cfg.same_volume) {
  $operations=@($plan.added)+@($plan.modified)+@($plan.deleted)
  if(-not (Test-RollbackOriginals $operations $script:cursor)) { throw '恢复进度无效或所需的原版文件缺失、已改变。' }
  while($script:cursor -gt 0) {
   $item=$operations[$script:cursor-1]
   $dest=Safe-Path $install $item.path
   $old=Safe-Path $backup $item.path
   $candidate=Safe-Path $source $item.path
   if($item.before_sha256 -and (File-Exists $dest) -and (File-Hash $dest) -eq $item.before_sha256){
    $script:cursor--; Record-Transaction 'writing';continue
   }
   if($item.sha256 -and -not (File-Exists $candidate)) {
    if(-not (File-Exists $dest) -or (File-Hash $dest) -ne $item.sha256) { throw ('待恢复文件已改变：'+$item.path) }
    Move-UpdateFile $dest $candidate
   }
   if(File-Exists $old) { Move-UpdateFile $old $dest }
   $script:cursor--
   Record-Transaction 'writing'
  }
  Verify-Restored $plan
  Record-Transaction 'rolled_back'
  try { Assert-LocalPath $backup; if([IO.Directory]::Exists((Native-Path $backup))) { [IO.Directory]::Delete((Native-Path $backup),$true) } }
  catch { Write-Diagnostic 'cleanup_failed' (Error-Details $_) }
  return
 }
 # Verify every required backup before touching the installation.
 foreach($item in @($plan.modified)+@($plan.deleted)) {
  if($item.path -in $script:written -or $item.path -in $script:removed) {
   if((File-Hash (Safe-Path $backup $item.path)) -ne $item.before_sha256) { throw ('备份文件校验失败：'+$item.path) }
  }
 }
 foreach($relative in @($script:written.ToArray())) {
  $dest=Safe-Path $install $relative
  $old=Safe-Path $backup $relative
  if(File-Exists $old) { Copy-File $old $dest }
  elseif(@($plan.added | Where-Object { $_.path -eq $relative }).Count) { if(Path-Exists $dest) { Remove-File $dest } }
 }
 foreach($relative in @($script:removed.ToArray())) { Copy-File (Safe-Path $backup $relative) (Safe-Path $install $relative) }
 foreach($item in @($plan.modified)+@($plan.deleted)) {
  if($item.path -in $script:written -or $item.path -in $script:removed) {
   if((File-Hash (Safe-Path $install $item.path)) -ne $item.before_sha256) { throw ('原版本恢复校验失败：'+$item.path) }
  }
 }
 Verify-Restored $plan
 Record-Transaction 'rolled_back'
}
function Recover-Update {
 $script:diagnosticStage='recovery'
 Write-Diagnostic 'recovery_start'
 $script:busy=$true
 try {
  Discover-Owned
  if(@(Live-Owned).Count) { throw '请先关闭应用及其后台任务，再恢复原版本。' }
  $record=Get-Content -LiteralPath (Join-Path $root 'transaction.json') -Raw -Encoding UTF8 | ConvertFrom-Json
  $recoverable=@('writing','rollback_failed')
  if($cfg.same_volume) { $recoverable+=@('installed','installed_not_opened') }
  if($record.id -ne $cfg.id -or $record.phase -notin $recoverable) { throw '本次事务没有需要恢复的中断写入。' }
  $plan=Read-Plan
  $script:written.Clear(); $script:removed.Clear()
  $script:cursor=[int]$record.cursor
  foreach($relative in $record.written) { $script:written.Add([string]$relative) }
  foreach($relative in $record.removed) { $script:removed.Add([string]$relative) }
  Rollback $plan
  $script:outcome='rolled_back'; Status '已恢复原版本，可以重新打开应用。' 100
  Save-Json 'result.json' @{id=$cfg.id; phase='rolled_back'; error=('更新未完成。'+$script:recoveryNote)}
  Write-Diagnostic 'recovery_complete'
  if(-not $Headless) { Reopen-PreviousApp }
 } catch {
  Write-Diagnostic 'recovery_failed' (Error-Details $_)
  $script:outcome='rollback_failed'
  Status ('恢复未完成：'+$_.Exception.Message+' 备份已保留在：'+$backup)
  $ui.action='恢复原版本'
 } finally { $script:busy=$false }
}
function Apply-Update {
 $script:diagnosticStage='validate_install'
 Write-Diagnostic 'install_start'
 $script:busy=$true
 $script:written.Clear(); $script:removed.Clear(); $script:cursor=0; $script:mutated=$false
 $plan=$null
 try {
  if(-not (Test-Path -LiteralPath (Join-Path $root 'commit.json'))) { throw '应用尚未完成保存，未执行安装。' }
  $commit=Get-Content -LiteralPath (Join-Path $root 'commit.json') -Raw -Encoding UTF8 | ConvertFrom-Json
  if($commit.id -ne $cfg.id) { throw '安装许可不匹配。' }
  $watch=[Diagnostics.Stopwatch]::StartNew()
  Status '正在校验更新文件…'
  $plan=Read-Plan
  # Validate every path and all source hashes before making any mutation.
  $files=@($plan.added)+@($plan.modified)
  $paths=New-Object 'System.Collections.Generic.List[string]'
  foreach($item in @($files)+@($plan.deleted)) {
   $dest=Safe-Path $install ([string]$item.path)
   if(File-Exists $dest) { $paths.Add($dest) }
  }
  foreach($item in $files) {
   $from=Safe-Path $source ([string]$item.path)
   if((File-Hash $from) -ne $item.sha256) { throw ('安装包文件校验失败：'+$item.path) }
  }
  Complete-Stage 'verify_source_complete' $watch $files.Count
  Release-Files ($paths.ToArray())
  Complete-Stage 'release_files_complete' $watch $paths.Count
  foreach($item in @($files)+@($plan.deleted)) {
   $dest=Safe-Path $install $item.path
   if($item.before_sha256) {
    if(-not (File-Exists $dest) -or (File-Hash $dest) -ne $item.before_sha256) { throw '安装目录在准备期间发生了变化，请重新打开应用后重试更新。' }
   } elseif(Path-Exists $dest) { throw ('安装目录在准备期间出现了新文件，请重新检查更新：'+$item.path) }
  }
  Complete-Stage 'verify_install_before_complete' $watch ($files.Count+@($plan.deleted).Count)
  if($cfg.same_volume) {
   Assert-LocalPath $backup
   [IO.Directory]::CreateDirectory((Native-Path $backup)) | Out-Null
   $script:diagnosticStage='write_files'
   $operations=@($files)+@($plan.deleted)
   $lastPercent=-1
   foreach($item in $operations) {
    $dest=Safe-Path $install $item.path
    $script:cursor++
    Record-Transaction 'writing'
    $script:mutated=$true
    if($item.before_sha256) { Move-UpdateFile $dest (Safe-Path $backup $item.path) }
    if($item.sha256) { Move-UpdateFile (Safe-Path $source $item.path) $dest }
    $percent=[int](100*$script:cursor/$operations.Count)
    $message='正在替换文件 · '+$script:cursor+' / '+$operations.Count+' 项'
    $ui.progress=@{message=$message;percent=$percent;time=[DateTime]::UtcNow}
    if($percent -ne $lastPercent){Log $message;$lastPercent=$percent}
   }
  } else {
   $script:diagnosticStage='backup'
   Status '正在备份原版本…' 10
  foreach($item in @($plan.modified)+@($plan.deleted)) {
   $from=Safe-Path $install $item.path
   if(File-Exists $from) { Copy-File $from (Safe-Path $backup $item.path) }
  }
  Record-Transaction 'backed_up'
   $script:diagnosticStage='write_files'
  $total=[Math]::Max(1,$files.Count+@($plan.deleted).Count); $index=0
  foreach($item in $files) {
   # Journal intent before each operation, so interruption/partial copy is recoverable.
   $script:written.Add([string]$item.path); Record-Transaction 'writing'; $script:mutated=$true
   Copy-File (Safe-Path $source $item.path) (Safe-Path $install $item.path)
   $index++; Status ('正在替换文件 · '+$index+' / '+$total+' 项') ([int](100*$index/$total))
  }
  foreach($item in @($plan.deleted)) {
   $dest=Safe-Path $install $item.path
   if(File-Exists $dest) {
    $script:removed.Add([string]$item.path); Record-Transaction 'writing'; $script:mutated=$true
    Remove-File $dest
   }
   $index++; Status ('正在替换文件 · '+$index+' / '+$total+' 项') ([int](100*$index/$total))
  }
  }
   $script:diagnosticStage='verify_install'
   Complete-Stage 'write_files_complete' $watch ($files.Count+@($plan.deleted).Count)
   Status '正在检查安装结果…'
  foreach($item in $files) {
   if((File-Hash (Safe-Path $install $item.path)) -ne $item.sha256) { throw ('安装结果校验失败：'+$item.path) }
  }
  Complete-Stage 'verify_install_complete' $watch $files.Count
  Record-Transaction 'installed'; $script:outcome='installed'
  Reopen-InstalledApp
 } catch {
   Write-Diagnostic 'install_failed' (Error-Details $_)
  $reason=$_.Exception.Message; Log $reason
  $script:outcome='failed'
  if($script:mutated -and $plan) {
   try { Rollback $plan; $script:outcome='rolled_back'; $reason='更新未完成，已恢复原版本。'+$reason }
   catch { $script:outcome='rollback_failed'; Record-Transaction 'rollback_failed'; $reason='更新未完成，原版本尚未恢复。请关闭占用程序后重试恢复；备份保留在：'+$backup+'。'+$_.Exception.Message }
  }
  Save-Json 'result.json' @{id=$cfg.id; phase=$script:outcome; error=$reason}
  Record-Transaction $script:outcome
  Status $reason
  if(-not $Headless) {
   $ui.subtitle='更新未完成。可以查看详情或使用下方操作继续。'
   $ui.action=if($script:outcome -in @('rolled_back','failed')) {'打开原版本'} else {'重试恢复'}
   if($script:outcome -in @('rolled_back','failed')) { Reopen-PreviousApp }
  }
 } finally { $script:busy=$false }
}

if($cfg.same_volume){
 $activeDir=Join-Path $install '.cowork-update'
 $lockPath=Join-Path $activeDir 'active.lock'
 Assert-LocalPath $lockPath
 try {$installLease=[IO.File]::Open((Native-Path $lockPath),'OpenOrCreate','ReadWrite','None')}
 catch [IO.IOException] {throw '当前安装目录正在另一个会话中更新，请稍候。'}
}
$script:diagnosticStage='form_initialize'
''' + WINDOW_SCRIPT + r'''
$script:diagnosticStage='process_discovery'
try {
 if(-not ($Recover -or $Resume) -and (Test-Path -LiteralPath (Join-Path $root 'abort.json'))) { Write-Diagnostic 'installer_cancelled'; exit 0 }
 # Capture root identities before the application exits. PID reuse cannot expand ownership.
 foreach($id in $cfg.wait_pids) {
  $p=Get-Process -Id ([int]$id) -ErrorAction SilentlyContinue
  if($p -and [int]$id -ne $PID -and (App-Path $p.Path)) { $script:owned[[int]$id]=Identity $p }
 }
 if(-not ($Recover -or $Resume)){Discover-Owned}
 $launchParent=Get-Process -Id ([int]$cfg.wait_pids[0]) -ErrorAction SilentlyContinue
 $launchParentIdentity=if($launchParent){Identity $launchParent}else{''}
 Save-Json 'ready.json' @{id=$cfg.id; pid=$PID}
 $script:readyPublished=$true; $script:diagnosticStage='wait_commit'
 Write-Diagnostic 'installer_ready' @{parent_pid=[int]$cfg.wait_pids[0]; parent_identity=$launchParentIdentity}
} catch { throw }

if($Headless) {
 if($Recover) { Recover-Update }
 elseif(Test-Path -LiteralPath (Join-Path $root 'commit.json')) { $script:committed=$true; Apply-Update }
 Write-Diagnostic 'installer_exit' @{outcome=$script:outcome}
 exit $(if($script:outcome -eq 'complete'){0}else{1})
}
$waitStarted=[Diagnostics.Stopwatch]::StartNew()
$script:commitObservedAt=$null
$activePath=Join-Path (Join-Path $install '.cowork-update') 'active.json'
$wake=New-Object Threading.EventWaitHandle($false,[Threading.EventResetMode]::AutoReset,('Local\CoworkUpdateWake'+$key))
$ui.wake=$wake
function Show-UpdateWindow {
 if($ui.show){return}
 if($cfg.same_volume){
  Assert-LocalPath $activePath
  $oldIndex=if(File-Exists $activePath){Get-Content -Raw -Encoding UTF8 -LiteralPath $activePath | ConvertFrom-Json}
  if($oldIndex -and $oldIndex.id -ne $cfg.id){
   $oldRecord=Get-Content -Raw -Encoding UTF8 -LiteralPath (Join-Path $oldIndex.root 'transaction.json') | ConvertFrom-Json
   if($oldRecord.id -ne $oldIndex.id -or $oldRecord.phase -notin @('cancelled','failed','rolled_back','complete','parent_exit_failed','abandoned_reinstalled')){
    throw '上次更新尚未处理，请先从应用启动入口恢复。'
   }
  }
  $info=@{id=$cfg.id;root=$root;stage_id=$stageName;plan_sha256=$cfg.plan_digest;pid=$PID;started=(Identity (Get-Process -Id $PID))}
  $tmp=$activePath+'.'+$cfg.id+'.tmp'
  [IO.File]::WriteAllText($tmp,($info|ConvertTo-Json -Compress))
  [CoworkLocks]::MoveFile($tmp,$activePath,$true)
  $script:indexPublished=$true
 }
 $ui.show=$true
}
while(-not $ui.closed -and -not $ui.stop) {
 if($ui.error){throw $ui.error}
 if(-not ($Recover -or $Resume) -and -not $script:committed -and (Test-Path -LiteralPath (Join-Path $root 'abort.json'))){
  $script:outcome='cancelled';Write-Diagnostic 'installer_cancelled';break
 }
 if($Recover -or $Resume){
  $record=Get-Content -Raw -Encoding UTF8 -LiteralPath (Join-Path $root 'transaction.json') | ConvertFrom-Json
  if($record.id -ne $cfg.id){throw '恢复事务不匹配。'}
  if($Resume -and $record.phase -in @('writing','rollback_failed')){
   $plan=Read-Plan
   $operations=@($plan.added)+@($plan.modified)+@($plan.deleted)
   try { $intact=Test-RollbackOriginals $operations $record.cursor }
   catch [IO.IOException], [UnauthorizedAccessException] {
    Write-Diagnostic 'recovery_probe_unreadable' (Error-Details $_)
    $probeMessage='暂时无法读取恢复文件，请关闭占用程序或检查读取权限后重试。'
    $intact=$true
   }
   if(-not $intact){
    Write-Diagnostic 'recovery_material_missing' @{transaction=$cfg.id}
    $env:COWORK_INTERRUPTED_UPDATE=$cfg.id
    $env:COWORK_APP_DATA_DIR=$script:logDataRoot
    try { Start-Process -FilePath (Join-Path $install 'cowork-app.exe') -WorkingDirectory $install }
    catch { [Windows.Forms.MessageBox]::Show('上次更新的恢复文件已丢失。请将完整安装包解压到空目录后使用；便携版请保留原 user_data。','DeepSeek Cowork') | Out-Null }
    exit 1
   }
  }
  Show-UpdateWindow
  $script:committed=$true
  if($Recover){Recover-Update}
  elseif($record.phase -in @('installed','installed_not_opened')){
   $script:outcome='installed_not_opened'; $ui.heading='新版尚未确认打开'; $ui.subtitle='更新文件已安装，可以重新打开 Cowork。'
   Status '等待启动确认'; $ui.action='重新打开应用'
  } elseif($record.phase -in @('writing','rollback_failed')){
   $script:outcome='rollback_failed'; $ui.heading='上次更新在写入时中断'; $ui.subtitle='请使用保留的备份恢复原版本。'
   Status $(if($probeMessage){$probeMessage}else{'安装目录有未完成的写入'});$ui.action='恢复原版本'
  } else {throw '该事务没有待处理的安装。'}
  break
 }
 if(Test-Path -LiteralPath (Join-Path $root 'show.json')){
  if(-not $ui.show){
   $request=Get-Content -Raw -Encoding UTF8 -LiteralPath (Join-Path $root 'show.json') | ConvertFrom-Json
   if($request.id -ne $cfg.id){throw '更新窗口请求不匹配。'}
   Show-UpdateWindow; Status '更新窗口已就绪，正在等待旧版退出'
  }
  if($ui.visible -and -not $visiblePublished){
   Save-Json 'visible.json' @{id=$cfg.id;pid=$PID};$visiblePublished=$true
   Write-Diagnostic 'installer_window_shown'
  }
 }
 $parent=Get-Process -Id ([int]$cfg.wait_pids[0]) -ErrorAction SilentlyContinue
 $parentAlive=$parent -and (Identity $parent) -eq $launchParentIdentity
 if(Test-Path -LiteralPath (Join-Path $root 'commit.json')){
  if(-not $script:committed){$script:commitObservedAt=$waitStarted.Elapsed.TotalSeconds;Write-Diagnostic 'commit_observed' @{parent_alive=[bool]$parentAlive}}
  $script:committed=$true
  if(-not $parentAlive){Show-UpdateWindow; Apply-Update;break}
  if($waitStarted.Elapsed.TotalSeconds-$script:commitObservedAt -ge 45){
   $script:outcome='parent_exit_failed'; $reason='应用尚未退出，未替换文件。请正常退出应用后重试。'
   Save-Json 'result.json' @{id=$cfg.id;phase=$script:outcome;error=$reason}
   Record-Transaction $script:outcome; Show-UpdateWindow; Status $reason; break
  }
 } elseif(-not $parentAlive -or $waitStarted.Elapsed.TotalSeconds -ge 60){
  $script:outcome='cancelled';Save-Json 'abort.json' @{id=$cfg.id};Write-Diagnostic 'install_commit_wait_cancelled';break
 }
 Start-Sleep -Milliseconds 100
}
while($script:committed -and -not $ui.stop -and -not $ui.closed){
 if($ui.error){throw $ui.error}
 $ui.canClose=$true
 if($ui.command){
  $command=$ui.command;$ui.command='';$ui.canClose=$false
  switch($command){
   '恢复原版本' {$ui.heading='正在恢复原版本';Recover-Update}
   '重试恢复' {Recover-Update}
   '重新打开应用' {Reopen-InstalledApp}
   '打开原版本' {Reopen-PreviousApp}
  }
 }
 Start-Sleep -Milliseconds 100
}
Write-Diagnostic 'installer_exit' @{outcome=$script:outcome; committed=$script:committed}
} finally {
 if($windowShell){
  $ui.stop=$true
  try{if($windowJob){$null=$windowJob.AsyncWaitHandle.WaitOne(3000)}}finally{$windowShell.Dispose();$windowSpace.Dispose()}
 }
 if($wake){$wake.Dispose()}
 if($Resume -and $TransactionRoot -and (Split-Path -Leaf $PSCommandPath) -match '^cowork-recovery-[0-9a-f]{32}\.ps1$'){Remove-File $PSCommandPath}
 if($script:indexPublished -and (File-Exists $activePath)){
  $recordPath=Join-Path $root 'transaction.json'
  $journal=if(File-Exists $recordPath){Get-Content -Raw -Encoding UTF8 -LiteralPath $recordPath|ConvertFrom-Json}
  if($journal.phase -notin @('writing','rollback_failed','installed','installed_not_opened')){
   $owner=Get-Content -Raw -Encoding UTF8 -LiteralPath $activePath|ConvertFrom-Json
   if($owner.id -eq $cfg.id){Remove-File $activePath}
  }
 }
 if($installLease){$installLease.Dispose()}
 if($acquired){$mutex.ReleaseMutex();Write-Diagnostic 'mutex_released'}
 $mutex.Dispose()
}
exit $(if($script:outcome -in @('complete','cancelled')){0}else{1})
'''
