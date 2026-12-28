// Aglit Setup for Windows. No UI of its own: it opens PowerShell as the
// signed-in user and runs the same install command aglit.ai shows
// (packages/web-app/src/installerCommands.json), then exits. The build bakes the
// command in as InstallerCommand.Value before signing.
//
// The manifest asks for asInvoker, so PowerShell is never elevated by this
// program. If someone starts it as administrator, the installer itself explains
// in PowerShell that setup needs a regular window.
using System;
using System.Diagnostics;
using System.IO;
using System.Reflection;

[assembly: AssemblyTitle("Aglit Setup")]
[assembly: AssemblyProduct("Aglit")]
[assembly: AssemblyCompany("Aglit Labs")]
[assembly: AssemblyDescription("Opens PowerShell and runs the Aglit installer")]

static class AglitSetup
{
    static int Main()
    {
        string powershell = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.System),
            @"WindowsPowerShell\v1.0\powershell.exe");
        try
        {
            ProcessStartInfo start = new ProcessStartInfo(powershell, "-NoExit -NoLogo -Command \"" + InstallerCommand.Value + "\"");
            start.UseShellExecute = true;
            start.WorkingDirectory = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
            Process.Start(start);
            return 0;
        }
        catch (Exception)
        {
            return 1;
        }
    }
}
