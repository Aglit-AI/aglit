// Package peer owns one temporary, application-only WireGuard interface per
// authenticated open. No OS routes, forwarding, DNS, or persistent key files.
package peer

import (
    "context"
    "crypto/ecdh"
    "crypto/rand"
    "encoding/hex"
    "errors"
    "fmt"
    "net"
    "net/netip"
    "strconv"
    "strings"
    "time"

    "golang.zx2c4.com/wireguard/conn"
    "golang.zx2c4.com/wireguard/device"
    "golang.zx2c4.com/wireguard/tun/netstack"
)

type Endpoint struct {
    Address string
    Port int
}
type Offer struct {
    PublicKey string
    Endpoints []Endpoint
}
var host = netip.MustParseAddrPort("10.254.0.1:443")
var client = netip.MustParseAddr("10.254.0.2")
var invalid = errors.New("invalid WireGuard peer")
var Unreachable = errors.New("direct project connection unreachable")

func start(secret *ecdh.PrivateKey, other string, local, remote netip.Addr, endpoint netip.AddrPort) (*device.Device, *netstack.Net, error) {
    raw, err := hex.DecodeString(other)
    if err != nil || len(raw) != 32 { return nil,nil,invalid }
    key, err := ecdh.X25519().NewPublicKey(raw)
    if err != nil || secret.PublicKey().Equal(key) { return nil,nil,invalid }
    if _, err = secret.ECDH(key); err != nil { return nil,nil,invalid }
    tun, network, err := netstack.CreateNetTUN([]netip.Addr{local}, nil, 1280)
    if err != nil { return nil,nil,err }
    wg := device.NewDevice(tun, conn.NewDefaultBind(), device.NewLogger(device.LogLevelSilent, ""))
    cfg := fmt.Sprintf("private_key=%x\nlisten_port=0\npublic_key=%x\nallowed_ip=%s/32\n", secret.Bytes(), raw, remote)
    if endpoint.IsValid() { cfg += "endpoint="+endpoint.String()+"\npersistent_keepalive_interval=25\n" }
    if wg.IpcSet(cfg) != nil || wg.Up() != nil {
        wg.Close()
        return nil,nil,errors.New("WireGuard interface unavailable")
    }
    return wg,network,nil
}

func Listen(other string) (net.Listener, *device.Device, string, int, error) {
    secret, err := ecdh.X25519().GenerateKey(rand.Reader)
    if err != nil { return nil,nil,"",0,err }
    wg, network, err := start(secret, other, host.Addr(), client, netip.AddrPort{})
    if err != nil { return nil,nil,"",0,err }
    // The UAPI response contains secrets. Extract only the allocated UDP port.
    state, err := wg.IpcGet()
    port := 0
    for line := range strings.SplitSeq(state, "\n") {
        if value, ok := strings.CutPrefix(line, "listen_port="); ok { port,_ = strconv.Atoi(value); break }
    }
    if err != nil || port < 1024 || port > 65535 { wg.Close(); return nil,nil,"",0,invalid }
    listener, err := network.ListenTCPAddrPort(host)
    if err != nil { wg.Close(); return nil,nil,"",0,err }
    return listener,wg,hex.EncodeToString(secret.PublicKey().Bytes()),port,nil
}

type session struct {
    net.Conn
    wg *device.Device
}
func (s *session) Close() error {
    err := s.Conn.Close()
    s.wg.Close()
    return err
}

// Accept only connected private subnets or global IPv6. Never dial a hostname,
// loopback, a tailnet CGNAT address, or a service outside the paired tunnel.
func eligible(a netip.Addr) bool {
    if a.Is6() { return netip.MustParsePrefix("2000::/3").Contains(a) }
    if !a.Is4() || !a.IsPrivate() { return false }
    addrs,err := net.InterfaceAddrs()
    if err != nil { return false }
    for _, local := range addrs {
        prefix,err := netip.ParsePrefix(local.String())
        if err == nil && prefix.Contains(a) && prefix.Addr() != a && prefix.Addr().IsPrivate() { return true }
    }
    return false
}

func Dial(ctx context.Context, secretHex string, offer Offer) (net.Conn,error) {
    raw,err := hex.DecodeString(secretHex)
    if err != nil || len(raw)!=32 || len(offer.Endpoints)>4 { return nil,invalid }
    secret,err := ecdh.X25519().NewPrivateKey(raw)
    if err!=nil { return nil,invalid }
    for _, candidate := range offer.Endpoints {
        addr,err := netip.ParseAddr(candidate.Address)
        if err!=nil || candidate.Port < 1024 || candidate.Port>65535 || !eligible(addr) { continue }
        if ctx.Err()!=nil { break }
        wg, network, err := start(secret, offer.PublicKey, client, host.Addr(), netip.AddrPortFrom(addr,uint16(candidate.Port)))
        if err != nil { return nil,err }
        attempt,cancel := context.WithTimeout(ctx,2500*time.Millisecond)
        stream,err := network.DialContextTCPAddrPort(attempt,host)
        cancel()
        if err == nil { return &session{stream,wg},nil }
        wg.Close()
    }
    return nil,Unreachable
}

