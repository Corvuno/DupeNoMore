'use strict';
/**
 * Scanning in the background: every process of the app lets other programs go first, for the
 * processor, and on Windows also for the disk and for keeping its memory. Processes the app
 * starts later take this over from it; the ones that are there already are changed too.
 *
 * Windows only offers the disk and memory part to programs, not as a command, so PowerShell
 * asks for it in our name. Where that is not allowed, the processor part still works.
 */
const os = require('os');
const { execFile } = require('child_process');

// Disk: 1 low, 2 normal. Memory: 2 low, 5 normal. Each twice, for a process that was just being started
const script = (pid, on) => `
$ErrorActionPreference = 'Stop'
Add-Type -Namespace Dnm -Name P -MemberDefinition @'
[DllImport("kernel32.dll")] public static extern IntPtr OpenProcess(uint access, bool inherit, int pid);
[DllImport("kernel32.dll")] public static extern bool CloseHandle(IntPtr h);
[DllImport("kernel32.dll")] public static extern bool SetPriorityClass(IntPtr h, uint c);
[DllImport("ntdll.dll")] public static extern int NtSetInformationProcess(IntPtr h, int what, ref int value, int size);
'@
$bad = 0
foreach ($turn in 1, 2) {
  $all = Get-CimInstance Win32_Process -Property ProcessId, ParentProcessId
  $ids = @(${pid}); $new = $ids
  while ($new.Count) { $new = @($all | Where-Object { $new -contains $_.ParentProcessId -and $ids -notcontains $_.ProcessId -and $_.ProcessId -ne $PID } | ForEach-Object { [int]$_.ProcessId }); $ids += $new }
  foreach ($id in $ids) {
    $h = [Dnm.P]::OpenProcess(0x200, $false, $id); if ($h -eq [IntPtr]::Zero) { continue }
    $disk = ${on ? 1 : 2}; $memory = ${on ? 2 : 5}
    [void][Dnm.P]::SetPriorityClass($h, ${on ? '0x4000' : '0x20'})
    $a = [Dnm.P]::NtSetInformationProcess($h, 33, [ref]$disk, 4)
    $b = [Dnm.P]::NtSetInformationProcess($h, 39, [ref]$memory, 4)
    if ($id -eq ${pid} -and ($a -ne 0 -or $b -ne 0)) { $bad = 1 }
    [void][Dnm.P]::CloseHandle($h)
  }
}
exit $bad`;

let now = false, wanted = false, busy = null;

/** Resolves to whether all of it worked. Quick changes one after another end in the last one. */
function setBackground(on, pid = process.pid) {
  wanted = on;
  return busy ||= (async () => {
    let fine = true;
    while (now !== wanted) { now = wanted; fine = await change(now, pid); }
    return fine;
  })().finally(() => { busy = null; });
}

async function change(on, pid) {
  // Outside Windows a program may not always take its priority back; then it stays low
  let fine = true;
  try { os.setPriority(pid, on ? os.constants.priority.PRIORITY_BELOW_NORMAL : os.constants.priority.PRIORITY_NORMAL); } catch { fine = false; }
  if (process.platform !== 'win32') return fine;
  const code = Buffer.from(script(pid, on), 'utf16le').toString('base64');
  return new Promise(done => execFile('powershell', ['-NoProfile', '-NonInteractive', '-EncodedCommand', code], { windowsHide: true, timeout: 60000 }, (e, out, err) => {
    if (e) console.warn('[background] Disk and memory priority could not be changed:', (err || e.message).slice(0, 300));
    done(!e);
  }));
}

module.exports = { setBackground };
