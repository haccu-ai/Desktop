"""Present an explicit desktop handoff or an owned browser window."""
import os
import sys
import time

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


def main(mode, target=None):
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
    if mode == "open":
        uri = Gio.File.new_for_commandline_arg(target).get_uri()
        context = display.get_app_launch_context() if display else None
        if context and display.__gtype__.name.endswith("X11Display"):
            context.set_timestamp(server_time())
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
