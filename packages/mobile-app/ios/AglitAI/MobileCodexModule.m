#import <React/RCTBridgeModule.h>
#import <React/RCTEventEmitter.h>
#import <sqlite3.h>

// Fixed internal adapter: Swift cannot call SQLite variadic configuration APIs.
int AglitDisableSQLiteExtensions(sqlite3 *database) {
  if (sqlite3_compileoption_used("OMIT_LOAD_EXTENSION")) return SQLITE_OK;
  int enabled = -1;
  int result = sqlite3_db_config(database, SQLITE_DBCONFIG_ENABLE_LOAD_EXTENSION, 0, &enabled);
  if (result != SQLITE_OK) return result;
  return enabled == 0 ? SQLITE_OK : SQLITE_ERROR;
}

@interface RCT_EXTERN_MODULE(MobileCodexModule, RCTEventEmitter)
RCT_EXTERN_METHOD(start:(NSString *)namespace resolver:(RCTPromiseResolveBlock)resolve rejecter:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(memoryStatus:(NSString *)namespace resolver:(RCTPromiseResolveBlock)resolve rejecter:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(memoryRequest:(NSString *)namespace request:(NSString *)request resolver:(RCTPromiseResolveBlock)resolve rejecter:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(writeMemory:(NSString *)namespace name:(NSString *)name text:(NSString *)text expectedText:(NSString *)expectedText resolver:(RCTPromiseResolveBlock)resolve rejecter:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(readMemories:(NSString *)namespace resolver:(RCTPromiseResolveBlock)resolve rejecter:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(accounts:(NSString *)namespace resolver:(RCTPromiseResolveBlock)resolve rejecter:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(selectAccount:(NSString *)namespace id:(NSString *)id resolver:(RCTPromiseResolveBlock)resolve rejecter:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(send:(NSString *)message resolver:(RCTPromiseResolveBlock)resolve rejecter:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(openSignIn:(NSString *)address resolver:(RCTPromiseResolveBlock)resolve rejecter:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(finishSignIn:(NSString *)address resolver:(RCTPromiseResolveBlock)resolve rejecter:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(closeSignIn)
RCT_EXTERN_METHOD(stop)
@end
