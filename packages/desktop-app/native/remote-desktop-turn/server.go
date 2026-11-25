package main

import (
	"errors"
	"io"
	"net"
	"net/netip"
	"os"
	"sync"
	"time"

	"github.com/pion/logging"
	"github.com/pion/turn/v4"
)

const (
	maxRelayTCPClients = 64
	relayTCPIdleTimeout = time.Minute
	relayTCPWriteTimeout = 10 * time.Second
)

type relayServer struct {
	server *turn.Server
	policy *relayPolicy
	address netip.Addr
	listenPort uint16
	mutex sync.RWMutex
	clients map[string]string
	allocations map[netip.AddrPort]*sessionRelaySocket
}

func startRelayServer(endpoint netip.AddrPort) (*relayServer, error) {
	address := endpoint.Addr().Unmap()
	if endpoint.Port() == 0 || !address.IsGlobalUnicast() || address.Zone() != "" {
		return nil, errors.New("relay requires a unicast listen address and port")
	}
	endpoint = netip.AddrPortFrom(address, endpoint.Port())
	policy, err := newRelayPolicy()
	if err != nil {
		return nil, err
	}
	udp, err := net.ListenUDP("udp", net.UDPAddrFromAddrPort(endpoint))
	if err != nil {
		return nil, err
	}
	tcp, err := net.ListenTCP("tcp", net.TCPAddrFromAddrPort(endpoint))
	if err != nil {
		_ = udp.Close()
		return nil, err
	}
	relay := &relayServer{
		policy: policy, address: address, listenPort: endpoint.Port(),
		clients: make(map[string]string), allocations: make(map[netip.AddrPort]*sessionRelaySocket),
	}
	generator := relaySocketGenerator{relay: relay}
	server, err := turn.NewServer(turn.ServerConfig{
		Realm: relayRealm,
		LoggerFactory: &logging.DefaultLoggerFactory{Writer: io.Discard, DefaultLogLevel: logging.LogLevelDisabled},
		AuthHandler: relay.authenticate,
		QuotaHandler: relay.policy.allowAllocation,
		PacketConnConfigs: []turn.PacketConnConfig{{
			PacketConn: udp, RelayAddressGenerator: generator, PermissionHandler: relay.allowPermission,
		}},
		ListenerConfigs: []turn.ListenerConfig{{
			Listener: &relayTCPListener{Listener: tcp, slots: make(chan struct{}, maxRelayTCPClients)},
			RelayAddressGenerator: generator, PermissionHandler: relay.allowPermission,
		}},
		EventHandler: turn.EventHandler{
			OnAllocationCreated: relay.allocationCreated,
			OnAllocationDeleted: relay.allocationDeleted,
		},
	})
	if err != nil {
		_ = udp.Close()
		_ = tcp.Close()
		return nil, err
	}
	relay.server = server
	return relay, nil
}

type relayTCPListener struct {
	net.Listener
	slots chan struct{}
}

func (listener *relayTCPListener) Accept() (net.Conn, error) {
	for {
		client, err := listener.Listener.Accept()
		if err != nil {
			return nil, err
		}
		select {
		case listener.slots <- struct{}{}:
			return &relayTCPClient{Conn: client, slots: listener.slots}, nil
		default:
			_ = client.Close()
		}
	}
}

type relayTCPClient struct {
	net.Conn
	slots chan struct{}
	closed sync.Once
}

func (client *relayTCPClient) Read(buffer []byte) (int, error) {
	if err := client.SetReadDeadline(time.Now().Add(relayTCPIdleTimeout)); err != nil {
		return 0, err
	}
	return client.Conn.Read(buffer)
}

func (client *relayTCPClient) Write(buffer []byte) (int, error) {
	if err := client.SetWriteDeadline(time.Now().Add(relayTCPWriteTimeout)); err != nil {
		return 0, err
	}
	return client.Conn.Write(buffer)
}

func (client *relayTCPClient) Close() error {
	err := client.Conn.Close()
	client.closed.Do(func() { <-client.slots })
	return err
}

func (relay *relayServer) permitPeer(sessionID string, peer netip.AddrPort) bool {
	return peer.Addr().Unmap() == relay.address && peer.Port() != relay.listenPort &&
		relay.policy.permitPeer(sessionID, peer)
}

func relayClientKey(address net.Addr) string {
	return address.Network() + ":" + address.String()
}

func relayUDPEndpoint(address net.Addr) netip.AddrPort {
	if udp, ok := address.(*net.UDPAddr); ok && udp != nil {
		endpoint := udp.AddrPort()
		return netip.AddrPortFrom(endpoint.Addr().Unmap(), endpoint.Port())
	}
	return netip.AddrPort{}
}

func (relay *relayServer) authenticate(username, realm string, client net.Addr) ([]byte, bool) {
	relay.mutex.RLock()
	boundUsername, exists := relay.clients[relayClientKey(client)]
	relay.mutex.RUnlock()
	if exists && boundUsername != username {
		return nil, false
	}
	return relay.policy.auth(username, realm, client)
}

func (relay *relayServer) allocationCreated(client, _ net.Addr, _, username, _ string, address net.Addr, _ int) {
	endpoint := relayUDPEndpoint(address)
	if !endpoint.IsValid() {
		return
	}
	relay.mutex.Lock()
	defer relay.mutex.Unlock()
	if socket := relay.allocations[endpoint]; socket != nil {
		relay.clients[relayClientKey(client)] = username
		socket.username = username
	}
}

func (relay *relayServer) allocationDeleted(client, _ net.Addr, _, username, _ string) {
	key := relayClientKey(client)
	relay.mutex.Lock()
	defer relay.mutex.Unlock()
	if relay.clients[key] == username {
		delete(relay.clients, key)
	}
}

func (relay *relayServer) allowPermission(client net.Addr, address net.IP) bool {
	peer, ok := netip.AddrFromSlice(address)
	if !ok {
		return false
	}
	relay.mutex.RLock()
	username := relay.clients[relayClientKey(client)]
	relay.mutex.RUnlock()
	return username != "" && relay.policy.allowPeer(username, peer, 0)
}

type relaySocketGenerator struct {
	relay *relayServer
}

func (generator relaySocketGenerator) Validate() error {
	return nil
}

func (generator relaySocketGenerator) AllocateConn(string, int) (net.Conn, net.Addr, error) {
	return nil, nil, errors.New("only UDP peer allocations are supported")
}

func (generator relaySocketGenerator) AllocatePacketConn(_ string, port int) (net.PacketConn, net.Addr, error) {
	if port != 0 {
		return nil, nil, errors.New("fixed allocation ports are not supported")
	}
	conn, err := net.ListenUDP("udp", net.UDPAddrFromAddrPort(netip.AddrPortFrom(generator.relay.address, 0)))
	if err != nil {
		return nil, nil, err
	}
	local := conn.LocalAddr()
	socket := &sessionRelaySocket{PacketConn: conn, relay: generator.relay, endpoint: relayUDPEndpoint(local)}
	generator.relay.mutex.Lock()
	generator.relay.allocations[socket.endpoint] = socket
	generator.relay.mutex.Unlock()
	return socket, local, nil
}

type sessionRelaySocket struct {
	net.PacketConn
	relay *relayServer
	endpoint netip.AddrPort
	username string
}

func (socket *sessionRelaySocket) permits(address net.Addr) bool {
	peer := relayUDPEndpoint(address)
	if !peer.IsValid() || peer.Port() == 0 {
		return false
	}
	socket.relay.mutex.RLock()
	username := socket.username
	socket.relay.mutex.RUnlock()
	return username != "" && socket.relay.policy.allowPeer(username, peer.Addr(), peer.Port())
}

func (socket *sessionRelaySocket) ReadFrom(buffer []byte) (int, net.Addr, error) {
	for {
		count, address, err := socket.PacketConn.ReadFrom(buffer)
		if err != nil || socket.permits(address) {
			return count, address, err
		}
	}
}

func (socket *sessionRelaySocket) WriteTo(buffer []byte, address net.Addr) (int, error) {
	if !socket.permits(address) {
		return 0, os.ErrPermission
	}
	return socket.PacketConn.WriteTo(buffer, address)
}

func (socket *sessionRelaySocket) Close() error {
	socket.relay.mutex.Lock()
	socket.username = ""
	if socket.relay.allocations[socket.endpoint] == socket {
		delete(socket.relay.allocations, socket.endpoint)
	}
	socket.relay.mutex.Unlock()
	return socket.PacketConn.Close()
}
