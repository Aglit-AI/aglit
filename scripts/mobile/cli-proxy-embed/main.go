// Native-only CLIProxyAPI embedding. Copied into the pinned upstream module by
// build.py; never built as a subprocess or exposed directly to a WebView.
package main

/*
#include <stdlib.h>
*/
import "C"
import projectsmb "aglit.ai/mobile-project-smb"

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/subtle"
	"encoding/hex"
	"encoding/json"
	"io"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
 "sync/atomic"
	"time"
	"unsafe"

	"github.com/gin-gonic/gin"
	"github.com/router-for-me/CLIProxyAPI/v8/internal/api"
 management "github.com/router-for-me/CLIProxyAPI/v8/internal/api/handlers/management"
	"github.com/router-for-me/CLIProxyAPI/v8/sdk/cliproxy"
 sdkAuth "github.com/router-for-me/CLIProxyAPI/v8/sdk/auth"
	coreauth "github.com/router-for-me/CLIProxyAPI/v8/sdk/cliproxy/auth"
	"github.com/router-for-me/CLIProxyAPI/v8/sdk/config"
	log "github.com/sirupsen/logrus"
	"golang.org/x/crypto/bcrypt"
	"gopkg.in/yaml.v3"
)

type instance struct {
	handle, provider, nonce, address, configPath string
	service *cliproxy.Service
	cancel context.CancelFunc
	done chan struct{}
	client *http.Client
	flowMu sync.Mutex
 states map[string]struct{}
 loginCount int
 stopping atomic.Bool
 stopOnce sync.Once
 stopBarrier chan struct{}
}

var ownership struct { sync.Mutex; active *instance }
var hex64 = regexp.MustCompile(`^[a-f0-9]{64}$`)
var selector = regexp.MustCompile(`^[A-Za-z0-9_-]{1,256}$`)
var modelID = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$`)
var channels = map[string]string{"claude":"claude", "grok":"xai", "muse":"meta"}
var loginRoutes = map[string]string{"claude":"anthropic-auth-url", "grok":"xai-auth-url", "muse":"meta-auth-url"}

//export aglit_project_smb
func aglit_project_smb(input *C.char) *C.char {
    result, err := projectsmb.Perform(C.GoString(input))
    if err != nil { return refused(err.Error()) }
    return reply(result)
}

func reply(value any) *C.char { data, _ := json.Marshal(value); return C.CString(string(data)) }
func refused(code string) *C.char { return reply(map[string]any{"ok":false,"error":code}) }

//export aglit_proxy_free
func aglit_proxy_free(value *C.char) { C.free(unsafe.Pointer(value)) }

func privateDirectory(directory string) bool {
	if len(directory)>4096 || !filepath.IsAbs(directory) || filepath.Clean(directory)!=directory { return false }
	if err:=os.MkdirAll(directory,0700); err!=nil { return false }
	actual,err:=filepath.EvalSymlinks(directory); if err!=nil || actual!=directory { return false }
	info,err:=os.Stat(directory)
	return err==nil && info.IsDir() && info.Mode().Perm()&0077==0
}

type loginWriter struct { gin.ResponseWriter; data []byte }
func (w *loginWriter) Write(data []byte)(int,error){if len(w.data)+len(data)<=32768 {w.data=append(w.data,data...)};return w.ResponseWriter.Write(data)}
func (w *loginWriter) WriteString(data string)(int,error){return w.Write([]byte(data))}
func(i *instance) saveGuard()(func(),error){
 i.flowMu.Lock()
 if i.stopping.Load() {i.flowMu.Unlock();return nil,context.Canceled}
 return i.flowMu.Unlock,nil
}
func(i *instance) beginStop(){
 i.flowMu.Lock();defer i.flowMu.Unlock()
 for state:=range i.states {management.CancelOAuthSession(state)}
}

func(i *instance) requestStop(){
 i.stopOnce.Do(func(){
  i.stopping.Store(true);i.cancel()
  go func(){i.beginStop();close(i.stopBarrier)}()
 })
}

func (i *instance) guard(c *gin.Context) {
	deny:=func(){ c.AbortWithStatus(http.StatusForbidden) }
	host,_,err:=net.SplitHostPort(c.Request.RemoteAddr)
	if err!=nil || host!="127.0.0.1" || c.Request.Host!=i.address || c.GetHeader("Origin")!="" ||
		c.GetHeader("Referer")!="" || subtle.ConstantTimeCompare([]byte(c.GetHeader("Authorization")),[]byte("Bearer "+i.nonce))!=1 { deny(); return }
 i.flowMu.Lock();stopping:=i.stopping.Load();i.flowMu.Unlock()
 if stopping {c.AbortWithStatus(http.StatusGone);return}
 path,query:=c.Request.URL.Path,c.Request.URL.Query()
	allowed:=map[string]bool{}
	switch {
	case c.Request.Method=="POST" && path=="/v1/responses":
	case c.Request.Method=="GET" && path=="/v1/models":
	case c.Request.Method=="GET" && path=="/v0/management/auth-files":
	case c.Request.Method=="GET" && path=="/v0/management/auth-files/models":
		allowed["name"]=true
		name:=query.Get("name")
		if len(name)>250 || !strings.HasSuffix(name,".json") || strings.ContainsAny(name,"/\\\x00\r\n") { deny();return }
	case c.Request.Method=="GET" && path=="/v0/management/model-definitions/"+channels[i.provider]:
	case c.Request.Method=="GET" && path=="/v0/management/"+loginRoutes[i.provider]:
		allowed["is_webui"]=true
		expected:="true";if i.provider=="claude" {expected="false"}
		if query.Get("is_webui")!=expected {deny();return}
	case (c.Request.Method=="GET" && path=="/v0/management/get-auth-status") || (c.Request.Method=="DELETE" && path=="/v0/management/oauth-session"):
		allowed["state"]=true
		if !selector.MatchString(query.Get("state")) {deny();return}
	case c.Request.Method=="GET" && i.provider=="claude" && path=="/anthropic/callback":
		for _,key:=range []string{"state","code","error"} {allowed[key]=true}
		if !selector.MatchString(query.Get("state")) || (query.Get("code")=="" && query.Get("error")=="") {deny();return}
	case c.Request.Method=="POST" && i.provider=="grok" && path=="/v0/management/api-call":
		// Native account catalog only; this route must not become an arbitrary
		// authenticated upstream fetch capability.
		body,err:=io.ReadAll(io.LimitReader(c.Request.Body,4097));if err!=nil||len(body)>4096 {deny();return}
		var call struct { Index string `json:"auth_index"`; Method string `json:"method"`; URL string `json:"url"`; Header map[string]string `json:"header"` }
		decoder:=json.NewDecoder(bytes.NewReader(body));decoder.DisallowUnknownFields()
		if decoder.Decode(&call)!=nil || decoder.Decode(new(any))!=io.EOF || !selector.MatchString(call.Index) || call.Method!="GET" || call.URL!="https://cli-chat-proxy.grok.com/v1/models" || len(call.Header)!=2 || call.Header["Authorization"]!="Bearer $TOKEN$" || call.Header["X-XAI-Token-Auth"]!="xai-grok-cli" {deny();return}
		c.Request.Body=io.NopCloser(bytes.NewReader(body))
	default:deny();return
	}
 if allowed["state"] {
  i.flowMu.Lock();_,owned:=i.states[query.Get("state")];i.flowMu.Unlock()
  if !owned {deny();return}
 }
	if len(c.Request.URL.RawQuery)>16384 {deny();return}
	for key,values:=range query {if !allowed[key] || len(values)!=1 || len(values[0])>8192 {deny();return}}
 c.Request.Body=http.MaxBytesReader(c.Writer,c.Request.Body,4*1024*1024)
 if path=="/v0/management/"+loginRoutes[i.provider] {
  i.flowMu.Lock()
  if i.stopping.Load()||i.loginCount>=8 {i.flowMu.Unlock();c.AbortWithStatus(http.StatusTooManyRequests);return}
  i.loginCount++;i.flowMu.Unlock()
  writer:=&loginWriter{ResponseWriter:c.Writer};c.Writer=writer;c.Next()
  var result struct{State string `json:"state"`}
  if json.Unmarshal(writer.data,&result)==nil&&selector.MatchString(result.State){
   i.flowMu.Lock();i.states[result.State]=struct{}{}
   if i.stopping.Load() {management.CancelOAuthSession(result.State)}
   i.flowMu.Unlock()
  }
  return
 }
 c.Next()
}

//export aglit_proxy_start
func aglit_proxy_start(accountDir, providerValue, nonceValue *C.char) *C.char {
	if accountDir==nil||providerValue==nil||nonceValue==nil {return refused("invalid-native-scope")}
	directory,provider,nonce:=C.GoString(accountDir),C.GoString(providerValue),C.GoString(nonceValue)
	if channels[provider]==""||!hex64.MatchString(nonce) {return refused("invalid-native-scope")}
	ownership.Lock();defer ownership.Unlock()
	if ownership.active!=nil {return refused("native-proxy-already-owned")}
	if !privateDirectory(directory) {return refused("protected-account-directory-required")}
	listener,err:=net.Listen("tcp4","127.0.0.1:0");if err!=nil {return refused("native-listener-unavailable")}
	var random [32]byte;if _,err=rand.Read(random[:]);err!=nil {listener.Close();return refused("native-random-unavailable")}
	i:=&instance{handle:hex.EncodeToString(random[:]),provider:provider,nonce:nonce,address:listener.Addr().String(),done:make(chan struct{}),states:make(map[string]struct{}),stopBarrier:make(chan struct{})}
	i.configPath=filepath.Join(directory,".native-proxy-"+i.handle+".yaml")
	authDir:=filepath.Join(directory,"auth");if !privateDirectory(authDir) {listener.Close();return refused("protected-auth-directory-required")}
	cfg:=&config.Config{Host:"127.0.0.1",Port:listener.Addr().(*net.TCPAddr).Port,AuthDir:authDir,CommercialMode:true}
	cfg.APIKeys=[]string{nonce};cfg.MaxRequestBodyBytes=4*1024*1024
	// The SDK checks for a configured secret before its loopback-password check.
	secretHash,err:=bcrypt.GenerateFromPassword([]byte(nonce),bcrypt.DefaultCost)
	if err!=nil {listener.Close();return refused("native-management-secret-unavailable")}
	cfg.RemoteManagement.SecretKey=string(secretHash)
	cfg.RemoteManagement.AllowRemote=false
	cfg.RemoteManagement.DisableControlPanel=true
	data,err:=yaml.Marshal(cfg);if err!=nil {listener.Close();return refused("native-config-unavailable")}
	file,err:=os.OpenFile(i.configPath,os.O_WRONLY|os.O_CREATE|os.O_EXCL,0600)
	if err!=nil {listener.Close();return refused("native-config-unavailable")}
	_,writeErr:=file.Write(data);closeErr:=file.Close()
	if writeErr!=nil||closeErr!=nil {listener.Close();os.Remove(i.configPath);return refused("native-config-unavailable")}
	// Only this embedded Go runtime's logs are disabled. No app-wide stdout,
	// browser storage, remote telemetry or user credential discovery is used.
	log.SetOutput(io.Discard);gin.SetMode(gin.ReleaseMode);gin.DefaultWriter=io.Discard;gin.DefaultErrorWriter=io.Discard
	// A fresh store object prevents a cancelled old refresh from observing a
 // later account's base directory through the upstream global store registry.
 store:=sdkAuth.NewFileTokenStore();store.SetBaseDir(authDir);sdkAuth.RegisterTokenStore(store)
 ready:=make(chan struct{},1)
	i.service,err=cliproxy.NewBuilder().WithConfig(cfg).WithConfigPath(i.configPath).
		WithLocalManagementPassword(nonce).WithServerOptions(api.WithListener(listener),api.WithMiddleware(i.guard),api.WithNativeOAuthSaveGuard(i.saveGuard)).
		WithPostAuthHook(func(_ context.Context,auth *coreauth.Auth)error{if auth==nil||auth.Provider!=channels[provider] {return context.Canceled};return nil}).
		WithHooks(cliproxy.Hooks{OnAfterStart:func(*cliproxy.Service){ready<-struct{}{}}}).Build()
	if err!=nil {listener.Close();os.Remove(i.configPath);return refused("native-sdk-unavailable")}
	ctx,cancel:=context.WithCancel(context.Background());i.cancel=cancel
	i.client=&http.Client{Timeout:10*time.Second,Transport:&http.Transport{Proxy:nil,DisableKeepAlives:true},CheckRedirect:func(*http.Request,[]*http.Request)error{return http.ErrUseLastResponse}}
	ownership.active=i
	go func(){defer close(i.done);_ = i.service.Run(ctx);listener.Close();os.Remove(i.configPath)}()
	select {
	case <-ready:
		return reply(map[string]any{"ok":true,"handle":i.handle,"port":listener.Addr().(*net.TCPAddr).Port})
	case <-i.done:ownership.active=nil;return refused("native-sdk-start-failed")
	case <-time.After(15*time.Second):
		i.requestStop()
		// Retain ownership after timeout until a matching stop observes full
		// SDK teardown. A new account can never overlap the old global runtime.
		return reply(map[string]any{"ok":false,"error":"native-sdk-start-timeout","handle":i.handle})
	}
}

//export aglit_proxy_stop
func aglit_proxy_stop(handleValue *C.char) *C.char {
	if handleValue==nil {return refused("native-handle-required")}
	handle:=C.GoString(handleValue)
	ownership.Lock();i:=ownership.active
	if i==nil {ownership.Unlock();return reply(map[string]any{"ok":true})}
	if !hex64.MatchString(handle)||handle!=i.handle {ownership.Unlock();return refused("foreign-native-handle")}
	i.requestStop();ownership.Unlock()
 timer:=time.NewTimer(35*time.Second);defer timer.Stop()
 select {case <-i.stopBarrier:case <-timer.C:return refused("native-sdk-stop-timeout")}
 select {
 case <-i.done:
  ownership.Lock();if ownership.active==i {ownership.active=nil};ownership.Unlock()
  return reply(map[string]any{"ok":true})
 case <-timer.C:return refused("native-sdk-stop-timeout")
 }
}

func main() {}
