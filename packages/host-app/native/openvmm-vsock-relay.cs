// Source-development transport only. SSH retains authentication and guest authorization.
using System;
using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Management;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;
using System.Drawing;

sealed class HyperVEndpoint : EndPoint {
    public override AddressFamily AddressFamily { get { return (AddressFamily)34; } }
    public override SocketAddress Serialize() {
        var a = new SocketAddress(AddressFamily, 36);
        var parent = new Guid("a42e7cda-d03f-480c-9cc2-a4de20abb878").ToByteArray();
        var service = new Guid("00000fb6-facb-11e6-bd58-64006a7986d3").ToByteArray();
        for (int i=0;i<16;i++) { a[i+4]=parent[i]; a[i+20]=service[i]; }
        return a;
    }
    public override EndPoint Create(SocketAddress address) { return new HyperVEndpoint(); }
}

sealed class RelayWindow : Form {
    readonly Label status = new Label();
    Socket listener;
    int connections;
    readonly SemaphoreSlim slots=new SemaphoreSlim(8,8);
    public RelayWindow() {
        Text="Aglit local VM transport"; Width=540; Height=180;
        status.Dock=DockStyle.Fill; status.Padding=new Padding(20);
        status.Text="Checking the original disposable VM...";
        Controls.Add(status);
        Shown += delegate { ThreadPool.QueueUserWorkItem(delegate { StartRelay(); }); };
        FormClosed += delegate { if (listener!=null) listener.Dispose(); };
    }
    void Report(string value) {
        if (!IsDisposed && IsHandleCreated) BeginInvoke((Action)delegate { status.Text=value; });
    }
    void StartRelay() {
        try {
            string expected=File.ReadAllText(Path.Combine(Application.StartupPath,"VMID.TXT")).Trim();
            if (!Regex.IsMatch(expected,@"^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$")) throw new Exception("Invalid source VM record");
            string actual=null,manufacturer=null,model=null;
            using(var query=new ManagementObjectSearcher("SELECT UUID FROM Win32_ComputerSystemProduct"))
                foreach(ManagementObject row in query.Get()) actual=Convert.ToString(row["UUID"]).ToLowerInvariant();
            using(var query=new ManagementObjectSearcher("SELECT Manufacturer,Model FROM Win32_ComputerSystem"))
                foreach(ManagementObject row in query.Get()) { manufacturer=Convert.ToString(row["Manufacturer"]); model=Convert.ToString(row["Model"]); }
            if(actual!=expected || manufacturer!="Microsoft Corporation" || model!="Virtual Machine") throw new Exception("Original disposable VM required");
            listener=new Socket((AddressFamily)34,SocketType.Stream,(ProtocolType)1);
            listener.Bind(new HyperVEndpoint()); listener.Listen(8);
            Report("VSocket ready on port 4022.\r\nForwarding only to the existing local SSH service.\r\nSSH keys still authenticate every connection.");
            while(!IsDisposed) {
                var incoming=listener.Accept();
                if(!slots.Wait(0)){incoming.Dispose();continue;}
                ThreadPool.QueueUserWorkItem(delegate { try{Forward(incoming);}finally{slots.Release();} });
            }
        } catch(Exception e) { Report("Transport stopped: "+e.GetType().Name+"\r\n"+e.Message); }
    }
    void Forward(Socket incoming) {
        using(incoming) using(var local=new TcpClient()) {
            try {
                local.NoDelay=true;local.Connect(IPAddress.Loopback,22);
                Interlocked.Increment(ref connections);Report("VSocket ready. SSH connections opened: "+connections);
                using(var stream=new NetworkStream(incoming,false)) {
                    var destination=local.GetStream();
                    // Preserve SSH's half-close: the other direction can still
                    // carry its final response after one input reaches EOF.
                    var toGuest=Task.Run(()=>Copy(stream,destination,local.Client));
                    Copy(destination,stream,incoming);
                    toGuest.Wait();
                }
            } catch(Exception error){Report("SSH relay: "+error.GetType().Name);}
        }
    }
    static void Copy(Stream source,Stream destination,Socket destinationSocket) {
        try {
            var bytes=new byte[65536];int count;
            while((count=source.Read(bytes,0,bytes.Length))>0)destination.Write(bytes,0,count);
            destinationSocket.Shutdown(SocketShutdown.Send);
        }catch(IOException){}catch(SocketException){}
    }
}

static class Program {
    [STAThread] static void Main() {
        Application.EnableVisualStyles(); Application.SetCompatibleTextRenderingDefault(false);
        Application.Run(new RelayWindow());
    }
}
