---
title: "从零写一个 GNOME Shell 扩展"
pubDate: 2026-06-02
author: "M1saK1"
category: "GNOME"
tags: ["GNOME"]
cover: "./msz.jpg"
---

第一次用 GNOME是在 Ubuntu 上。说实话我挺认同这种 UI 思路的，极简而专注，要什么自己加。习惯了这套快捷键之后操作也很顺。但Ubuntu是大便所以我扬掉了。但当时一直有个想法就是我想要桌面上常驻一块小面板，能看到今天的任务、能编辑、能加日程，最好还能同步 Google 日历。翻了半天 GNOME 扩展商店没有东西。后面又去试了 Conky（<https://github.com/brndnmtthws/conky>），但我完全不喜欢在终端里手搓配置文件那种感觉。我想要的是类似 Planify（<https://github.com/alainm23/planify>）那种带 GUI 的东西，但能浮在桌面上。

然后这事就一直搁着，直到今年在Fedora上，某天突然又想起来了。现在有各种AI工具写代码的摩擦比去年小太多了，于是花了大概一天把它搓了出来。

所以这篇文章就以这个 Task Dashboard 为例，介绍一下 GNOME Shell 扩展怎么写。(其实GJS一坨大便

项目地址：<https://github.com/Misaki14987/Task-Dashboard>

![Task Dashboard 效果演示](./image.png)

## GNOME 扩展基础

### GNOME 扩展是什么

GNOME Shell 扩展是一段运行在 GNOME Shell 进程里的 JavaScript 代码，通过 GJS 调用 GNOME 平台能力，使用 Shell 暴露的 UI 模块修改桌面行为。

跟普通应用相比，扩展有几个特点：

- 直接跑在 Shell 进程里，没有独立的进程边界
- UI 使用 St（GNOME Shell Toolkit），不是 GTK
- 改完代码需要重新加载 Shell 才能生效（至少要 disable/enable）
- 桌面用户能直接开关、配置

最简单的一个扩展只需要两个文件：`metadata.json` 和 `extension.js`。

### 入口与配置

`metadata.json` 描述扩展自身信息：

```json
{
  "uuid": "task-dashboard@misaki.local",
  "name": "Task Dashboard",
  "description": "Desktop-layer task dashboard with today's tasks, schedule, plans, and info blocks.",
  "shell-version": ["50"],
  "version": 1,
  "gettext-domain": "task-dashboard"
}
```

`uuid` 决定了扩展安装到哪个目录，格式推荐 `扩展名@域名`：

```
~/.local/share/gnome-shell/extensions/task-dashboard@misaki.local
```

`shell-version` 声明兼容的 GNOME Shell 版本号。版本对不上时 GNOME 会拒绝加载扩展。

`extension.js` 是入口，导出一个继承自 `Extension` 的类（下面略去了具体方法体）：

```js
import * as Main from "resource:///org/gnome/shell/ui/main.js";
import { Extension } from "resource:///org/gnome/shell/extensions/extension.js";

export default class TaskDashboardExtension extends Extension {
  enable() {
    this._indicator = new TaskDashboardIndicator(this);
    Main.panel.addToStatusArea(this.uuid, this._indicator, 1, "right");

    this._createDashboard();
    this._loadDataAndRender({ refreshCalendar: true });
    this._setupDataMonitor();
    this._setupLayoutSignals();
    this._scheduleCalendarRefresh();
  }

  disable() {
    this._calendarRefreshGeneration++;

    if (this._reloadTimeoutId) {
      GLib.source_remove(this._reloadTimeoutId);
      this._reloadTimeoutId = 0;
    }
    if (this._refreshTimeoutId) {
      GLib.source_remove(this._refreshTimeoutId);
      this._refreshTimeoutId = 0;
    }
    if (this._layoutChangedId) {
      Main.layoutManager.disconnect(this._layoutChangedId);
      this._layoutChangedId = 0;
    }
    if (this._dataMonitor) {
      if (this._monitorChangedId) {
        this._dataMonitor.disconnect(this._monitorChangedId);
        this._monitorChangedId = 0;
      }
      this._dataMonitor.cancel();
      this._dataMonitor = null;
    }

    this._dashboardActor?.destroy();
    this._dashboardActor = null;
    this._indicator?.destroy();
    this._indicator = null;
  }
}
```

`Main` 是从 `main.js` 引入的全局对象，用来挂顶栏入口、监听显示器变化和挂载桌面层组件。

### 生命周期

扩展的入口类实现两个方法：

- `enable()`：用户在 GNOME 扩展设置里开启扩展时调用
- `disable()`：关闭扩展时调用，必须清理 `enable()` 里创建的所有资源

`enable()` 里的典型工作：

1. 创建顶栏入口
2. 构建 UI Actor
3. 加载配置或数据
4. 注册 GObject 信号监听
5. 启动定时器
6. 监听文件变化

`disable()` 必须做反向操作：

1. 销毁 UI Actor
2. 移除 timeout
3. 断开 signal handler
4. 取消 file monitor
5. 解除事件订阅（以及废止在途异步回调，比如上面自增 `_calendarRefreshGeneration`）

**资源清理是 GNOME 扩展开发里最严肃的事**。扩展跑在 Shell 进程里，泄漏一个 signal handler、忘清一个 timeout，最终都会让整个桌面卡顿或崩溃。每次改完代码要 disable/enable 一次确认没有泄漏。(一坨石)

## UI 怎么写

### 常用 UI 模块与样式

GNOME Shell 的 UI 模块名都以 `St` 开头（GIR 命名空间 `gi://St`）

| 模块            | 作用          |
| --------------- | ------------- |
| `St.BoxLayout`  | 横向/纵向盒子 |
| `St.Label`      | 文本          |
| `St.Button`     | 按钮          |
| `St.Icon`       | 图标          |
| `St.Entry`      | 单行输入框    |
| `St.ScrollView` | 滚动容器      |
| `St.Clipboard`  | 剪贴板        |

需要复杂控件（文本编辑器、树形列表、富输入）时，Shell 侧做不了，要打开一个独立的 GTK 应用窗口。Task Dashboard 的任务/计划/日历源管理页面就是单独写的 GTK 4 脚本 `manager.js`，由扩展侧拉起子进程：

```js
openManager() {
  const managerPath = GLib.build_filenamev([
    this._extensionPath(),
    "manager.js",
  ]);
  Gio.Subprocess.new(["gjs", "-m", managerPath], Gio.SubprocessFlags.NONE);
}
```

样式通过 CSS 控制，扩展目录下放一个 `stylesheet.css` 即可（GNOME Shell 会自动加载，不需要在 `metadata.json` 里额外声明）：

```css
.task-dashboard-surface {
  padding: 14px;
  spacing: 14px;
  border-radius: 12px;
  background-color: rgba(36, 36, 42, 0.96);
  border: 1px solid rgba(255, 255, 255, 0.12);
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.28);
  color: #f4f4f5;
}
```

在代码里通过 `style_class` 绑定样式：

```js
this._contentBox = new St.BoxLayout({
  vertical: true,
  style_class: "task-dashboard-surface",
  x_expand: true,
});
```

### 顶栏入口

顶栏按钮的基类是 `PanelMenu.Button`，派生类需要用 `GObject.registerClass` 注册，在 `_init()` 里构造子项。常见模式是 Icon + Label 横向排列：

```js
import Clutter from "gi://Clutter";
import GObject from "gi://GObject";
import St from "gi://St";
import * as PanelMenu from "resource:///org/gnome/shell/ui/panelMenu.js";

const TaskDashboardIndicator = GObject.registerClass(
  class TaskDashboardIndicator extends PanelMenu.Button {
    _init(extension) {
      super._init(0.0, "Task Dashboard");

      const box = new St.BoxLayout({
        style_class: "panel-status-menu-box task-dashboard-panel-box",
        y_align: Clutter.ActorAlign.CENTER,
      });

      this._icon = new St.Icon({
        icon_name: "view-dashboard-symbolic",
        style_class: "system-status-icon",
      });
      this._label = new St.Label({
        text: "Task",
        y_align: Clutter.ActorAlign.CENTER,
        style_class: "task-dashboard-panel-label",
      });

      box.add_child(this._icon);
      box.add_child(this._label);
      this.add_child(box);
    }
  },
);
```

挂到顶栏用 `Main.panel.addToStatusArea()`：

```js
Main.panel.addToStatusArea(this.uuid, this._indicator, 1, "right");
```

参数分别是：扩展 uuid、按钮实例、位置索引、分区名（`"left"` / `"center"` / `"right"`）。

### 菜单项

按钮点开后是菜单。`PanelMenu.Button` 内部维护一个 `PopupMenu`，可以使用标准的 `PopupMenuItem`：

```js
import * as PopupMenu from "resource:///org/gnome/shell/ui/popupMenu.js";

this._openManagerItem = new PopupMenu.PopupMenuItem(extension.t("Open Manager"));
this._openManagerItem.connect("activate", () => extension.openManager());
this.menu.addMenuItem(this._openManagerItem);

this._refreshItem = new PopupMenu.PopupMenuItem(extension.t("Refresh Now"));
this._refreshItem.connect("activate", () => extension.refreshNow());
this.menu.addMenuItem(this._refreshItem);

this._collapseItem = new PopupMenu.PopupMenuItem(extension.t("Collapse Dashboard"));
this._collapseItem.connect("activate", () => extension.toggleCollapsed());
this.menu.addMenuItem(this._collapseItem);

this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());

// 不可点击的状态展示项，用 PopupBaseMenuItem 自定义内容
this._statusItem = new PopupMenu.PopupBaseMenuItem({
  reactive: false,
  can_focus: false,
});
this._statusLabel = new St.Label({
  text: extension.t("Calendar: Not synced"),
  style_class: "task-dashboard-menu-status",
});
this._statusItem.add_child(this._statusLabel);
this.menu.addMenuItem(this._statusItem);
```

菜单项需要响应点击就监听 `activate` 信号，需要不可交互或复杂内容就用 `PopupBaseMenuItem`。

### 桌面层 UI

除了顶栏入口和菜单，扩展还可以在桌面上添加 Actor。常见做法是用 `Main.layoutManager.addChrome()`，但那样会盖在普通窗口上面。Task Dashboard 要的是沉在窗口后面的桌面层面板，所以优先挂进 `Main.layoutManager._backgroundGroup`，拿不到再退回 `Main.uiGroup` 并压到 `global.window_group` 下方：

```js
_createDashboard() {
  this._dashboardActor = new St.BoxLayout({
    vertical: true,
    reactive: true,
    can_focus: true,
    style_class: "task-dashboard-root",
  });

  this._dashboardActor.set_width(DASHBOARD_WIDTH);

  const backgroundGroup = Main.layoutManager._backgroundGroup;
  if (backgroundGroup) {
    backgroundGroup.add_child(this._dashboardActor);
  } else {
    Main.uiGroup.add_child(this._dashboardActor);
    if (global.window_group)
      Main.uiGroup.set_child_below_sibling(
        this._dashboardActor,
        global.window_group,
      );
    else this._dashboardActor.lower_bottom();
  }

  this._positionDashboard();
}
```

桌面层 Actor 的位置、尺寸都需要自己算——还要监听 `Main.layoutManager` 的 `monitors-changed` 信号，屏幕切换时重新靠右定位：

```js
_positionDashboard() {
  if (!this._dashboardActor) return;

  const monitor = Main.layoutManager.primaryMonitor ??
    Main.layoutManager.monitors?.[0] ?? {
      x: 0,
      y: 0,
      width: global.stage.width,
      height: global.stage.height,
    };

  const width = this._collapsed ? COLLAPSED_WIDTH : DASHBOARD_WIDTH;
  const height = this._collapsed ? 250 : this._maxDashboardHeight();
  const x = monitor.x + monitor.width - width - EDGE_MARGIN;
  const y = monitor.y + Math.max(72, Math.round((monitor.height - height) / 2));

  this._dashboardActor.set_position(x, y);
}
```

## 数据持久化与刷新

### 本地数据

扩展和独立的 GTK 管理端共用 `~/.config/task-dashboard/data.json`。`dataStore.js` 写入时不是直接覆写原文件，而是先写临时文件、设 `0o600` 权限，再通过 `Gio.File.move()` 原子替换，防止另一边读到写了一半的残缺 JSON：

```js
function atomicWriteJson(path, data) {
  const temporaryPath = `${path}.tmp.${GLib.uuid_string_random()}`;
  const text = `${JSON.stringify(data, null, 2)}\n`;

  try {
    GLib.file_set_contents(temporaryPath, text);
    chmodPath(temporaryPath, 0o600);

    const temporaryFile = Gio.File.new_for_path(temporaryPath);
    const destinationFile = Gio.File.new_for_path(path);
    temporaryFile.move(
      destinationFile,
      Gio.FileCopyFlags.OVERWRITE,
      null,
      null,
    );
  } catch (error) {
    if (pathExists(temporaryPath)) GLib.unlink(temporaryPath);
    throw error;
  }
}
```

读取时需要兜底：文件不存在、JSON 损坏、字段缺失都要处理，否则用户遇到一次坏数据，Shell 就崩一次。`loadData()` 里 `JSON.parse` 失败时会先把坏文件备份到缓存目录，再回退默认结构：

```js
let raw;
try {
  raw = JSON.parse(text);
} catch (error) {
  backupExistingData("invalid");
  const data = createDefaultData();
  saveData(data, { backup: false });
  return data;
}
```

### 定时刷新

按秒计时的定时器用 `GLib.timeout_add_seconds()`（这里默认 15 分钟刷新一次日历）：

```js
_scheduleCalendarRefresh() {
  if (this._refreshTimeoutId) {
    GLib.source_remove(this._refreshTimeoutId);
    this._refreshTimeoutId = 0;
  }

  const configuredMinutes = Number(this._data?.settings?.refresh_minutes);
  const refreshMinutes =
    Number.isFinite(configuredMinutes) && configuredMinutes > 0
      ? configuredMinutes
      : DEFAULT_REFRESH_MINUTES;

  this._refreshTimeoutId = GLib.timeout_add_seconds(
    GLib.PRIORITY_DEFAULT,
    Math.round(refreshMinutes * 60),
    () => {
      this._loadDataAndRender({ refreshCalendar: false });
      this._refreshCalendar({ manual: false });
      return GLib.SOURCE_CONTINUE;
    },
  );
}
```

`disable()` 里移除：

```js
if (this._refreshTimeoutId) {
  GLib.source_remove(this._refreshTimeoutId);
  this._refreshTimeoutId = 0;
}
```

时间间隔不要太短。Shell 进程里跑密集的逻辑会让整个桌面卡顿。

### 文件监听

因为上面用的是临时文件 `move` 原子替换，直接监听单个文件在替换一次后容易丢事件，所以这里监听的是父目录 `directory.monitor_directory()`，再按文件名过滤并做 250ms 防抖：

```js
_setupDataMonitor() {
  const dataPath = this._dataFilePath();
  if (!dataPath) return;

  const dataDir = GLib.path_get_dirname(dataPath);
  const dataBaseName = GLib.path_get_basename(dataPath);

  const directory = Gio.File.new_for_path(dataDir);
  this._dataMonitor = directory.monitor_directory(
    Gio.FileMonitorFlags.NONE,
    null,
  );
  this._monitorChangedId = this._dataMonitor.connect(
    "changed",
    (_monitor, file, _otherFile, eventType) => {
      if (!file || file.get_basename() !== dataBaseName) return;

      if (
        [
          Gio.FileMonitorEvent.CHANGED,
          Gio.FileMonitorEvent.CHANGES_DONE_HINT,
          Gio.FileMonitorEvent.CREATED,
          Gio.FileMonitorEvent.DELETED,
          Gio.FileMonitorEvent.MOVED_IN,
          Gio.FileMonitorEvent.MOVED_OUT,
        ].includes(eventType)
      ) {
        this._queueReload();
      }
    },
  );
}

_queueReload() {
  if (this._reloadTimeoutId) GLib.source_remove(this._reloadTimeoutId);

  this._reloadTimeoutId = GLib.timeout_add(
    GLib.PRIORITY_DEFAULT,
    RELOAD_DEBOUNCE_MS,
    () => {
      this._reloadTimeoutId = 0;
      this._loadDataAndRender({ refreshCalendar: true });
      return GLib.SOURCE_REMOVE;
    },
  );
}
```

清理：

```js
this._dataMonitor.disconnect(this._monitorChangedId);
this._dataMonitor.cancel();
```

## 调试与安装

### 调试

GNOME 扩展的调试方式跟 Web 开发完全不同。反正让Agent做吧）

**查看日志**：

```bash
journalctl --user -f /usr/bin/gnome-shell
```

`log()` 和 `logError()` 的输出会出现在这里。

**重载扩展**：

```bash
gnome-extensions disable task-dashboard@misaki.local
gnome-extensions enable task-dashboard@misaki.local
```

**查看扩展状态**：

```bash
gnome-extensions info task-dashboard@misaki.local
```

**列出已安装扩展**：

```bash
gnome-extensions list --enabled
```

**Looking Glass**：按下 `Alt + F2` 输入 `lg` 回车，可以打开 GNOME 内部的 JavaScript 控制台和 inspector。能直接看 Main 的状态、执行 JS、临时调用扩展方法。调试 UI 问题时会用到。

修改 `extension.js` 后不会自动生效——`disable` 再 `enable` 是最低成本的迭代方式，复杂场景下需要重启 Shell（X11 下可以按 `Alt + F2` 输入 `r`；Wayland 下不支持原地重启，需要注销重新登录，或开发时用 `dbus-run-session -- gnome-shell --nested --wayland` 开嵌套会话测）。

### 安装与分发

开发时直接放到扩展目录：

```
~/.local/share/gnome-shell/extensions/task-dashboard@misaki.local/
├── metadata.json
├── extension.js
├── manager.js
├── dataStore.js
├── calendar.js
├── locale.js
└── stylesheet.css
```

另外如果只做简单开关配置，也可以写一个 `prefs.js`（GNOME 扩展设置里会出现“设置”按钮）；这里因为配置和管理内容多，直接拆成了独立的 GTK 4 窗口 `manager.js`。

然后我还没分发,后面有空了再

> 是谁在喜欢Gnome？哦是我（后面换笔记本还是用Hyprland吧
