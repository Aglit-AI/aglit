#include <node_api.h>
#include <string>

extern "C" void aglit_store_billing_request(const char *, void (*)(const char *, void *), void *);
struct Pending { napi_threadsafe_function thread; napi_deferred deferred; };
static void complete(napi_env env, napi_value, void *context, void *data) {
  auto *pending = static_cast<Pending *>(context);
  auto *result = static_cast<std::string *>(data);
  if (env) {
    napi_value value;
    napi_create_string_utf8(env, result->data(), result->size(), &value);
    napi_resolve_deferred(env, pending->deferred, value);
  }
  delete result;
}
static void finalise(napi_env, void *data, void *) { delete static_cast<Pending *>(data); }
static void reply(const char *text, void *context) {
  auto *pending = static_cast<Pending *>(context);
  auto *result = new std::string(text);
  if (napi_call_threadsafe_function(pending->thread, result, napi_tsfn_blocking) != napi_ok) delete result;
  napi_release_threadsafe_function(pending->thread, napi_tsfn_release);
}
static napi_value request(napi_env env, napi_callback_info info) {
  size_t count = 2, length = 0;
  napi_value args[2], promise, name;
  napi_get_cb_info(env, info, &count, args, nullptr, nullptr);
  napi_valuetype type;
  if (count != 1 || napi_typeof(env, args[0], &type) != napi_ok || type != napi_string ||
      napi_get_value_string_utf8(env, args[0], nullptr, 0, &length) != napi_ok || length > 4096) {
    napi_throw_type_error(env, nullptr, "Invalid App Store request"); return nullptr;
  }
  std::string input(length + 1, '\0');
  napi_get_value_string_utf8(env, args[0], input.data(), input.size(), &length);
  auto *pending = new Pending();
  napi_create_promise(env, &pending->deferred, &promise);
  napi_create_string_utf8(env, "Aglit StoreKit", NAPI_AUTO_LENGTH, &name);
  if (napi_create_threadsafe_function(env, nullptr, nullptr, name, 1, 1, pending, finalise,
                                     pending, complete, &pending->thread) != napi_ok) {
    delete pending; napi_throw_error(env, nullptr, "App Store bridge unavailable"); return nullptr;
  }
  aglit_store_billing_request(input.c_str(), reply, pending);
  return promise;
}
NAPI_MODULE_INIT() {
  napi_value function;
  napi_create_function(env, "request", NAPI_AUTO_LENGTH, request, nullptr, &function);
  napi_set_named_property(env, exports, "request", function);
  return exports;
}
