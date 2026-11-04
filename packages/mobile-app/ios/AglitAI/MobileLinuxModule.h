#import <Foundation/Foundation.h>
/** Only an opaque, live native guest capability admits its loopback endpoint. */
FOUNDATION_EXPORT NSString * _Nullable AglitLinuxOriginForHandle(NSString * _Nullable handle);

/** Native WebKit-only preview credential; never expose it to the document bridge. */
FOUNDATION_EXPORT NSDictionary * _Nullable AglitLinuxPreviewCookieForHandle(NSString * _Nullable handle);
