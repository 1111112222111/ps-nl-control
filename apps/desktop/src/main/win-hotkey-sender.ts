import { spawn } from "node:child_process";
import { join } from "node:path";
import { keyCodes, validateShortcut, type ShortcutSpec } from "@ps/protocol";

const modifierCodes = { Ctrl: 162, Alt: 164, Shift: 160, Win: 91 };
const native = String.raw`
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public static class NativeKeys {
  [StructLayout(LayoutKind.Sequential)]
  struct KEYBDINPUT { public ushort vk, scan; public uint flags, time; public UIntPtr extra; }
  [StructLayout(LayoutKind.Sequential)]
  struct MOUSEINPUT { public int x, y; public uint data, flags, time; public UIntPtr extra; }
  [StructLayout(LayoutKind.Explicit)]
  struct Payload {
    [FieldOffset(0)] public KEYBDINPUT keyboard;
    [FieldOffset(0)] public MOUSEINPUT mouse;
  }
  [StructLayout(LayoutKind.Sequential)]
  struct INPUT { public uint type; public Payload payload; }
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint processId);
  [DllImport("user32.dll")] public static extern short GetAsyncKeyState(int key);
  [DllImport("user32.dll", SetLastError=true)]
  static extern uint SendInput(uint count, INPUT[] inputs, int size);
  public static uint Send(ushort key, bool up) {
    INPUT input = new INPUT();
    input.type = 1;
    input.payload.keyboard.vk = key;
    bool extended = key == 91 || (key >= 33 && key <= 40) || key == 45 || key == 46;
    input.payload.keyboard.flags = (up ? 2u : 0u) | (extended ? 1u : 0u);
    return SendInput(1, new INPUT[] { input }, Marshal.SizeOf(typeof(INPUT)));
  }
}
"@
function Get-Instances { Get-Process -Name Photoshop -ErrorAction SilentlyContinue }
function Get-Major($process) { $process.MainModule.FileVersionInfo.ProductMajorPart }
function Get-Owner([IntPtr]$handle) {
  if ($handle -eq [IntPtr]::Zero) { return 0 }
  [uint32]$owner = 0
  if ([NativeKeys]::GetWindowThreadProcessId($handle, [ref]$owner) -eq 0) { return 0 }
  return $owner
}
function Get-Front { [NativeKeys]::GetForegroundWindow() }
function Test-Held($key) { ([NativeKeys]::GetAsyncKeyState($key) -band 0x8000) -ne 0 }
function Send-Key($key, $up) { [NativeKeys]::Send($key, $up) }
function Get-Milliseconds { [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() }
`;

// 只插入白名单映射后的整数。前台校验与 SendInput 之间仍有系统焦点切换窗口。
export function buildHotkeyScript(value: ShortcutSpec, deadline: number) {
  const spec = validateShortcut(value);
  if (!Number.isSafeInteger(deadline)) throw new Error("截止时间无效");
  const codes = spec.modifiers.map(m => modifierCodes[m]);
  return native + `
$deadline = ${deadline}
$requested = @(${codes.join(",")})
$main = ${keyCodes[spec.key]}
` + String.raw`
$pressed = [Collections.Generic.List[int]]::new()
$failed = @()
$problem = ''
try {
  $targets = @(
    foreach ($process in Get-Instances) {
      if ($process.ProcessName -ne 'Photoshop') { continue }
      $major = Get-Major $process
      if ($null -eq $major -or $major -le 0) { throw '无法读取 Photoshop 版本' }
      if ($major -eq 27) { $process }
    }
  )
  if ($targets.Count -ne 1) { throw '请只运行一个 Photoshop 2026 实例' }
  $target = $targets[0]
  if ($target.MainWindowHandle -eq [IntPtr]::Zero -or (Get-Owner $target.MainWindowHandle) -ne $target.Id) {
    throw '无法确认 Photoshop 2026 主窗口'
  }
  $held = @{}
  foreach ($left in 162,164,160,91) {
    $a = Test-Held $left
    $b = Test-Held ($left + 1)
    $held[$left] = $a -or $b
  }
  $held[$main] = Test-Held $main
  foreach ($left in 162,164,160,91) {
    if ($held[$left] -and $left -notin $requested) {
      throw '检测到其他修饰键处于按下状态，请松开后重试'
    }
  }
  foreach ($key in ($requested + @($main))) {
    if ((Get-Milliseconds) -ge $deadline) { throw '快捷键发送超时' }
    $front = Get-Front
    if ($front -eq [IntPtr]::Zero -or (Get-Owner $front) -ne $target.Id) {
      throw 'Photoshop 2026 不在前台，请切回后重试'
    }
    if ($held[$key]) { continue }
    if ((Get-Milliseconds) -ge $deadline) { throw '快捷键发送超时' }
    $sent = Send-Key $key $false
    if ($sent -ne 1) { throw '按键发送不完整' }
    $pressed.Add($key)
  }
} catch {
  $problem = $_.Exception.Message
} finally {
  for ($i = $pressed.Count - 1; $i -ge 0; $i--) {
    $key = $pressed[$i]
    try {
      $sent = Send-Key $key $true
      if ($sent -ne 1) { $failed += $key }
    } catch { $failed += $key }
  }
}
if ($failed.Count) { "RELEASE " + ($failed -join ',') }
elseif ($problem) { "ERROR " + $problem }
elseif ((Get-Milliseconds) -ge $deadline) { 'ERROR 快捷键发送超时，请检查执行结果' }
else { 'OK' }
`;
}

export type Runner = (script: string, timeoutMs: number) => Promise<string>;
export const runPowerShell: Runner = (script, timeoutMs) => new Promise((resolve, reject) => {
  if (process.platform !== "win32") return reject(new Error("快捷键仅支持 Windows"));
  const exe = join(process.env.SystemRoot ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const child = spawn(exe, ["-NoLogo", "-NoProfile", "-NonInteractive", "-EncodedCommand",
    Buffer.from(script, "utf16le").toString("base64")], { windowsHide: true, stdio: ["ignore","pipe","ignore"] });
  let output = "";
  child.stdout.setEncoding("utf8").on("data", chunk => { output += chunk; });
  const timer = setTimeout(() => {
    // 仅终止本次创建的子进程，额外留出 finally 释放时间。
    child.kill();
    reject(new Error("发送超时，已强制终止"));
  }, timeoutMs);
  child.once("error", () => { clearTimeout(timer); reject(new Error("无法启动按键发送进程")); });
  child.once("close", code => {
    clearTimeout(timer);
    if (code !== 0) reject(new Error("按键发送进程异常终止"));
    else resolve(output.trim());
  });
});

export async function sendHotkey(value: ShortcutSpec, runner = runPowerShell, timeoutMs = 5000) {
  const spec = validateShortcut(value);
  const names = [...spec.modifiers, spec.key];
  const deadline = Date.now() + timeoutMs;
  const script = buildHotkeyScript(spec, deadline);
  let output: string;
  try { output = await runner(script, timeoutMs + 1500); }
  catch (e) {
    throw new Error((e instanceof Error ? e.message : "发送失败") + "，请手动点按 " + names.join("、"));
  }
  if (output.startsWith("RELEASE ")) {
    const failed = output.slice(8).split(",").map(Number);
    const keys = names.filter(k => failed.includes(Object.hasOwn(modifierCodes, k)
      ? modifierCodes[k as keyof typeof modifierCodes] : keyCodes[k]));
    throw new Error("按键释放不完整，请手动点按 " + (keys.length ? keys : names).join("、"));
  }
  if (output.startsWith("ERROR ")) throw new Error(output.slice(6));
  if (output !== "OK" || Date.now() >= deadline) throw new Error("发送超时或响应异常，请检查执行结果并手动点按 " + names.join("、"));
  return "已发送 " + names.join("+");
}
