# A small GTK window for the agent-desktop integration test (roadmap 0.8 milestone 18): one button
# whose label changes when it is pressed, so a click through the accessibility tree is visible.
import gi

gi.require_version('Gtk', '3.0')
from gi.repository import Gtk  # noqa: E402

win = Gtk.Window(title='Docker Agent desktop fixture')
btn = Gtk.Button(label='Press me')
btn.connect('clicked', lambda b: b.set_label('Pressed'))
win.add(btn)
win.connect('destroy', Gtk.main_quit)
win.show_all()
Gtk.main()
