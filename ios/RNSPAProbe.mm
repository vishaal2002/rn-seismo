#import <React/RCTBridgeModule.h>
#import <QuartzCore/QuartzCore.h>
#import <mach/mach.h>
#import <sys/utsname.h>

// UI-thread frame timing and process memory for rn-screen-performance-analyzer.
// Inert until JS reads it: the first read starts a CADisplayLink, and the link
// removes itself when no read has arrived for kStopAfter seconds.
static const CFTimeInterval kStopAfter = 5.0;
// A frame counts as missed when its interval is at least 1.5 refresh periods.
static const double kMissedFrameFactor = 1.5;
// Longer intervals mean the app was not drawing (locked), not jank. Shorter stalls count as
// missed frames; JS discards the window when the app goes to the background.
static const CFTimeInterval kPause = 10.0;

@interface RNSPAProbe : NSObject <RCTBridgeModule>
@end

@implementation RNSPAProbe {
  CADisplayLink *_link;
  NSLock *_lock;
  BOOL _running;
  CFTimeInterval _lastFrame;
  CFTimeInterval _lastRead;
  CFTimeInterval _windowStart;
  NSInteger _frames;
  NSInteger _missedFrames;
  NSInteger _slowFrames;
  CFTimeInterval _worstInterval;
  double _refreshRate;
}

RCT_EXPORT_MODULE(RNSPAProbe)

+ (BOOL)requiresMainQueueSetup
{
  return NO;
}

- (NSDictionary *)constantsToExport
{
#if TARGET_OS_SIMULATOR
  BOOL emulator = YES;
  NSString *model = NSProcessInfo.processInfo.environment[@"SIMULATOR_DEVICE_NAME"];
#else
  BOOL emulator = NO;
  struct utsname systemInfo;
  uname(&systemInfo);
  NSString *model = [NSString stringWithCString:systemInfo.machine encoding:NSUTF8StringEncoding];
#endif
  return @{
    @"model" : model ?: @"unknown",
    @"emulator" : @(emulator),
  };
}

- (instancetype)init
{
  if (self = [super init]) {
    _lock = [NSLock new];
    _refreshRate = 60;
  }
  return self;
}

- (void)resetWindow:(CFTimeInterval)now
{
  _windowStart = now;
  _frames = 0;
  _missedFrames = 0;
  _slowFrames = 0;
  _worstInterval = 0;
}

// Frames since the previous call. Returns null on the first call, which only starts the tracker.
RCT_EXPORT_BLOCKING_SYNCHRONOUS_METHOD(sampleFrames)
{
  CFTimeInterval now = CACurrentMediaTime();
  [_lock lock];
  _lastRead = now;
  if (!_running) {
    _running = YES;
    _lastFrame = 0;
    [self resetWindow:now];
    [_lock unlock];
    dispatch_async(dispatch_get_main_queue(), ^{
      [self->_link invalidate];
      self->_link = [CADisplayLink displayLinkWithTarget:self selector:@selector(tick:)];
      [self->_link addToRunLoop:[NSRunLoop mainRunLoop] forMode:NSRunLoopCommonModes];
    });
    return nil;
  }
  NSDictionary *result = @{
    @"elapsedMs" : @((now - _windowStart) * 1000),
    @"frames" : @(_frames),
    @"missedFrames" : @(_missedFrames),
    @"slowFrames" : @(_slowFrames),
    @"worstFrameMs" : @(_worstInterval * 1000),
    @"refreshRate" : @(_refreshRate),
  };
  [self resetWindow:now];
  [_lock unlock];
  return result;
}

// Physical footprint in KB, the figure Xcode's memory gauge and jetsam use.
RCT_EXPORT_BLOCKING_SYNCHRONOUS_METHOD(sampleMemoryKb)
{
  task_vm_info_data_t info;
  mach_msg_type_number_t count = TASK_VM_INFO_COUNT;
  if (task_info(mach_task_self(), TASK_VM_INFO, (task_info_t)&info, &count) != KERN_SUCCESS) {
    return @(-1);
  }
  return @(info.phys_footprint / 1024.0);
}

- (void)tick:(CADisplayLink *)link
{
  [_lock lock];
  if (link.timestamp - _lastRead > kStopAfter) {
    _running = NO;
    [_lock unlock];
    [link invalidate];
    if (_link == link) {
      _link = nil;
    }
    return;
  }
  CFTimeInterval period = link.targetTimestamp - link.timestamp;
  if (period > 0) {
    _refreshRate = 1.0 / period;
  }
  CFTimeInterval interval = link.timestamp - _lastFrame;
  if (_lastFrame > 0 && period > 0 && interval < kPause) {
    _frames += 1;
    _worstInterval = MAX(_worstInterval, interval);
    if (interval >= period * kMissedFrameFactor) {
      _slowFrames += 1;
      _missedFrames += (NSInteger)llround(interval / period) - 1;
    }
  }
  _lastFrame = link.timestamp;
  [_lock unlock];
}

- (void)invalidate
{
  dispatch_async(dispatch_get_main_queue(), ^{
    [self->_link invalidate];
    self->_link = nil;
  });
}

@end
