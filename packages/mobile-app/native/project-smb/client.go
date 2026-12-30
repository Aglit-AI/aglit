// Package projectsmb performs a phone Files operation against one enrolled share.
package projectsmb

import (
    "bytes"
    "context"
    "crypto/tls"
    "crypto/x509"
    "encoding/pem"
    "aglit.ai/mobile-project-smb/peer"
    "encoding/json"
    "errors"
    "io"
    "io/fs"
    "net"
    "net/http"
    "net/url"
    "os"
    "regexp"
    "strings"
    "time"
    "unicode/utf8"

    "github.com/coder/websocket"
    smb "github.com/hirochachacha/go-smb2"
)

const editorLimit = 262144
const binaryLimit = 16 << 20
var groupID = regexp.MustCompile("^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$")
var secret = regexp.MustCompile("^[a-f0-9]{64}$")

type Request struct {
    URL, Group, Password, Action, Path, Content string
    Data, Previous []byte
    Exclusive bool
    Expected *string
    Headers map[string]string
    PeerRoute *peerRoute
    WireGuardSecret string
}
type Entry struct { Name string `json:"name"`; Directory bool `json:"directory"` }
type Result struct { Port int `json:"port,omitempty"`; Data []byte `json:"data,omitempty"`; Text string `json:"text"`; Entries []Entry `json:"entries,omitempty"` }

// SMB is a byte stream. The paired device accepts binary frames of at most 64 KiB.
type frames struct { net.Conn }
func (c frames) Write(p []byte) (int,error) {
    total := 0
    for len(p)>0 {
        n,err := c.Conn.Write(p[:min(len(p),32768)])
        total += n
        if err!=nil {return total,err}
        if n==0 {return total,io.ErrShortWrite}
        p=p[n:]
    }
    return total,nil
}

var errPeerUnreachable = peer.Unreachable

type peerRoute struct {
    Certificate string
    peer.Offer
}

func dialPeer(ctx context.Context, secret string, route *peerRoute) (net.Conn,error) {
    unavailable := errors.New("no verified private project route")
    if len(route.Certificate)>4096 { return nil,unavailable }
    block,rest := pem.Decode([]byte(route.Certificate))
    if block==nil || block.Type!="CERTIFICATE" || len(rest)!=0 { return nil,unavailable }
    cert,err := x509.ParseCertificate(block.Bytes)
    if err!=nil || cert.IsCA { return nil,unavailable }
    roots := x509.NewCertPool()
    roots.AddCert(cert)
    stream,err := peer.Dial(ctx,secret,route.Offer)
    if err!=nil { return nil,err }
    secure := tls.Client(stream,&tls.Config{
        MinVersion:tls.VersionTLS13, RootCAs:roots, ServerName:"127.0.0.1",
        VerifyConnection:func(state tls.ConnectionState)error{
            if len(state.PeerCertificates)!=1 || !state.PeerCertificates[0].Equal(cert) {return unavailable}
            return nil
        },
    })
    if secure.HandshakeContext(ctx)!=nil { stream.Close(); return nil,unavailable }
    return secure,nil
}

// The Android SSH client owns the pinned TLS handshake. Give it a single-use
// loopback socket into the same WireGuard stack as the native Files client.
func openSSH(r Request) (Result,error) {
    ctx,cancel := context.WithTimeout(context.Background(),12*time.Second)
    defer cancel()
    remote,err := peer.Dial(ctx,r.WireGuardSecret,r.PeerRoute.Offer)
    if err!=nil { return Result{},err }
    listener,err := net.ListenTCP("tcp4",&net.TCPAddr{IP:net.IPv4(127,0,0,1)})
    if err!=nil { remote.Close(); return Result{},errPeerUnreachable }
    port := listener.Addr().(*net.TCPAddr).Port
    go func(){
        defer remote.Close()
        listener.SetDeadline(time.Now().Add(10*time.Second))
        local,err := listener.AcceptTCP()
        listener.Close()
        if err!=nil { return }
        defer local.Close()
        local.SetDeadline(time.Now().Add(150*time.Second))
        done := make(chan struct{},2)
        go func(){io.Copy(local,remote); done<-struct{}{}}()
        go func(){io.Copy(remote,local); done<-struct{}{}}()
        <-done
    }()
    return Result{Port:port},nil
}

func Perform(input string) (Result,error) {
    var r Request
    if len(input)>46*1024*1024 || json.Unmarshal([]byte(input),&r)!=nil || r.PeerRoute==nil { return Result{},errors.New("invalid peer request") }
    if r.Action=="openSSH" { return openSSH(r) }
    if !groupID.MatchString(r.Group) ||
        !secret.MatchString(r.Password) {return Result{},errors.New("invalid project request")}
    u,err:=url.Parse(r.URL)
    if err!=nil || u.Scheme!="wss" || u.Hostname()=="" || u.User!=nil || u.Path!="/remote-access/api/ssh/stream" ||
        !groupID.MatchString(u.Query().Get("tunnel_id")) {return Result{},errors.New("invalid project stream")}
    headers:=make(http.Header)
    for k,v:=range r.Headers {headers.Set(k,v)}
    ctx,cancel:=context.WithTimeout(context.Background(),35*time.Second)
    defer cancel()
    // Never inherit the process HTTP proxy or forward account credentials.
    transport:=&http.Transport{}
    if len(headers)!=1 || headers.Get("X-Aglit-Remote-Session")=="" {return Result{},errors.New("invalid project headers")}
    if u.Host!="peer.invalid" { return Result{},errors.New("invalid private project origin") }
    transport.DialTLSContext=func(ctx context.Context,_,_ string)(net.Conn,error){
        return dialPeer(ctx,r.WireGuardSecret,r.PeerRoute)
    }
    ws,_,err:=websocket.Dial(ctx,r.URL,&websocket.DialOptions{HTTPHeader:headers,HTTPClient:&http.Client{
        Transport:transport,
        CheckRedirect:func(*http.Request,[]*http.Request)error{return http.ErrUseLastResponse},
    }})
    if errors.Is(err,errPeerUnreachable) {return Result{},errPeerUnreachable}
    if err!=nil{return Result{},errors.New("project stream unavailable")}
    defer ws.CloseNow()
    conn:=websocket.NetConn(ctx,ws,websocket.MessageBinary)
    ws.SetReadLimit(65536)
    return operate(ctx,frames{conn},r)
}

func operate(ctx context.Context, conn net.Conn, r Request) (Result,error) {
    if !(r.Action=="list" && r.Path=="") && (!fs.ValidPath(r.Path) || r.Path=="." || strings.ContainsAny(r.Path,"\\:\x00")) {
        return Result{},errors.New("invalid project-relative path")
    }
    d:=smb.Dialer{Negotiator:smb.Negotiator{RequireMessageSigning:true,SpecifiedDialect:0x311},
        Initiator:&smb.NTLMInitiator{User:"projectmember",Password:r.Password}}
    session,err:=d.DialContext(ctx,conn)
    if err!=nil{return Result{},errors.New("SMB authentication failed")}
    defer session.WithContext(ctx).Logoff()
    share,err:=session.WithContext(ctx).Mount(`\\aglit\`+r.Group)
    if err!=nil{return Result{},errors.New("project share unavailable")}
    share=share.WithContext(ctx)
    defer share.Umount()
    return fileOperation(share,r)
}
// Keep each SMB request within one credit on every negotiated connection.
type singleCreditReader struct { io.Reader }
func (r singleCreditReader) Read(p []byte)(int,error) { return r.Reader.Read(p[:min(len(p),32768)]) }

func boundedText(f *smb.File)(string,error) {
    b,err:=io.ReadAll(io.LimitReader(singleCreditReader{f},editorLimit+1))
    if err!=nil{return "",err}
    if len(b)>editorLimit || !utf8.Valid(b){return "",errors.New("file exceeds the text editor limit or contains binary data")}
    return string(b),nil
}
func fileOperation(s *smb.Share,r Request)(Result,error){
    var result Result
    switch r.Action {
    case "list":
        dir,err:=s.Open(r.Path)
        if err!=nil{return result,err}
        defer dir.Close()
        rows,err:=dir.Readdir(4097)
        if err!=nil && err!=io.EOF{return result,err}
        if len(rows)>4096{return result,errors.New("too many directory entries")}
        for _,row:=range rows {result.Entries=append(result.Entries,Entry{row.Name(),row.IsDir()})}
    case "readBytes":
        f,err:=s.Open(r.Path)
        if err!=nil{return result,err}
        defer f.Close()
        result.Data,err=io.ReadAll(io.LimitReader(singleCreditReader{f},binaryLimit+1))
        if len(result.Data)>binaryLimit{return Result{},errors.New("file exceeds 16 MiB")}
        return result,err
    case "read":
        f,err:=s.Open(r.Path)
        if err!=nil{return result,err}
        defer f.Close()
        result.Text,err=boundedText(f)
        return result,err
    case "write","writeBytes":
        data:=r.Data
        if r.Action=="write" {
            if len(r.Content)>editorLimit{return result,errors.New("file exceeds the text editor limit")}
            data=[]byte(r.Content)
        }
        if len(data)>binaryLimit || len(r.Previous)>binaryLimit{return result,errors.New("file exceeds 16 MiB")}
        flags:=os.O_RDWR
        if r.Expected==nil && r.Previous==nil{flags|=os.O_CREATE}
        if r.Exclusive{flags|=os.O_EXCL|os.O_CREATE}
        f,err:=s.OpenFile(r.Path,flags,0600)
        if err!=nil{return result,err}
        defer f.Close()
        if r.Expected!=nil {
            prior,err:=boundedText(f)
            if err!=nil{return result,err}
            if prior!=*r.Expected{return result,errors.New("file changed; reopen it before saving")}
        }
        if r.Previous!=nil {
            prior,err:=io.ReadAll(io.LimitReader(singleCreditReader{f},binaryLimit+1))
            if err!=nil{return result,err}
            if !bytes.Equal(prior,r.Previous){return result,errors.New("file changed before saving")}
        }
        for offset:=0;offset<len(data); {
            n,err:=f.WriteAt(data[offset:min(offset+32768,len(data))],int64(offset))
            if err!=nil{return result,err}
            if n==0{return result,io.ErrShortWrite}
            offset+=n
        }
        if err=f.Truncate(int64(len(data)));err!=nil{return result,err}
        return result,f.Sync()
    case "mkdir": return result,s.Mkdir(r.Path,0700)
    case "remove": return result,s.Remove(r.Path)
    default: return result,errors.New("unknown project file operation")
    }
    return result,nil
}
