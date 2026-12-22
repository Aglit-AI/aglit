package main

import (
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"errors"
	"net"
	"net/netip"
	"strconv"
	"sync"
	"time"

	"github.com/pion/turn/v4"
)

const (
	relayRealm = "aglit-remote-desktop"
	maxCredentialTTL = 10 * time.Minute
	maxAllocationAttempts = 8
	allocationWindow = time.Minute
)

var deniedPeerPrefixes = [...]netip.Prefix{
	netip.MustParsePrefix("0.0.0.0/8"),
	netip.MustParsePrefix("100.64.0.0/10"),
	netip.MustParsePrefix("192.0.0.0/24"),
	netip.MustParsePrefix("192.0.2.0/24"),
	netip.MustParsePrefix("192.88.99.0/24"),
	netip.MustParsePrefix("198.18.0.0/15"),
	netip.MustParsePrefix("198.51.100.0/24"),
	netip.MustParsePrefix("203.0.113.0/24"),
	netip.MustParsePrefix("240.0.0.0/4"),
	netip.MustParsePrefix("2001::/23"),
	netip.MustParsePrefix("2001:db8::/32"),
	netip.MustParsePrefix("2002::/16"),
	netip.MustParsePrefix("3fff::/20"),
}

var globalIPv6Prefix = netip.MustParsePrefix("2000::/3")

func allowedPublicPeer(address netip.Addr) bool {
	address = address.Unmap()
	if !address.IsGlobalUnicast() || address.IsPrivate() || address.Zone() != "" {
		return false
	}
	if address.Is6() && !globalIPv6Prefix.Contains(address) {
		return false
	}
	for _, prefix := range deniedPeerPrefixes {
		if prefix.Contains(address) {
			return false
		}
	}
	return true
}

type sessionPolicy struct {
	sessionID string
	expiresAt time.Time
	peers map[netip.AddrPort]struct{}
	attempts []time.Time
}

type relayPolicy struct {
	secret [32]byte
	mutex sync.Mutex
	sessions map[string]*sessionPolicy
}

func newRelayPolicy() (*relayPolicy, error) {
	policy := &relayPolicy{sessions: make(map[string]*sessionPolicy)}
	if _, err := rand.Read(policy.secret[:]); err != nil {
		return nil, errors.New("relay randomness unavailable")
	}
	return policy, nil
}

func (policy *relayPolicy) password(username string) string {
	mac := hmac.New(sha256.New, policy.secret[:])
	mac.Write([]byte(username))
	return base64.StdEncoding.EncodeToString(mac.Sum(nil))
}

func (policy *relayPolicy) issue(sessionID string, expiresAt time.Time) (string, string, error) {
	now := time.Now()
	if sessionID == "" || !expiresAt.After(now) || expiresAt.Sub(now) > maxCredentialTTL {
		return "", "", errors.New("invalid relay session lifetime")
	}
	var nonce [24]byte
	if _, err := rand.Read(nonce[:]); err != nil {
		return "", "", errors.New("relay randomness unavailable")
	}
	username := strconv.FormatInt(expiresAt.Unix(), 10) + ":" + base64.RawURLEncoding.EncodeToString(nonce[:])
	policy.mutex.Lock()
	defer policy.mutex.Unlock()
	for existing, session := range policy.sessions {
		if !session.expiresAt.After(now) {
			delete(policy.sessions, existing)
		} else if session.sessionID == sessionID {
			return "", "", errors.New("relay credentials already issued for session")
		}
	}
	policy.sessions[username] = &sessionPolicy{sessionID: sessionID, expiresAt: expiresAt, peers: make(map[netip.AddrPort]struct{})}
	return username, policy.password(username), nil
}

func (policy *relayPolicy) permitPeer(sessionID string, peer netip.AddrPort) bool {
	address := peer.Addr().Unmap()
	if peer.Port() == 0 || address.Zone() != "" || tailnetIPv6.Contains(address) ||
		(!address.IsPrivate() && !allowedPublicPeer(address)) {
		return false
	}
	peer = netip.AddrPortFrom(address, peer.Port())
	policy.mutex.Lock()
	defer policy.mutex.Unlock()
	for _, session := range policy.sessions {
		if session.sessionID != sessionID || !session.expiresAt.After(time.Now()) {
			continue
		}
		if _, exists := session.peers[peer]; exists {
			return true
		}
		if len(session.peers) >= 32 {
			return false
		}
		session.peers[peer] = struct{}{}
		return true
	}
	return false
}

func (policy *relayPolicy) revoke(sessionID string) {
	policy.mutex.Lock()
	defer policy.mutex.Unlock()
	for username, session := range policy.sessions {
		if session.sessionID == sessionID {
			delete(policy.sessions, username)
		}
	}
}

func (policy *relayPolicy) auth(username, realm string, _ net.Addr) ([]byte, bool) {
	policy.mutex.Lock()
	defer policy.mutex.Unlock()
	session := policy.sessions[username]
	if realm != relayRealm || session == nil || !session.expiresAt.After(time.Now()) {
		return nil, false
	}
	return turn.GenerateAuthKey(username, realm, policy.password(username)), true
}

func (policy *relayPolicy) allowAllocation(username, realm string, _ net.Addr) bool {
	policy.mutex.Lock()
	defer policy.mutex.Unlock()
	now := time.Now()
	session := policy.sessions[username]
	if realm != relayRealm || session == nil || !session.expiresAt.After(now) {
		return false
	}
	first := 0
	for first < len(session.attempts) && now.Sub(session.attempts[first]) >= allocationWindow {
		first++
	}
	session.attempts = session.attempts[first:]
	if len(session.attempts) >= maxAllocationAttempts {
		return false
	}
	session.attempts = append(session.attempts, now)
	return true
}

func (policy *relayPolicy) allowPeer(username string, peer netip.Addr, port uint16) bool {
	policy.mutex.Lock()
	defer policy.mutex.Unlock()
	session := policy.sessions[username]
	if session == nil || !session.expiresAt.After(time.Now()) {
		return false
	}
	peer = peer.Unmap()
	if port != 0 {
		_, allowed := session.peers[netip.AddrPortFrom(peer, port)]
		return allowed
	}
	for endpoint := range session.peers {
		if endpoint.Addr() == peer {
			return true
		}
	}
	return false
}
