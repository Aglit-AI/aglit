package main

import "C"

import (
	"context"
	"crypto/subtle"
	"encoding/json"
	"errors"
	"io"
	"net"
	"net/http"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	claude "github.com/router-for-me/CLIProxyAPI/v8/internal/translator/claude/openai/responses"
)

const poolRequestLimit = 8 << 20

var errPoolRefused = errors.New("model account refused request")

type poolResponseTransport func(context.Context, json.RawMessage, func(string) error) error

func poolResponses(authority, bearer string, dispatch poolResponseTransport) http.Handler {
	active := make(chan struct{}, 4)
	return http.HandlerFunc(func(writer http.ResponseWriter, request *http.Request) {
		host, _, err := net.SplitHostPort(request.RemoteAddr)
		if err != nil || host != "127.0.0.1" || request.Host != authority ||
			len(request.Header.Values("Origin")) != 0 || len(request.Header.Values("Referer")) != 0 ||
			len(request.Header.Values("Authorization")) != 1 ||
			subtle.ConstantTimeCompare([]byte(request.Header.Get("Authorization")), []byte(bearer)) != 1 {
			writer.WriteHeader(http.StatusForbidden)
			return
		}
		if request.Method != http.MethodPost || request.URL.Path != "/v1/responses" ||
			request.URL.RawPath != "" || request.URL.RawQuery != "" || request.URL.ForceQuery {
			writer.WriteHeader(http.StatusNotFound)
			return
		}
		select {
		case active <- struct{}{}:
			defer func() { <-active }()
		default:
			writer.WriteHeader(http.StatusTooManyRequests)
			return
		}
		body, err := io.ReadAll(http.MaxBytesReader(writer, request.Body, poolRequestLimit))
		var fields struct {
			Model  string `json:"model"`
			Stream bool   `json:"stream"`
		}
		if err != nil || json.Unmarshal(body, &fields) != nil || fields.Model == "" || !fields.Stream {
			writer.WriteHeader(http.StatusBadRequest)
			return
		}
		ctx, cancel := context.WithTimeout(request.Context(), 125*time.Second)
		defer cancel()
		started := false
		controller := http.NewResponseController(writer)
		err = dispatch(ctx, body, func(frame string) error {
			if err := ctx.Err(); err != nil {
				return err
			}
			if !started {
				writer.Header().Set("Content-Type", "text/event-stream; charset=utf-8")
				writer.Header().Set("Cache-Control", "no-store")
				started = true
			}
			if _, err := io.WriteString(writer, frame); err != nil {
				return err
			}
			return controller.Flush()
		})
		if !started {
			writer.Header().Set("Content-Type", "application/json")
			if errors.Is(err, errPoolRefused) {
				writer.WriteHeader(http.StatusUnprocessableEntity)
				_, _ = io.WriteString(writer, `{"error":{"message":"The selected model account declined the request. Check the account on the sharing computer."}}`)
				return
			}
			writer.WriteHeader(http.StatusBadGateway)
			_, _ = io.WriteString(writer, `{"error":{"message":"Model Account Pool unavailable"}}`)
		} else if err != nil && request.Context().Err() == nil {
			_, _ = io.WriteString(writer, "event: error\ndata: {\"type\":\"error\",\"message\":\"Model Account Pool stream interrupted\"}\n\n")
			_ = controller.Flush()
		}
	})
}

type poolLoopback struct {
	server *http.Server
	stop   context.CancelFunc
	ctx    context.Context
	queue  chan *poolJob
	jobs   sync.Map
}

type poolJob struct {
	ID   uint64          `json:"id"`
	Body json.RawMessage `json:"body"`
	Messages json.RawMessage `json:"messages,omitempty"`
	ctx  context.Context
	feed chan poolFrame
}

type poolFrame struct {
	chunk  string
	status int
}

var poolListener struct {
	sync.Mutex
	current *poolLoopback
	handle  string
}

var poolSequence atomic.Uint64

func poolReply(value any) *C.char {
	data, _ := json.Marshal(value)
	return C.CString(string(data))
}

func poolRefused(code string) *C.char {
	return poolReply(map[string]any{"ok": false, "error": code})
}

func (loop *poolLoopback) dispatch(ctx context.Context, body json.RawMessage, emit func(string) error) error {
	job := &poolJob{ID: poolSequence.Add(1), Body: body, ctx: ctx, feed: make(chan poolFrame)}
	// Prepare an alternative representation for the signed account selector.
	// A model name alone never selects a connection or its wire protocol.
	var request struct { Model string `json:"model"` }
	if json.Unmarshal(body, &request) == nil && strings.HasPrefix(request.Model, "claude-") {
		translated, err := claude.ConvertOpenAIResponsesRequestToClaude(request.Model, body, true)
		if err == nil && len(translated)+len(body) <= poolRequestLimit {
			job.Messages = translated
		}
	}
	var translation any // namespaced tool mapping belongs to this request only
	loop.jobs.Store(job.ID, job)
	defer loop.jobs.Delete(job.ID)
	select {
	case loop.queue <- job:
	case <-ctx.Done():
		return ctx.Err()
	}
	for {
		select {
		case frame := <-job.feed:
			switch frame.status {
			case 0:
				// Only the native dispatcher adds this prefix, after verifying
				// the owner's encrypted Messages event. No raw SSE metadata.
				if data, ok := strings.CutPrefix(frame.chunk, "anthropic-messages:"); ok {
					if job.Messages == nil || !json.Valid([]byte(data)) {
						return errors.New("invalid Messages stream")
					}
					for _, event := range claude.ConvertClaudeResponseToOpenAIResponses(ctx, request.Model, body, job.Messages, []byte("data: "+data), &translation) {
						if len(event) == 0 { continue }
						if err := emit(string(event)); err != nil { return err }
					}
					continue
				}
				if err := emit(frame.chunk); err != nil {
					return err
				}
			case 1:
				return nil
			default:
				if frame.status == 2 && frame.chunk == "refused" { return errPoolRefused }
				return errors.New("pool dispatcher failed")
			}
		case <-ctx.Done():
			return ctx.Err()
		}
	}
}

func currentPool(handle string) *poolLoopback {
	poolListener.Lock()
	defer poolListener.Unlock()
	if handle != poolListener.handle {
		return nil
	}
	return poolListener.current
}

func startPoolLoopback(nonce string) (int, string) {
	if len(nonce) != 64 || strings.Trim(nonce, "0123456789abcdef") != "" {
		return 0, "invalid_pool_nonce"
	}
	poolListener.Lock()
	defer poolListener.Unlock()
	if poolListener.current != nil {
		return 0, "pool_already_active"
	}
	listener, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		return 0, "pool_listener_unavailable"
	}
	ctx, cancel := context.WithCancel(context.Background())
	loop := &poolLoopback{stop: cancel, ctx: ctx, queue: make(chan *poolJob, 4)}
	loop.server = &http.Server{
		Handler:           poolResponses(listener.Addr().String(), "Bearer "+nonce, loop.dispatch),
		BaseContext:       func(net.Listener) context.Context { return ctx },
		ReadHeaderTimeout: 5 * time.Second,
		ReadTimeout:       20 * time.Second,
		WriteTimeout:      155 * time.Second,
		MaxHeaderBytes:    16 << 10,
	}
	poolListener.current, poolListener.handle = loop, nonce
	go func() {
		_ = loop.server.Serve(listener)
		cancel()
	}()
	return listener.Addr().(*net.TCPAddr).Port, ""
}

//export aglit_pool_start
func aglit_pool_start(secret *C.char) *C.char {
	port, code := startPoolLoopback(C.GoString(secret))
	if code != "" {
		return poolRefused(code)
	}
	return poolReply(map[string]any{"ok": true, "port": port})
}

func takePoolJob(handle string) (*poolJob, bool) {
	loop := currentPool(handle)
	if loop == nil {
		return nil, false
	}
	timer := time.NewTimer(time.Second)
	defer timer.Stop()
	for {
		select {
		case job := <-loop.queue:
			if loop.ctx.Err() == nil && job.ctx.Err() == nil {
				return job, true
			}
		case <-timer.C:
			return nil, true
		case <-loop.ctx.Done():
			return nil, false
		}
	}
}

//export aglit_pool_take
func aglit_pool_take(secret *C.char) *C.char {
	job, live := takePoolJob(C.GoString(secret))
	if !live {
		return poolRefused("pool_stopped")
	}
	return poolReply(job)
}

func sendPoolFrame(handle string, id uint64, frame poolFrame) bool {
	loop := currentPool(handle)
	status := frame.status
	if loop == nil || status < 0 || status > 2 {
		return false
	}
	value, live := loop.jobs.Load(id)
	if !live {
		return false
	}
	job := value.(*poolJob)
	if job.ctx.Err() != nil {
		return false
	}
	if len(frame.chunk) > poolRequestLimit || (status == 0 && frame.chunk == "") {
		return false
	}
	select {
	case job.feed <- frame:
		return true
	case <-job.ctx.Done():
		return false
	}
}

//export aglit_pool_send
func aglit_pool_send(secret *C.char, id C.ulonglong, chunk *C.char, status C.int) C.int {
	if sendPoolFrame(C.GoString(secret), uint64(id), poolFrame{chunk: C.GoString(chunk), status: int(status)}) {
		return 1
	}
	return 0
}

func stopPoolLoopback(handle string) bool {
	poolListener.Lock()
	defer poolListener.Unlock()
	if poolListener.current == nil || handle != poolListener.handle {
		return false
	}
	poolListener.current.stop()
	_ = poolListener.current.server.Close()
	poolListener.current, poolListener.handle = nil, ""
	return true
}

//export aglit_pool_stop
func aglit_pool_stop(secret *C.char) C.int {
	if stopPoolLoopback(C.GoString(secret)) {
		return 1
	}
	return 0
}
