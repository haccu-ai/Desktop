import AppKit
import Virtualization

// Pi owns PKCE, state, the HTTP response and all tokens. Only its temporary
// callback origin is forwarded; neither the browser nor the guest chooses a port.
final class LoginReturn {
    weak var device:VZVirtioSocketDevice?
    // One control connection per login. The first byte confirms the guest
    // is still waiting. Cancellation, guest exit and timeout retire the same
    // listener before HostBroker closes the connection and acknowledges it.
    func serve(_ address:String,_ fd:Int32) {
        var byte:UInt8 = 2
        var watch = pollfd(fd:fd,events:Int16(POLLIN),revents:0)
        guard write(fd,&byte,1) == 1, poll(&watch,1,15000) > 0,
              read(fd,&byte,1) == 1, byte == 1 else {return}
        guard let listener = try? DispatchQueue.main.sync(execute:{try self.open(address,fd)}) else {return}
        defer {DispatchQueue.main.sync {listener.stop()}}
        if write(fd,&byte,1) == 1 {_ = poll(&watch,1,900000)}
    }
    private func open(_ address:String,_ fd:Int32) throws -> Transport {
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
        guard NSWorkspace.shared.open(url) else {listener.stop();throw POSIXError(.EIO)}
        return listener
    }
}
