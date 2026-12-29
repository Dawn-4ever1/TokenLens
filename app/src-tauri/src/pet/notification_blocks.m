// The Rust caller passes a checked center and uses a blocking worker, never
// the main queue. Each request owns its callback state, including on timeout.
#import <UserNotifications/UserNotifications.h>

@interface TokenLensBannerDelegate : NSObject <UNUserNotificationCenterDelegate>
@end
@implementation TokenLensBannerDelegate
- (void)userNotificationCenter:(UNUserNotificationCenter *)center
       willPresentNotification:(UNNotification *)notification
         withCompletionHandler:(void (^)(UNNotificationPresentationOptions))completion {
    completion(UNNotificationPresentationOptionBanner);
}
@end

// -1 is unavailable. Otherwise return UNAuthorizationStatus.
int tokenlens_authorization(UNUserNotificationCenter *center, bool request) {
    __block int result = -1;
    dispatch_semaphore_t ready = dispatch_semaphore_create(0);
    if (request) {
        [center requestAuthorizationWithOptions:UNAuthorizationOptionAlert
                             completionHandler:^(BOOL granted, NSError *error) {
            if (!error) result = granted ? UNAuthorizationStatusAuthorized : UNAuthorizationStatusDenied;
            dispatch_semaphore_signal(ready);
        }];
    } else {
        [center getNotificationSettingsWithCompletionHandler:^(UNNotificationSettings *settings) {
            if (settings) result = (int)settings.authorizationStatus;
            dispatch_semaphore_signal(ready);
        }];
    }
    if (dispatch_semaphore_wait(ready, dispatch_time(DISPATCH_TIME_NOW, (request ? 120 : 5) * NSEC_PER_SEC)))
        return -1;
    return result;
}

bool tokenlens_banner(UNUserNotificationCenter *center, NSString *title, NSString *body) {
    // The center's delegate property is weak. Keep the delegate alive while
    // the application runs so test banners also appear with the dashboard up.
    static TokenLensBannerDelegate *delegate;
    static dispatch_once_t once;
    dispatch_once(&once, ^{
        delegate = [TokenLensBannerDelegate new];
        center.delegate = delegate;
    });
    UNMutableNotificationContent *content = [UNMutableNotificationContent new];
    content.title = title;
    content.body = body;
    content.sound = nil;
    UNNotificationRequest *request =
        [UNNotificationRequest requestWithIdentifier:NSUUID.UUID.UUIDString content:content trigger:nil];
    __block bool accepted = false;
    dispatch_semaphore_t ready = dispatch_semaphore_create(0);
    [center addNotificationRequest:request withCompletionHandler:^(NSError *error) {
        accepted = (error == nil);
        dispatch_semaphore_signal(ready);
    }];
    return !dispatch_semaphore_wait(ready, dispatch_time(DISPATCH_TIME_NOW, 5 * NSEC_PER_SEC)) && accepted;
}
