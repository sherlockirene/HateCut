// Drives only the normal user-visible controls, if the ephemeral runner already
// permits Accessibility. Never changes permissions or enables app debug flags.
import AppKit
import ApplicationServices
import Foundation

func value(_ element: AXUIElement, _ key: String) -> CFTypeRef? {
    var result: CFTypeRef?
    guard AXUIElementCopyAttributeValue(element, key as CFString, &result) == .success else {
        return nil
    }
    return result
}

func button(_ root: AXUIElement, matching names: Set<String>) -> AXUIElement? {
    var pending = [root]
    var count = 0
    while let element = pending.popLast(), count < 3000 {
        count += 1
        if (value(element, kAXRoleAttribute) as? String) == (kAXButtonRole as String) {
            let labels = [kAXTitleAttribute, kAXDescriptionAttribute, kAXHelpAttribute]
                .compactMap { value(element, $0) as? String }
            if labels.contains(where: names.contains) { return element }
        }
        if let children = value(element, kAXChildrenAttribute) as? [AXUIElement] {
            pending.append(contentsOf: children.reversed())
        }
    }
    return nil
}

func containsText(_ root: AXUIElement, named text: String) -> Bool {
    var pending = [root]
    var count = 0
    while let element = pending.popLast(), count < 3000 {
        count += 1
        let labels = [kAXTitleAttribute, kAXDescriptionAttribute, kAXValueAttribute]
            .compactMap { value(element, $0) as? String }
        if labels.contains(text) { return true }
        if let children = value(element, kAXChildrenAttribute) as? [AXUIElement] {
            pending.append(contentsOf: children.reversed())
        }
    }
    return false
}

func readyWithoutAgreement(_ running: NSRunningApplication) -> Bool {
    let root = AXUIElementCreateApplication(running.processIdentifier)
    guard let windows = value(root, kAXWindowsAttribute) as? [AXUIElement] else { return false }
    return windows.contains { button($0, matching: ["模型与组件"]) != nil }
        && !windows.contains { containsText($0, named: "模型使用协议") }
}

func press(_ app: NSRunningApplication, names: Set<String>) -> Bool {
    let root = AXUIElementCreateApplication(app.processIdentifier)
    guard let windows = value(root, kAXWindowsAttribute) as? [AXUIElement] else { return false }
    for window in windows {
        if let match = button(window, matching: names),
           AXUIElementPerformAction(match, kAXPressAction as CFString) == .success { return true }
    }
    return false
}

func wait(_ seconds: Double, until predicate: () -> Bool) -> Bool {
    let end = Date().addingTimeInterval(seconds)
    while Date() < end {
        if predicate() { return true }
        RunLoop.current.run(until: Date().addingTimeInterval(0.35))
    }
    return false
}

func install(from path: URL, bundleId: String, a: String, b: String) -> Bool {
    func process() -> NSRunningApplication? {
        NSRunningApplication.runningApplications(withBundleIdentifier: bundleId)
            .first { $0.bundleURL?.resolvingSymlinksInPath().path == path.path && !$0.isTerminated }
    }
    func version() -> String? {
        let plist = path.appendingPathComponent("Contents/Info.plist")
        guard let data = try? Data(contentsOf: plist),
              let root = try? PropertyListSerialization.propertyList(from: data, options: [], format: nil),
              let info = root as? [String: Any] else { return nil }
        return info["CFBundleShortVersionString"] as? String
    }
    guard wait(45, until: { process() != nil }), let before = process(),
          version() == a else { return false }
    let initialPID = before.processIdentifier
    _ = before.activate(options: [])
    var asked = false
    var retries = 0
    var retryAfter = Date()
    guard wait(95, until: {
        if press(before, names: ["下载更新"]) { return true }
        if !asked, press(before, names: ["检查更新", "软件更新"]) {
            asked = true
            print("Normal UI: pressed check for update.")
        }
        if asked && retries < 2 && Date() >= retryAfter && press(before, names: ["重试"]) {
            retries += 1
            retryAfter = Date().addingTimeInterval(Double(5 * retries))
            print("Normal UI: showed its retry button; retried attempt \(retries).")
        }
        return false
    }) else {
        let states = ["未配置更新渠道", "正在检查更新", "已是最新版本", "发现新版本", "更新未完成"]
        let root = AXUIElementCreateApplication(before.processIdentifier)
        let windows = value(root, kAXWindowsAttribute) as? [AXUIElement] ?? []
        let visible = states.filter { state in windows.contains { containsText($0, named: state) } }
        let hasHome = windows.contains { button($0, matching: ["模型与组件"]) != nil }
        fputs("Normal UI did not offer B: attached=\(!before.isTerminated), windows=\(windows.count), home=\(hasHome), pressed=\(asked), knownState=\(visible).\n", stderr)
        return false
    }
    guard wait(180, until: { press(before, names: ["安装并重新启动"]) }) else {
        fputs("The normal UI did not reach the verified install-and-restart button.\n", stderr)
        return false
    }
    guard wait(90, until: { version() == b && process().map { $0.processIdentifier != initialPID } == true }) else {
        fputs("Could not prove the real normal app installed and restarted as B.\n", stderr)
        return false
    }
    guard wait(45, until: { process().map(readyWithoutAgreement) == true }) else {
        fputs("B did not reach Home with the previous model consent preserved.\n", stderr)
        return false
    }
    // Leave time for the first-launch check to resolve; a late agreement is still a failure.
    RunLoop.current.run(until: Date().addingTimeInterval(2))
    guard process().map(readyWithoutAgreement) == true else {
        fputs("B reopened the model agreement after Home.\n", stderr)
        return false
    }
    print("Actual app UI installed B and restarted the same bundle from a new PID; Home did not repeat model consent.")
    return true
}

guard ProcessInfo.processInfo.environment["GITHUB_ACTIONS"] == "true",
      ProcessInfo.processInfo.environment["GITHUB_REPOSITORY"] == "sherlockirene/HateCut" else { exit(2) }
if !AXIsProcessTrusted() { exit(77) }
if CommandLine.arguments.count == 2 && CommandLine.arguments[1] == "--can-drive" { exit(0) }
guard CommandLine.arguments.count == 4 else { exit(2) }
let stable = ProcessInfo.processInfo.environment["ACCEPTANCE_CHANNEL"] == "stable"
let scope = stable ? "installed-stable." : "installed-reference."
let bundleName = stable ? "HateCut.app" : "HateCut Reference.app"
let bundleId = stable ? "com.hatecut.desktop" : "com.hatecut.reference"
let path = URL(fileURLWithPath: CommandLine.arguments[1]).resolvingSymlinksInPath()
guard let runner = ProcessInfo.processInfo.environment["RUNNER_TEMP"],
      path.path.hasPrefix(URL(fileURLWithPath: runner).resolvingSymlinksInPath().path + "/" + scope),
      path.lastPathComponent == bundleName else { exit(2) }
exit(install(from: path, bundleId: bundleId, a: CommandLine.arguments[2], b: CommandLine.arguments[3]) ? 0 : 1)
