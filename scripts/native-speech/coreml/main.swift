// App-owned Core ML ASR. Speak the same JSONL contract as podcast-speech;
// startup and benchmark-only instrumentation never appear on stdout.
import Foundation

func send(_ document: CoreMLPacket) throws {
    var line = try JSONSerialization.data(withJSONObject: document)
    line.append(10)
    FileHandle.standardOutput.write(line)
}

func contractCheck() throws {
    let w = try OwnedWindow(offset: 0, duration: 28_000, left: 1_500, right: 26_500)
    let material = ownedSegments([("左窗",1499), ("保",1500), ("留",1560),
                                  ("末",26499), ("右窗",26500)], w)
    let out = try validateItems(["items":material, "annotations":[]], w)
    guard out.compactMap({ $0["text"] as? String }) == ["保留","末"],
          out.last?["endMs"] as? Int == 26_500 else { throw CoreMLFailure("coreml_contract") }
    let semanticVocabulary = ["<unk>","<|zh|>","<|HAPPY|>","<|Speech|>","<|woitn|>","不","是"]
    let input = try OwnedWindow(offset:0, duration:1_000, left:0, right:1_000)
    let result = try decodeCTC([1,2,3,4,5,5,0,6], semanticVocabulary, input)
    let words = try validateItems(result,input)
    guard words.first?["text"] as? String == "不是",
          (result["annotations"] as? [CoreMLPacket])?.first?["value"] as? String == "happy"
    else { throw CoreMLFailure("coreml_contract") }
    try send(["schema":1, "contract":"coreml-asr"])
}

do {
    let args = Array(CommandLine.arguments.dropFirst())
    if args == ["--contract-check"] {
        try contractCheck()
    } else if args.count == 2 && ["transcribe", "--check-model"].contains(args[0]) {
        let model = try CoreSenseVoice(root: URL(fileURLWithPath: args[1], isDirectory: true), staticFunctions: true)
        if args[0] == "transcribe" {
            while let line = readLine() {
                try autoreleasepool {
                    do {
                        guard line.utf8.count < 16384, let request = try JSONSerialization.jsonObject(
                            with: Data(line.utf8)) as? CoreMLPacket else { throw CoreMLFailure("ane_contract") }
                        let response = try model.infer(request)
                        guard let items = response["items"], let annotations = response["annotations"]
                        else { throw CoreMLFailure("ane_contract") }
                        try send(["items":items, "annotations":annotations])
                    } catch {
                        try send(["error":"Core ML 转写失败；可在「模型与组件」切回 ONNX CPU（\((error as? CoreMLFailure)?.code ?? "ane_request")）。"])
                    }
                }
            }
        }
    } else { exit(2) }
} catch {
    FileHandle.standardError.write(Data(("CoreML ASR \((error as? CoreMLFailure)?.code ?? "ane_session")\n").utf8))
    exit(1)
}
