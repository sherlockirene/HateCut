import Accelerate
import CoreML
import Foundation

typealias CoreMLPacket = [String: Any]

struct CoreMLFailure: Error {
    let code: String
    init(_ code: String) { self.code = code }
}

private let vocabSize = 25_055
private func coreMLClockMs() -> Double { Double(DispatchTime.now().uptimeNanoseconds) / 1_000_000 }

private func coreMLRegularFile(_ url: URL) throws {
    let meta = try FileManager.default.attributesOfItem(atPath: url.standardizedFileURL.path)
    if meta[.type] as? FileAttributeType != .typeRegular { throw CoreMLFailure("ane_audio") }
}

private func logitsIDs(_ array: MLMultiArray, _ rows: Int) throws -> [Int] {
    let shape = array.shape.map(\.intValue), stride = array.strides.map(\.intValue)
    guard shape.count == 3, stride.count == 3, shape[0] == 1, shape[1] >= rows,
          shape[2] == vocabSize, stride[1] >= vocabSize, stride[2] == 1
    else { throw CoreMLFailure("ane_logits_shape") }
    let minCapacity = (rows - 1) * stride[1] + vocabSize
    func best(_ row: UnsafePointer<Float>) throws -> Int {
        var sum: Float = 0, top: Float = 0, id: vDSP_Length = 0
        // Apple's runtime may surface fp16 or fp32 from the same artifact.
        // Test all values for NaN/Inf before accepting a decoded window.
        vDSP_sve(row, 1, &sum, vDSP_Length(vocabSize))
        guard sum.isFinite else { throw CoreMLFailure("ane_nonfinite") }
        vDSP_maxvi(row, 1, &top, &id, vDSP_Length(vocabSize))
        guard top.isFinite, id < vocabSize else { throw CoreMLFailure("ane_nonfinite") }
        return Int(id)
    }
    if array.dataType == .float32 {
        return try array.withUnsafeBufferPointer(ofType: Float.self) { p in
            guard let base = p.baseAddress, p.count >= minCapacity
            else { throw CoreMLFailure("ane_logits_stride") }
            return try (0..<rows).map { try best(base + $0 * stride[1]) }
        }
    }
    guard array.dataType == .float16 else { throw CoreMLFailure("ane_logits_dtype") }
    var row = [Float](repeating: 0, count: vocabSize)
    return try array.withUnsafeBytes { storage in
        guard let base = storage.baseAddress, storage.count >= minCapacity * 2
        else { throw CoreMLFailure("ane_logits_stride") }
        return try row.withUnsafeMutableBufferPointer { floats in
            var dst = vImage_Buffer(data: floats.baseAddress, height: 1,
                                    width: vImagePixelCount(vocabSize), rowBytes: vocabSize * 4)
            return try (0..<rows).map { i in
                var src = vImage_Buffer(data: UnsafeMutableRawPointer(mutating: base + i * stride[1] * 2), height: 1,
                                        width: vImagePixelCount(vocabSize), rowBytes: vocabSize * 2)
                let status = vImageConvert_Planar16FtoPlanarF(&src, &dst, 0)
                guard status == kvImageNoError, let p = floats.baseAddress else { throw CoreMLFailure("ane_logits_dtype") }
                return try best(p)
            }
        }
    }
}

private func requestWav(_ url: URL) throws -> Data {
    try coreMLRegularFile(url)
    let bytes = try Data(contentsOf: url, options: .mappedIfSafe)
    // The isolated runner only emits this canonical WAV; reject unsupported
    // audio rather than interpret corrupt payload lengths or discard samples.
    guard bytes.count > 44, bytes.count <= 44 + 28_000 * 32,
          bytes.count.isMultiple(of: 2),
          bytes.prefix(4) == Data("RIFF".utf8),
          bytes[8..<16] == Data("WAVEfmt ".utf8), bytes[36..<40] == Data("data".utf8),
          bytes[20..<28] == Data([1,0,1,0,128,62,0,0]),
          bytes[32..<36] == Data([2,0,16,0]) else { throw CoreMLFailure("ane_audio") }
    return bytes
}

final class CoreSenseVoice {
    let frontend: MLModel, vocab: [String]
    private let encoderURL: URL, intelDiagnostic: Bool, staticFunctions: Bool
    private var encoders: [Int: MLModel] = [:]
    private static let staticBuckets = [128, 256, 512]
    let buckets: [Int], readyMs: Double
    let units: String

    private static func load(_ url: URL, diagnostic: Bool, width: Int?) throws -> MLModel {
        let configuration = MLModelConfiguration()
        configuration.computeUnits = diagnostic ? .cpuOnly : .cpuAndNeuralEngine
        if let width {
            guard #available(macOS 15, *) else { throw CoreMLFailure("coreml_macos_15") }
            configuration.functionName = width == Self.staticBuckets[0] ? "main" : "encode_\(width)"
        }
        let model = try MLModel(contentsOf: url, configuration: configuration)
        if let width,
           model.modelDescription.inputDescriptionsByName["speech"]?.multiArrayConstraint?.shape.map(\.intValue) != [1, width, 560] {
            throw CoreMLFailure("ane_shapes")
        }
        return model
    }

    init(root: URL, intelDiagnostic: Bool = false, staticFunctions: Bool = false,
         mark: (String) throws -> Void = { _ in }) throws {
        #if !arch(arm64)
        if !intelDiagnostic { throw CoreMLFailure("ane_architecture") }
        #endif
        let t = coreMLClockMs()
        self.units = intelDiagnostic ? "cpuOnly-diagnostic" : "cpuAndNeuralEngine-requested"
        let cpu = MLModelConfiguration(); cpu.computeUnits = .cpuOnly
        self.staticFunctions = staticFunctions
        self.intelDiagnostic = intelDiagnostic
        self.encoderURL = root.appendingPathComponent("SenseVoiceSmall_int8.mlmodelc")
        let initialWidth = staticFunctions ? 128 : 0
        let encoder: MLModel
        try mark("vocabulary_begin")
        vocab = try JSONDecoder().decode([String].self, from: Data(contentsOf: root.appendingPathComponent("vocab.json")))
        guard vocab.count == vocabSize, vocab[0] == "<unk>", vocab[24884] == "<|zh|>"
        else { throw CoreMLFailure("ane_vocabulary") }
        try mark("vocabulary_end")
        do {
            try mark("frontend_begin")
            frontend = try MLModel(contentsOf: root.appendingPathComponent("SenseVoicePreprocessor.mlmodelc"), configuration: cpu)
            try mark("frontend_end")
            try mark("encoder_begin")
            encoder = try Self.load(encoderURL, diagnostic: intelDiagnostic, width: staticFunctions ? initialWidth : nil)
        } catch { throw CoreMLFailure("ane_session_\(error._code)") }
        try mark("encoder_end")
        try mark("shape_begin")
        if staticFunctions {
            buckets = Self.staticBuckets
        } else {
            guard let shape = encoder.modelDescription.inputDescriptionsByName["speech"]?.multiArrayConstraint,
                  shape.shapeConstraint.type == .enumerated else { throw CoreMLFailure("ane_shapes") }
            buckets = Array(Set(shape.shapeConstraint.enumeratedShapes.compactMap { s in
                s.count == 3 && s[0].intValue == 1 && s[2].intValue == 560 ? s[1].intValue : nil
            })).sorted()
            guard [Self.staticBuckets,[128,256,512,1024,1800]].contains(buckets) else { throw CoreMLFailure("ane_shapes") }
        }
        try mark("shape_end")
        readyMs = coreMLClockMs() - t
        encoders[initialWidth] = encoder
    }

    func infer(_ q: CoreMLPacket) throws -> CoreMLPacket {
        guard q["op"] as? String == "transcribe", let path = q["audio"] as? String,
              let a = q["ownedStartMs"] as? Int, let b = q["ownedEndMs"] as? Int
        else { throw CoreMLFailure("ane_contract") }
        let bytes = try requestWav(URL(fileURLWithPath: path))
        let n = (bytes.count - 44) / 2
        let padded = max(n, 3_200)
        guard a >= 0, a <= b, b <= 28_000 else { throw CoreMLFailure("ane_window") }
        let right = min(n / 16, b)
        if right <= a { return ["items": [] as [CoreMLPacket], "annotations": [] as [CoreMLPacket]] }
        let w = try OwnedWindow(offset: 0, duration: n / 16, left: a, right: right)
        let t0 = coreMLClockMs()
        let wave = try MLMultiArray(shape: [1, NSNumber(value: padded)], dataType: .float32)
        wave.withUnsafeMutableBufferPointer(ofType: Float.self) { out, _ in
            for i in n..<padded { out[i] = 0 }
            bytes.withUnsafeBytes { data in
                let s = data.baseAddress! + 44
                for i in 0..<n { out[i] = Float(Int16(littleEndian: s.loadUnaligned(fromByteOffset: i * 2, as: Int16.self))) }
            }
        }
        let featureResult: MLFeatureProvider
        do { featureResult = try frontend.prediction(from: MLDictionaryFeatureProvider(
            dictionary: ["waveform": MLFeatureValue(multiArray: wave)])) }
        catch { throw CoreMLFailure("ane_frontend_\(error._code)") }
        guard let feature = featureResult.featureValue(for: "features")?.multiArrayValue,
              feature.shape.count == 3, feature.shape[0].intValue == 1,
              feature.shape[2].intValue == 560 else { throw CoreMLFailure("ane_features") }
        let preparedFrames = feature.shape[1].intValue
        let t = n == padded ? preparedFrames : max(1, (max(0, n - 400) / 160 + 6) / 6)
        guard t > 0, t <= preparedFrames, let bucket = buckets.first(where: { $0 >= t }) else { throw CoreMLFailure("ane_length") }
        let speech = try MLMultiArray(shape: [1, NSNumber(value: bucket), 560], dataType: .float32)
        let steps = feature.strides.map(\.intValue)
        guard feature.dataType == .float32, steps[1] >= 560, steps[2] == 1
        else { throw CoreMLFailure("ane_features") }
        try speech.withUnsafeMutableBufferPointer(ofType: Float.self) { out, _ in
            try feature.withUnsafeBufferPointer(ofType: Float.self) { source in
                guard let o = out.baseAddress, let s = source.baseAddress,
                      out.count >= bucket * 560, source.count >= (t - 1) * steps[1] + 560
                else { throw CoreMLFailure("ane_features") }
                memset(o, 0, bucket * 560 * MemoryLayout<Float>.size)
                for i in 0..<t { memcpy(o + i * 560, s + i * steps[1], 560 * MemoryLayout<Float>.size) }
            }
        }
        func scalar(_ value: Int) throws -> MLFeatureValue {
            let m = try MLMultiArray(shape: [1], dataType: .int32)
            m[0] = NSNumber(value: value); return MLFeatureValue(multiArray: m)
        }
        let t1 = coreMLClockMs()
        let encoderKey = staticFunctions ? bucket : 0
        if encoders[encoderKey] == nil {
            encoders[encoderKey] = try Self.load(encoderURL, diagnostic: intelDiagnostic, width: bucket)
        }
        guard let encoder = encoders[encoderKey] else { throw CoreMLFailure("ane_shapes") }
        let out: MLFeatureProvider
        do { out = try encoder.prediction(from: MLDictionaryFeatureProvider(dictionary: [
            "speech": MLFeatureValue(multiArray: speech), "speech_lengths": try scalar(t),
            "language": try scalar(3), "textnorm": try scalar(15)])) }
        catch { throw CoreMLFailure("ane_encoder_\(error._code)") }
        let t2 = coreMLClockMs()
        guard let logits = out.featureValue(for: "ctc_logits")?.multiArrayValue
        else { throw CoreMLFailure("ane_logits_missing") }
        var result = try decodeCTC(logitsIDs(logits, t + 4), vocab, w)
        _ = try validateItems(result, w)
        var evidence = result["_bench"] as? CoreMLPacket ?? [:]
        evidence["frontendMs"] = t1 - t0
        evidence["encoderMs"] = t2 - t1
        evidence["decodeMs"] = coreMLClockMs() - t2
        evidence["bucket"] = bucket
        result["_bench"] = evidence
        return result
    }
}
