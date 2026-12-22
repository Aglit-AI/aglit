package main

import (
	"bufio"
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/netip"
	"os"
	"time"
)

type controlRequest struct {
	ID string `json:"id"`
	Operation string `json:"operation"`
	SessionID string `json:"sessionId"`
	ExpiresAt int64 `json:"expiresAt"`
	Peer string `json:"peer"`
}

type controlReply struct {
	ID string `json:"id,omitempty"`
	Ready bool `json:"ready,omitempty"`
	Endpoint string `json:"endpoint,omitempty"`
	OK bool `json:"ok"`
	Error string `json:"error,omitempty"`
	Username string `json:"username,omitempty"`
	Credential string `json:"credential,omitempty"`
}

var (
	tailnetIPv4 = netip.MustParsePrefix("100.64.0.0/10")
	tailnetIPv6 = netip.MustParsePrefix("fd7a:115c:a1e0::/48")
)

func defaultRouteAddress(network string, target netip.AddrPort) netip.Addr {
	probe, err := net.DialUDP(network, nil, net.UDPAddrFromAddrPort(target))
	if err != nil {
		return netip.Addr{}
	}
	defer probe.Close()
	address := probe.LocalAddr().(*net.UDPAddr).AddrPort().Addr().Unmap()
	if !address.IsGlobalUnicast() || address.Zone() != "" || tailnetIPv4.Contains(address) || tailnetIPv6.Contains(address) {
		return netip.Addr{}
	}
	return address
}

func bindLocalRelay(target string) (*relayServer, netip.AddrPort, error) {
	if target != "--auto" {
		endpoint, err := netip.ParseAddrPort(target)
		if err != nil {
			return nil, netip.AddrPort{}, err
		}
		relay, err := startRelayServer(endpoint)
		return relay, endpoint, err
	}
	for _, route := range []struct {
		network string
		target netip.AddrPort
	}{
		{"udp4", netip.MustParseAddrPort("192.0.2.1:9")},
		{"udp6", netip.MustParseAddrPort("[2001:db8::1]:9")},
	} {
		address := defaultRouteAddress(route.network, route.target)
		if !address.IsValid() {
			continue
		}
		endpoint := netip.AddrPortFrom(address, 3478)
		if relay, err := startRelayServer(endpoint); err == nil {
			return relay, endpoint, nil
		}
	}
	return nil, netip.AddrPort{}, errors.New("no eligible default-route TURN listener available")
}

func runControl(target string, input io.Reader, output io.Writer) error {
	relay, endpoint, err := bindLocalRelay(target)
	if err != nil {
		return errors.New("could not bind the TURN endpoint")
	}
	defer relay.server.Close()
	encoder := json.NewEncoder(output)
	if err := encoder.Encode(controlReply{Ready: true, Endpoint: endpoint.String(), OK: true}); err != nil {
		return err
	}
	scanner := bufio.NewScanner(input)
	for scanner.Scan() {
		var request controlRequest
		decoder := json.NewDecoder(bytes.NewReader(scanner.Bytes()))
		decoder.DisallowUnknownFields()
		if decoder.Decode(&request) != nil || decoder.Decode(new(json.RawMessage)) != io.EOF || request.ID == "" {
			return errors.New("invalid relay control request")
		}
		reply := controlReply{ID: request.ID, OK: true}
		switch request.Operation {
		case "issue":
			username, credential, err := relay.policy.issue(request.SessionID, time.UnixMilli(request.ExpiresAt))
			if err == nil {
				reply.Username = username
				reply.Credential = credential
			} else {
				reply.OK = false
				reply.Error = err.Error()
			}
		case "permit-peer":
			peer, err := netip.ParseAddrPort(request.Peer)
			reply.OK = err == nil && relay.permitPeer(request.SessionID, peer)
		case "revoke":
			relay.policy.revoke(request.SessionID)
		case "stop":
			return encoder.Encode(reply)
		default:
			reply.OK = false
			reply.Error = "unknown relay control operation"
		}
		if err := encoder.Encode(reply); err != nil {
			return err
		}
	}
	return scanner.Err()
}

func main() {
	if len(os.Args) != 2 {
		fmt.Fprintln(os.Stderr, "expected one TURN listen address and port")
		os.Exit(2)
	}
	if err := runControl(os.Args[1], os.Stdin, os.Stdout); err != nil {
		fmt.Fprintln(os.Stderr, "TURN helper stopped before completing its control request")
		os.Exit(1)
	}
}
