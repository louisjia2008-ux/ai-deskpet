#import <Foundation/Foundation.h>
#import <UserNotifications/UserNotifications.h>
#include <node_api.h>

// Runs inside the signed Electron main process: the notification and the OS
// permission both belong to DeskPet, including after its process exits.
static void replyOnJs(napi_env env, napi_value callback, void *, void *result) {
  if (!env) return;
  napi_value value, receiver;
  napi_create_string_utf8(env, static_cast<const char *>(result), NAPI_AUTO_LENGTH, &value);
  napi_get_undefined(env, &receiver);
  napi_call_function(env, receiver, callback, 1, &value, nullptr);
}

static NSString *stringArg(napi_env env, napi_value value) {
  char buffer[2048];
  size_t length;
  if (napi_get_value_string_utf8(env, value, buffer, sizeof(buffer), &length) != napi_ok || length >= sizeof(buffer) - 1) return nil;
  return [[NSString alloc] initWithBytes:buffer length:length encoding:NSUTF8StringEncoding];
}

static napi_value run(napi_env env, napi_callback_info info) {
  size_t argc = 6;
  napi_value args[6], name, nothing;
  napi_get_cb_info(env, info, &argc, args, nullptr, nullptr);
  double deadline;
  if (argc != 6 || napi_get_value_double(env, args[4], &deadline) != napi_ok) {
    napi_throw_type_error(env, nullptr, "Invalid timer request"); return nullptr;
  }
  NSString *action = stringArg(env, args[0]), *uuid = stringArg(env, args[1]);
  NSString *title = stringArg(env, args[2]), *body = stringArg(env, args[3]);
  if (!uuid || ![[NSUUID alloc] initWithUUIDString:uuid] || !title || !body || !action ||
      ![@[@"schedule", @"cancel", @"inspect", @"access", @"authorize"] containsObject:action]) {
    napi_throw_type_error(env, nullptr, "Invalid timer operation"); return nullptr;
  }
  NSString *key = [@"deskpet.timer." stringByAppendingString:uuid];
  napi_threadsafe_function callback;
  napi_create_string_utf8(env, "DeskPet timer", NAPI_AUTO_LENGTH, &name);
  if (napi_create_threadsafe_function(env, args[5], nullptr, name, 1, 1, nullptr, nullptr, nullptr, replyOnJs, &callback) != napi_ok) {
    napi_throw_error(env, nullptr, "Invalid timer callback"); return nullptr;
  }
  void (^finish)(const char *) = ^(const char *result) {
    napi_call_threadsafe_function(callback, const_cast<char *>(result), napi_tsfn_nonblocking);
    napi_release_threadsafe_function(callback, napi_tsfn_release);
  };
  UNUserNotificationCenter *center = UNUserNotificationCenter.currentNotificationCenter;
  if ([action isEqualToString:@"authorize"]) {
    [center requestAuthorizationWithOptions:UNAuthorizationOptionAlert | UNAuthorizationOptionSound completionHandler:^(BOOL granted, NSError *error) {
      finish(granted && !error ? "allowed" : "app");
    }];
  } else if ([action isEqualToString:@"access"]) {
    [center getNotificationSettingsWithCompletionHandler:^(UNNotificationSettings *settings) {
      finish(settings.authorizationStatus == UNAuthorizationStatusAuthorized ||
             settings.authorizationStatus == UNAuthorizationStatusProvisional ? "allowed" : "app");
    }];
  } else if ([action isEqualToString:@"schedule"]) {
    // Submit before returning to JS. A late settings callback cannot enqueue a
    // timer after the owner has cancelled it.
    NSTimeInterval delay = deadline / 1000.0 - NSDate.date.timeIntervalSince1970;
    if (delay <= 0) finish("app");
    else {
      UNMutableNotificationContent *content = [UNMutableNotificationContent new];
      content.title = title;
      content.body = body;
      content.sound = UNNotificationSound.defaultSound;
      UNTimeIntervalNotificationTrigger *trigger = [UNTimeIntervalNotificationTrigger triggerWithTimeInterval:MAX(1.0, delay) repeats:NO];
      [center addNotificationRequest:[UNNotificationRequest requestWithIdentifier:key content:content trigger:trigger]
        withCompletionHandler:^(NSError *error) { finish(error ? "app" : "system"); }];
    }
  } else {
    if ([action isEqualToString:@"cancel"]) [center removePendingNotificationRequestsWithIdentifiers:@[key]];
    [center getPendingNotificationRequestsWithCompletionHandler:^(NSArray<UNNotificationRequest *> *requests) {
      for (UNNotificationRequest *request in requests) if ([key isEqualToString:request.identifier]) { finish("system"); return; }
      if ([action isEqualToString:@"cancel"]) { finish("absent"); return; }
      [center getDeliveredNotificationsWithCompletionHandler:^(NSArray<UNNotification *> *notifications) {
        for (UNNotification *notification in notifications)
          if ([key isEqualToString:notification.request.identifier]) { finish("delivered"); return; }
        finish("absent");
      }];
    }];
  }
  napi_get_undefined(env, &nothing);
  return nothing;
}

NAPI_MODULE_INIT() {
  napi_value fn;
  napi_create_function(env, "run", NAPI_AUTO_LENGTH, run, nullptr, &fn);
  napi_set_named_property(env, exports, "run", fn);
  return exports;
}
