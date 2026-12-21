// Source-development transport only. SSH retains authentication and guest authorization.
using System;
using System.Collections.Generic;
using System.Diagnostics;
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

// One forwarded SSH connection: its two sockets and when bytes last moved.
sealed class RelayLink {
    public Socket Incoming;
    public TcpClient Local;
    long active=Stopwatch.GetTimestamp();
    public void Touch() { Interlocked.Exchange(ref active,Stopwatch.GetTimestamp()); }
    public double IdleSeconds { get { return (Stopwatch.GetTimestamp()-Interlocked.Read(ref active))/(double)Stopwatch.Frequency; } }
    // Closing both sockets ends a copy that is blocked reading or writing either of them.
    public void Close() {
        try { Incoming.Close(0); } catch(Exception) {}
        try { Local.Close(); } catch(Exception) {}
    }
}

sealed class RelayWindow : Form {
    // The host's SSH client sends a keepalive every 30 seconds, so a connection that
    // moved no bytes for this long has lost its client.
    const double AbandonedSeconds=180;
    // After one direction ends, the other gets this long to deliver its last bytes.
    const int FinishMilliseconds=10000;
    readonly List<RelayLink> links=new List<RelayLink>();
    readonly Label status = new Label();
    Socket listener;
    int connections,evictions,refusals;
    readonly SemaphoreSlim slots=new SemaphoreSlim(8,8);
    public RelayWindow() {
        Text="Aglit local VM transport"; Width=540; Height=180;
        // Eight connections each hold three pool threads; do not make the ninth thread wait to be created.
        ThreadPool.SetMinThreads(32,8);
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
                if(!slots.Wait(0)) {
                    // Every slot is held. A client that was killed, or a session that stalled, used to
                    // keep its slot until the VM restarted, and every later SSH connection was refused.
                    // Close the connection that has been silent longest and give its slot to this one.
                    RelayLink silent=null;
                    lock(links) foreach(var link in links) if(silent==null||link.IdleSeconds>silent.IdleSeconds) silent=link;
                    bool closed=silent!=null&&silent.IdleSeconds>=AbandonedSeconds;
                    if(closed) { evictions++; silent.Close(); }
                    if(!slots.Wait(closed?5000:0)) { refusals++; incoming.Dispose(); Summary(); continue; }
                }
                ThreadPool.QueueUserWorkItem(delegate { try{Forward(incoming);}finally{slots.Release();} });
            }
        } catch(Exception e) { Report("Transport stopped: "+e.GetType().Name+"\r\n"+e.Message); }
    }
    void Summary() {
        int open;lock(links) open=links.Count;
        Report("VSocket ready. SSH connections opened: "+connections+", open now: "+open+
            "\r\nClosed as abandoned: "+evictions+", refused with every slot busy: "+refusals);
    }
    void Forward(Socket incoming) {
        using(incoming) using(var local=new TcpClient()) {
            var link=new RelayLink();link.Incoming=incoming;link.Local=local;
            bool listed=false;
            try {
                local.NoDelay=true;local.Connect(IPAddress.Loopback,22);
                // A peer that stops reading must not hold a copy in Write forever.
                // The VSocket provider may not offer a send timeout; the slot rule above still applies.
                try { local.Client.SendTimeout=120000; } catch(SocketException) {}
                try { incoming.SendTimeout=120000; } catch(SocketException) {}
                lock(links) links.Add(link);listed=true;
                Interlocked.Increment(ref connections);Summary();
                using(var stream=new NetworkStream(incoming,false)) {
                    var destination=local.GetStream();
                    // Preserve SSH's half-close: the other direction can still carry its final
                    // response after one input reaches EOF, but only for a bounded time. Waiting
                    // without a limit left the connection, and its slot, open when the far end never
                    // closed.
                    var toGuest=Task.Run(()=>Copy(stream,destination,local.Client,link));
                    var toHost=Task.Run(()=>Copy(destination,stream,incoming,link));
                    Task.WaitAny(toGuest,toHost);
                    if(!Task.WaitAll(new Task[]{toGuest,toHost},FinishMilliseconds)) {
                        link.Close();
                        Task.WaitAll(new Task[]{toGuest,toHost},FinishMilliseconds);
                    }
                }
            } catch(Exception error){Report("SSH relay: "+error.GetType().Name);}
            finally {
                link.Close();
                if(listed) { lock(links) links.Remove(link); Summary(); }
            }
        }
    }
    static void Copy(Stream source,Stream destination,Socket destinationSocket,RelayLink link) {
        try {
            var bytes=new byte[65536];int count;
            while((count=source.Read(bytes,0,bytes.Length))>0){destination.Write(bytes,0,count);link.Touch();}
            destinationSocket.Shutdown(SocketShutdown.Send);
        }catch(IOException){}catch(SocketException){}catch(ObjectDisposedException){}
    }
}

static class Program {
    [STAThread] static void Main() {
        Application.EnableVisualStyles(); Application.SetCompatibleTextRenderingDefault(false);
        Application.Run(new RelayWindow());
    }
}
