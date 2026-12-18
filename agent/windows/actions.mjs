// The complete list of things the laptop agent can do. There is deliberately no
// "run a command" action: every action is a fixed routine with validated
// arguments. Values from the cloud are passed to PowerShell through environment
// variables and are never pasted into script text.
import { spawn } from 'node:child_process';
import { readdir, stat, mkdir, writeFile, access } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';

export const DEFAULT_APPS = {
  chrome: { start: 'chrome', process: 'chrome' }, edge: { start: 'msedge', process: 'msedge' },
  excel: { start: 'excel', process: 'EXCEL' }, word: { start: 'winword', process: 'WINWORD' },
  powerpoint: { start: 'powerpnt', process: 'POWERPNT' }, outlook: { start: 'outlook', process: 'OUTLOOK' },
  notepad: { start: 'notepad', process: 'notepad' }, calculator: { start: 'calc', process: 'CalculatorApp' },
  paint: { start: 'mspaint', process: 'mspaint' }, explorer: { start: 'explorer', process: null },
  'file explorer': { start: 'explorer', process: null }, settings: { start: 'ms-settings:', process: 'SystemSettings' },
  whatsapp: { start: 'whatsapp:', process: 'WhatsApp' }, youtube: { start: 'https://www.youtube.com', process: null },
  vscode: { start: 'code', process: 'Code' }, 'vs code': { start: 'code', process: 'Code' },
  spotify: { start: 'spotify:', process: 'Spotify' }, teams: { start: 'msteams:', process: 'ms-teams' },
  camera: { start: 'microsoft.windows.camera:', process: 'WindowsCamera' }
};
// Never openable, whatever the cloud asks.
const BLOCKED_EXT = new Set(['.exe', '.bat', '.cmd', '.com', '.ps1', '.psm1', '.vbs', '.vbe', '.js', '.jse', '.wsf', '.wsh', '.msi', '.msp', '.scr', '.lnk', '.reg', '.hta', '.cpl', '.jar', '.pif', '.dll', '.sys']);
const CONFIRM_ACTIONS = new Set(['close_app', 'delete_file']);

const PS = {
  start: 'Start-Process -FilePath $env:JARVIS_TARGET',
  close: '$p = Get-Process -Name $env:JARVIS_TARGET -ErrorAction SilentlyContinue; if (-not $p) { Write-Output "not-running"; exit 0 }; $p | ForEach-Object { [void]$_.CloseMainWindow() }; Write-Output "closed"',
  volume: `Add-Type -TypeDefinition @'
using System; using System.Runtime.InteropServices;
[Guid("5CDF2C82-841E-4546-9722-0CF74078229A"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IAudioEndpointVolume { int f(); int g(); int h(); int i();
  int SetMasterVolumeLevelScalar(float level, Guid ctx); int j(); int GetMasterVolumeLevelScalar(out float level);
  int k(); int l(); int m(); int n(); int SetMute([MarshalAs(UnmanagedType.Bool)] bool mute, Guid ctx); int GetMute(out bool mute); }
[Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IMMDevice { int Activate(ref Guid id, int ctx, IntPtr p, [MarshalAs(UnmanagedType.IUnknown)] out object o); }
[Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IMMDeviceEnumerator { int f(); int GetDefaultAudioEndpoint(int flow, int role, out IMMDevice dev); }
[ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")] class MMDeviceEnumeratorComObject { }
public class JarvisAudio {
  static IAudioEndpointVolume Vol() { var e = new MMDeviceEnumeratorComObject() as IMMDeviceEnumerator; IMMDevice d; Marshal.ThrowExceptionForHR(e.GetDefaultAudioEndpoint(0, 1, out d));
    Guid id = typeof(IAudioEndpointVolume).GUID; object o; Marshal.ThrowExceptionForHR(d.Activate(ref id, 23, IntPtr.Zero, out o)); return (IAudioEndpointVolume)o; }
  public static void Set(float v) { Marshal.ThrowExceptionForHR(Vol().SetMasterVolumeLevelScalar(v, Guid.Empty)); }
  public static void Mute(bool m) { Marshal.ThrowExceptionForHR(Vol().SetMute(m, Guid.Empty)); }
  public static float Get() { float v; Marshal.ThrowExceptionForHR(Vol().GetMasterVolumeLevelScalar(out v)); return v; }
  public static bool Muted() { bool m; Marshal.ThrowExceptionForHR(Vol().GetMute(out m)); return m; } }
'@
if ($env:JARVIS_MUTE -eq 'true') { [JarvisAudio]::Mute($true) } elseif ($env:JARVIS_MUTE -eq 'false') { [JarvisAudio]::Mute($false) }
if ($env:JARVIS_LEVEL) { [JarvisAudio]::Set([float]([int]$env:JARVIS_LEVEL) / 100); [JarvisAudio]::Mute($false) }
Write-Output ("{0}|{1}" -f [math]::Round([JarvisAudio]::Get() * 100), [JarvisAudio]::Muted())`,
  brightness: '$m = Get-CimInstance -Namespace root/WMI -ClassName WmiMonitorBrightnessMethods -ErrorAction Stop; Invoke-CimMethod -InputObject $m -MethodName WmiSetBrightness -Arguments @{Timeout=1; Brightness=[byte][int]$env:JARVIS_LEVEL} | Out-Null; Write-Output "ok"',
  media: 'Add-Type -Namespace J -Name K -MemberDefinition \'[DllImport("user32.dll")] public static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra);\'; $vk = [byte][int]$env:JARVIS_VK; [J.K]::keybd_event($vk,0,0,[UIntPtr]::Zero); [J.K]::keybd_event($vk,0,2,[UIntPtr]::Zero); Write-Output "ok"',
  screenshot: `Add-Type -AssemblyName System.Windows.Forms, System.Drawing
$b = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
$bmp = New-Object System.Drawing.Bitmap $b.Width, $b.Height
$g = [System.Drawing.Graphics]::FromImage($bmp); $g.CopyFromScreen($b.Location, [System.Drawing.Point]::Empty, $b.Size)
$max = 1568; $scale = [math]::Min(1, $max / [math]::Max($b.Width, $b.Height))
$w = [int]($b.Width * $scale); $h = [int]($b.Height * $scale)
$out = New-Object System.Drawing.Bitmap $w, $h; $g2 = [System.Drawing.Graphics]::FromImage($out)
$g2.InterpolationMode = 'HighQualityBicubic'; $g2.DrawImage($bmp, 0, 0, $w, $h)
$codec = [System.Drawing.Imaging.ImageCodecInfo]::GetImageEncoders() | Where-Object { $_.MimeType -eq 'image/jpeg' }
$p = New-Object System.Drawing.Imaging.EncoderParameters 1
$p.Param[0] = New-Object System.Drawing.Imaging.EncoderParameter ([System.Drawing.Imaging.Encoder]::Quality, [long]70)
$ms = New-Object System.IO.MemoryStream; $out.Save($ms, $codec, $p)
[Convert]::ToBase64String($ms.ToArray())`,
  recycle: 'Add-Type -AssemblyName Microsoft.VisualBasic; [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteFile($env:JARVIS_TARGET, "OnlyErrorDialogs", "SendToRecycleBin"); Write-Output "recycled"',
  windows: 'Get-Process | Where-Object { $_.MainWindowTitle } | Select-Object -First 40 ProcessName, MainWindowTitle | ConvertTo-Json -Compress',
  battery: '$b = Get-CimInstance Win32_Battery -ErrorAction SilentlyContinue | Select-Object -First 1; if ($b) { Write-Output ("{0}|{1}" -f $b.EstimatedChargeRemaining, $b.BatteryStatus) } else { Write-Output "none" }',
  lock: 'rundll32.exe user32.dll,LockWorkStation; Write-Output "locked"',
  confirm: 'Add-Type -AssemblyName System.Windows.Forms; $r = [System.Windows.Forms.MessageBox]::Show($env:JARVIS_TEXT, "JARVIS needs your confirmation", "YesNo", "Warning", "Button2", "ServiceNotification"); Write-Output $r'
};

// Runs one of the fixed PowerShell routines above. `vars` become environment variables.
export function powershell(script, vars = {}, timeoutMs = 20000) {
  return new Promise((resolve, reject) => {
    const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', '$ErrorActionPreference="Stop"; ' + script], { env: { ...process.env, ...vars }, windowsHide: true });
    let out = ''; let err = '';
    const timer = setTimeout(() => { child.kill(); reject(new Error('timed out')); }, timeoutMs);
    child.stdout.on('data', (d) => { out += d; }); child.stderr.on('data', (d) => { err += d; });
    child.on('error', (e) => { clearTimeout(timer); reject(e); });
    child.on('close', (code) => { clearTimeout(timer); code === 0 ? resolve(out.trim()) : reject(new Error((err || out).trim().split('\n')[0].slice(0, 300) || 'PowerShell failed')); });
  });
}

export function userRoots(home = os.homedir()) {
  return { documents: path.join(home, 'Documents'), desktop: path.join(home, 'Desktop'), downloads: path.join(home, 'Downloads'), pictures: path.join(home, 'Pictures') };
}
export function insideRoots(target, roots) {
  const resolved = path.resolve(target);
  return Object.values(roots).some((root) => { const rel = path.relative(path.resolve(root), resolved); return rel && !rel.startsWith('..') && !path.isAbsolute(rel); });
}

async function findFiles(query, folder, roots) {
  const needle = query.toLowerCase(); const hits = [];
  const starts = folder && folder !== 'all' ? [roots[folder]] : Object.values(roots);
  let visited = 0;
  async function walk(dir, depth) {
    if (hits.length >= 40 || depth > 6 || visited > 20000) return;
    let entries; try { entries = await readdir(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (hits.length >= 40) return;
      if (e.name.startsWith('.') || e.name === 'node_modules' || e.name === 'AppData') continue;
      visited++;
      const full = path.join(dir, e.name);
      if (e.name.toLowerCase().includes(needle)) {
        try { const s = await stat(full); hits.push({ path: full, folder: e.isDirectory(), sizeKb: Math.round(s.size / 1024), modified: s.mtime.toISOString().slice(0, 16) }); } catch { /* unreadable */ }
      }
      if (e.isDirectory()) await walk(full, depth + 1);
    }
  }
  for (const start of starts.filter(Boolean)) await walk(start, 0);
  return hits;
}

async function youtubeUrl(query, fetchImpl) {
  const search = 'https://www.youtube.com/results?search_query=' + encodeURIComponent(query);
  try {
    const html = await (await fetchImpl(search, { headers: { 'Accept-Language': 'en' }, signal: AbortSignal.timeout(8000) })).text();
    const id = html.match(/"videoId":"([A-Za-z0-9_-]{11})"/)?.[1];
    if (id) return { url: 'https://www.youtube.com/watch?v=' + id, played: true };
  } catch { /* fall back to the results page */ }
  return { url: search, played: false };
}

// ps: PowerShell runner (replaced in tests). settings: local agent settings.
export function createActions({ ps = powershell, fetchImpl = fetch, roots = userRoots(), settings = {}, apps = DEFAULT_APPS, platform = process.platform } = {}) {
  const needWindows = () => { if (platform !== 'win32') throw new Error('This action only works on Windows'); };
  const app = (name) => { const a = apps[String(name).toLowerCase().trim()]; if (!a) throw new Error(`"${name}" is not in this laptop's allowed app list (edit apps.json to add it)`); return a; };
  const actions = {
    async open_app({ app: name }) { needWindows(); await ps(PS.start, { JARVIS_TARGET: app(name).start }); return { opened: name }; },
    async close_app({ app: name }) { needWindows(); const a = app(name); if (!a.process) throw new Error(`${name} cannot be closed by JARVIS`); return { result: await ps(PS.close, { JARVIS_TARGET: a.process }) }; },
    async open_url({ url }) { needWindows(); const u = new URL(url); if (!['http:', 'https:'].includes(u.protocol)) throw new Error('Only web links can be opened'); await ps(PS.start, { JARVIS_TARGET: u.href }); return { opened: u.href }; },
    async youtube_play({ query }) { needWindows(); const y = await youtubeUrl(query, fetchImpl); await ps(PS.start, { JARVIS_TARGET: y.url }); return y.played ? { playing: query, url: y.url } : { openedSearch: query, note: 'Opened the search results; could not pick the video automatically.' }; },
    async set_volume({ level, mute }) { needWindows(); const [now, muted] = (await ps(PS.volume, { JARVIS_LEVEL: level === undefined ? '' : String(level), JARVIS_MUTE: mute === undefined ? '' : String(mute) })).split('|'); return { volume: Number(now), muted: muted === 'True' }; },
    async set_brightness({ level }) { needWindows(); await ps(PS.brightness, { JARVIS_LEVEL: String(level) }); return { brightness: level }; },
    async media_key({ key }) { needWindows(); const vk = { play_pause: 0xB3, next: 0xB0, previous: 0xB1, stop: 0xB2 }[key]; if (!vk) throw new Error('Unknown media key'); await ps(PS.media, { JARVIS_VK: String(vk) }); return { pressed: key }; },
    async find_files({ query, folder }) { const files = await findFiles(query, folder, roots); return { count: files.length, files, note: files.length >= 40 ? 'Showing the first 40 matches.' : undefined }; },
    async open_file({ path: target }) {
      needWindows();
      if (!insideRoots(target, roots)) throw new Error('Only files in Documents, Desktop, Downloads or Pictures can be opened');
      if (BLOCKED_EXT.has(path.extname(target).toLowerCase())) throw new Error('Programs and scripts cannot be opened by JARVIS');
      await access(target); await ps(PS.start, { JARVIS_TARGET: path.resolve(target) }); return { opened: target };
    },
    async screenshot() { needWindows(); if (!settings.allowScreen) throw new Error('Screen capture is switched off on this laptop (allowScreen=false in agent settings)'); return { image: await ps(PS.screenshot, {}, 25000) }; },
    async create_document({ name, format, content }) {
      if (!/^[\p{L}\p{N} _.-]{1,80}$/u.test(name) || !['txt', 'md', 'html', 'csv'].includes(format)) throw new Error('Invalid document name or format');
      const dir = path.join(roots.documents, 'JARVIS'); await mkdir(dir, { recursive: true });
      let file = path.join(dir, `${name}.${format}`);
      for (let n = 2; n < 100; n++) { try { await access(file); file = path.join(dir, `${name} (${n}).${format}`); } catch { break; } }
      await writeFile(file, String(content).slice(0, 200000), { encoding: 'utf8', flag: 'wx' });
      return { created: file };
    },
    async delete_file({ path: target }) { needWindows(); if (!insideRoots(target, roots)) throw new Error('Only files in Documents, Desktop, Downloads or Pictures can be removed'); const s = await stat(target); if (s.isDirectory()) throw new Error('Folders cannot be deleted by JARVIS'); await ps(PS.recycle, { JARVIS_TARGET: path.resolve(target) }); return { movedToRecycleBin: target }; },
    async list_windows() { needWindows(); const raw = await ps(PS.windows); const list = raw ? JSON.parse(raw) : []; return { windows: (Array.isArray(list) ? list : [list]).map((w) => ({ app: w.ProcessName, title: w.MainWindowTitle })) }; },
    async system_info() { const info = { computer: os.hostname(), uptimeHours: Math.round(os.uptime() / 360) / 10, freeMemoryGb: Math.round(os.freemem() / 1e8) / 10 }; if (platform === 'win32') { try { const [pct, st] = (await ps(PS.battery)).split('|'); if (pct !== 'none') Object.assign(info, { batteryPercent: Number(pct), charging: st === '2' }); } catch { /* desktop PC */ } } return info; },
    async lock_screen() { needWindows(); await ps(PS.lock); return { locked: true }; }
  };
  return {
    names: Object.keys(actions),
    // Destructive actions also need a click on the laptop itself, so a
    // compromised cloud account alone cannot delete or close anything.
    async run(action, args, describeText) {
      if (!Object.hasOwn(actions, action)) throw new Error(`Unsupported action "${action}"`);
      if (CONFIRM_ACTIONS.has(action) && platform === 'win32' && settings.localConfirm !== false) {
        const answer = await ps(PS.confirm, { JARVIS_TEXT: `JARVIS wants to: ${describeText || action}\n\nAllow this?` }, 60000);
        if (answer !== 'Yes') throw new Error('Declined on the laptop');
      }
      return actions[action](args || {});
    }
  };
}
