"""Passive native counterpart of UI Style Central's .mira-dialog--loading."""
import math
import os
import sys
import gi

gi.require_version("Gtk", "3.0")
gi.require_version("Gdk", "3.0")
gi.require_version("GdkPixbuf", "2.0")
from gi.repository import Gdk, GdkPixbuf, GLib, Gtk

window = Gtk.Window(title="HACCU Desktop")
window.set_decorated(False)
window.set_accept_focus(False)
window.set_focus_on_map(False)
window.set_skip_taskbar_hint(True)
window.set_skip_pager_hint(True)
window.set_resizable(False)
window.set_position(Gtk.WindowPosition.CENTER)
window.set_type_hint(Gdk.WindowTypeHint.SPLASHSCREEN)
screen = window.get_screen()
visual = screen.get_rgba_visual()
if visual and screen.is_composited():
    window.set_visual(visual)
    window.set_app_paintable(True)
window.set_name("haccu-start")
panel = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=12)
panel.set_name("loading")
css = Gtk.CssProvider()
css.load_from_data(b"""
#haccu-start { background: transparent; }
#loading { padding: 21px 27px; border-radius: 12px;
 background: #181818; color: #f5f5f5;
 border: 1px solid alpha(#f5f5f5, 0.20); }
#loading label, #loading spinner { color: #f5f5f5; }
#loading image { background: #262626; padding: 8px; border-radius: 14px; }
#loading label { font-size: 16px; }
""")
Gtk.StyleContext.add_provider_for_screen(screen, css, Gtk.STYLE_PROVIDER_PRIORITY_APPLICATION)
try:
    # Installed product icon: <install>/src/branding/app-192.png beside src/shims.
    logo = GdkPixbuf.Pixbuf.new_from_file_at_size(
        os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "branding", "app-192.png"), 48, 48)
    mark = Gtk.Image.new_from_pixbuf(logo)
    mark.set_halign(Gtk.Align.CENTER)
    panel.add(mark)
except GLib.Error:
    pass
label = Gtk.Label(label=sys.argv[1])
panel.add(label)
spinner = Gtk.Spinner()
spinner.set_size_request(22, 22)
spinner.set_halign(Gtk.Align.CENTER)
spinner.start()
panel.add(spinner)
window.add(panel)

pulse_started = GLib.get_monotonic_time()


def pulse():
    phase = (GLib.get_monotonic_time() - pulse_started) / 1400000.0
    label.set_opacity(0.725 + 0.275 * math.cos(phase * math.pi))
    return True


if Gtk.Settings.get_default().get_property("gtk-enable-animations"):
    GLib.timeout_add(50, pulse)
window.connect("destroy", Gtk.main_quit)


def closed(*_):
    Gtk.main_quit()
    return False


GLib.io_add_watch(sys.stdin, GLib.IOCondition.HUP | GLib.IOCondition.ERR, closed)
window.show_all()
Gtk.main()
