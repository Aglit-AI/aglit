import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import * as path from 'node:path';
import * as fs from 'node:fs';
import { systemPreferences, type BrowserWindow } from 'electron';
import { anywhereAccessChange } from './anywhere-access-approval';

// Windows.Foundation.IAsyncOperation<UserConsentVerificationResult> uses the
// WinRT parameterized-interface UUID algorithm, not the generic interface UUID.
function verificationResultIid(): string {
  const namespace = Buffer.from('11f47ad57b7342c0abae878b1e16adee', 'hex');
  const signature = 'pinterface({9fc2b0bb-e446-44e2-aa61-9cab8f636af2};enum(Windows.Security.Credentials.UI.UserConsentVerificationResult;i4))';
  const bytes = createHash('sha1').update(namespace).update(signature).digest().subarray(0, 16);
  bytes[6] = (bytes[6] & 15) | 0x50;
  bytes[8] = (bytes[8] & 63) | 0x80;
  const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** Native OS authentication; no success cache and no renderer-supplied result. */
async function requestAuthentication(window: BrowserWindow, body: unknown, macAuthenticationHelper?: string): Promise<void> {
  const change = JSON.parse(anywhereAccessChange(body)) as [boolean, boolean | null];
  if (window.isDestroyed() || window.webContents.isDestroyed()) throw Error('Original desktop window required');
  window.show(); window.focus();
  const reason = `${change[0] ? 'enable' : 'disable'} Anywhere Access${change[1] === null ? '' :
    change[1] ? ' and require security codes' : ' without requiring security codes'}`;
  if (process.platform === 'darwin') {
    if (macAuthenticationHelper) {
      const suffix = path.join('screen-capture-helper.app', 'Contents', 'MacOS', 'screen-capture-helper');
      if (!path.isAbsolute(macAuthenticationHelper) || !macAuthenticationHelper.endsWith(path.sep + suffix) ||
          fs.realpathSync(macAuthenticationHelper) !== macAuthenticationHelper || !fs.statSync(macAuthenticationHelper).isFile())
        throw Error('Original signed OS authentication helper required');
      const bundle = path.resolve(macAuthenticationHelper, '../../..');
      await new Promise<void>((resolve, reject) => {
        execFile('/usr/bin/codesign', ['--verify', '--strict', '-R',
          '=anchor apple generic and certificate leaf[subject.OU] = "8DVJD3J343"', bundle],
          { timeout: 15000, maxBuffer: 4096 }, (error, _stdout, stderr) => {
            if (error) {
              console.warn('[AnywhereAccess] Native helper signature check failed', { code: error.code, detail: stderr.slice(0, 1024) });
              reject(Error('Signed OS authentication helper verification failed'));
            } else resolve();
          });
      });
      // Compatibility probe only; the signed helper must still verify the owner below.
      if(!fs.readFileSync(macAuthenticationHelper).includes(Buffer.from('--authenticate-owner')))
        throw Error('Update Aglit Desktop before changing Anywhere Access.');
      await new Promise<void>((resolve, reject) => {
        execFile(macAuthenticationHelper, ['--authenticate-owner', reason],
          { timeout: 60000, maxBuffer: 4096 }, (error, stdout, stderr) => {
            if (error || stdout.trim() !== 'verified') {
              const diagnostic = stderr.split('\n').map(line => { try { return JSON.parse(line); } catch { return null; } })
                .find(value => value?.kind === 'owner-authentication-error');
              if (diagnostic && typeof diagnostic.code === 'number')
                console.warn('[AnywhereAccess] OS authentication failed', { stage: diagnostic.stage, code: diagnostic.code });
              if (diagnostic?.stage === 'timeout' || error?.killed) {
                reject(Error('OS authentication timed out.'));
              } else {
                reject(Error(diagnostic?.code === -2 ? 'OS authentication was cancelled.' :
                  'OS authentication did not complete. Retry from this computer.'));
              }
            } else resolve();
          });
      });
      return;
    }
    if (!systemPreferences.canPromptTouchID()) throw Error('Configure Touch ID on this Mac before changing Anywhere Access');
    await systemPreferences.promptTouchID(reason);
    return;
  }
  if (process.platform !== 'win32') throw Error('Local OS authentication is unavailable on this platform');
  const handle = window.getNativeWindowHandle();
  const hwnd = handle.length === 8 ? handle.readBigUInt64LE().toString() : String(handle.readUInt32LE());
  // Use the HWND-bound desktop interop API. Only Verified (0) is accepted.
  // The helper handles no credentials and emits only the final result.
  const script = `$ErrorActionPreference='Stop'
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Threading;
public static class AglitLocalConsent {
 [DllImport("combase.dll")] static extern int RoInitialize(uint flags);
 [DllImport("combase.dll")] static extern void RoUninitialize();
 [DllImport("combase.dll", CharSet=CharSet.Unicode)] static extern int WindowsCreateString(string value,int length,out IntPtr result);
 [DllImport("combase.dll")] static extern int WindowsDeleteString(IntPtr value);
 [DllImport("combase.dll")] static extern int RoGetActivationFactory(IntPtr name,ref Guid iid,out IntPtr result);
 [UnmanagedFunctionPointer(CallingConvention.StdCall)] delegate int Start(IntPtr self,IntPtr hwnd,IntPtr message,ref Guid iid,out IntPtr operation);
 [UnmanagedFunctionPointer(CallingConvention.StdCall)] delegate int Read(IntPtr self,out int value);
 [UnmanagedFunctionPointer(CallingConvention.StdCall)] delegate int Cancel(IntPtr self);
 static T Method<T>(IntPtr instance,int slot) { return (T)(object)Marshal.GetDelegateForFunctionPointer(Marshal.ReadIntPtr(Marshal.ReadIntPtr(instance),slot*IntPtr.Size),typeof(T)); }
 static void Check(int hr) { Marshal.ThrowExceptionForHR(hr); }
 public static bool Verify(long handle,string message,Guid resultIid) {
  Check(RoInitialize(1));
  IntPtr name=IntPtr.Zero,text=IntPtr.Zero,factory=IntPtr.Zero,operation=IntPtr.Zero,info=IntPtr.Zero;
  try {
   string runtime="Windows.Security.Credentials.UI.UserConsentVerifier";
   Check(WindowsCreateString(runtime,runtime.Length,out name)); Check(WindowsCreateString(message,message.Length,out text));
   Guid interop=new Guid("39e050c3-4e74-441a-8dc0-b81104df949c");
   Check(RoGetActivationFactory(name,ref interop,out factory));
   Check(Method<Start>(factory,6)(factory,new IntPtr(handle),text,ref resultIid,out operation));
   Guid asyncInfo=new Guid("00000036-0000-0000-c000-000000000046");
   Check(Marshal.QueryInterface(operation,ref asyncInfo,out info));
   DateTime deadline=DateTime.UtcNow.AddSeconds(55);
   while(true) { int status; Check(Method<Read>(info,7)(info,out status));
    if(status==1) { int result; Check(Method<Read>(operation,8)(operation,out result)); return result==0; }
    if(status!=0) return false;
    if(DateTime.UtcNow>=deadline) { Method<Cancel>(info,9)(info); return false; }
    Thread.Sleep(100);
   }
  } finally { if(info!=IntPtr.Zero)Marshal.Release(info); if(operation!=IntPtr.Zero)Marshal.Release(operation); if(factory!=IntPtr.Zero)Marshal.Release(factory); if(text!=IntPtr.Zero)WindowsDeleteString(text); if(name!=IntPtr.Zero)WindowsDeleteString(name); RoUninitialize(); }
 }
}
'@
if([AglitLocalConsent]::Verify([long]${hwnd},'${reason}',[guid]'${verificationResultIid()}')) { [Console]::Write('verified') } else { exit 1 }
`;
  await new Promise<void>((resolve, reject) => {
    execFile(path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
      ['-NoLogo', '-NoProfile', '-NonInteractive', '-Mta', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')],
      { windowsHide: true, timeout: 60000, maxBuffer: 4096 }, (error, stdout) => {
        if (error || stdout.trim() !== 'verified') reject(Error('Windows Hello verification was cancelled or unavailable'));
        else resolve();
      });
  });
}

let authenticationPending = false;
export async function authenticateAnywhereAccessChange(window: BrowserWindow, body: unknown, macAuthenticationHelper?: string): Promise<void> {
  if (authenticationPending) throw Error('An OS authentication request is already open');
  authenticationPending = true;
  try { await requestAuthentication(window, body, macAuthenticationHelper); }
  finally { authenticationPending = false; }
}
