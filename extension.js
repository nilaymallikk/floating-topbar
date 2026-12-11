import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Gvc from 'gi://Gvc';
import NM from 'gi://NM';
import Pango from 'gi://Pango';
import St from 'gi://St';
import UPowerGlib from 'gi://UPowerGlib';

import {Extension, InjectionManager} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as Panel from 'resource:///org/gnome/shell/ui/panel.js';
import * as Volume from 'resource:///org/gnome/shell/ui/status/volume.js';

import {
    compactClockText,
    computeNextDenseState,
    computePanelBoxesLayout,
} from './layoutHelper.js';
import {buildPanelStylesheet} from './styleBuilder.js';

function replaceFileBytesAsync(file, bytes, cancellable) {
    return new Promise((resolve, reject) => {
        file.replace_contents_bytes_async(
            bytes,
            null,
            false,
            Gio.FileCreateFlags.REPLACE_DESTINATION,
            cancellable,
            (source, res) => {
                try {
                    resolve(source.replace_contents_finish(res));
                } catch (e) {
                    reject(e);
                }
            },
        );
    });
}

function deleteFileAsync(file) {
    return new Promise((resolve, reject) => {
        file.delete_async(GLib.PRIORITY_DEFAULT, null, (source, res) => {
            try {
                resolve(source.delete_finish(res));
            } catch (e) {
                reject(e);
            }
        });
    });
}

function createNmClientAsync(cancellable) {
    return new Promise((resolve, reject) => {
        NM.Client.new_async(cancellable, (_source, res) => {
            try {
                resolve(NM.Client.new_finish(res));
            } catch (e) {
                reject(e);
            }
        });
    });
}

export default class FloatingTopBarExtension extends Extension {
    enable() {
        this._settings = this.getSettings();
        this._settingsSignal = 0;
        this._themeContext = null;
        this._themeChangedSignal = 0;
        this._loadedTheme = null;
        this._customStyleFile = null;
        this._styleFileName = `floating-topbar-${GLib.get_monotonic_time()}.css`;
        this._styleCancellable = null;
        this._styleWritePromise = null;
        this._lastStyleCss = null;

        this._volLabel = null;
        this._wifiLabel = null;
        this._btLabel = null;

        this._volOutput = null;
        this._volStream = null;
        this._volStreamSignals = [];
        this._volControl = null;
        this._volControlSignals = [];
        this._volIconSignal = 0;

        this._netIndicator = null;
        this._nmCancellable = null;
        this._nmClient = null;
        this._nmSignals = [];
        this._wifiDevice = null;
        this._wifiDeviceSignal = 0;
        this._wifiAp = null;
        this._wifiApSignal = 0;
        this._netIconSignals = [];

        this._btIndicator = null;
        this._btIconSignal = 0;
        this._btClientSignal = 0;
        this._upClient = null;
        this._upClientSignals = [];
        this._upDevSignals = [];

        this._injectionManager = new InjectionManager();
        this._responsiveActive = false;
        this._isDense = false;
        this._denseIdleId = 0;
        this._pendingDense = false;

        this._dateMenu = null;
        this._clockDisplay = null;
        this._clockTextSignal = 0;
        this._clockDisplayDestroySignal = 0;
        this._clockParentSignal = 0;
        this._clockParentDestroySignal = 0;
        this._indicatorPad = null;
        this._indicatorPadSignal = 0;
        this._indicatorPadDestroySignal = 0;
        this._syncingClockText = false;
        this._syncingIndicatorPad = false;

        this._batteryLabel = null;
        this._batteryLabelDestroySignal = 0;
        this._savedBatteryEllipsize = null;

        this._retrySourceId = 0;
        this._retryCount = 0;

        this._settingsSignal = this._settings.connect('changed', () => this._onSettingsChanged());
        this._themeContext = St.ThemeContext.get_for_stage(global.stage);
        this._themeChangedSignal = this._themeContext.connect('changed', () => {
            const theme = this._themeContext?.get_theme();
            if (theme && theme !== this._loadedTheme)
                this._applyPanelStyle(true);
        });

        Main.panel?.add_style_class_name('floating-topbar-styled');
        this._applyPanelStyle(true);
        this._attachDateMenu();
        this._attachQuickSettingsLabels();
        this._syncLayoutMode();
    }

    disable() {
        if (this._retrySourceId) {
            GLib.Source.remove(this._retrySourceId);
            this._retrySourceId = 0;
        }
        this._retryCount = 0;

        if (this._injectionManager) {
            this._injectionManager.clear();
            this._injectionManager = null;
        }
        this._cancelPendingDenseUpdate();
        this._pendingDense = false;
        this._responsiveActive = false;
        this._isDense = false;

        if (this._settings && this._settingsSignal) {
            this._settings.disconnect(this._settingsSignal);
            this._settingsSignal = 0;
        }
        this._settings = null;

        if (this._themeContext && this._themeChangedSignal) {
            this._themeContext.disconnect(this._themeChangedSignal);
            this._themeChangedSignal = 0;
        }

        if (Main.panel) {
            Main.panel.remove_style_class_name('floating-topbar-styled');
            for (const cls of [
                'floating-topbar-compact',
                'floating-topbar-ultra',
                'floating-topbar-compact-clock',
                'floating-topbar-dense',
            ]) {
                Main.panel.remove_style_class_name(cls);
            }
        }
        this._unloadPanelStylesheet();
        this._themeContext = null;

        this._restoreBatteryEllipsize();
        this._detachDateMenu();
        this._syncingClockText = false;
        this._syncingIndicatorPad = false;
        this._detachVolume();
        this._detachWifi();
        this._detachBluetooth();
        Main.panel?.queue_relayout();
    }

    _onSettingsChanged() {
        this._applyPanelStyle(false);
        this._syncLayoutMode();
        this._syncVolume();
        this._syncWifi();
        this._syncBluetooth();
    }

    _getCustomStyleFile() {
        if (!this._customStyleFile) {
            const runtimeDir = GLib.get_user_runtime_dir();
            if (!GLib.file_test(runtimeDir, GLib.FileTest.IS_DIR))
                GLib.mkdir_with_parents(runtimeDir, 0o700);
            const path = GLib.build_filenamev([runtimeDir, this._styleFileName]);
            this._customStyleFile = Gio.File.new_for_path(path);
        }
        return this._customStyleFile;
    }

    async _applyPanelStyle(force = false) {
        if (!this._settings || !this._themeContext)
            return;

        const theme = this._themeContext.get_theme();
        if (!theme)
            return;

        const css = buildPanelStylesheet({
            backgroundColor: this._settings.get_string('background-color'),
            backgroundOpacity: this._settings.get_int('background-opacity'),
            overviewOpacity: this._settings.get_int('overview-opacity'),
            borderColor: this._settings.get_string('border-color'),
            borderThickness: this._settings.get_int('border-thickness'),
            textColor: this._settings.get_string('text-color'),
            borderRadius: this._settings.get_int('border-radius'),
            panelHeight: this._settings.get_int('panel-height'),
            marginVertical: this._settings.get_int('margin-vertical'),
            marginHorizontal: this._settings.get_int('margin-horizontal'),
        });

        if (!force && css === this._lastStyleCss && theme === this._loadedTheme && !this._styleCancellable)
            return;

        if (this._styleCancellable) {
            this._styleCancellable.cancel();
            this._styleCancellable = null;
        }

        const cancellable = new Gio.Cancellable();
        this._styleCancellable = cancellable;
        const file = this._getCustomStyleFile();
        const bytes = new GLib.Bytes(new TextEncoder().encode(css));

        // Write dynamic stylesheet asynchronously to user runtime dir so other
        // extensions clearing Main.panel.style (e.g. dash2dock-lite) cannot wipe it.
        const writePromise = replaceFileBytesAsync(file, bytes, cancellable);
        this._styleWritePromise = writePromise;

        try {
            await writePromise;
        } catch (e) {
            if (!e.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                console.error(e, 'FloatingTopBar: failed to write custom stylesheet');
            return;
        } finally {
            if (this._styleCancellable === cancellable)
                this._styleCancellable = null;
            if (this._styleWritePromise === writePromise)
                this._styleWritePromise = null;
        }

        if (!this._settings || !this._themeContext || cancellable.is_cancelled())
            return;

        const currentTheme = this._themeContext.get_theme();
        if (!currentTheme)
            return;

        if (this._loadedTheme)
            this._loadedTheme.unload_stylesheet(file);

        try {
            currentTheme.load_stylesheet(file);
            this._loadedTheme = currentTheme;
            this._lastStyleCss = css;
        } catch (e) {
            console.error(e, 'FloatingTopBar: failed to load custom stylesheet');
        }
    }

    _unloadPanelStylesheet() {
        if (this._styleCancellable) {
            this._styleCancellable.cancel();
            this._styleCancellable = null;
        }

        const file = this._customStyleFile;
        const writePromise = this._styleWritePromise;
        if (this._loadedTheme && file)
            this._loadedTheme.unload_stylesheet(file);

        this._loadedTheme = null;
        this._lastStyleCss = null;
        this._customStyleFile = null;
        this._styleWritePromise = null;
        this._styleFileName = null;

        if (file) {
            Promise.resolve(writePromise)
                .catch(() => {})
                .then(() => deleteFileAsync(file))
                .catch(e => {
                    if (!e.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND))
                        console.warn(`FloatingTopBar: failed to remove custom stylesheet: ${e.message}`);
                });
        }
    }

    _attachQuickSettingsLabels() {
        if (!this._settings)
            return;
        this._attachDateMenu();

        const qs = Main.panel?.statusArea?.quickSettings;
        // QuickSettings populates indicators asynchronously during shell startup
        if ((!qs || !qs._volumeOutput || !qs._network) && this._retryCount < 25) {
            this._retryCount++;
            this._retrySourceId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 400, () => {
                this._retrySourceId = 0;
                this._attachQuickSettingsLabels();
                return GLib.SOURCE_REMOVE;
            });
            return;
        }

        if (qs?._volumeOutput && !this._volOutput)
            this._attachVolume(qs._volumeOutput);
        if (qs?._network && !this._netIndicator)
            this._attachWifi(qs._network);
        if (qs?._bluetooth && !this._btIndicator)
            this._attachBluetooth(qs._bluetooth);
        this._syncBatteryEllipsize();
    }

    // ── Compact & Responsive Layout ───────────────────────────────────────────
    _syncLayoutMode() {
        if (!this._settings || !Main.panel)
            return;

        const density = this._settings.get_string('layout-density');
        const compactClock = this._settings.get_boolean('compact-clock');
        const responsive = this._settings.get_boolean('responsive-layout');

        const toggleClass = (cls, enabled) => {
            if (enabled)
                Main.panel.add_style_class_name(cls);
            else
                Main.panel.remove_style_class_name(cls);
        };

        toggleClass('floating-topbar-compact', density === 'compact' || density === 'ultra-compact');
        toggleClass('floating-topbar-ultra', density === 'ultra-compact');
        toggleClass('floating-topbar-compact-clock', compactClock);

        if (!responsive || density === 'ultra-compact') {
            this._cancelPendingDenseUpdate();
            this._setDenseClass(false);
        }

        this._syncDateMenu();
        this._syncBatteryEllipsize();
        this._syncResponsiveAllocator(responsive);
        Main.panel.queue_relayout();
    }

    _syncResponsiveAllocator(enabled) {
        if (!this._injectionManager)
            return;

        if (enabled && !this._responsiveActive) {
            const ext = this;
            this._injectionManager.overrideMethod(Panel.Panel.prototype, 'vfunc_allocate', original =>
                function (box) {
                    return ext._allocatePanel(this, box, original);
                });
            this._responsiveActive = true;
        } else if (!enabled && this._responsiveActive) {
            this._cancelPendingDenseUpdate();
            this._injectionManager.clear();
            this._responsiveActive = false;
            this._setDenseClass(false);
        }
    }

    _allocatePanel(panel, box, original) {
        if (panel !== Main.panel ||
            panel.has_style_class_name('unlock-screen') ||
            panel.has_style_class_name('login-screen') ||
            !panel._leftBox || !panel._centerBox || !panel._rightBox) {
            return original.call(panel, box);
        }

        panel.set_allocation(box);

        const measureBox = boxActor => {
            if (!boxActor.visible)
                return [0, 0];
            if (!boxActor.get_children().some(child => child.visible))
                return [0, 0];
            return boxActor.get_preferred_width(-1);
        };

        const [leftMin, leftNat] = measureBox(panel._leftBox);
        const [centerMin, centerNat] = measureBox(panel._centerBox);
        const [rightMin, rightNat] = measureBox(panel._rightBox);

        const monitor = Main.layoutManager.findMonitorForActor(panel);
        let centerOffset = 0;
        if (monitor) {
            const workArea = Main.layoutManager.getWorkAreaForMonitor(monitor.index);
            centerOffset = 2 * (workArea.x - monitor.x) + workArea.width - monitor.width;
        }

        const allocWidth = box.x2 - box.x1;
        const allocHeight = box.y2 - box.y1;
        const isRtl = panel.get_text_direction() === Clutter.TextDirection.RTL;

        const layout = computePanelBoxesLayout({
            allocWidth,
            allocHeight,
            leftMin,
            leftNat,
            centerMin,
            centerNat,
            rightMin,
            rightNat,
            centerOffset,
            isRtl,
        });

        const applyBox = (actor, rect) => {
            const childBox = new Clutter.ActorBox();
            childBox.x1 = rect.x1;
            childBox.y1 = rect.y1;
            childBox.x2 = rect.x2;
            childBox.y2 = rect.y2;
            actor.allocate(childBox);
        };

        applyBox(panel._leftBox, layout.leftBox);
        applyBox(panel._centerBox, layout.centerBox);
        applyBox(panel._rightBox, layout.rightBox);

        if (this._settings && this._settings.get_string('layout-density') !== 'ultra-compact') {
            const nextDense = computeNextDenseState(this._isDense, layout.occupancy);
            if (nextDense !== this._isDense)
                this._scheduleDenseUpdate(nextDense);
        }
    }

    _scheduleDenseUpdate(nextDense) {
        this._pendingDense = nextDense;
        if (this._denseIdleId)
            return;
        this._denseIdleId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._denseIdleId = 0;
            this._setDenseClass(this._pendingDense);
            return GLib.SOURCE_REMOVE;
        });
    }

    _cancelPendingDenseUpdate() {
        if (this._denseIdleId) {
            GLib.Source.remove(this._denseIdleId);
            this._denseIdleId = 0;
        }
    }

    _setDenseClass(dense) {
        if (!Main.panel)
            return;
        const density = this._settings?.get_string('layout-density') ?? 'normal';
        const responsive = this._settings?.get_boolean('responsive-layout') ?? false;
        const shouldBeDense = Boolean(dense && responsive && density !== 'ultra-compact');
        if (this._isDense === shouldBeDense)
            return;
        this._isDense = shouldBeDense;
        if (shouldBeDense)
            Main.panel.add_style_class_name('floating-topbar-dense');
        else
            Main.panel.remove_style_class_name('floating-topbar-dense');
    }

    _syncBatteryEllipsize() {
        const label = Main.panel?.statusArea?.quickSettings?._system?._percentageLabel;
        if (!label?.clutter_text)
            return;
        if (this._batteryLabel !== label) {
            this._restoreBatteryEllipsize();
            this._batteryLabel = label;
            this._savedBatteryEllipsize = label.clutter_text.ellipsize;
            this._batteryLabelDestroySignal = label.connect('destroy', () => {
                this._batteryLabel = null;
                this._batteryLabelDestroySignal = 0;
                this._savedBatteryEllipsize = null;
            });
        }
        const responsive = this._settings?.get_boolean('responsive-layout') ?? false;
        label.clutter_text.ellipsize = responsive
            ? Pango.EllipsizeMode.NONE
            : this._savedBatteryEllipsize;
    }

    _restoreBatteryEllipsize() {
        if (this._batteryLabel) {
            if (this._batteryLabelDestroySignal) {
                GObject.signal_handler_disconnect(this._batteryLabel, this._batteryLabelDestroySignal);
                this._batteryLabelDestroySignal = 0;
            }
            if (this._batteryLabel.clutter_text && this._savedBatteryEllipsize !== null)
                this._batteryLabel.clutter_text.ellipsize = this._savedBatteryEllipsize;
        }
        this._batteryLabel = null;
        this._savedBatteryEllipsize = null;
    }

    // ── Compact Date & Time ───────────────────────────────────────────────────
    _attachDateMenu() {
        const dateMenu = Main.panel?.statusArea?.dateMenu;
        if (!dateMenu || this._dateMenu === dateMenu)
            return;

        this._dateMenu = dateMenu;
        this._clockDisplay = dateMenu._clockDisplay ?? null;
        if (this._clockDisplay) {
            this._clockTextSignal = this._clockDisplay.connect('notify::text', () =>
                this._onClockTextChanged());
            this._clockDisplayDestroySignal = this._clockDisplay.connect('destroy', () => {
                this._clockDisplay = null;
                this._clockTextSignal = 0;
                this._clockDisplayDestroySignal = 0;
            });
        }
        if (dateMenu.container) {
            this._clockParentSignal = dateMenu.container.connect('notify::parent', () =>
                this._syncIndicatorPad());
            this._clockParentDestroySignal = dateMenu.container.connect('destroy', () => {
                this._clockParentSignal = 0;
                this._clockParentDestroySignal = 0;
                this._dateMenu = null;
            });
        }
        const clockBox = this._clockDisplay?.get_parent();
        if (clockBox) {
            const firstChild = clockBox.get_first_child?.();
            if (firstChild && firstChild !== this._clockDisplay && firstChild !== dateMenu._indicator) {
                this._indicatorPad = firstChild;
                this._indicatorPadSignal = firstChild.connect('notify::visible', () =>
                    this._syncIndicatorPad());
                this._indicatorPadDestroySignal = firstChild.connect('destroy', () => {
                    this._indicatorPad = null;
                    this._indicatorPadSignal = 0;
                    this._indicatorPadDestroySignal = 0;
                });
            }
        }
        this._syncDateMenu();
    }

    _syncDateMenu() {
        this._onClockTextChanged();
        this._syncIndicatorPad();
    }

    _onClockTextChanged() {
        if (this._syncingClockText || !this._clockDisplay || !this._settings)
            return;

        const compact = this._settings.get_boolean('compact-clock');
        const nextText = compact
            ? compactClockText(this._clockDisplay.text)
            : this._dateMenu?._clock?.clock;

        if (typeof nextText === 'string' && nextText && nextText !== this._clockDisplay.text) {
            this._syncingClockText = true;
            try {
                this._clockDisplay.text = nextText;
            } finally {
                this._syncingClockText = false;
            }
        }
    }

    _syncIndicatorPad() {
        if (this._syncingIndicatorPad || !this._indicatorPad || !this._dateMenu)
            return;

        const compact = this._settings?.get_boolean('compact-clock') ?? false;
        const inCenter = this._dateMenu.container?.get_parent() === Main.panel?._centerBox;
        const shouldBeVisible = (compact && !inCenter)
            ? false
            : Boolean(this._dateMenu._indicator?.visible);

        if (this._indicatorPad.visible !== shouldBeVisible) {
            this._syncingIndicatorPad = true;
            try {
                this._indicatorPad.visible = shouldBeVisible;
            } finally {
                this._syncingIndicatorPad = false;
            }
        }
    }

    _detachDateMenu() {
        if (this._clockDisplay) {
            if (this._clockTextSignal) {
                GObject.signal_handler_disconnect(this._clockDisplay, this._clockTextSignal);
                this._clockTextSignal = 0;
            }
            if (this._clockDisplayDestroySignal) {
                GObject.signal_handler_disconnect(this._clockDisplay, this._clockDisplayDestroySignal);
                this._clockDisplayDestroySignal = 0;
            }
            const raw = this._dateMenu?._clock?.clock;
            if (raw && raw !== this._clockDisplay.text)
                this._clockDisplay.text = raw;
        }
        if (this._dateMenu?.container) {
            if (this._clockParentSignal) {
                GObject.signal_handler_disconnect(this._dateMenu.container, this._clockParentSignal);
                this._clockParentSignal = 0;
            }
            if (this._clockParentDestroySignal) {
                GObject.signal_handler_disconnect(this._dateMenu.container, this._clockParentDestroySignal);
                this._clockParentDestroySignal = 0;
            }
        }
        if (this._indicatorPad) {
            if (this._indicatorPadSignal) {
                GObject.signal_handler_disconnect(this._indicatorPad, this._indicatorPadSignal);
                this._indicatorPadSignal = 0;
            }
            if (this._indicatorPadDestroySignal) {
                GObject.signal_handler_disconnect(this._indicatorPad, this._indicatorPadDestroySignal);
                this._indicatorPadDestroySignal = 0;
            }
            if (this._dateMenu)
                this._indicatorPad.visible = Boolean(this._dateMenu._indicator?.visible);
        }

        this._indicatorPad = null;
        this._clockDisplay = null;
        this._dateMenu = null;
    }

    // ── Volume % ──────────────────────────────────────────────────────────────
    _attachVolume(volOutput) {
        this._volOutput = volOutput;
        this._volControl = Volume.getMixerControl();

        this._volLabel = new St.Label({
            style_class: 'floating-topbar-pct',
            y_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
            visible: false,
        });
        this._volLabel.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;
        if (volOutput._indicator) {
            volOutput.insert_child_above(this._volLabel, volOutput._indicator);
            this._volIconSignal = volOutput._indicator.connect('notify::visible', () =>
                this._syncVolume());
        } else {
            volOutput.add_child(this._volLabel);
        }

        this._volControlSignals = [
            this._volControl.connect('state-changed', () => this._bindVolStream()),
            this._volControl.connect('default-sink-changed', () => this._bindVolStream()),
        ];
        this._bindVolStream();
    }

    _bindVolStream() {
        if (this._volStream) {
            for (const id of this._volStreamSignals)
                GObject.signal_handler_disconnect(this._volStream, id);
            this._volStreamSignals = [];
            this._volStream = null;
        }

        if (this._volControl?.get_state() === Gvc.MixerControlState.READY) {
            this._volStream = this._volControl.get_default_sink();
            if (this._volStream) {
                this._volStreamSignals = [
                    this._volStream.connect('notify::volume', () => this._syncVolume()),
                    this._volStream.connect('notify::is-muted', () => this._syncVolume()),
                ];
            }
        }
        this._syncVolume();
    }

    _syncVolume() {
        if (!this._volLabel || !this._volOutput || !this._settings)
            return;
        if (!this._settings.get_boolean('show-volume-percentage')) {
            this._volLabel.visible = false;
            return;
        }
        const iconVisible = this._volOutput._indicator ? this._volOutput._indicator.visible : true;
        if (!iconVisible || !this._volStream) {
            this._volLabel.visible = false;
            return;
        }
        const maxNorm = this._volControl.get_vol_max_norm() || 65536;
        const pct = this._volStream.is_muted
            ? 0
            : Math.round((this._volStream.volume / maxNorm) * 100);
        this._volLabel.text = `${pct}%`;
        this._volLabel.visible = true;
    }

    _detachVolume() {
        if (this._volStream) {
            for (const id of this._volStreamSignals)
                GObject.signal_handler_disconnect(this._volStream, id);
            this._volStreamSignals = [];
            this._volStream = null;
        }
        if (this._volControl) {
            for (const id of this._volControlSignals)
                GObject.signal_handler_disconnect(this._volControl, id);
            this._volControlSignals = [];
            this._volControl = null;
        }
        if (this._volIconSignal && this._volOutput?._indicator) {
            GObject.signal_handler_disconnect(this._volOutput._indicator, this._volIconSignal);
            this._volIconSignal = 0;
        }
        if (this._volLabel) {
            this._volLabel.destroy();
            this._volLabel = null;
        }
        this._volOutput = null;
    }

    // ── Wi-Fi Signal % ────────────────────────────────────────────────────────
    _attachWifi(netIndicator) {
        this._netIndicator = netIndicator;
        this._wifiLabel = new St.Label({
            style_class: 'floating-topbar-pct',
            y_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
            visible: false,
        });
        this._wifiLabel.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;
        if (netIndicator._primaryIndicator) {
            netIndicator.insert_child_above(this._wifiLabel, netIndicator._primaryIndicator);
            this._netIconSignals = [
                netIndicator._primaryIndicator.connect('notify::visible', () => this._syncWifi()),
                netIndicator._primaryIndicator.connect('notify::icon-name', () => this._syncWifi()),
            ];
        } else {
            netIndicator.add_child(this._wifiLabel);
        }

        this._nmCancellable = new Gio.Cancellable();
        this._initNmClient(this._nmCancellable).catch(e => {
            if (!e.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                console.error(e, 'FloatingTopBar: failed to initialize NetworkManager client');
        });
    }

    async _initNmClient(cancellable) {
        const client = this._netIndicator?._client
            ?? await createNmClientAsync(cancellable);
        if (!client || !this._wifiLabel || !this._settings || cancellable.is_cancelled())
            return;
        this._nmClient = client;
        this._nmSignals = [
            this._nmClient.connect('device-added', () => this._bindWifiDevice()),
            this._nmClient.connect('device-removed', () => this._bindWifiDevice()),
            this._nmClient.connect('notify::primary-connection', () => this._bindWifiDevice()),
        ];
        this._bindWifiDevice();
    }

    _bindWifiDevice() {
        if (this._wifiAp && this._wifiApSignal) {
            GObject.signal_handler_disconnect(this._wifiAp, this._wifiApSignal);
            this._wifiApSignal = 0;
            this._wifiAp = null;
        }
        if (this._wifiDevice && this._wifiDeviceSignal) {
            // NM.Device.disconnect() shadows GObject.disconnect()
            GObject.signal_handler_disconnect(this._wifiDevice, this._wifiDeviceSignal);
            this._wifiDeviceSignal = 0;
            this._wifiDevice = null;
        }

        const devices = this._nmClient?.get_devices() ?? [];
        const wifiDevs = devices.filter(d => d.get_device_type() === NM.DeviceType.WIFI);
        this._wifiDevice = wifiDevs.find(d => d.get_active_access_point()) ?? wifiDevs[0] ?? null;

        if (this._wifiDevice) {
            this._wifiDeviceSignal = this._wifiDevice.connect('notify::active-access-point', () =>
                this._bindWifiAp());
            this._bindWifiAp();
        } else {
            this._syncWifi();
        }
    }

    _bindWifiAp() {
        if (this._wifiAp && this._wifiApSignal) {
            GObject.signal_handler_disconnect(this._wifiAp, this._wifiApSignal);
            this._wifiApSignal = 0;
            this._wifiAp = null;
        }
        this._wifiAp = this._wifiDevice?.get_active_access_point() ?? null;
        if (this._wifiAp) {
            this._wifiApSignal = this._wifiAp.connect('notify::strength', () => this._syncWifi());
        }
        this._syncWifi();
    }

    _syncWifi() {
        if (!this._wifiLabel || !this._netIndicator || !this._settings)
            return;
        if (!this._settings.get_boolean('show-wifi-percentage')) {
            this._wifiLabel.visible = false;
            return;
        }
        const icon = this._netIndicator._primaryIndicator;
        const isWifiIcon = icon?.visible && (icon.icon_name ?? '').includes('wireless');
        if (!isWifiIcon || !this._wifiDevice) {
            this._wifiLabel.visible = false;
            return;
        }
        const strength = this._wifiAp ? this._wifiAp.get_strength() : 0;
        this._wifiLabel.text = `${String(strength).padStart(2, '0')}%`;
        this._wifiLabel.visible = true;
    }

    _detachWifi() {
        if (this._nmCancellable) {
            this._nmCancellable.cancel();
            this._nmCancellable = null;
        }
        if (this._wifiAp && this._wifiApSignal) {
            GObject.signal_handler_disconnect(this._wifiAp, this._wifiApSignal);
            this._wifiApSignal = 0;
            this._wifiAp = null;
        }
        if (this._wifiDevice && this._wifiDeviceSignal) {
            GObject.signal_handler_disconnect(this._wifiDevice, this._wifiDeviceSignal);
            this._wifiDeviceSignal = 0;
            this._wifiDevice = null;
        }
        if (this._nmClient) {
            for (const id of this._nmSignals)
                GObject.signal_handler_disconnect(this._nmClient, id);
            this._nmSignals = [];
            this._nmClient = null;
        }
        if (this._netIconSignals.length && this._netIndicator?._primaryIndicator) {
            for (const id of this._netIconSignals)
                GObject.signal_handler_disconnect(this._netIndicator._primaryIndicator, id);
        }
        this._netIconSignals = [];
        if (this._wifiLabel) {
            this._wifiLabel.destroy();
            this._wifiLabel = null;
        }
        this._netIndicator = null;
    }

    // ── Bluetooth Device Battery % ────────────────────────────────────────────
    _attachBluetooth(btIndicator) {
        this._btIndicator = btIndicator;
        this._btLabel = new St.Label({
            style_class: 'floating-topbar-pct',
            y_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
            visible: false,
        });
        this._btLabel.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;

        if (btIndicator._indicator) {
            btIndicator.insert_child_above(this._btLabel, btIndicator._indicator);
            this._btIconSignal = btIndicator._indicator.connect('notify::visible', () =>
                this._syncBluetooth());
        } else {
            btIndicator.add_child(this._btLabel);
        }

        if (btIndicator._client) {
            this._btClientSignal = btIndicator._client.connect('devices-changed', () =>
                this._syncBluetooth());
        }

        try {
            this._upClient = UPowerGlib.Client.new();
            this._upClientSignals = [
                this._upClient.connect('device-added', () => this._rebindUpDevices()),
                this._upClient.connect('device-removed', () => this._rebindUpDevices()),
            ];
            this._rebindUpDevices();
        } catch {
            this._syncBluetooth();
        }
    }

    _isPeripheralBattery(dev) {
        return dev &&
            dev.kind !== UPowerGlib.DeviceKind.BATTERY &&
            dev.kind !== UPowerGlib.DeviceKind.LINE_POWER &&
            dev.kind !== UPowerGlib.DeviceKind.UNKNOWN;
    }

    _rebindUpDevices() {
        for (const [dev, id] of this._upDevSignals)
            GObject.signal_handler_disconnect(dev, id);
        this._upDevSignals = [];

        if (this._upClient) {
            for (const dev of this._upClient.get_devices()) {
                if (this._isPeripheralBattery(dev)) {
                    const id = dev.connect('notify::percentage', () => this._syncBluetooth());
                    this._upDevSignals.push([dev, id]);
                }
            }
        }
        this._syncBluetooth();
    }

    _syncBluetooth() {
        if (!this._btLabel || !this._btIndicator || !this._settings)
            return;
        if (!this._settings.get_boolean('show-bluetooth-percentage')) {
            this._btLabel.visible = false;
            return;
        }
        const iconVisible = this._btIndicator._indicator ? this._btIndicator._indicator.visible : false;
        if (!iconVisible) {
            this._btLabel.visible = false;
            return;
        }

        let pct = null;
        if (this._btIndicator._client) {
            for (const dev of this._btIndicator._client.getDevices()) {
                if (dev.connected && dev.battery_percentage > 0) {
                    pct = Math.round(dev.battery_percentage);
                    break;
                }
            }
        }
        if (pct === null && this._upClient) {
            for (const dev of this._upClient.get_devices()) {
                if (this._isPeripheralBattery(dev) && dev.percentage > 0) {
                    pct = Math.round(dev.percentage);
                    break;
                }
            }
        }

        if (pct === null) {
            this._btLabel.visible = false;
            return;
        }
        this._btLabel.text = `${pct}%`;
        this._btLabel.visible = true;
    }

    _detachBluetooth() {
        for (const [dev, id] of this._upDevSignals)
            GObject.signal_handler_disconnect(dev, id);
        this._upDevSignals = [];

        if (this._upClient) {
            for (const id of this._upClientSignals)
                GObject.signal_handler_disconnect(this._upClient, id);
            this._upClientSignals = [];
            this._upClient = null;
        }
        if (this._btClientSignal && this._btIndicator?._client) {
            GObject.signal_handler_disconnect(this._btIndicator._client, this._btClientSignal);
            this._btClientSignal = 0;
        }
        if (this._btIconSignal && this._btIndicator?._indicator) {
            GObject.signal_handler_disconnect(this._btIndicator._indicator, this._btIconSignal);
            this._btIconSignal = 0;
        }
        if (this._btLabel) {
            this._btLabel.destroy();
            this._btLabel = null;
        }
        this._btIndicator = null;
    }
}
