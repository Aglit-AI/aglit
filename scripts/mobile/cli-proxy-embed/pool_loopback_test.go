package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

const poolTestAuthority = "127.0.0.1:12345"
const poolTestBearer = "Bearer native-test"
const poolTestInput = `{"model":"model","input":"hello","stream":true}`

func poolTestRequest(path, body string) *http.Request {
	request := httptest.NewRequest(http.MethodPost, "http://"+poolTestAuthority+path, strings.NewReader(body))
	request.RemoteAddr = "127.0.0.1:12346"
	request.Header.Set("Authorization", poolTestBearer)
	return request
}

func TestPoolRejectsUnscopedRequests(t *testing.T) {
	handler := poolResponses(poolTestAuthority, poolTestBearer, func(context.Context, json.RawMessage, func(string) error) error {
		t.Fatal("denied request reached dispatcher")
		return nil
	})
	for _, test := range []struct {
		name   string
		path   string
		body   string
		change func(*http.Request)
		status int
	}{
		{"without bearer", "/v1/responses", poolTestInput, func(request *http.Request) { request.Header.Del("Authorization") }, 403},
		{"duplicate bearer", "/v1/responses", poolTestInput, func(request *http.Request) { request.Header.Add("Authorization", poolTestBearer) }, 403},
		{"with origin", "/v1/responses", poolTestInput, func(request *http.Request) { request.Header.Set("Origin", "https://example.test") }, 403},
		{"wrong authority", "/v1/responses", poolTestInput, func(request *http.Request) { request.Host = "example.test" }, 403},
		{"non-loopback", "/v1/responses", poolTestInput, func(request *http.Request) { request.RemoteAddr = "192.0.2.1:12346" }, 403},
		{"query", "/v1/responses?deviceId=other", poolTestInput, nil, 404},
		{"different path", "/v1/models", poolTestInput, nil, 404},
		{"not streaming", "/v1/responses", `{"model":"model","stream":false}`, nil, 400},
		{"too large", "/v1/responses", strings.Repeat(" ", poolRequestLimit+1), nil, 400},
	} {
		t.Run(test.name, func(t *testing.T) {
			request := poolTestRequest(test.path, test.body)
			if test.change != nil {
				test.change(request)
			}
			response := httptest.NewRecorder()
			handler.ServeHTTP(response, request)
			if response.Code != test.status {
				t.Fatalf("expected %d, got %d", test.status, response.Code)
			}
		})
	}
}

func TestPoolStreamsWithoutLeakingUpstreamErrors(t *testing.T) {
	const event = "event: response.output_text.delta\ndata: {\"delta\":\"hello\"}\n\n"
	for _, started := range []bool{false, true} {
		handler := poolResponses(poolTestAuthority, poolTestBearer, func(_ context.Context, body json.RawMessage, write func(string) error) error {
			if string(body) != poolTestInput {
				t.Fatalf("unexpected model request %q", body)
			}
			if started {
				if err := write(event); err != nil {
					t.Fatal(err)
				}
			}
			return errors.New("private upstream error")
		})
		response := httptest.NewRecorder()
		handler.ServeHTTP(response, poolTestRequest("/v1/responses", poolTestInput))
		body := response.Body.String()
		if strings.Contains(body, "private upstream error") {
			t.Fatal("upstream error leaked into local response")
		}
		if started {
			if response.Code != 200 || !response.Flushed || !strings.HasPrefix(body, event) || !strings.Contains(body, "event: error\n") {
				t.Fatalf("unexpected SSE response: %d %q", response.Code, body)
			}
		} else if response.Code != 502 || !json.Valid(response.Body.Bytes()) {
			t.Fatalf("unexpected failure response: %d %q", response.Code, body)
		}
	}
}

func TestPoolDispatchDropsCancelledJob(t *testing.T) {
	loop := &poolLoopback{queue: make(chan *poolJob, 4)}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	result := make(chan error, 1)
	go func() {
		result <- loop.dispatch(ctx, json.RawMessage(poolTestInput), func(string) error { return nil })
	}()
	var job *poolJob
	select {
	case job = <-loop.queue:
	case <-time.After(time.Second):
		t.Fatal("dispatcher did not publish a job")
	}
	cancel()
	select {
	case err := <-result:
		if !errors.Is(err, context.Canceled) {
			t.Fatalf("expected context cancellation, got %v", err)
		}
	case <-time.After(time.Second):
		t.Fatal("dispatcher did not stop")
	}
	if _, retained := loop.jobs.Load(job.ID); retained {
		t.Fatal("cancelled job was retained")
	}
}

func TestPoolDeliversResponseOverLoopback(t *testing.T) {
	owner := strings.Repeat("a", 64)
	other := strings.Repeat("b", 64)
	port, code := startPoolLoopback(owner)
	if port <= 0 || code != "" {
		t.Fatalf("listener startup failed: %s", code)
	}
	t.Cleanup(func() { stopPoolLoopback(owner) })
	if _, code := startPoolLoopback(other); code != "pool_already_active" {
		t.Fatalf("exclusive listener unexpectedly available: %s", code)
	}
	if stopPoolLoopback(other) {
		t.Fatal("non-owner stopped listener")
	}
	request, err := http.NewRequest(http.MethodPost, fmt.Sprintf("http://127.0.0.1:%d/v1/responses", port), strings.NewReader(poolTestInput))
	if err != nil {
		t.Fatal(err)
	}
	request.Header.Set("Authorization", "Bearer "+owner)
	client := &http.Client{Transport: &http.Transport{DisableKeepAlives: true}, Timeout: 3 * time.Second}
	result := make(chan error, 1)
	const event = "data: {\"type\":\"response.completed\"}\n\n"
	go func() {
		response, err := client.Do(request)
		if err != nil {
			result <- err
			return
		}
		defer response.Body.Close()
		body, err := io.ReadAll(response.Body)
		if err == nil && (response.StatusCode != 200 || string(body) != event) {
			err = fmt.Errorf("unexpected streaming response: %d %q", response.StatusCode, body)
		}
		result <- err
	}()
	job, live := takePoolJob(owner)
	if !live || job == nil || string(job.Body) != poolTestInput {
		t.Fatal("local request did not reach native dispatcher")
	}
	if sendPoolFrame(other, job.ID, poolFrame{chunk: event}) {
		t.Fatal("non-owner wrote to job")
	}
	if !sendPoolFrame(owner, job.ID, poolFrame{chunk: event}) || !sendPoolFrame(owner, job.ID, poolFrame{status: 1}) {
		t.Fatal("original owner could not finish job")
	}
	if err := <-result; err != nil {
		t.Fatal(err)
	}
	if !stopPoolLoopback(owner) {
		t.Fatal("original listener did not stop")
	}
	if _, live := takePoolJob(owner); live || sendPoolFrame(owner, job.ID, poolFrame{status: 2}) {
		t.Fatal("stopped listener accepted work")
	}
}
