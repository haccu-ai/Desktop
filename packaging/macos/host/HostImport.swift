import AppKit

// Downloads is a presentation hint and a Finder action, not a directory grant.
// No URL or browser path supplied by the guest. Never inspect a personal profile.
enum HostImport {
    static func handle(_ command:String,_ root:URL) throws -> [String:Any]? {
        if command == "downloads" || command == "open-downloads" {
            let directory = try FileManager.default.url(for:.downloadsDirectory,in:.userDomainMask,
                                                         appropriateFor:nil,create:false)
            if command == "downloads" {return ["status":0,"display":directory.path]}
            return ["status":DispatchQueue.main.sync {NSWorkspace.shared.open(directory)} ? 0 : 1]
        }
        guard ["claude-installed","resume-claude","install-claude"].contains(command) else {return nil}
        guard let store = Bundle.main.object(forInfoDictionaryKey:"ClaudeStore") as? String,
              let id = URL(string:store)?.lastPathComponent,
              let frameworks = Bundle.main.privateFrameworksURL,
              let executable = Bundle(url:frameworks.appendingPathComponent("Chromium.app"))?.executableURL
        else {throw POSIXError(.ENOENT)}
        let profile = root.appendingPathComponent("claude-profile")
        let extensions = profile.appendingPathComponent("Default/Extensions/"+id)
        let versions = try? FileManager.default.contentsOfDirectory(at:extensions,includingPropertiesForKeys:nil)
        let installed = versions?.prefix(8).contains { version in
            let manifest = version.appendingPathComponent("manifest.json")
            var info = stat()
            return manifest.resolvingSymlinksInPath().path == manifest.standardizedFileURL.path &&
                lstat(manifest.path,&info) == 0 && (info.st_mode & S_IFMT) == S_IFREG
        } ?? false
        if command == "claude-installed" {return ["status":0,"installed":installed]}
        try FileManager.default.createDirectory(at:profile,withIntermediateDirectories:true,attributes:[.posixPermissions:0o700])
        guard profile.resolvingSymlinksInPath().path == profile.standardizedFileURL.path else {throw POSIXError(.EINVAL)}
        let browser = Process()
        browser.executableURL = executable
        browser.currentDirectoryURL = root
        browser.arguments = ["--user-data-dir="+profile.path,"--no-first-run","--no-default-browser-check",
                             "--disable-background-mode",installed && command == "resume-claude" ? "about:blank" : store]
        try browser.run()
        return ["status":0,"opened":true]
    }
}
