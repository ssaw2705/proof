import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, open, readFile, rename, rm } from "node:fs/promises";
import { dirname } from "node:path";
import { createInterface } from "node:readline";

// libuv opens ordinary files on Windows. A directory needs a native handle with backup semantics.
const windowsFlush = String.raw`
$source = @'
using System;
using System.Runtime.InteropServices;
using Microsoft.Win32.SafeHandles;
public static class TestbedDirectory {
    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    private static extern SafeFileHandle CreateFileW(string path, uint access, uint share, IntPtr security, uint mode, uint flags, IntPtr template);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool FlushFileBuffers(SafeFileHandle handle);
    public static int Sync(string path) {
        using (var handle = CreateFileW(path, 0x40000000, 7, IntPtr.Zero, 3, 0x02000000, IntPtr.Zero)) {
            return !handle.IsInvalid && FlushFileBuffers(handle) ? 0 : Marshal.GetLastWin32Error();
        }
    }
}
'@
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
Add-Type -TypeDefinition $source
while ($null -ne ($line = [Console]::ReadLine())) {
    $path = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($line))
    [Console]::WriteLine([TestbedDirectory]::Sync($path))
}`;

let directoryWorker: ReturnType<typeof startDirectoryWorker> | undefined;
function startDirectoryWorker() {
  const child = spawn("powershell.exe", ["-NoLogo", "-NoProfile", "-NonInteractive", "-EncodedCommand",
    Buffer.from(windowsFlush, "utf16le").toString("base64")], { windowsHide: true, stdio: ["pipe", "pipe", "inherit"] });
  const pending: { resolve: () => void; reject: (error: Error) => void; path: string }[] = [];
  let idle: NodeJS.Timeout | undefined;
  const close = (error: Error) => {
    clearTimeout(idle);
    if (directoryWorker === worker) directoryWorker = undefined;
    for (const call of pending.splice(0)) call.reject(error);
  };
  const worker = {
    sync(path: string) {
      clearTimeout(idle);
      return new Promise<void>((resolve, reject) => {
        pending.push({ path, resolve, reject });
        child.stdin.write(Buffer.from(path, "utf8").toString("base64") + "\n");
      });
    },
  };
  child.on("error", close);
  child.stdin.on("error", close);
  child.on("close", code => close(new Error(`directory sync helper exited (${code})`)));
  createInterface({ input: child.stdout }).on("line", line => {
    const call = pending.shift();
    if (line.trim() === "0") call?.resolve();
    else call?.reject(new Error(`cannot sync directory ${call.path} (Win32 ${line.trim()})`));
    if (!pending.length) idle = setTimeout(() => {
      if (directoryWorker === worker) directoryWorker = undefined;
      child.stdin.end();
    }, 3000);
  });
  return worker;
}

export async function syncFile(path: string): Promise<void> {
  const file = await open(path, "r+");
  try { await file.sync(); } finally { await file.close(); }
}

export async function syncDirectory(path: string): Promise<void> {
  if (process.platform === "win32") return (directoryWorker ??= startDirectoryWorker()).sync(path);
  const directory = await open(path, "r");
  try { await directory.sync(); } finally { await directory.close(); }
}

export async function readSaved<T>(path: string): Promise<T | undefined> {
  try { return JSON.parse(await readFile(path, "utf8")) as T; }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

export async function saveDurably(path: string, value: unknown): Promise<void> {
  const directory = dirname(path);
  await mkdir(directory, { recursive: true });
  const temporary = `${path}.${randomUUID()}.tmp`;
  const file = await open(temporary, "wx");
  try {
    try {
      await file.writeFile(JSON.stringify(value, (_, v) => typeof v === "bigint" ? v.toString() : v));
      await file.sync();
    } finally { await file.close(); }
    await rename(temporary, path);
    await syncDirectory(directory);
  } finally { await rm(temporary, { force: true }); }
}
