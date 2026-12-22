// SPDX-License-Identifier: AGPL-3.0-only AND MIT
// The MIT license below covers only the Node-API declarations copied from Node.js.
// Fresh Windows directory ACL verification. No process launch, mutation or ACL cache.
// The minimal Node-API v1 declarations below were checked against Electron 43.4.1
// include/node/{node_api.h,js_native_api.h,js_native_api_types.h} (Node.js project).
// Node-API source: https://github.com/nodejs/node/tree/main/src
// Copyright Node.js contributors. All rights reserved.
// Permission is hereby granted, free of charge, to any person obtaining a copy
// of this software and associated documentation files (the "Software"), to deal
// in the Software without restriction, including without limitation the rights
// to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies
// of the Software, and to permit persons to whom the Software is furnished to do
// so, subject to the following conditions:
// The above copyright notice and this permission notice shall be included in all
// copies or substantial portions of the Software.
// THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
// IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
// FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
// AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
// LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
// OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
// SOFTWARE.

#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include <windows.h>
#include <aclapi.h>
#include <cstddef>
#include <cstdint>
#include <vector>

struct napi_env__;
struct napi_value__;
struct napi_callback_info__;
using napi_env = napi_env__*;
using napi_value = napi_value__*;
using napi_callback_info = napi_callback_info__*;
using napi_status = std::int32_t;
using napi_valuetype = std::int32_t;
using napi_callback = napi_value(__cdecl*)(napi_env, napi_callback_info);
constexpr napi_status napi_ok = 0;
constexpr napi_valuetype napi_string = 4;

namespace {
struct Api {
  napi_status(__cdecl* get_boolean)(napi_env, bool, napi_value*) = nullptr;
  napi_status(__cdecl* get_cb_info)(napi_env, napi_callback_info, std::size_t*, napi_value*, napi_value*, void**) = nullptr;
  napi_status(__cdecl* type_of)(napi_env, napi_value, napi_valuetype*) = nullptr;
  napi_status(__cdecl* get_string)(napi_env, napi_value, char16_t*, std::size_t, std::size_t*) = nullptr;
  napi_status(__cdecl* create_function)(napi_env, const char*, std::size_t, napi_callback, void*, napi_value*) = nullptr;
  napi_status(__cdecl* set_property)(napi_env, napi_value, const char*, napi_value) = nullptr;
  explicit operator bool() const noexcept {
    return get_boolean && get_cb_info && type_of && get_string && create_function && set_property;
  }
};

const Api& api() noexcept {
  // Cache code addresses only. Every verification opens and queries a new handle.
  static const Api functions = []() noexcept {
    Api value;
    const HMODULE process = GetModuleHandleW(nullptr);
    if (!process) return value;
    value.get_boolean = reinterpret_cast<decltype(value.get_boolean)>(GetProcAddress(process, "napi_get_boolean"));
    value.get_cb_info = reinterpret_cast<decltype(value.get_cb_info)>(GetProcAddress(process, "napi_get_cb_info"));
    value.type_of = reinterpret_cast<decltype(value.type_of)>(GetProcAddress(process, "napi_typeof"));
    value.get_string = reinterpret_cast<decltype(value.get_string)>(GetProcAddress(process, "napi_get_value_string_utf16"));
    value.create_function = reinterpret_cast<decltype(value.create_function)>(GetProcAddress(process, "napi_create_function"));
    value.set_property = reinterpret_cast<decltype(value.set_property)>(GetProcAddress(process, "napi_set_named_property"));
    return value;
  }();
  return functions;
}

struct Handle {
  HANDLE value = INVALID_HANDLE_VALUE;
  ~Handle() { if (value && value != INVALID_HANDLE_VALUE) CloseHandle(value); }
  Handle() = default;
  Handle(const Handle&) = delete;
  Handle& operator=(const Handle&) = delete;
};
struct Descriptor {
  PSECURITY_DESCRIPTOR value = nullptr;
  ~Descriptor() { if (value) LocalFree(value); }
  Descriptor() = default;
  Descriptor(const Descriptor&) = delete;
  Descriptor& operator=(const Descriptor&) = delete;
};

bool verify(const wchar_t* path) {
  Handle directory;
  directory.value = CreateFileW(path, READ_CONTROL | FILE_READ_ATTRIBUTES,
    FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE, nullptr, OPEN_EXISTING,
    FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT, nullptr);
  if (directory.value == INVALID_HANDLE_VALUE) return false;
  BY_HANDLE_FILE_INFORMATION info{};
  if (!GetFileInformationByHandle(directory.value, &info) ||
      !(info.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY) ||
      (info.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT)) return false;

  Handle token;
  if (!OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &token.value)) return false;
  DWORD token_bytes = 0;
  if (GetTokenInformation(token.value, TokenUser, nullptr, 0, &token_bytes) ||
      GetLastError() != ERROR_INSUFFICIENT_BUFFER || token_bytes < sizeof(TOKEN_USER) || token_bytes > 65536) return false;
  std::vector<BYTE> token_data(token_bytes);
  if (!GetTokenInformation(token.value, TokenUser, token_data.data(), token_bytes, &token_bytes)) return false;
  const PSID user = reinterpret_cast<TOKEN_USER*>(token_data.data())->User.Sid;
  if (!user || !IsValidSid(user)) return false;

  Descriptor descriptor;
  PSID owner = nullptr;
  PACL dacl = nullptr;
  if (GetSecurityInfo(directory.value, SE_FILE_OBJECT, OWNER_SECURITY_INFORMATION | DACL_SECURITY_INFORMATION,
      &owner, nullptr, &dacl, nullptr, &descriptor.value) != ERROR_SUCCESS || !descriptor.value ||
      !IsValidSecurityDescriptor(descriptor.value) || GetSecurityDescriptorLength(descriptor.value) > 65536 ||
      !owner || !IsValidSid(owner) || !EqualSid(owner, user) || !dacl || !IsValidAcl(dacl)) return false;
  SECURITY_DESCRIPTOR_CONTROL control = 0;
  DWORD revision = 0;
  if (!GetSecurityDescriptorControl(descriptor.value, &control, &revision) ||
      !(control & SE_DACL_PROTECTED) || !(control & SE_DACL_PRESENT)) return false;
  ACL_SIZE_INFORMATION acl_info{};
  if (!GetAclInformation(dacl, &acl_info, sizeof(acl_info), AclSizeInformation) || acl_info.AceCount == 0) return false;

  BYTE system_buffer[SECURITY_MAX_SID_SIZE]{};
  DWORD system_bytes = sizeof(system_buffer);
  if (!CreateWellKnownSid(WinLocalSystemSid, nullptr, system_buffer, &system_bytes)) return false;
  for (DWORD index = 0; index < acl_info.AceCount; ++index) {
    void* raw = nullptr;
    if (!GetAce(dacl, index, &raw) || !raw) return false;
    const auto* header = static_cast<const ACE_HEADER*>(raw);
    constexpr std::size_t sid_offset = offsetof(ACCESS_ALLOWED_ACE, SidStart);
    if (header->AceType != ACCESS_ALLOWED_ACE_TYPE || (header->AceFlags & ~VALID_INHERIT_FLAGS) ||
        header->AceSize < sid_offset + 8) return false;
    const auto* sid = reinterpret_cast<const SID*>(static_cast<const BYTE*>(raw) + sid_offset);
    if (sid->Revision != SID_REVISION || sid->SubAuthorityCount > SID_MAX_SUB_AUTHORITIES ||
        header->AceSize != sid_offset + 8 + sizeof(DWORD) * sid->SubAuthorityCount) return false;
    const PSID principal = const_cast<SID*>(sid);
    if (!IsValidSid(principal) || (!EqualSid(principal, user) && !EqualSid(principal, system_buffer))) return false;
  }
  return true;
}

napi_value __cdecl verify_private_directory(napi_env env, napi_callback_info callback) noexcept {
  const auto& functions = api();
  if (!functions) return nullptr;
  bool private_directory = false;
  try {
    std::size_t argc = 2;
    napi_value argv[2]{};
    napi_valuetype type = -1;
    std::size_t length = 0;
    if (functions.get_cb_info(env, callback, &argc, argv, nullptr, nullptr) == napi_ok && argc == 1 &&
        functions.type_of(env, argv[0], &type) == napi_ok && type == napi_string &&
        functions.get_string(env, argv[0], nullptr, 0, &length) == napi_ok && length >= 3 && length <= 32767) {
      std::vector<char16_t> text(length + 1);
      std::size_t copied = 0;
      if (functions.get_string(env, argv[0], text.data(), text.size(), &copied) == napi_ok && copied == length) {
        // The configured customer profile uses a local drive-absolute path.
        // Reject device/UNC namespaces, relative paths, embedded NULs and ADS.
        bool valid = ((text[0] >= u'A' && text[0] <= u'Z') || (text[0] >= u'a' && text[0] <= u'z')) &&
          text[1] == u':' && (text[2] == u'\\' || text[2] == u'/');
        for (std::size_t i = 0; valid && i < length; ++i) {
          if (text[i] < 32 || (i != 1 && text[i] == u':')) valid = false;
          else if (text[i] >= 0xd800 && text[i] <= 0xdbff) {
            if (++i >= length || text[i] < 0xdc00 || text[i] > 0xdfff) valid = false;
          } else if (text[i] >= 0xdc00 && text[i] <= 0xdfff) valid = false;
        }
        static_assert(sizeof(wchar_t) == sizeof(char16_t), "Windows UTF-16 required");
        if (valid) private_directory = verify(reinterpret_cast<const wchar_t*>(text.data()));
      }
    }
  } catch (...) { private_directory = false; }
  napi_value result = nullptr;
  return functions.get_boolean(env, private_directory, &result) == napi_ok ? result : nullptr;
}
}  // namespace

extern "C" __declspec(dllexport) std::int32_t node_api_module_get_api_version_v1() noexcept { return 1; }
extern "C" __declspec(dllexport) napi_value napi_register_module_v1(napi_env env, napi_value exports) noexcept {
  const auto& functions = api();
  if (!functions) return nullptr;
  napi_value callback = nullptr;
  constexpr char name[] = "verifyPrivateDirectory";
  if (functions.create_function(env, name, sizeof(name) - 1, verify_private_directory, nullptr, &callback) != napi_ok ||
      functions.set_property(env, exports, name, callback) != napi_ok) return nullptr;
  return exports;
}
