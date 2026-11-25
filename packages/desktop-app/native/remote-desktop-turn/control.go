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

func bindLocalRelay(target string) (*relayServer, netip.AddrPort, error) {
	if target != "--auto" {
		endpoint, err := netip.ParseAddrPort(target)
		if err != nil {
			return nil, netip.AddrPort{}, err
		}
		relay, err := startRelayServer(endpoint)
		return relay, endpoint, err
	}
	addresses, err := net.InterfaceAddrs()
	if err != nil {
		return nil, netip.AddrPort{}, err
	}
	for _, address := range addresses {
		prefix, err := netip.ParsePrefix(address.String())
		if err != nil || !allowedPublicPeer(prefix.Addr()) {
			continue
		}
		endpoint := netip.AddrPortFrom(prefix.Addr().Unmap(), 3478)
		if relay, err := startRelayServer(endpoint); err == nil {
			return relay, endpoint, nil
		}
	}
	return nil, netip.AddrPort{}, errors.New("no public local TURN listener available")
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
