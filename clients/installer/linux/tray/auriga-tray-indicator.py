#!/usr/bin/env python3
"""
Native Linux system tray indicator helper for Auriga Desktop.
Communicates with auriga-desktop-tray.mjs over stdin/stdout JSON lines.

Backend priority:
  1. GTK3 + AyatanaAppIndicator3 (GNOME AppIndicator / KDE / XFCE / Waybar SNI)
  2. GTK3 + AppIndicator3 (legacy Ubuntu/Debian SNI)
  3. PyQt6 / PyQt5 QSystemTrayIcon (KDE Plasma / Qt desktops)
  4. GTK3 Gtk.StatusIcon (classic X11 system tray)

Exits cleanly with {"event":"unavailable"} when no graphical session or tray
toolkit is present so the Node controller degrades to notify-send silently.
"""
import json
import os
import signal
import sys
import threading


def emit(payload):
    try:
        sys.stdout.write(json.dumps(payload, ensure_ascii=False) + "\n")
        sys.stdout.flush()
    except BrokenPipeError:
        os._exit(0)
    except Exception:
        pass


def has_display():
    return bool(os.environ.get("DISPLAY") or os.environ.get("WAYLAND_DISPLAY"))


def themed_icon(path, dark):
    if dark and path and os.path.basename(path) == "auriga.png":
        white = os.path.join(os.path.dirname(path), "auriga-white.png")
        if os.path.isfile(white):
            return white
    return path


def bind_gtk_icon(Gtk, path, display):
    settings = Gtk.Settings.get_default()
    probe = Gtk.Label()

    def refresh(new_path=None):
        nonlocal path
        if new_path and os.path.isfile(new_path):
            path = new_path
        if not path or not os.path.isfile(path):
            return
        found, color = probe.get_style_context().lookup_color("theme_bg_color")
        if found:
            dark = (0.299 * color.red + 0.587 * color.green + 0.114 * color.blue) < 0.5
        else:
            dark = settings.get_property("gtk-application-prefer-dark-theme") or (
                "dark" in (settings.get_property("gtk-theme-name") or "").lower()
            )
        display(themed_icon(path, dark))

    for prop in ("gtk-theme-name", "gtk-application-prefer-dark-theme"):
        settings.connect("notify::" + prop, lambda *_: refresh())
    refresh()
    return refresh


def run_gtk_appindicator(indicator_mod_name, icon_path):
    import gi

    gi.require_version("Gtk", "3.0")
    gi.require_version(indicator_mod_name, "0.1")
    from gi.repository import GLib, Gtk

    if indicator_mod_name == "AyatanaAppIndicator3":
        from gi.repository import AyatanaAppIndicator3 as AppIndicator
    else:
        from gi.repository import AppIndicator3 as AppIndicator

    icon_name = (
        icon_path
        if icon_path and os.path.isfile(icon_path)
        else "application-x-executable"
    )
    indicator = AppIndicator.Indicator.new(
        "auriga-desktop",
        icon_name,
        AppIndicator.IndicatorCategory.APPLICATION_STATUS,
    )
    indicator.set_status(AppIndicator.IndicatorStatus.ACTIVE)
    indicator.set_title("Auriga DSH")
    refresh_icon = bind_gtk_icon(
        Gtk, icon_path, lambda path: indicator.set_icon_full(path, "Auriga DSH")
    )

    def build_gtk_menu(items):
        menu = Gtk.Menu()
        for item in items:
            if not item.get("visible", True):
                continue
            if item.get("type") == "separator":
                menu.append(Gtk.SeparatorMenuItem())
                continue
            label = str(item.get("label") or "")
            if item.get("submenu") is not None:
                mi = Gtk.MenuItem(label=label)
                mi.set_sensitive(bool(item.get("enabled", True)))
                mi.set_submenu(build_gtk_menu(item["submenu"]))
                menu.append(mi)
                continue
            if "checked" in item and item["checked"] is not None:
                mi = Gtk.CheckMenuItem(label=label)
                mi.set_active(bool(item["checked"]))
            else:
                mi = Gtk.MenuItem(label=label)
                if item.get("bold"):
                    child = mi.get_child()
                    if isinstance(child, Gtk.Label):
                        child.set_markup(
                            "<b>" + GLib.markup_escape_text(label) + "</b>"
                        )
            mi.set_sensitive(bool(item.get("enabled", True)))
            action_id = item.get("id")
            if action_id:
                mi.connect("activate", lambda _w, aid=action_id: emit({"event": "action", "id": aid}))
            menu.append(mi)
        menu.show_all()
        return menu

    def apply_state(state):
        refresh_icon(state.get("icon"))
        tooltip = state.get("tooltip")
        if tooltip:
            indicator.set_title(str(tooltip))
        menu_items = state.get("menu")
        if isinstance(menu_items, list):
            indicator.set_menu(build_gtk_menu(menu_items))
        return False

    def reader():
        for raw in sys.stdin:
            line = raw.strip()
            if not line:
                continue
            try:
                msg = json.loads(line)
            except Exception:
                continue
            if msg.get("type") == "state":
                GLib.idle_add(apply_state, msg)
            elif msg.get("type") == "quit":
                GLib.idle_add(Gtk.main_quit)
                return
        GLib.idle_add(Gtk.main_quit)

    signal.signal(signal.SIGTERM, lambda *_: GLib.idle_add(Gtk.main_quit))
    signal.signal(signal.SIGINT, lambda *_: GLib.idle_add(Gtk.main_quit))
    threading.Thread(target=reader, daemon=True).start()
    emit({"event": "ready", "backend": indicator_mod_name})
    Gtk.main()


def run_qt_tray(qt_version, icon_path):
    if qt_version == 6:
        from PyQt6.QtCore import QObject, pyqtSignal
        from PyQt6.QtGui import QAction, QFont, QIcon
        from PyQt6.QtWidgets import QApplication, QMenu, QSystemTrayIcon
    else:
        from PyQt5.QtCore import QObject, pyqtSignal
        from PyQt5.QtGui import QFont, QIcon
        from PyQt5.QtWidgets import QAction, QApplication, QMenu, QSystemTrayIcon

    app = QApplication([sys.argv[0]])
    app.setQuitOnLastWindowClosed(False)
    if not QSystemTrayIcon.isSystemTrayAvailable():
        raise RuntimeError("qt_tray_unavailable")

    icon = QIcon(icon_path) if icon_path and os.path.isfile(icon_path) else QIcon.fromTheme("application-x-executable")
    tray = QSystemTrayIcon(icon)
    tray.setToolTip("Auriga DSH")

    def refresh_icon(new_path=None):
        nonlocal icon_path
        if new_path and os.path.isfile(new_path):
            icon_path = new_path
        if icon_path and os.path.isfile(icon_path):
            dark = app.palette().window().color().lightness() < 128
            tray.setIcon(QIcon(themed_icon(icon_path, dark)))

    app.paletteChanged.connect(lambda *_: refresh_icon())
    refresh_icon()

    class Bridge(QObject):
        state_received = pyqtSignal(dict)
        quit_received = pyqtSignal()

    bridge = Bridge()
    current_menu = [None]

    def build_qt_menu(items, parent=None):
        menu = QMenu(parent)
        for item in items:
            if not item.get("visible", True):
                continue
            if item.get("type") == "separator":
                menu.addSeparator()
                continue
            label = str(item.get("label") or "")
            if item.get("submenu") is not None:
                sub = build_qt_menu(item["submenu"], menu)
                sub.setTitle(label)
                sub.setEnabled(bool(item.get("enabled", True)))
                menu.addMenu(sub)
                continue
            act = QAction(label, menu)
            act.setEnabled(bool(item.get("enabled", True)))
            if "checked" in item and item["checked"] is not None:
                act.setCheckable(True)
                act.setChecked(bool(item["checked"]))
            if item.get("bold"):
                font = QFont(act.font())
                font.setBold(True)
                act.setFont(font)
            action_id = item.get("id")
            if action_id:
                act.triggered.connect(lambda _c=False, aid=action_id: emit({"event": "action", "id": aid}))
            menu.addAction(act)
        return menu

    def apply_state(state):
        refresh_icon(state.get("icon"))
        tooltip = state.get("tooltip")
        if tooltip:
            tray.setToolTip(str(tooltip))
        menu_items = state.get("menu")
        if isinstance(menu_items, list):
            old = current_menu[0]
            new_menu = build_qt_menu(menu_items)
            current_menu[0] = new_menu
            tray.setContextMenu(new_menu)
            if old is not None:
                old.deleteLater()

    def on_activated(reason):
        trigger = (
            QSystemTrayIcon.ActivationReason.Trigger
            if qt_version == 6
            else QSystemTrayIcon.Trigger
        )
        double_click = (
            QSystemTrayIcon.ActivationReason.DoubleClick
            if qt_version == 6
            else QSystemTrayIcon.DoubleClick
        )
        if reason in (trigger, double_click):
            emit({"event": "action", "id": "open"})

    bridge.state_received.connect(apply_state)
    bridge.quit_received.connect(app.quit)
    tray.activated.connect(on_activated)
    tray.show()

    def reader():
        for raw in sys.stdin:
            line = raw.strip()
            if not line:
                continue
            try:
                msg = json.loads(line)
            except Exception:
                continue
            if msg.get("type") == "state":
                bridge.state_received.emit(msg)
            elif msg.get("type") == "quit":
                bridge.quit_received.emit()
                return
        bridge.quit_received.emit()

    signal.signal(signal.SIGTERM, lambda *_: bridge.quit_received.emit())
    signal.signal(signal.SIGINT, lambda *_: bridge.quit_received.emit())
    threading.Thread(target=reader, daemon=True).start()
    emit({"event": "ready", "backend": f"PyQt{qt_version}"})
    app.exec() if qt_version == 6 else app.exec_()


def run_gtk_status_icon(icon_path):
    import gi

    gi.require_version("Gtk", "3.0")
    from gi.repository import GLib, Gtk

    status_icon = Gtk.StatusIcon()
    if not icon_path or not os.path.isfile(icon_path):
        status_icon.set_from_icon_name("application-x-executable")
    refresh_icon = bind_gtk_icon(Gtk, icon_path, status_icon.set_from_file)
    status_icon.set_tooltip_text("Auriga DSH")
    status_icon.set_visible(True)
    current_menu = [Gtk.Menu()]

    def build_gtk_menu(items):
        menu = Gtk.Menu()
        for item in items:
            if not item.get("visible", True):
                continue
            if item.get("type") == "separator":
                menu.append(Gtk.SeparatorMenuItem())
                continue
            label = str(item.get("label") or "")
            if item.get("submenu") is not None:
                mi = Gtk.MenuItem(label=label)
                mi.set_sensitive(bool(item.get("enabled", True)))
                mi.set_submenu(build_gtk_menu(item["submenu"]))
                menu.append(mi)
                continue
            if "checked" in item and item["checked"] is not None:
                mi = Gtk.CheckMenuItem(label=label)
                mi.set_active(bool(item["checked"]))
            else:
                mi = Gtk.MenuItem(label=label)
                if item.get("bold"):
                    child = mi.get_child()
                    if isinstance(child, Gtk.Label):
                        child.set_markup(
                            "<b>" + GLib.markup_escape_text(label) + "</b>"
                        )
            mi.set_sensitive(bool(item.get("enabled", True)))
            action_id = item.get("id")
            if action_id:
                mi.connect("activate", lambda _w, aid=action_id: emit({"event": "action", "id": aid}))
            menu.append(mi)
        menu.show_all()
        return menu

    def apply_state(state):
        refresh_icon(state.get("icon"))
        tooltip = state.get("tooltip")
        if tooltip:
            status_icon.set_tooltip_text(str(tooltip))
        menu_items = state.get("menu")
        if isinstance(menu_items, list):
            current_menu[0] = build_gtk_menu(menu_items)
        return False

    def on_popup(_icon, button, activate_time):
        current_menu[0].popup(
            None, None, Gtk.StatusIcon.position_menu, status_icon, button, activate_time
        )

    status_icon.connect("activate", lambda _icon: emit({"event": "action", "id": "open"}))
    status_icon.connect("popup-menu", on_popup)

    def reader():
        for raw in sys.stdin:
            line = raw.strip()
            if not line:
                continue
            try:
                msg = json.loads(line)
            except Exception:
                continue
            if msg.get("type") == "state":
                GLib.idle_add(apply_state, msg)
            elif msg.get("type") == "quit":
                GLib.idle_add(Gtk.main_quit)
                return
        GLib.idle_add(Gtk.main_quit)

    signal.signal(signal.SIGTERM, lambda *_: GLib.idle_add(Gtk.main_quit))
    signal.signal(signal.SIGINT, lambda *_: GLib.idle_add(Gtk.main_quit))
    threading.Thread(target=reader, daemon=True).start()
    emit({"event": "ready", "backend": "GtkStatusIcon"})
    Gtk.main()


def main():
    icon_path = sys.argv[1] if len(sys.argv) > 1 else ""
    if not has_display():
        emit({"event": "unavailable", "reason": "no_display"})
        return 0

    backends = [
        ("AyatanaAppIndicator3", lambda: run_gtk_appindicator("AyatanaAppIndicator3", icon_path)),
        ("AppIndicator3", lambda: run_gtk_appindicator("AppIndicator3", icon_path)),
        ("PyQt6", lambda: run_qt_tray(6, icon_path)),
        ("PyQt5", lambda: run_qt_tray(5, icon_path)),
        ("GtkStatusIcon", lambda: run_gtk_status_icon(icon_path)),
    ]
    errors = []
    for name, runner in backends:
        try:
            runner()
            return 0
        except Exception as exc:
            errors.append(f"{name}:{exc.__class__.__name__}")
    emit({"event": "unavailable", "reason": ",".join(errors)})
    return 0


if __name__ == "__main__":
    sys.exit(main())
