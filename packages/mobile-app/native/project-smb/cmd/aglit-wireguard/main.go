// The initiating app holds stdin open for the lifetime of the session.
// No secrets on the command line. Only one connection may claim a session.
package main

import (
    "bufio"
    "context"
    "encoding/json"
    "io"
    "net"
    "os"
    "strconv"
    "time"

    "aglit.ai/mobile-project-smb/peer"
)

func main() {
    reader := bufio.NewReaderSize(os.Stdin,8192)
    line,err := reader.ReadSlice('\n')
    var config struct {
        PeerKey, Secret string
        LocalPort int
        Offer peer.Offer
    }
    if err != nil || json.Unmarshal(line,&config) != nil { os.Exit(1) }
    go func(){ _,_ = reader.ReadByte(); os.Exit(0) }()
    watchdog := time.AfterFunc(45*time.Second,func(){ os.Exit(1) })
    var inner, outer net.Conn
    if config.LocalPort != 0 {
        if config.LocalPort<1024 || config.LocalPort>65535 { os.Exit(1) }
        ln,wg,key,port,err := peer.Listen(config.PeerKey)
        if err!=nil { os.Exit(1) }
        defer wg.Close()
        json.NewEncoder(os.Stdout).Encode(map[string]any{"publicKey":key,"port":port})
        outer,err = ln.Accept()
        ln.Close()
        if err!=nil { return }
        inner,err = net.DialTimeout("tcp4","127.0.0.1:"+strconv.Itoa(config.LocalPort),3*time.Second)
        if err!=nil { outer.Close(); return }
    } else {
        outer,err = peer.Dial(context.Background(),config.Secret,config.Offer)
        if err!=nil { os.Exit(1) }
        ln,err := net.Listen("tcp4","127.0.0.1:0")
        if err!=nil { outer.Close(); return }
        json.NewEncoder(os.Stdout).Encode(map[string]any{"port":ln.Addr().(*net.TCPAddr).Port})
        inner,err = ln.Accept()
        ln.Close()
        if err!=nil { outer.Close(); return }
    }
    watchdog.Stop()
    defer inner.Close()
    defer outer.Close()
    done := make(chan struct{},2)
    copyStream := func(dst,src net.Conn) { _,_ = io.Copy(dst,src); done<-struct{}{} }
    go copyStream(inner,outer)
    go copyStream(outer,inner)
    <-done
}

