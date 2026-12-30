import AppKit
import Security
import AuthenticationServices
import Virtualization

// Pi owns PKCE, state, the HTTP response and all tokens. Only its temporary
// callback origin is forwarded; neither the browser nor the guest chooses a port.
final class LoginReturn {
    // Bundle can return a relative URL, whereas NSWorkspace uses absolute URLs.
    static func sameApplication(_ a:URL?,_ b:URL?) -> Bool {
        guard let a, let b, a.isFileURL, b.isFileURL else {return false}
        return a.standardizedFileURL.path == b.standardizedFileURL.path
    }
    // AuthenticationServices cannot identify an ad-hoc session provider.
    // Ordinary browsers without session support already get Apple's fallback.
    static func needsDirectOpen(_ app:URL?) -> Bool {
        guard let app, let bundle = Bundle(url:app),
              let capabilities = bundle.object(forInfoDictionaryKey:"ASWebAuthenticationSessionWebBrowserSupportCapabilities") as? [String:Any],
              capabilities["IsSupported"] as? Bool == true else {return false}
        var code:SecStaticCode?
        var info:CFDictionary?
        guard SecStaticCodeCreateWithPath(app as CFURL,[],&code) == errSecSuccess, let code,
              SecCodeCopySigningInformation(code,[],&info) == errSecSuccess,
              let flags = (info as? [String:Any])?[kSecCodeInfoFlags as String] as? UInt32 else {return false}
        return flags & SecCodeSignatureFlags.adhoc.rawValue != 0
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
        var lease = try? DispatchQueue.main.sync(execute:{try self.open(address,fd)})
        guard lease != nil else {return}
        let complete = write(fd,&byte,1) == 1 && poll(&watch,1,900000) > 0 &&
            read(fd,&byte,1) == 1 && byte == 1
        DispatchQueue.main.sync {
            guard let (listener,surface) = lease else {return}
            lease = nil // Release the presentation anchor on the main thread.
            listener.stop()
            if surface.dismissed && !complete {
                byte = 0 // Explicit dismissal, not an unexplained EOF.
                _ = write(fd,&byte,1)
            }
            surface.retire(complete)
        }
    }
    private func open(_ address:String,_ fd:Int32) throws -> (Transport,LoginSurface) {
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
        guard let surface = LoginSurface(url,fd) else {
            listener.stop()
            throw POSIXError(.EIO)
        }
        return (listener,surface)
    }
}

// Main thread only. AuthenticationServices owns the temporary window; never
// manipulate user tabs. The guest, not a browser redirect, confirms success.
private final class LoginSurface: NSObject, ASWebAuthenticationPresentationContextProviding {
    private let anchor = NSWindow()
    private let previous = NSWorkspace.shared.frontmostApplication
    private let handler: URL?
    private var session: ASWebAuthenticationSession?
    private(set) var dismissed = false

    init?(_ url:URL,_ fd:Int32) {
        handler = NSWorkspace.shared.urlForApplication(toOpen:url)
        super.init()
        anchor.isReleasedWhenClosed = false
        if LoginReturn.needsDirectOpen(handler) {
            guard NSWorkspace.shared.open(url) else {return nil}
            return
        }
        // No callback interception: the provider redirects to Pi's HTTP listener.
        let panel = ASWebAuthenticationSession(url:url,callbackURLScheme:nil) { [weak self] _,error in
            DispatchQueue.main.async {
                guard let self, self.session != nil else {return}
                self.dismissed = (error as? ASWebAuthenticationSessionError)?.code == .canceledLogin
                shutdown(fd,SHUT_RD)
            }
        }
        panel.presentationContextProvider = self
        session = panel
        guard panel.start() else {session = nil;return nil}
    }

    func presentationAnchor(for session:ASWebAuthenticationSession) -> ASPresentationAnchor {anchor}

    func retire(_ complete:Bool) {
        let panel = session
        session = nil // Disarm the callback before HostBroker can close and reuse fd.
        panel?.cancel()
        guard complete || dismissed, let previous, !previous.isTerminated,
              LoginReturn.sameApplication(previous.bundleURL,Bundle.main.privateFrameworksURL?.appendingPathComponent("Chromium.app",isDirectory:true)),
              let active = NSWorkspace.shared.frontmostApplication,
              active.bundleIdentifier == "com.apple.Safari" || LoginReturn.sameApplication(active.bundleURL,handler)
        else {return}
        _ = previous.activate(options:[])
    }
}
