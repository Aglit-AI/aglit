#include <jni.h>
#include <cstdint>
#include <codecvt>
#include <locale>
#include <mutex>
#include <string>
#include <cstdlib>
#include <unistd.h>
#include <sys/syscall.h>

#if __ANDROID_API__ < 28
// Rust nix references syncfs, whose bionic wrapper starts at API28.
// The underlying Linux syscall exists on every supported Android kernel.
extern "C" int syncfs(int fd) { return static_cast<int>(syscall(__NR_syncfs, fd)); }
#endif

extern "C" {
int32_t aglit_codex_start_scoped(const char*, void (*)(const char*, uint64_t), uint64_t, uint16_t);
int32_t aglit_codex_send(const char*);
int32_t aglit_codex_memory_request(const char*, const char*, void (*)(const char*, uint64_t), uint64_t);
void aglit_codex_stop();
#ifdef AGLIT_PROXY_EMBEDDED
char* aglit_proxy_start(char*, char*, char*);
char* aglit_proxy_stop(char*);
char* aglit_pool_start(char*);
char* aglit_pool_take(char*);
int aglit_pool_send(char*, unsigned long long, char*, int);
int aglit_pool_stop(char*);
void aglit_proxy_free(char*);
#endif
}
static JavaVM* vm;
static jobject owner;
static std::mutex ownerMutex;
static std::mutex operationMutex;
static std::string utf8(JNIEnv* env, jstring input) {
  const jchar* value = env->GetStringChars(input, nullptr);
  std::u16string copied(reinterpret_cast<const char16_t*>(value), env->GetStringLength(input));
  env->ReleaseStringChars(input, value);
  return std::wstring_convert<std::codecvt_utf8_utf16<char16_t>, char16_t>().to_bytes(copied);
}
static void receive(const char* text, uint64_t generation) {
  if (!text || !vm) return;
  JNIEnv* env = nullptr;
  bool attached = vm->GetEnv(reinterpret_cast<void**>(&env), JNI_VERSION_1_6) == JNI_EDETACHED;
  if (attached && vm->AttachCurrentThread(&env, nullptr) != JNI_OK) return;
  jobject target;
  { std::lock_guard<std::mutex> lock(ownerMutex); target = owner ? env->NewLocalRef(owner) : nullptr; }
  if (target) {
    try {
      auto value = std::wstring_convert<std::codecvt_utf8_utf16<char16_t>, char16_t>().from_bytes(text);
      jstring message = env->NewString(reinterpret_cast<const jchar*>(value.data()), value.size());
      jclass type = env->GetObjectClass(target);
      jmethodID method = env->GetMethodID(type, "receive", "(Ljava/lang/String;J)V");
      if (method) env->CallVoidMethod(target, method, message, static_cast<jlong>(generation));
      env->DeleteLocalRef(type); env->DeleteLocalRef(message);
    } catch (...) { /* Invalid UTF-8 cannot enter the native event channel. */ }
    if (env->ExceptionCheck()) env->ExceptionClear();
    env->DeleteLocalRef(target);
  }
  if (attached) vm->DetachCurrentThread();
}
extern "C" JNIEXPORT jint JNICALL JNI_OnLoad(JavaVM* value, void*) { vm = value; return JNI_VERSION_1_6; }
extern "C" JNIEXPORT jint JNICALL Java_ai_aglit_mobile_MobileCodexModule_nativeStart(JNIEnv* env, jobject self, jstring root, jlong generation, jint proxyPort) {
  if (proxyPort < 0 || proxyPort > 65535) return -1;
  std::lock_guard<std::mutex> operation(operationMutex);
  jclass type = env->GetObjectClass(self);
  jmethodID current = env->GetMethodID(type, "isCurrent", "(J)Z");
  bool admitted = current && env->CallBooleanMethod(self, current, generation);
  env->DeleteLocalRef(type);
  if (!admitted || env->ExceptionCheck()) return -1;
  aglit_codex_stop();
  { std::lock_guard<std::mutex> lock(ownerMutex);
    if (owner) env->DeleteGlobalRef(owner);
    owner = env->NewGlobalRef(self);
  }
  try { auto path = utf8(env, root); return aglit_codex_start_scoped(path.c_str(), receive, generation, static_cast<uint16_t>(proxyPort)); }
  catch (...) { return -1; }
}
extern "C" JNIEXPORT jint JNICALL Java_ai_aglit_mobile_MobileCodexModule_nativeSend(JNIEnv* env, jobject self, jstring message) {
  std::lock_guard<std::mutex> operation(operationMutex);
  { std::lock_guard<std::mutex> lock(ownerMutex); if (!owner || !env->IsSameObject(owner, self)) return -1; }
  try { auto text = utf8(env, message); return aglit_codex_send(text.c_str()); }
  catch (...) { return -1; }
}
// The Rust memory function completes synchronously before this stack reply expires.
static void receiveMemory(const char* text, uint64_t context) {
  if (text && context) *reinterpret_cast<std::string*>(static_cast<uintptr_t>(context)) = text;
}
extern "C" JNIEXPORT jstring JNICALL Java_ai_aglit_mobile_MobileCodexModule_nativeMemoryRequest(JNIEnv* env, jobject self, jstring root, jstring envelope) {
  std::lock_guard<std::mutex> operation(operationMutex);
  { std::lock_guard<std::mutex> lock(ownerMutex);
    if (!owner || !env->IsSameObject(owner, self)) return env->NewStringUTF("{\"version\":1,\"error\":\"Native memory scope unavailable\"}");
  }
  try {
    auto path = utf8(env, root), request = utf8(env, envelope);
    std::string response;
    auto context = static_cast<uint64_t>(reinterpret_cast<uintptr_t>(&response));
    if (aglit_codex_memory_request(path.c_str(), request.c_str(), receiveMemory, context) != 0 || response.size() > 16777216)
      return env->NewStringUTF("{\"version\":1,\"error\":\"Native memories are unavailable\"}");
    auto value = std::wstring_convert<std::codecvt_utf8_utf16<char16_t>, char16_t>().from_bytes(response);
    return env->NewString(reinterpret_cast<const jchar*>(value.data()), value.size());
  } catch (...) { return env->NewStringUTF("{\"version\":1,\"error\":\"Native memories are unavailable\"}"); }
}
extern "C" JNIEXPORT void JNICALL Java_ai_aglit_mobile_MobileCodexModule_nativeStop(JNIEnv* env, jobject self) {
  std::lock_guard<std::mutex> operation(operationMutex);
  { std::lock_guard<std::mutex> lock(ownerMutex); if (!owner || !env->IsSameObject(owner, self)) return; }
  aglit_codex_stop();
  std::lock_guard<std::mutex> lock(ownerMutex);
  if (owner) env->DeleteGlobalRef(owner);
  owner = nullptr;
}
extern "C" JNIEXPORT jboolean JNICALL Java_ai_aglit_mobile_MobileProviderProxyModule_nativeProxyAvailable(JNIEnv*, jobject) {
#ifdef AGLIT_PROXY_EMBEDDED
  return JNI_TRUE;
#else
  return JNI_FALSE;
#endif
}
#ifdef AGLIT_PROXY_EMBEDDED
extern "C" char* aglit_project_smb(char*);
static jstring proxyResult(JNIEnv* env, char* response, size_t limit = 8192) {
  if (!response) return env->NewStringUTF("{\"ok\":false}");
  jstring result = nullptr;
  try {
    auto value = std::wstring_convert<std::codecvt_utf8_utf16<char16_t>, char16_t>().from_bytes(response);
    if (value.size() <= limit) result = env->NewString(reinterpret_cast<const jchar*>(value.data()), value.size());
  } catch (...) {}
  aglit_proxy_free(response);
  return result ? result : env->NewStringUTF("{\"ok\":false}");
}
#endif
extern "C" JNIEXPORT jstring JNICALL Java_ai_aglit_mobile_MobileProviderProxyModule_nativeProjectFile(JNIEnv* env, jobject, jstring request) {
#ifdef AGLIT_PROXY_EMBEDDED
  try {
    auto value = utf8(env, request);
    return proxyResult(env, aglit_project_smb(value.data()), 24 * 1024 * 1024);
  } catch (...) {}
#endif
  return env->NewStringUTF("{\"error\":\"Native project files unavailable\"}");
}
extern "C" JNIEXPORT jstring JNICALL Java_ai_aglit_mobile_MobileProviderProxyModule_nativeProxyStart(JNIEnv* env, jobject, jstring root, jstring provider, jstring nonce) {
#ifdef AGLIT_PROXY_EMBEDDED
  try {
    auto directory = utf8(env, root), channel = utf8(env, provider), secret = utf8(env, nonce);
    return proxyResult(env, aglit_proxy_start(directory.data(), channel.data(), secret.data()));
  } catch (...) {}
#endif
  return env->NewStringUTF("{\"ok\":false}");
}
extern "C" JNIEXPORT jstring JNICALL Java_ai_aglit_mobile_MobileProviderProxyModule_nativeProxyStop(JNIEnv* env, jobject, jstring handle) {
#ifdef AGLIT_PROXY_EMBEDDED
  try { auto value = utf8(env, handle); return proxyResult(env, aglit_proxy_stop(value.data())); } catch (...) {}
#endif
  return env->NewStringUTF("{\"ok\":false}");
}
extern "C" JNIEXPORT void JNICALL Java_ai_aglit_mobile_MobileProviderProxyModule_nativeProxyHeader(JNIEnv* env, jobject, jstring nonce) {
  try {
    auto secret = utf8(env, nonce);
    if (secret.empty()) { unsetenv("AGLIT_MOBILE_PROXY_AUTHORIZATION"); return; }
    if (secret.size() != 64 || secret.find_first_not_of("0123456789abcdef") != std::string::npos) return;
    std::string header = "Bearer " + secret;
    setenv("AGLIT_MOBILE_PROXY_AUTHORIZATION", header.c_str(), 1);
  } catch (...) {}
}
extern "C" JNIEXPORT jstring JNICALL Java_ai_aglit_mobile_MobileProviderProxyModule_nativePoolStart(JNIEnv* env, jobject, jstring nonce) {
#ifdef AGLIT_PROXY_EMBEDDED
  try { auto secret = utf8(env, nonce); return proxyResult(env, aglit_pool_start(secret.data())); } catch (...) {}
#endif
  return env->NewStringUTF("{\"ok\":false}");
}
extern "C" JNIEXPORT jstring JNICALL Java_ai_aglit_mobile_MobileProviderProxyModule_nativePoolTake(JNIEnv* env, jobject, jstring nonce) {
#ifdef AGLIT_PROXY_EMBEDDED
  try { auto secret = utf8(env, nonce); return proxyResult(env, aglit_pool_take(secret.data()), (8 << 20) + 1024); } catch (...) {}
#endif
  return env->NewStringUTF("{\"ok\":false}");
}
extern "C" JNIEXPORT jboolean JNICALL Java_ai_aglit_mobile_MobileProviderProxyModule_nativePoolSend(JNIEnv* env, jobject, jstring nonce, jlong id, jstring chunk, jint status) {
#ifdef AGLIT_PROXY_EMBEDDED
  try { auto secret = utf8(env, nonce), data = utf8(env, chunk);
    return aglit_pool_send(secret.data(), static_cast<unsigned long long>(id), data.data(), status) == 1 ? JNI_TRUE : JNI_FALSE;
  } catch (...) {}
#endif
  return JNI_FALSE;
}
extern "C" JNIEXPORT void JNICALL Java_ai_aglit_mobile_MobileProviderProxyModule_nativePoolStop(JNIEnv* env, jobject, jstring nonce) {
#ifdef AGLIT_PROXY_EMBEDDED
  try { auto secret = utf8(env, nonce); aglit_pool_stop(secret.data()); } catch (...) {}
#endif
}
