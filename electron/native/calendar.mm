#import <EventKit/EventKit.h>
#import <Foundation/Foundation.h>
#include <node_api.h>
#include <stdlib.h>
#include <string.h>

// Runs inside the signed Electron main process, so macOS asks for and records the
// calendar permission as DeskPet. It reads a date range, adds one event, and takes
// back an event only while it is still exactly the one that was added.

static EKEventStore *store;
static dispatch_queue_t queue;

static void replyOnJs(napi_env env, napi_value callback, void *, void *result) {
  char *text = static_cast<char *>(result);
  if (env) {
    napi_value value, receiver;
    napi_create_string_utf8(env, text, NAPI_AUTO_LENGTH, &value);
    napi_get_undefined(env, &receiver);
    napi_call_function(env, receiver, callback, 1, &value, nullptr);
  }
  free(text);
}

static NSString *access(void) {
  EKAuthorizationStatus status = [EKEventStore authorizationStatusForEntityType:EKEntityTypeEvent];
  if (status == EKAuthorizationStatusNotDetermined) return @"unasked";
  // 3 is full access on macOS 14 and later, and plain access before it. Write-only access cannot read the day.
  return status == 3 ? @"allowed" : @"denied";
}

static NSNumber *millis(NSDate *date) { return @(llround(date.timeIntervalSince1970 * 1000.0)); }
static NSDate *dateFrom(id value) {
  return [value isKindOfClass:NSNumber.class] ? [NSDate dateWithTimeIntervalSince1970:[value doubleValue] / 1000.0] : nil;
}
static NSString *textFrom(id value) { return [value isKindOfClass:NSString.class] && [value length] ? value : nil; }

static BOOL declined(EKEvent *event) {
  for (EKParticipant *person in event.attendees)
    if (person.isCurrentUser) return person.participantStatus == EKParticipantStatusDeclined;
  return NO;
}

static NSDictionary *describe(EKEvent *event) {
  NSMutableDictionary *item = [NSMutableDictionary dictionary];
  item[@"id"] = event.eventIdentifier ?: @"";
  item[@"title"] = event.title ?: @"";
  item[@"start"] = millis(event.startDate);
  item[@"end"] = millis(event.endDate);
  item[@"allDay"] = @(event.isAllDay);
  item[@"calendar"] = event.calendar.title ?: @"";
  item[@"location"] = event.location ?: @"";
  return item;
}

static NSDictionary *list(NSDictionary *input) {
  NSDate *from = dateFrom(input[@"from"]), *to = dateFrom(input[@"to"]);
  if (!from || !to || [to compare:from] != NSOrderedDescending) return @{@"error" : @"invalid"};
  NSUInteger limit = [input[@"limit"] isKindOfClass:NSNumber.class] ? [input[@"limit"] unsignedIntegerValue] : 200;
  NSArray<EKEvent *> *found = [[store eventsMatchingPredicate:[store predicateForEventsWithStartDate:from endDate:to calendars:nil]]
      sortedArrayUsingSelector:@selector(compareStartDateWithEvent:)];
  NSMutableArray *events = [NSMutableArray array];
  BOOL truncated = NO;
  for (EKEvent *event in found) {
    if (event.status == EKEventStatusCanceled || declined(event)) continue;
    if (events.count >= limit) { truncated = YES; break; }
    [events addObject:describe(event)];
  }
  return @{@"events" : events, @"truncated" : @(truncated)};
}

static NSDictionary *add(NSDictionary *input) {
  NSString *title = textFrom(input[@"title"]);
  NSDate *start = dateFrom(input[@"start"]), *end = dateFrom(input[@"end"]);
  if (!title || !start || !end || [end compare:start] == NSOrderedAscending) return @{@"error" : @"invalid"};
  BOOL allDay = [input[@"allDay"] boolValue];
  // Asking twice for the same thing must not leave two of it.
  for (EKEvent *event in [store eventsMatchingPredicate:[store predicateForEventsWithStartDate:start endDate:[start dateByAddingTimeInterval:60] calendars:nil]])
    if ([event.title isEqualToString:title] && event.isAllDay == allDay && [event.startDate isEqualToDate:start]) {
      NSMutableDictionary *same = [describe(event) mutableCopy];
      same[@"existed"] = @YES;
      return same;
    }
  EKCalendar *calendar = store.defaultCalendarForNewEvents;
  if (!calendar || !calendar.allowsContentModifications) return @{@"error" : @"noCalendar"};
  EKEvent *event = [EKEvent eventWithEventStore:store];
  event.calendar = calendar;
  event.title = title;
  event.allDay = allDay;
  event.startDate = start;
  event.endDate = end;
  event.location = textFrom(input[@"location"]);
  event.notes = textFrom(input[@"notes"]);
  if ([input[@"alertMinutes"] isKindOfClass:NSNumber.class])
    [event addAlarm:[EKAlarm alarmWithRelativeOffset:-60.0 * [input[@"alertMinutes"] doubleValue]]];
  NSError *error = nil;
  if (![store saveEvent:event span:EKSpanThisEvent commit:YES error:&error] || !event.eventIdentifier) {
    [store reset];
    return @{@"error" : @"saveFailed"};
  }
  NSMutableDictionary *saved = [describe(event) mutableCopy];
  saved[@"existed"] = @NO;
  return saved;
}

static NSDictionary *removeEvent(NSDictionary *input) {
  NSString *identifier = textFrom(input[@"id"]), *title = textFrom(input[@"title"]);
  NSDate *start = dateFrom(input[@"start"]);
  if (!identifier || !title || !start) return @{@"error" : @"invalid"};
  EKEvent *event = [store eventWithIdentifier:identifier];
  if (!event) return @{@"error" : @"missing"};
  // The owner has edited it since, so it is theirs now.
  if (![event.title isEqualToString:title] || fabs([event.startDate timeIntervalSinceDate:start]) >= 1 || event.hasRecurrenceRules)
    return @{@"error" : @"changed"};
  NSError *error = nil;
  if (![store removeEvent:event span:EKSpanThisEvent commit:YES error:&error]) { [store reset]; return @{@"error" : @"saveFailed"}; }
  return @{@"removed" : @YES};
}

static napi_value run(napi_env env, napi_callback_info info) {
  size_t argc = 3;
  napi_value args[3], name, nothing;
  napi_get_cb_info(env, info, &argc, args, nullptr, nullptr);
  size_t length = 0;
  char action[16];
  if (argc != 3 || napi_get_value_string_utf8(env, args[0], action, sizeof(action), nullptr) != napi_ok ||
      napi_get_value_string_utf8(env, args[1], nullptr, 0, &length) != napi_ok || length > 32768) {
    napi_throw_type_error(env, nullptr, "Invalid calendar request"); return nullptr;
  }
  NSMutableData *raw = [NSMutableData dataWithLength:length + 1];
  napi_get_value_string_utf8(env, args[1], static_cast<char *>(raw.mutableBytes), length + 1, &length);
  raw.length = length;
  id parsed = [NSJSONSerialization JSONObjectWithData:raw options:0 error:nil];
  NSDictionary *input = [parsed isKindOfClass:NSDictionary.class] ? parsed : nil;
  NSString *verb = @(action);
  if (!input || ![@[ @"status", @"request", @"list", @"add", @"remove" ] containsObject:verb]) {
    napi_throw_type_error(env, nullptr, "Invalid calendar operation"); return nullptr;
  }
  napi_threadsafe_function callback;
  napi_create_string_utf8(env, "DeskPet calendar", NAPI_AUTO_LENGTH, &name);
  if (napi_create_threadsafe_function(env, args[2], nullptr, name, 1, 1, nullptr, nullptr, nullptr, replyOnJs, &callback) != napi_ok) {
    napi_throw_error(env, nullptr, "Invalid calendar callback"); return nullptr;
  }
  // An unanswered permission question must not keep the app from quitting.
  napi_unref_threadsafe_function(env, callback);
  void (^finish)(NSDictionary *) = ^(NSDictionary *result) {
    NSData *json = [NSJSONSerialization dataWithJSONObject:result options:0 error:nil];
    NSString *text = json ? [[NSString alloc] initWithData:json encoding:NSUTF8StringEncoding] : @"{\"error\":\"invalid\"}";
    char *copy = strdup(text.UTF8String);
    if (napi_call_threadsafe_function(callback, copy, napi_tsfn_nonblocking) != napi_ok) free(copy);
    napi_release_threadsafe_function(callback, napi_tsfn_release);
  };
  static dispatch_once_t once;
  dispatch_once(&once, ^{ queue = dispatch_queue_create("deskpet.calendar", DISPATCH_QUEUE_SERIAL); });
  dispatch_async(queue, ^{
    @autoreleasepool {
      if ([verb isEqualToString:@"status"]) { finish(@{@"access" : access()}); return; }
      if (!store) store = [EKEventStore new];
      if ([verb isEqualToString:@"request"]) {
        void (^answered)(BOOL, NSError *) = ^(BOOL, NSError *) {
          // A store opened before the answer keeps seeing nothing.
          dispatch_async(queue, ^{ store = [EKEventStore new]; finish(@{@"access" : access()}); });
        };
        if (@available(macOS 14.0, *)) [store requestFullAccessToEventsWithCompletion:answered];
        else [store requestAccessToEntityType:EKEntityTypeEvent completion:answered];
        return;
      }
      if (![access() isEqualToString:@"allowed"]) { finish(@{@"error" : @"denied"}); return; }
      @try {
        if ([verb isEqualToString:@"list"]) { [store refreshSourcesIfNecessary]; finish(list(input)); }
        else if ([verb isEqualToString:@"add"]) finish(add(input));
        else finish(removeEvent(input));
      } @catch (NSException *) { finish(@{@"error" : @"saveFailed"}); }
    }
  });
  napi_get_undefined(env, &nothing);
  return nothing;
}

NAPI_MODULE_INIT() {
  napi_value fn;
  napi_create_function(env, "run", NAPI_AUTO_LENGTH, run, nullptr, &fn);
  napi_set_named_property(env, exports, "run", fn);
  return exports;
}
