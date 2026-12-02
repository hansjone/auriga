Auriga DSH installer (linux-x64)

Unpack the tar.gz, then run:
  chmod +x install.sh
  ./install.sh

Options:
  --install-dir DIR          default: $XDG_OPT_HOME/auriga-desktop or ~/.local/opt/auriga-desktop
  --data-home DIR            default: $XDG_DATA_HOME/auriga-desktop/home or ~/.local/share/auriga-desktop/home
  --platform-origin URL
  --no-desktop-shortcut
  --no-shortcuts
  --autostart | --no-autostart

Upgrade: run a newer package's install.sh against the same --install-dir.
Rollback: <InstallDir>/bin/rollback.sh
Remove:   <InstallDir>/bin/uninstall.sh [--purge-data]

Based on the open-source DSH (MIT); see licenses/NOTICE.txt inside the package.
Without arguments, auriga-desktop starts the Linux tray supervisor (notify-send +
browser). Platform auth uses Unix-socket shell-auth. The package includes its
own Node and Python runtimes.

首次点击桌面入口后，等待默认浏览器打开本机 DSH 页面，再按页面提示登录平台。
再次点击入口可重新打开页面。系统需有 util-linux 提供的 flock，并配置 HTTP 默认浏览器。
浏览器通过 GIO 启动，也支持 xdg-utils 与 gtk-launch 的组合。
修复浏览器配置后可再次点击入口。

主目录允许组写入（例如 umask 0002）时，桌面使用登录会话创建的 /run/user/<UID>，该目录须由当前用户拥有且权限为 0700。若会话没有建立私有运行目录，请重新登录图形桌面，或由账户所有者执行 chmod go-w "$HOME" 后重试。卸载仍使用安装目录和数据目录的占用检查。
