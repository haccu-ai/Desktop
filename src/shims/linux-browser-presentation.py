"""Present an explicit desktop handoff or an owned browser window."""
import os
import sys
import time
from hashlib import sha256
from urllib.parse import parse_qs, urlsplit

import gi
gi.require_version("Gdk", "3.0")
from gi.repository import Gdk, Gio, GLib


def server_time():
    gi.require_version("GdkX11", "3.0")
    from gi.repository import GdkX11
    root = Gdk.get_default_root_window()
    root.set_events(root.get_events() | Gdk.EventMask.PROPERTY_CHANGE_MASK)
    return GdkX11.x11_get_server_time(root)


def focus_accessible_frame(pid, reclaim):
    gi.require_version("Atspi", "2.0")
    from gi.repository import Atspi
    Atspi.set_timeout(300, 500)
    desktop = Atspi.get_desktop(0)
    deadline = time.monotonic() + (2 if reclaim else 6)
    attempts = 0
    while desktop and time.monotonic() < deadline and os.path.isdir(f"/proc/{pid}"):
        for index in range(desktop.get_child_count()):
            app = desktop.get_child_at_index(index)
            if app and app.get_process_id() == pid:
                for slot in range(app.get_child_count()):
                    frame = app.get_child_at_index(slot)
                    if frame and frame.get_role() == Atspi.Role.FRAME:
                        if frame.get_state_set().contains(Atspi.StateType.ACTIVE):
                            return
                        if not reclaim:
                            if frame.grab_focus():
                                return
                        elif attempts < 2:
                            frame.grab_focus()
                            attempts += 1
        time.sleep(0.1)


def attempt(uri):
    # Pi validates OAuth. Match its state solely to identify the return tab.
    states = parse_qs(urlsplit(uri).query, keep_blank_values=True).get("state", [])
    if len(states) == 1 and states[0]:
        return sha256(states[0].encode()).hexdigest()

def birth(pid):
    with open('/proc/%d/stat' % pid, encoding='utf8') as stream:
        return int(stream.read().rsplit(')',1)[1].split()[19])

def browser_window(pid=None, classes=()):
    display = Gdk.Display.get_default()
    if not display or not display.__gtype__.name.endswith("X11Display"):
        raise ValueError("cannot establish browser ownership")
    gi.require_version("Wnck", "3.0")
    from gi.repository import Wnck
    screen = Wnck.Screen.get_default()
    screen.force_update()
    windows = [w for w in screen.get_windows()
               if w.get_window_type() == Wnck.WindowType.NORMAL
               and (w.get_pid() == pid if pid else (w.get_class_group_name() or "").lower() in classes)]
    if len(windows) > 1:
        raise ValueError("ambiguous browser ownership")
    return windows[0] if windows else None

def launch(context, uri):
    # Only expose the launch receipt. Never let browser output reach the pipe.
    result = os.dup(1)
    with open(os.devnull, 'wb') as sink:
        for fd in [1,2]:
            os.dup2(sink.fileno(), fd)
    launches = []
    existing = None
    def launched(context, app, data):
        if not app.equal(handler):
            return
        pid = data.unpack().get('pid')
        if isinstance(pid, int) and pid > 1:
            launches.append('%d:%d' % (pid, birth(pid)))
    handler = Gio.AppInfo.get_default_for_uri_scheme(urlsplit(uri).scheme)
    tag = attempt(uri)
    desktop = handler.get_id() if handler else None
    if context and tag and desktop in ('firefox.desktop', 'google-chrome.desktop',
                                       'chromium.desktop', 'chromium-browser.desktop', 'microsoft-edge.desktop'):
        try:
            classes = {desktop.removesuffix('.desktop'), (handler.get_startup_wm_class() or '').lower()}
            window = browser_window(classes=classes - {''})
            if window and window.is_minimized() and not (window.get_name() or "").startswith("Authentication successful"):
                pid = window.get_pid()
                existing = '%d:%d:%d' % (pid, birth(pid), window.get_xid())
            if not window:
                # Process-local only. Keep the user's normal AT-SPI connection
                # usable if Firefox stays open and a screen reader starts later.
                if desktop == 'firefox.desktop':
                    context.setenv('GNOME_ACCESSIBILITY', '1')
                context.connect('launched', launched)
        except (ValueError, OSError, ImportError, AttributeError, GLib.Error):
            pass
        handler.launch_uris([uri], context)
    else:
        Gio.AppInfo.launch_default_for_uri(uri, context)
    owner = existing or (launches[0] if len(launches) == 1 else None)
    os.write(result, ((owner + ':' + tag if owner else '-') + '\n').encode())
    os.close(result)

def retire(receipt):
    identity, tag = receipt.rsplit(':', 1)
    pid, start, *previous = map(int, identity.split(':'))
    try:
        if birth(pid) != start:
            return
    except OSError:
        return
    # Pi may finish the token exchange before Firefox paints the callback.
    # Wait only on the original active window. Never repeat a close action.
    deadline = time.monotonic() + 1.1
    window = browser_window(pid)
    if not window:
        return
    xid = previous[0] if previous else window.get_xid()
    while time.monotonic() < deadline:
        if (not window or window.get_xid() != xid or window.get_pid() != pid
                or not window.is_active() or birth(pid) != start):
            return
        if (window.get_name() or "").startswith("Authentication successful"):
            break
        time.sleep(0.06)
        loop = GLib.MainContext.default()
        while loop.pending():
            loop.iteration(False)
        window = browser_window(pid)
    else:
        return
    if (window.get_class_group_name() or '').lower() != 'firefox':
        # A forwarding launcher exits or has no window with its PID. Only
        # request a normal close on the new process's sole active window.
        if previous:
            window.minimize()
        else:
            window.close(server_time())
        Gdk.flush()
        return
    gi.require_version('Atspi','2.0')
    from gi.repository import Atspi as A
    A.set_timeout(300,400)
    def children(node):
        count = node.get_child_count()
        if not 0 <= count <= 256:
            raise ValueError('unavailable')
        for i in range(count):
            child=node.get_child_at_index(i)
            if child: yield child
    def find(node,role,depth=0):
        if depth>16: raise ValueError('depth')
        actual=node.get_role()
        if actual == role:
            yield node
        elif actual not in (A.Role.ENTRY,A.Role.PASSWORD_TEXT,A.Role.TEXT,A.Role.DOCUMENT_WEB):
            for child in children(node):
                yield from find(child,role,depth+1)
    def visible(node,state):
        return node.get_state_set().contains(state)
    apps = [app for app in children(A.get_desktop(0)) if app.get_process_id()==pid]
    # Existing Firefox can lack an accessibility tree. Restore only the
    # previous window state after verified login + active title transition.
    # Never act on a tab without matching its callback and state.
    if previous and not apps:
        window = browser_window(pid)
        if (window and window.get_xid()==xid and window.get_pid()==pid and birth(pid)==start
                and window.is_active() and (window.get_name() or "").startswith("Authentication successful")):
            window.minimize()
            Gdk.flush()
        return
    app, = apps
    def current():
        frame, = find(app,A.Role.FRAME)
        tabs = find(frame,A.Role.PAGE_TAB)
        tab, = (t for t in tabs if not previous or visible(t,A.StateType.SELECTED))
        if not visible(frame,A.StateType.ACTIVE) or not visible(tab,A.StateType.SELECTED):
            return
        doc, = [doc for doc in find(frame,A.Role.DOCUMENT_WEB) if visible(doc,A.StateType.SHOWING)]
        if tab.get_name()!='Authentication successful' or doc.get_name()!=tab.get_name():
            return
        uri = doc.get_document_attribute_value('DocURL') or ''
        if attempt(uri) != tag:
            return
        url = urlsplit(uri)
        if not (url.scheme=='http' and url.netloc in ('localhost:1455','127.0.0.1:1455') and url.path=='/auth/callback' and url.query):
            return
        if previous:
            return doc
        button, = [b for b in find(tab,A.Role.PUSH_BUTTON) if b.get_name()=='Close tab']
        return button
    button=current()
    if not button or (not previous and button.get_action_name(0) != "click"):
        return
    window = browser_window(pid)
    if (window and window.get_xid() == xid and window.get_pid() == pid
            and window.is_active() and birth(pid) == start and button == current()):
        if previous:
            window.minimize()
            Gdk.flush()
        else:
            button.do_action(0)

def main(mode, target=None):
    if mode == 'retire':
        return retire(target)

    display = Gdk.Display.get_default()
    if mode == "work-area":
        # GDK already maps the compositor's work area to application pixels.
        # Applying the monitor scale again would halve the size twice.
        if display:
            monitor = display.get_primary_monitor() or display.get_monitor(0)
            if monitor:
                area = monitor.get_workarea()
                print(area.x, area.y, area.width, area.height)
        return
    if mode == "reveal":
        uri = Gio.File.new_for_path(target).get_uri()
        Gio.bus_get_sync(Gio.BusType.SESSION, None).call_sync(
            "org.freedesktop.FileManager1", "/org/freedesktop/FileManager1",
            "org.freedesktop.FileManager1", "ShowItems",
            GLib.Variant("(ass)", ([uri], "")), None, Gio.DBusCallFlags.NONE, 8000, None)
        return
    if mode in ("open","login"):
        uri = Gio.File.new_for_commandline_arg(target).get_uri()
        context = display.get_app_launch_context() if display else None
        if context and display.__gtype__.name.endswith("X11Display"):
            context.set_timestamp(server_time())
        if mode=="login": return launch(context,uri)
        Gio.AppInfo.launch_default_for_uri(uri, context)
        return
    if mode not in ("present", "parent", "reclaim"):
        raise ValueError("Invalid desktop handoff")
    pid = int(target)
    if not display:
        return
    if not display.__gtype__.name.endswith("X11Display"):
        # The compositor controls activation. Ask the browser's own frame.
        if mode != "parent":
            focus_accessible_frame(pid, mode == "reclaim")
        return
    gi.require_version("Wnck", "3.0")
    from gi.repository import Wnck
    screen = Wnck.Screen.get_default()
    if mode == "parent":
        # Never raise a background browser or attach to another app.
        screen.force_update()
        window = screen.get_active_window()
        if window and window.get_pid() == pid and window.get_window_type() == Wnck.WindowType.NORMAL:
            print(window.get_xid(), server_time())
        return
    reclaim = mode == "reclaim"
    deadline = time.monotonic() + (2 if reclaim else 6)
    attempts = retry_at = 0
    original = target_xid = active_since = None
    while time.monotonic() < deadline and os.path.isdir(f"/proc/{pid}"):
        while GLib.MainContext.default().iteration(False):
            pass
        screen.force_update()
        for window in reversed(screen.get_windows_stacked()):
            if window.get_pid() == pid and window.get_window_type() == Wnck.WindowType.NORMAL:
                if not reclaim:
                    if window.is_active():
                        return
                    window.activate(server_time())
                    break
                # A late redirect can re-activate the external browser. Allow
                # one correction, never chase a switch to a different window.
                active = screen.get_active_window()
                if target_xid is None:
                    target_xid = window.get_xid()
                    original = active and active.get_xid()
                if window.get_xid() != target_xid:
                    continue
                now = time.monotonic()
                if window.is_active() and not window.is_minimized():
                    active_since = active_since or now
                    if now - active_since >= 0.4:
                        return
                    break
                if active and active.get_xid() not in (original, target_xid):
                    return
                active_since = None
                if attempts < 2 and now >= retry_at:
                    stamp = server_time()
                    if window.is_minimized():
                        window.unminimize(stamp)
                    window.activate(stamp)
                    attempts += 1
                    retry_at = now + 0.3
                break
        time.sleep(0.1)
    raise RuntimeError("Browser window did not become active")


if __name__ == "__main__":
    main(*sys.argv[1:])
