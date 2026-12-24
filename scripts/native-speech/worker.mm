// macOS JSON-lines adapter. Each process owns one loaded model.
#include "sensevoice.h"
#include "benchmark.h"
#include "punctuation.h"
#ifdef PODCAST_PIPELINE_TRACE
#include <sys/resource.h>
#endif
#ifndef PODCAST_ASR_TRACE
#include "alignment.h"
#endif
#import <Foundation/Foundation.h>
#include <algorithm>
#include <iostream>
#include <numeric>
#include <unistd.h>
#include <vector>
using namespace std;
#ifdef PODCAST_ASR_TRACE
#include "asr-trace.h"
#else
#define ASR_TIME(expr) do {} while (0)
using speech_onnx::o;
#endif
static NSDictionary *segment(NSString *text, int start, int end) {
  return @{@"text" : text, @"startMs" : @(start), @"endMs" : @(end)};
}
static NSDictionary *recognize(const SherpaOnnxOfflineRecognizer *r,
                               const SherpaOnnxWave *w, NSDictionary *q) {
  auto raw = sensevoice::decode(r, w,
      [] { ASR_TIME(trace.accept = trace.lap()); },
      [] { ASR_TIME(trace.decode = trace.lap()); });
  if (!raw)
    exit(2);
  NSDictionary *result = [NSJSONSerialization
      JSONObjectWithData:[NSData dataWithBytes:raw.get() length:strlen(raw.get())]
                 options:0
                   error:nil];
  raw.reset();
  NSArray *tokens = result[@"tokens"], *times = result[@"timestamps"];
  int duration = w->num_samples / 16, left = [q[@"ownedStartMs"] intValue],
      right = min(duration, [q[@"ownedEndMs"] intValue]);
  NSMutableArray *items = [NSMutableArray array];
  NSMutableString *group = [NSMutableString string];
  NSCharacterSet *space = NSCharacterSet.whitespaceAndNewlineCharacterSet;
  sensevoice::Groups groups(left, right);
  auto emit = [&](int start, int end) {
    [items addObject:segment([group stringByTrimmingCharactersInSet:space], start, end)];
    [group setString:@""];
  };
  for (NSUInteger i = 0; i < min(tokens.count, times.count); i++) {
    NSString *token = tokens[i];
    if (groups.accept([times[i] doubleValue],
                      ![token stringByTrimmingCharactersInSet:space].length, emit))
      [group appendString:token];
  }
  groups.finish(emit);
  if (!times.count && left == 0 && right == duration &&
      [result[@"text"] length])
    [items addObject:segment(result[@"text"], 0, right)];
  NSString *emotion = [[result[@"emotion"] lowercaseString]
      stringByTrimmingCharactersInSet:
          [NSCharacterSet characterSetWithCharactersInString:@"<|>"]];
  NSArray *annotations = @[];
  if (items.count && emotion &&
      [@[ @"happy", @"sad", @"angry", @"fearful", @"disgusted", @"surprised" ]
          containsObject:emotion])
    annotations = @[ @{
      @"kind" : @"emotion",
      @"value" : emotion,
      @"startMs" : @(left),
      @"endMs" : @(right)
    } ];
  return @{@"items" : items, @"annotations" : annotations};
}

#ifndef PODCAST_ASR_TRACE
static NSDictionary *intervals(float *y, size_t len, NSArray *units, int n,
                               bool vad) {
  NSMutableArray *items = [NSMutableArray array];
  if (vad) {
    int begin = -1, end = -1;
    for (int i = 0; i < len; i++) {
      if (y[i] >= .5) {
        end = -1;
        if (begin < 0)
          begin = i;
      }
      if (y[i] < .35 && begin >= 0) {
        if (end < 0)
          end = i;
        if (i - end >= 5) {
          [items addObject:@{
            @"startMs" : @(begin * 32),
            @"endMs" : @(end * 32)
          }];
          begin = end = -1;
        }
      }
    }
    if (begin >= 0 && begin * 32 < n / 16)
      [items addObject:@{@"startMs" : @(begin * 32), @"endMs" : @(n / 16)}];
    return @{@"spans" : items};
  }
  NSUInteger index = 0;
  for (auto [begin, end] : speech_onnx::boundaries(y, len, (int)units.count))
    [items addObject:segment(units[index++], begin, end)];
  return @{@"items" : items};
}
#endif
int main(int argc, char **argv) {
#ifdef PODCAST_ARM_MATRIX
  const char *sherpa = SherpaOnnxGetVersionStr();
  const char *ort = OrtGetApiBase()->GetVersionString();
  if (!o || !sherpa || !ort ||
      (string(sherpa) != "1.13.4" && string(sherpa) != "v1.13.4") ||
      string(ort) != "1.24.4")
    return 2;
  if (argc == 2 && string(argv[1]) == "--matrix-runtime") {
    cout << "1.13.4/1.24.4" << endl;
    return 0;
  }
#endif
#ifdef PODCAST_ASR_TRACE
  if ((argc != 4 && argc != 5) || string(argv[1]) != "transcribe" ||
      (string(argv[3]) != "4" && string(argv[3]) != "6"))
    return 2;
  trace.threads = argv[3][0] - '0';
  string provider = "cpu";
  if (argc == 5) {
    if (trace.threads != 4)
      return 2;
    // Keep diagnostic traces bounded even if an input has unusually many cuts.
    rlimit cap{};
    if (getrlimit(RLIMIT_FSIZE, &cap))
      return 2;
    cap.rlim_cur = min<rlim_t>(cap.rlim_cur, 192ULL << 20);
    if (setrlimit(RLIMIT_FSIZE, &cap))
      return 2;
    provider += string(":") + argv[4];
  }
#elif defined(PODCAST_PIPELINE_TRACE)
  if (argc != 5 || (string(argv[3]) != "1" && string(argv[3]) != "2" &&
                    string(argv[3]) != "4") ||
      (string(argv[4]) != "4" && string(argv[4]) != "6"))
    return 2;
  int configured = 0;
#else
  if (argc != 3)
    return 2;
#endif
  if (chdir(argv[2]))
    return 2;
  string mode = argv[1];
#if !defined(PODCAST_ASR_TRACE) && !defined(PODCAST_PIPELINE_TRACE)
  speech_bench::Trial trial;
  const int threads = trial.threads(4);
#endif
  const SherpaOnnxOfflineRecognizer *r = nullptr;
  const SherpaOnnxOfflinePunctuation *p = nullptr;
#ifndef PODCAST_ASR_TRACE
  unique_ptr<speech_onnx::Session> session;
#endif
  if (mode == "transcribe") {
    auto c = sensevoice::config();
#if !defined(PODCAST_ASR_TRACE) && !defined(PODCAST_PIPELINE_TRACE)
    c.model_config.num_threads = threads;
#endif
#ifdef PODCAST_PIPELINE_TRACE
    c.model_config.num_threads = argv[4][0] - '0';
    configured = c.model_config.num_threads;
#endif
    ASR_TIME(c.model_config.num_threads = trace.threads);
    ASR_TIME(c.model_config.provider = provider.c_str());
    ASR_TIME(trace.start());
    r = SherpaOnnxCreateOfflineRecognizer(&c);
    ASR_TIME(trace.init = trace.lap());
    if (!r)
      return 2;
#ifndef PODCAST_ASR_TRACE
  } else if (mode == "punctuate") {
    auto c = speech_punctuation::config();
#ifdef PODCAST_PIPELINE_TRACE
    configured = c.model.num_threads;
#endif
    p = SherpaOnnxCreateOfflinePunctuation(&c);
    if (!p)
      return 2;
  } else {
    int intraOp = mode == "vad" ? 1 : 4;
#ifdef PODCAST_PIPELINE_TRACE
    if (mode == "align")
      intraOp = argv[3][0] - '0';
    configured = intraOp;
#else
    if (mode == "align") intraOp = threads;
#endif
    session = make_unique<speech_onnx::Session>((mode + ".onnx").c_str(), intraOp);
#endif
  }

#if !defined(PODCAST_ASR_TRACE) && !defined(PODCAST_PIPELINE_TRACE)
  if (mode != "vad") trial.loaded(mode.c_str(), p ? 1 : threads);
#endif
  string line;
  while (getline(cin, line)) {
    @autoreleasepool {
      NSDictionary *q = [NSJSONSerialization
          JSONObjectWithData:[NSData dataWithBytes:line.data()
                                            length:line.size()]
                     options:0
                       error:nil];
      NSDictionary *reply = nil;
      if ([q isKindOfClass:NSDictionary.class] &&
          [q[@"op"] isEqual:@(argv[1])]) {
        if (p && [q[@"text"] isKindOfClass:NSString.class]) {
          auto str =
              speech_punctuation::predict(p, [q[@"text"] UTF8String]);
          if (str) {
            reply = @{@"text" : @(str.get())};
          }
        } else if (!p && [q[@"audio"] isKindOfClass:NSString.class]) {
          ASR_TIME(trace.beginRequest());
          auto w = SherpaOnnxReadWave([q[@"audio"] fileSystemRepresentation]);
          ASR_TIME(trace.read = trace.lap());
          if (w && w->sample_rate == 16000 && w->num_samples > 0) {
            int n = w->num_samples;
            if (r)
              reply = recognize(r, w, q);
#ifndef PODCAST_ASR_TRACE
            else if (mode == "align" && n < 400)
              reply = @{@"items" : @[]};
            else {
              bool vad = mode == "vad";
              int frames = n / 512 + 1;
              vector<float> x(w->samples, w->samples + n);
              if (vad) {
                x.assign(frames * 576, 0);
                for (int i = 0; i < frames; i++)
                  for (int j = 0; j < 576; j++) {
                    int k = i * 512 + j - 64;
                    if (k >= 0 && k < n)
                      x[i * 576 + j] = w->samples[k];
                  }
                fill(x.begin() + (frames - 1) * 576 + 512, x.end(), 0);
              }
              auto values = session->run(x, vad);
              reply = intervals(values.data(), values.size(), q[@"units"], n, vad);
            }
#endif
          }
          if (w)
            SherpaOnnxFreeWave(w);
          ASR_TIME(trace.result = trace.lap());
          ASR_TIME(if (reply) reply = trace.finish(reply));
        }
      }
#ifdef PODCAST_PIPELINE_TRACE
      if (reply) {
        NSMutableDictionary *reported = [reply mutableCopy];
        reported[@"configuredThreads"] = @(configured);
        struct rusage usage {};
        if (!getrusage(RUSAGE_SELF, &usage))
          reported[@"peakRssBytes"] = @(usage.ru_maxrss);
        reply = reported;
      }
#endif
      NSData *data = [NSJSONSerialization
          dataWithJSONObject:reply ?: @{@"error" : @"无法处理这段输入。"}
                     options:0
                       error:nil];
      cout.write((const char *)data.bytes, data.length) << endl;
    }
  }
#ifdef PODCAST_ASR_TRACE
  SherpaOnnxDestroyOfflineRecognizer(r);
#endif
}
