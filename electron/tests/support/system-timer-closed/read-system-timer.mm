#import <Foundation/Foundation.h>
#import <UserNotifications/UserNotifications.h>
#include <node_api.h>
#include <string>

// Read only settings and the caller's exact synthetic ID. Never request
// authorization, add/remove requests, or return another notification's content.
static void deliver(napi_env env, napi_value callback, void *, void *data) {
  auto *json = static_cast<std::string *>(data);
  if (env) {
    napi_value value, receiver;
    napi_create_string_utf8(env, json->data(), json->size(), &value);
    napi_get_undefined(env, &receiver);
    napi_call_function(env, receiver, callback, 1, &value, nullptr);
  }
  delete json;
}

static napi_value readForID(napi_env env, napi_callback_info info) {
  size_t argc = 2, length = 0;
  napi_value args[2], name, nothing;
  napi_get_cb_info(env, info, &argc, args, nullptr, nullptr);
  char buffer[128];
  if (argc != 2 || napi_get_value_string_utf8(env, args[0], buffer, sizeof(buffer), &length) != napi_ok || length >= sizeof(buffer)) {
    napi_throw_type_error(env, nullptr, "Expected exact timer UUID and callback"); return nullptr;
  }
  NSString *uuid = [[NSString alloc] initWithBytes:buffer length:length encoding:NSUTF8StringEncoding];
  if (![[NSUUID alloc] initWithUUIDString:uuid]) {
    napi_throw_type_error(env, nullptr, "Invalid exact timer UUID"); return nullptr;
  }
  NSString *key = [@"deskpet.timer." stringByAppendingString:uuid];
  napi_threadsafe_function callback;
  napi_create_string_utf8(env, "Read-only exact timer", NAPI_AUTO_LENGTH, &name);
  if (napi_create_threadsafe_function(env, args[1], nullptr, name, 1, 1, nullptr, nullptr, nullptr, deliver, &callback) != napi_ok) {
    napi_throw_type_error(env, nullptr, "Expected callback"); return nullptr;
  }
  NSBundle *bundle = NSBundle.mainBundle;
  NSDictionary *identity = @{ @"bundleIdentifier": bundle.bundleIdentifier ?: @"", @"bundlePath": bundle.bundlePath ?: @"",
    @"bundleName": [bundle objectForInfoDictionaryKey:@"CFBundleName"] ?: @"" };
  UNUserNotificationCenter *center = UNUserNotificationCenter.currentNotificationCenter;
  [center getNotificationSettingsWithCompletionHandler:^(UNNotificationSettings *settings) {
    NSMutableDictionary *result = [identity mutableCopy];
    result[@"authorizationStatus"] = @(settings.authorizationStatus);
    result[@"alertSetting"] = @(settings.alertSetting);
    result[@"soundSetting"] = @(settings.soundSetting);
    result[@"badgeSetting"] = @(settings.badgeSetting);
    result[@"notificationCenterSetting"] = @(settings.notificationCenterSetting);
    result[@"lockScreenSetting"] = @(settings.lockScreenSetting);
    result[@"alertStyle"] = @(settings.alertStyle);
    result[@"identifier"] = key;
    [center getPendingNotificationRequestsWithCompletionHandler:^(NSArray<UNNotificationRequest *> *requests) {
      NSUInteger count = 0;
      for (UNNotificationRequest *request in requests) if ([request.identifier isEqualToString:key]) count++;
      result[@"pending"] = @(count > 0); result[@"pendingCount"] = @(count);
      [center getDeliveredNotificationsWithCompletionHandler:^(NSArray<UNNotification *> *notifications) {
        NSUInteger count = 0;
        for (UNNotification *notification in notifications) if ([notification.request.identifier isEqualToString:key]) {
          count++; result[@"deliveredAtEpochMs"] = @(notification.date.timeIntervalSince1970 * 1000.0);
          result[@"title"] = notification.request.content.title;
          result[@"body"] = notification.request.content.body;
        }
        result[@"delivered"] = @(count > 0); result[@"deliveredCount"] = @(count);
        NSData *bytes = [NSJSONSerialization dataWithJSONObject:result options:0 error:nil];
        auto *json = new std::string(static_cast<const char *>(bytes.bytes), bytes.length);
        napi_call_threadsafe_function(callback, json, napi_tsfn_nonblocking);
        napi_release_threadsafe_function(callback, napi_tsfn_release);
      }];
    }];
  }];
  napi_get_undefined(env, &nothing); return nothing;
}

NAPI_MODULE_INIT() {
  napi_value fn;
  napi_create_function(env, "read", NAPI_AUTO_LENGTH, readForID, nullptr, &fn);
  napi_set_named_property(env, exports, "read", fn); return exports;
}
