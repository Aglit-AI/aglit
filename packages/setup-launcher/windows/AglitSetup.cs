// Aglit Setup for Windows. It is not an installer: it opens PowerShell as the
// signed-in user and runs the same install command aglit.ai shows
// (packages/web-app/src/installerCommands.json). The build bakes the command in
// as InstallerCommand.Value before signing.
//
// The manifest asks for asInvoker, so PowerShell is never elevated. Guided setup
// refuses elevated terminals, so an elevated launch stops here with an explanation.
using System;
using System.Diagnostics;
using System.IO;
using System.Reflection;
using System.Security.Principal;
using System.Windows.Forms;

[assembly: AssemblyTitle("Aglit Setup")]
[assembly: AssemblyProduct("Aglit")]
[assembly: AssemblyCompany("Aglit AI")]
[assembly: AssemblyDescription("Opens PowerShell and runs the Aglit installer")]

static class AglitSetup
{
    [STAThread]
    static int Main()
    {
        Application.EnableVisualStyles();
        string command = InstallerCommand.Value;
        if (new WindowsPrincipal(WindowsIdentity.GetCurrent()).IsInRole(WindowsBuiltInRole.Administrator))
        {
            MessageBox.Show("Aglit Setup is running as administrator, and Aglit can't be set up from an administrator window.\n\n" +
                "Close this and open Aglit Setup again with a normal double-click.",
                "Aglit Setup", MessageBoxButtons.OK, MessageBoxIcon.Warning);
            return 1;
        }
        DialogResult answer = MessageBox.Show("PowerShell will open and install Aglit. Follow the steps there to sign in.\n\n" +
            "It runs the same command shown on aglit.ai:\n" + command,
            "Set up Aglit", MessageBoxButtons.OKCancel, MessageBoxIcon.Information);
        if (answer != DialogResult.OK) return 0;
        string powershell = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.System),
            @"WindowsPowerShell\v1.0\powershell.exe");
        try
        {
            ProcessStartInfo start = new ProcessStartInfo(powershell, "-NoExit -NoLogo -Command \"" + command + "\"");
            start.UseShellExecute = true;
            start.WorkingDirectory = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
            Process.Start(start);
            return 0;
        }
        catch (Exception error)
        {
            MessageBox.Show("Aglit Setup could not open PowerShell (" + error.Message + ").\n\n" +
                "Open PowerShell and run:\n" + command,
                "Aglit Setup", MessageBoxButtons.OK, MessageBoxIcon.Warning);
            return 1;
        }
    }
}
