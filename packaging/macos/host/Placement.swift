import AppKit

enum Placement {
    static func arguments(_ screen:NSScreen) throws -> [String] {
        guard let width = Bundle.main.object(forInfoDictionaryKey:"FirstWidth") as? Int,
              let height = Bundle.main.object(forInfoDictionaryKey:"FirstHeight") as? Int,
              let resources = Bundle.main.resourceURL else { throw POSIXError(.EINVAL) }
        let fallback = ["--window-size=\(width),\(height)"]
        let area = screen.visibleFrame
        let top = (NSScreen.screens.first ?? screen).frame.maxY - area.maxY
        let probe = Process(), pipe = Pipe()
        probe.executableURL = resources.deletingLastPathComponent().appendingPathComponent("Helpers/node")
        probe.environment = ["PATH":"/usr/bin:/bin"]
        probe.standardOutput = pipe
        probe.arguments = [resources.appendingPathComponent("search/geometry.mjs").path,String(width),String(height)] +
            [area.minX,top,area.width,area.height].map {String(Int($0.rounded()))}
        do {try probe.run()} catch {return fallback}
        for _ in 0..<300 where probe.isRunning {usleep(10000)}
        if probe.isRunning {kill(probe.processIdentifier,SIGKILL);return fallback}
        guard probe.terminationStatus == 0 else {return fallback}
        let values = String(decoding:pipe.fileHandleForReading.readDataToEndOfFile(),as:UTF8.self)
            .split(whereSeparator:{$0.isWhitespace}).compactMap {Int($0)}
        guard values.count == 4 else {return fallback}
        return ["--window-size=\(values[0]),\(values[1])","--window-position=\(values[2]),\(values[3])"]
    }
}
