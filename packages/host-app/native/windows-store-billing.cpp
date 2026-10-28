// Fixed Microsoft Store bridge. No filesystem, shell execution, account secrets or elevated purchase path.
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <appmodel.h>
#include <shobjidl.h>
#include <shellapi.h>
#include <winrt/base.h>
#include <winrt/Windows.Foundation.h>
#include <winrt/Windows.Foundation.Collections.h>
#include <winrt/Windows.Data.Json.h>
#include <winrt/Windows.Services.Store.h>
#include <string>
#include <regex>
#include <vector>
using namespace winrt;
using namespace Windows::Foundation;
using namespace Windows::Data::Json;
using namespace Windows::Services::Store;
static constexpr wchar_t MONTHLY_STORE_ID[] = L"9PK11WMNKCJX";
static constexpr wchar_t MONTHLY_PRODUCT_ID[] = L"ai.aglit.host.monthly";
static constexpr wchar_t YEARLY_STORE_ID[] = L"9NRRSX6GNSL0";
static constexpr wchar_t YEARLY_PRODUCT_ID[] = L"ai.aglit.host.yearly";
static HANDLE channel = INVALID_HANDLE_VALUE;
static HWND ownerWindow = nullptr;
static std::wstring nonce;
static ULONGLONG started = 0;
static bool Elevated() {
  HANDLE token = nullptr; check_bool(OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &token));
  TOKEN_ELEVATION elevation{}; DWORD length = 0;
  BOOL ok = GetTokenInformation(token, TokenElevation, &elevation, sizeof(elevation), &length); CloseHandle(token);
  check_bool(ok); return elevation.TokenIsElevated != 0;
}
static std::wstring PackageFamily() {
  UINT32 count = 0; LONG code = GetCurrentPackageFamilyName(&count, nullptr);
  if (code != ERROR_INSUFFICIENT_BUFFER) throw_hresult(HRESULT_FROM_WIN32(code));
  std::vector<wchar_t> value(count); check_win32(GetCurrentPackageFamilyName(&count, value.data())); return value.data();
}
static void Write(JsonObject result) {
  result.Insert(L"nonce", JsonValue::CreateStringValue(nonce));
  auto bytes = to_string(result.Stringify()) + "\n"; DWORD written = 0;
  check_bool(WriteFile(channel, bytes.data(), static_cast<DWORD>(bytes.size()), &written, nullptr));
  if (written != bytes.size()) throw_hresult(E_FAIL);
}
static IAsyncAction Run(JsonObject input) {
  try {
    if (Elevated()) throw_hresult(E_ACCESSDENIED);
    PackageFamily(); // Store identity is mandatory; a development executable cannot impersonate the app.
    auto context = StoreContext::GetDefault();
    check_hresult(context.as<IInitializeWithWindow>()->Initialize(ownerWindow));
    auto action = input.GetNamedString(L"action");
    auto plan = input.HasKey(L"plan") ? input.GetNamedString(L"plan") : hstring(L"monthly");
    if (plan != L"monthly" && plan != L"yearly") throw_hresult(E_INVALIDARG);
    const bool yearly = plan == L"yearly";
    auto storeId = yearly ? YEARLY_STORE_ID : MONTHLY_STORE_ID;
    auto productId = yearly ? YEARLY_PRODUCT_ID : MONTHLY_PRODUCT_ID;
    JsonObject result; result.Insert(L"ok", JsonValue::CreateBooleanValue(true));
    StoreProduct product{nullptr};
    bool matchingPeriod = false, trial = false;
    // Validate the currently published selected offer again before purchase; a
    // cached UI catalog and a developer-supplied ID cannot select another plan.
    if (action == L"catalog" || action == L"purchase") {
      auto query = co_await context.GetAssociatedStoreProductsAsync({ L"Durable" });
      check_hresult(query.ExtendedError());
      for (auto const& item : query.Products()) if (item.Value().StoreId() == storeId) product = item.Value();
      if (!product) throw_hresult(HRESULT_FROM_WIN32(ERROR_NOT_FOUND));
      if (product.InAppOfferToken() != productId) throw_hresult(E_UNEXPECTED);
      for (auto const& sku : product.Skus()) {
        if (!sku.IsSubscription()) continue;
        auto info = sku.SubscriptionInfo();
        const bool matches = yearly ? ((info.BillingPeriod() == 1 && info.BillingPeriodUnit() == StoreDurationUnit::Year) ||
              (info.BillingPeriod() == 12 && info.BillingPeriodUnit() == StoreDurationUnit::Month))
          : info.BillingPeriod() == 1 && info.BillingPeriodUnit() == StoreDurationUnit::Month;
        if (!matches) throw_hresult(E_UNEXPECTED);
        matchingPeriod = true;
        if (info.HasTrialPeriod() && info.TrialPeriod() == 1 && info.TrialPeriodUnit() == StoreDurationUnit::Month) trial = true;
      }
      if (!matchingPeriod) throw_hresult(E_UNEXPECTED);
    }
    if (action == L"catalog") {
      result.Insert(L"plan", JsonValue::CreateStringValue(plan));
      result.Insert(L"storeId", JsonValue::CreateStringValue(storeId));
      result.Insert(L"billingPeriod", JsonValue::CreateStringValue(yearly ? L"year" : L"month"));
      result.Insert(L"price", JsonValue::CreateStringValue(product.Price().FormattedRecurrencePrice()));
      result.Insert(L"trialAvailable", JsonValue::CreateBooleanValue(trial));
    } else {
      if (action == L"purchase") {
        auto purchase = co_await context.RequestPurchaseAsync(storeId);
        check_hresult(purchase.ExtendedError());
        if (purchase.Status() == StorePurchaseStatus::NotPurchased) {
          result.Insert(L"cancelled", JsonValue::CreateBooleanValue(true)); Write(result); PostMessage(ownerWindow, WM_CLOSE, 0, 0); co_return;
        }
        if (purchase.Status() != StorePurchaseStatus::Succeeded && purchase.Status() != StorePurchaseStatus::AlreadyPurchased) throw_hresult(E_FAIL);
      } else if (action != L"restore") throw_hresult(E_INVALIDARG);
      auto ticket = input.GetNamedString(L"serviceTicket"), account = input.GetNamedString(L"publisherUserId");
      if (ticket.size() < 32 || ticket.size() > 32768 || !std::regex_match(std::wstring(account), std::wregex(L"[a-f0-9]{64}"))) throw_hresult(E_INVALIDARG);
      auto key = co_await context.GetCustomerPurchaseIdAsync(ticket, account);
      if (key.empty() || key.size() > 16384) throw_hresult(E_UNEXPECTED);
      result.Insert(L"storeKey", JsonValue::CreateStringValue(key));
    }
    Write(result);
  } catch (...) {
    JsonObject failure; failure.Insert(L"ok", JsonValue::CreateBooleanValue(false));
    failure.Insert(L"code", JsonValue::CreateNumberValue(static_cast<int32_t>(to_hresult())));
    try { Write(failure); } catch (...) {}
  }
  PostMessage(ownerWindow, WM_CLOSE, 0, 0);
}
static LRESULT CALLBACK WindowProc(HWND window, UINT message, WPARAM w, LPARAM l) {
  if (message == WM_TIMER) {
    DWORD available = 0;
    if (GetTickCount64() - started >= 600000 || !PeekNamedPipe(channel, nullptr, 0, nullptr, &available, nullptr)) DestroyWindow(window);
    return 0;
  }
  if (message == WM_CLOSE) { DestroyWindow(window); return 0; }
  if (message == WM_DESTROY) { PostQuitMessage(0); return 0; }
  return DefWindowProc(window, message, w, l);
}
int WINAPI wWinMain(HINSTANCE instance, HINSTANCE, PWSTR, int) {
  try {
    init_apartment(apartment_type::single_threaded);
    int count = 0; auto args = CommandLineToArgvW(GetCommandLineW(), &count);
    if (!args) throw_hresult(E_INVALIDARG);
    if (count == 1) {
      LocalFree(args);
      if (Elevated()) throw_hresult(E_ACCESSDENIED);
      // The listed subscription entry opens the original product. Billing pipe
      // requests still require their exact nonce-bound activation below.
      auto activation = create_instance<IApplicationActivationManager>(CLSID_ApplicationActivationManager);
      auto appId = PackageFamily() + L"!Aglit";
      DWORD pid = 0; check_hresult(activation->ActivateApplication(appId.c_str(), L"", AO_NOERRORUI | AO_NOSPLASHSCREEN, &pid)); return 0;
    }
    if (count != 4) { LocalFree(args); throw_hresult(E_INVALIDARG); }
    std::wstring mode = args[1], id = args[2]; nonce = args[3]; LocalFree(args);
    if (!std::regex_match(id, std::wregex(L"[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}")) || !std::regex_match(nonce, std::wregex(L"[a-f0-9]{64}"))) throw_hresult(E_INVALIDARG);
    if (mode == L"--activate") {
      auto activation = create_instance<IApplicationActivationManager>(CLSID_ApplicationActivationManager);
      auto appId = PackageFamily() + L"!StoreBilling";
      auto command = L"--pipe " + id + L" " + nonce;
      DWORD pid = 0; check_hresult(activation->ActivateApplication(appId.c_str(), command.c_str(), AO_NOERRORUI | AO_NOSPLASHSCREEN, &pid)); return 0;
    }
    if (mode != L"--pipe" || Elevated()) throw_hresult(E_ACCESSDENIED);
    auto pipe = std::wstring(LR"(\\.\pipe\aglit-store-billing-)") + id;
    if (!WaitNamedPipeW(pipe.c_str(), 10000)) throw_last_error();
    channel = CreateFileW(pipe.c_str(), GENERIC_READ | GENERIC_WRITE, 0, nullptr, OPEN_EXISTING, SECURITY_SQOS_PRESENT | SECURITY_IDENTIFICATION, nullptr);
    if (channel == INVALID_HANDLE_VALUE) throw_last_error();
    JsonObject hello; hello.Insert(L"ready", JsonValue::CreateBooleanValue(true)); Write(hello);
    std::string bytes; char c; DWORD read;
    while (bytes.size() < 49152 && ReadFile(channel, &c, 1, &read, nullptr) && read == 1 && c != '\n') bytes += c;
    if (bytes.size() >= 49152) throw_hresult(E_INVALIDARG);
    auto input = JsonObject::Parse(to_hstring(bytes));
    auto action = input.GetNamedString(L"action");
    for (auto const& field : input) {
      if (field.Key() != L"action" && field.Key() != L"plan" && field.Key() != L"serviceTicket" && field.Key() != L"publisherUserId") throw_hresult(E_INVALIDARG);
    }
    if (action != L"catalog" && action != L"purchase" && action != L"restore") throw_hresult(E_INVALIDARG);
    if (input.HasKey(L"plan")) {
      auto plan = input.GetNamedString(L"plan");
      if (action == L"restore" || (plan != L"monthly" && plan != L"yearly")) throw_hresult(E_INVALIDARG);
    }
    // Validate credentials before showing any purchase UI.
    if (action != L"catalog") {
      auto ticket = input.GetNamedString(L"serviceTicket"), account = input.GetNamedString(L"publisherUserId");
      if (ticket.size() < 32 || ticket.size() > 32768 || !std::regex_match(std::wstring(account), std::wregex(L"[a-f0-9]{64}"))) throw_hresult(E_INVALIDARG);
    }
    WNDCLASSW windowClass{}; windowClass.lpfnWndProc = WindowProc; windowClass.hInstance = instance; windowClass.lpszClassName = L"AglitStoreBillingOwner";
    if (!RegisterClassW(&windowClass)) throw_last_error();
    ownerWindow = CreateWindowW(windowClass.lpszClassName, L"Aglit subscription", WS_OVERLAPPEDWINDOW, CW_USEDEFAULT, CW_USEDEFAULT, 420, 320, nullptr, nullptr, instance, nullptr);
    if (!ownerWindow) throw_last_error();
    started = GetTickCount64(); SetTimer(ownerWindow, 1, 1000, nullptr);
    auto operation = Run(input); MSG message{};
    while (GetMessage(&message, nullptr, 0, 0) > 0) { TranslateMessage(&message); DispatchMessage(&message); }
    operation.Cancel(); CloseHandle(channel); return 0;
  } catch (...) { if (channel != INVALID_HANDLE_VALUE) CloseHandle(channel); return 1; }
}
