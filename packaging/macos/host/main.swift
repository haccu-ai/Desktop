import AppKit
import Foundation
import Darwin

// The process supervisor and application run in the guest. The host owns only
// the packaged browser it launched, never an existing macOS browser session.
final class Desktop: NSObject, NSApplicationDelegate {
    private var guest: Guest?
    private var browser: Process?
    private var quitting = false
    private var finished = false
    private var failed = false
    private var guestDone = false

    func applicationDidFinishLaunching(_ notification: Notification) {
        do {
            let support = try FileManager.default.url(for:.applicationSupportDirectory, in:.userDomainMask,
                                                      appropriateFor:nil, create:true)
            let profile = try Profile(directory:support.appendingPathComponent("local-llm-desktop"))
            guard let resources = Bundle.main.resourceURL else { throw POSIXError(.ENOENT) }
            guest = try Guest(resources:resources,profile:profile,
                              onReady:{ [weak self] url in self?.open(url,profile) },
                              onExit:{ [weak self] clean in self?.finish(clean) })
            guest?.start()
        } catch { finish(false) }
    }
    private func open(_ url: URL,_ profile: Profile) {
        guard !quitting else { guest?.stop(); return }
        do {
            guard let resources = Bundle.main.resourceURL,
                  let frameworks = Bundle.main.privateFrameworksURL,
                  let executable = Bundle(url:frameworks.appendingPathComponent("Chromium.app"))?.executableURL
            else { throw POSIXError(.ENOENT) }
            let child = Process()
            child.executableURL = executable
            // The app shell uses no Google APIs. Chromium distinguishes an explicit
            // empty key from an unconfigured build; leave Keychain and security alerts intact.
            var environment = ProcessInfo.processInfo.environment
            environment["GOOGLE_API_KEY"] = ""
            child.environment = environment
            child.currentDirectoryURL = profile.directory
            let storage = profile.directory.appendingPathComponent("browser-profile")
            var args = ["--app="+url.absoluteString,"--user-data-dir="+storage.path,
                        "--no-first-run","--no-default-browser-check","--disable-background-mode",
                        "--disable-session-crashed-bubble"]
            if !FileManager.default.fileExists(atPath:storage.path), let screen = NSScreen.main {
                args += try Placement.arguments(screen)
            }
            child.arguments = args
            let diagnostic = BrowserDiagnostics(child,directory:profile.directory,resources:resources)
            child.terminationHandler = { [weak self] process in
                diagnostic.finish(process)
                DispatchQueue.main.async {
                    self?.browser = nil
                    if process.terminationStatus != 0 {self?.failed = true}
                    if self?.guestDone == true {self?.settle()}
                    else {self?.guest?.stop()}
                }
            }
            do { try child.run() }
            catch { diagnostic.record("launch error",Int32(clamping:(error as NSError).code)); throw error }
            browser = child
        } catch { failed = true; guest?.stop() }
    }
    private func finish(_ clean:Bool) {
        guestDone = true
        if !clean {failed = true}
        if let child = browser {
            child.stopOwned()
            DispatchQueue.main.asyncAfter(deadline:.now()+8) {
                if self.browser != nil {self.failed = true; self.settle()}
            }
        } else { settle() }
    }
    private func settle() {
        guard !finished else {return}
        finished = true
        guest?.profile.discardPending()
        if failed { NSLog("HACCU: desktop startup or shutdown failed") }
        if quitting { NSApp.reply(toApplicationShouldTerminate:true) }
        else { NSApp.terminate(nil) }
    }
    func applicationShouldTerminate(_ sender:NSApplication) -> NSApplication.TerminateReply {
        if finished || guest == nil {return .terminateNow}
        quitting = true
        browser?.stopOwned()
        guest?.stop()
        return .terminateLater
    }
}

signal(SIGPIPE,SIG_IGN)
umask(0o077)
let app = NSApplication.shared
let desktop = Desktop()
app.delegate = desktop
app.run()
