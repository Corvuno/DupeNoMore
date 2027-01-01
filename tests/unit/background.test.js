'use strict';
/** Scanning in the background: fewer files at once, and on Windows a lower priority for everything the app starts. */
const path = require('path'), { spawn, execFileSync } = require('child_process');
const { Readers } = require('../../src/core/readers');

test('in the background fewer files are open at once, videos fewest, and full speed comes back', async () => {
  const r = new Readers(8, path.join(__dirname, '../helpers/slowReader.js')), most = { files: 0, videos: 0 };
  const look = () => { const on = [...r.all].map(x => x.call).filter(Boolean), v = on.filter(c => c.args.video).length; most.files = Math.max(most.files, on.length); most.videos = Math.max(most.videos, v); };
  const all = (n, video) => Promise.all(Array.from({ length: n }, () => r.run('wait', { video }).then(look)));
  r.pace = { files: 2, videos: 1 };
  await all(4, true); expect(most).toEqual({ files: 1, videos: 1 });
  await all(8, false); expect(most).toEqual({ files: 2, videos: 1 });
  r.pace = { files: 8, videos: 8 };
  await all(24, true); expect(most.videos).toBeGreaterThan(2);
  r.close();
}, 30000);

(process.platform === 'win32' ? test : test.skip)('Windows: processor, disk and memory, also for what was started before and after', async () => {
  const { setBackground } = require('../../src/core/background');
  // A starts B at once and C when it is told to; C starts D, as a reader starts ffmpeg
  const idle = 'setInterval(()=>{},1e3);', start = code => `require('child_process').spawn(process.execPath,['-e',${JSON.stringify(code)}]).pid`;
  const a = spawn(process.execPath, ['-e', `${idle}console.log(${start(idle)});process.stdin.once('data',()=>console.log(${start(`${idle}process.stdout.write('');` + start(idle))}))`]);
  const line = () => new Promise(r => a.stdout.once('data', d => r(Number(String(d)))));
  const facts = pid => JSON.parse(execFileSync('powershell', ['-NoProfile', '-EncodedCommand', Buffer.from(`
    $ProgressPreference = 'SilentlyContinue'
    Add-Type -Namespace Q -Name P -MemberDefinition '[DllImport("ntdll.dll")] public static extern int NtQueryInformationProcess(IntPtr h, int what, ref int value, int size, IntPtr got);'
    $all = Get-CimInstance Win32_Process; $ids = @(${pid}); $new = $ids
    while ($new.Count) { $new = @($all | ? { $new -contains $_.ParentProcessId -and $_.Name -eq 'node.exe' } | % { [int]$_.ProcessId }); $ids += $new }
    ConvertTo-Json -Compress @($ids | % { $p = Get-Process -Id $_; $d = 0; $m = 0; [void][Q.P]::NtQueryInformationProcess($p.Handle, 33, [ref]$d, 4, 0); [void][Q.P]::NtQueryInformationProcess($p.Handle, 39, [ref]$m, 4, 0); "$($p.PriorityClass) $d $m" })`, 'utf16le').toString('base64')], { encoding: 'utf8' }));
  try {
    await line();
    // GitHub starts everything in the background itself, so first down and back up
    expect(await setBackground(true, a.pid)).toBe(true);
    expect(facts(a.pid)).toEqual(Array(2).fill('BelowNormal 1 2'));
    expect(await setBackground(false, a.pid)).toBe(true);
    expect(facts(a.pid)).toEqual(Array(2).fill('Normal 2 5'));
    expect(await setBackground(true, a.pid)).toBe(true);
    const c = line(); a.stdin.write('x'); await c;
    await new Promise(r => setTimeout(r, 2000));
    expect(facts(a.pid)).toEqual(Array(4).fill('BelowNormal 1 2'));
    expect(await setBackground(false, a.pid)).toBe(true);
    expect(facts(a.pid)).toEqual(Array(4).fill('Normal 2 5'));
  } finally { execFileSync('taskkill', ['/pid', String(a.pid), '/t', '/f']); }
}, 120000);
