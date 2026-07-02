#import <Foundation/Foundation.h>

#if DEBUG
#import <EXDevLauncher/EXDevLauncherController.h>
#endif

BOOL AglitAIHandleDevLauncherDeepLink(NSURL *url, NSDictionary *options)
{
#if DEBUG
  return [[EXDevLauncherController sharedInstance] onDeepLink:url options:options ?: @{}];
#else
  return NO;
#endif
}

void AglitAILoadDevLauncherURL(NSURL *url)
{
#if DEBUG
  EXDevLauncherController *controller = [EXDevLauncherController sharedInstance];
  [controller clearRecentlyOpenedApps];
  NSLog(@"[AglitAI] Loading Expo dev client URL %@", url.absoluteString);
  [controller loadApp:url onSuccess:^{
    NSLog(@"[AglitAI] Loaded Expo dev client URL %@", url.absoluteString);
  } onError:^(NSError *error) {
    NSLog(@"[AglitAI] Failed to load Expo dev client URL %@: %@", url.absoluteString, error.localizedDescription);
  }];
#endif
}
