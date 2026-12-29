import AppKit
import Virtualization

// Pi owns PKCE, state, the HTTP response and all tokens. Only its temporary
// callback origin is forwarded; neither the browser nor the guest chooses a port.
final class LoginReturn {
    // Bundle can return a relative URL, whereas NSWorkspace uses absolute URLs.
    static func sameApplication(_ a:URL?,_ b:URL?) -> Bool {
        guard let a, let b, a.isFileURL, b.isFileURL else {return false}
        return a.standardizedFileURL.path == b.standardizedFileURL.path
    }
    weak var device:VZVirtioSocketDevice?
    // One control connection per login. The first byte confirms the guest
    // is still waiting. Cancellation, guest exit and timeout retire the same
    // listener before HostBroker closes the connection and acknowledges it.
    func serve(_ address:String,_ fd:Int32) {
        var byte:UInt8 = 2
        var watch = pollfd(fd:fd,events:Int16(POLLIN),revents:0)
        guard write(fd,&byte,1) == 1, poll(&watch,1,15000) > 0,
              read(fd,&byte,1) == 1, byte == 1 else {return}
        guard let (listener,restore) = try? DispatchQueue.main.sync(execute:{try self.open(address,fd)}) else {return}
        let complete = write(fd,&byte,1) == 1 && poll(&watch,1,900000) > 0 &&
            read(fd,&byte,1) == 1 && byte == 1
        DispatchQueue.main.sync {
            listener.stop()
            if complete {restore()}
        }
    }
    private func open(_ address:String,_ fd:Int32) throws -> (Transport,()->Void) {
        var watch = pollfd(fd:fd,events:Int16(POLLIN),revents:0)
        guard poll(&watch,1,0) == 0, let device,
              let parts = URLComponents(string:address), let url = parts.url,
              parts.scheme == "https", parts.host == "auth.openai.com", parts.port == nil,
              parts.user == nil, parts.password == nil, parts.fragment == nil,
              ["/api/accounts/authorize","/oauth/authorize"].contains(parts.path),
              let items = parts.queryItems?.filter({$0.name == "redirect_uri"}), items.count == 1,
              let redirect = items.first?.value,
              ["http://localhost:1455/auth/callback","http://127.0.0.1:1455/auth/callback"].contains(redirect)
        else {throw POSIXError(.EINVAL)}
        let listener = try Transport(preferredPort:1455)
        listener.start(device,login:true)
        let desktop = NSWorkspace.shared
        let previous = desktop.frontmostApplication
        let handler = desktop.urlForApplication(toOpen:url)
        let hidden = desktop.runningApplications.first { $0.isHidden && Self.sameApplication($0.bundleURL,handler) }
        guard desktop.open(url) else {listener.stop();throw POSIXError(.EIO)}
        return (listener, {
            // NSWorkspace opens a URL, not an owned window. Do not quit a
            // browser or request Accessibility access to inspect personal tabs.
            guard let previous, let handler, let active = desktop.frontmostApplication,
                  Self.sameApplication(previous.bundleURL,Bundle.main.privateFrameworksURL?.appendingPathComponent("Chromium.app",isDirectory:true)),
                  Self.sameApplication(active.bundleURL,handler), !previous.isTerminated else {return}
            if previous.activate(options:[]), hidden == active { _ = active.hide() }
        })
    }
}
