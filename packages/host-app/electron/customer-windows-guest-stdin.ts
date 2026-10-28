/** Open the inherited SSH pipe without Console's synchronous buffering. Keep this
 * same async stream for the scope header and subsequent multiplexed frames. */
export const customerWindowsGuestStdin=String.raw`
Add-Type -TypeDefinition 'using System;using System.Runtime.InteropServices;public static class AglitSshInput{[DllImport("kernel32.dll")]public static extern IntPtr GetStdHandle(int n);[DllImport("kernel32.dll")]public static extern uint GetFileType(IntPtr h);}'
$handle=[AglitSshInput]::GetStdHandle(-10);if([AglitSshInput]::GetFileType($handle) -ne 3){throw 'Inherited guest pipe required'}
$nativeStdin=[IO.FileStream]::new([Microsoft.Win32.SafeHandles.SafeFileHandle]::new($handle,$false),[IO.FileAccess]::Read,1,$true)
`;
