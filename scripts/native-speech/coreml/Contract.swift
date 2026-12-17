import Foundation

struct OwnedWindow {
    let offset: Int, duration: Int, left: Int, right: Int
    init(offset: Int, duration: Int, left: Int, right: Int) throws {
        guard offset >= 0, (1...28_000).contains(duration), left >= 0, left < right, right <= duration
        else { throw CoreMLFailure("ane_window") }
        self.offset = offset; self.duration = duration; self.left = left; self.right = right
    }
    func request(_ url: URL) -> CoreMLPacket {
        ["op": "transcribe", "audio": url.path, "ownedStartMs": left, "ownedEndMs": right]
    }
}

typealias StampedToken = (piece: String, ms: Int)

func ownedSegments(_ tokens: [StampedToken], _ window: OwnedWindow) -> [CoreMLPacket] {
    var result: [CoreMLPacket] = [], text = "", first = 0, last = 0
    func flush() {
        let clean = text.trimmingCharacters(in: .whitespacesAndNewlines)
        if !clean.isEmpty {
            result.append(["text": clean, "startMs": first, "endMs": min(window.right, last + 120)])
        }
        text = ""
    }
    for (piece, t) in tokens where t >= window.left && t < window.right {
        // Same half-open ownership, grouping threshold and end cap as worker.mm.
        if piece.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            if text.isEmpty { continue }
        } else if !text.isEmpty && t - last >= 400 { flush() }
        if text.isEmpty { first = t }
        text += piece; last = t
    }
    flush()
    return result
}

private func meta(_ s: String) -> String? {
    guard s.hasPrefix("<|"), s.hasSuffix("|>") else { return nil }
    return String(s.dropFirst(2).dropLast(2)).lowercased()
}

func decodeCTC(_ ids: [Int], _ vocab: [String], _ w: OwnedWindow) throws -> CoreMLPacket {
    guard ids.count > 4, ids.allSatisfy(vocab.indices.contains) else { throw CoreMLFailure("ane_logits") }
    let tags = ids.prefix(4).map { meta(vocab[$0]) }
    let language = tags[0] ?? "unknown", event = tags[2] ?? "unknown", emotion = tags[1] ?? "unknown"
    let languages: Set<String> = ["zh", "en", "yue", "ja", "ko", "nospeech"]
    // A known non-Chinese language after a Chinese query is not normal; do not
    // silently change the request's language policy versus the CPU baseline.
    if languages.contains(language), language != "zh", language != "nospeech" {
        throw CoreMLFailure("ane_language")
    }
    var tokens: [StampedToken] = []
    var prior = 0
    if language != "nospeech" {
        for (frame, id) in ids.dropFirst(4).enumerated() {
            defer { prior = id }
            if id == 0 || id == prior { continue }
            let piece = vocab[id]
            guard meta(piece) == nil else { continue }
            // Sherpa greedily stamps the decoded (post-LFR) frame. The four
            // query rows and encoder bucket padding never enter this clock.
            tokens.append((piece.replacingOccurrences(of: "▁", with: " "), frame * 60))
        }
    }
    let items = ownedSegments(tokens, w)
    let known = ["happy", "sad", "angry", "fearful", "disgusted", "surprised"].contains(emotion)
    let annotations: [CoreMLPacket] = !items.isEmpty && known ? [
        ["kind": "emotion", "value": emotion, "startMs": w.left, "endMs": w.right]
    ] : []
    // _bench exists only inside this private test protocol; production contract
    // remains {items,annotations}, and tags are counted, not exported verbatim.
    return ["items": items, "annotations": annotations, "_bench": [
        "language": languages.contains(language) ? language : "unknown",
        "event": event == "speech" ? "speech" : event == "unknown" ? "unknown" : "other",
        "emotion": known ? "annotatable" : emotion == "neutral" ? "neutral" : "other",
        "tokens": tokens.count
    ]]
}

func validateItems(_ reply: CoreMLPacket, _ w: OwnedWindow) throws -> [CoreMLPacket] {
    guard let items = reply["items"] as? [CoreMLPacket], let annotations = reply["annotations"] as? [CoreMLPacket]
    else { throw CoreMLFailure("ane_contract") }
    var previous = w.left
    for item in items {
        guard let text = item["text"] as? String, !text.isEmpty,
              let a = item["startMs"] as? Int, let b = item["endMs"] as? Int,
              a >= previous, b > a, b <= w.right else { throw CoreMLFailure("ane_contract") }
        previous = b
    }
    for ann in annotations {
        guard ann["kind"] as? String == "emotion", ann["value"] is String,
              ann["startMs"] as? Int == w.left, ann["endMs"] as? Int == w.right
        else { throw CoreMLFailure("ane_contract") }
    }
    return items
}
