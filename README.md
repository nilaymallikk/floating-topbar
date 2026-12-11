# Floating Top Bar

Floating rounded translucent top bar extension for GNOME Shell 51 with live customization preferences, compact & responsive layout modes, and inline Volume, Wi-Fi signal, and Bluetooth battery percentage labels.

## Features

- **Floating pill top bar** with strut-safe inset border (`border: none` + `inset box-shadow`) so maximized windows never jump.
- **Extension Preferences (`Open extension preferences`)** with live updates:
  - Background color, desktop opacity, and Overview opacity
  - Border color (RGBA) and border thickness (`0–6 px`)
  - Text & icon color
  - Corner radius, bar height, and vertical/horizontal floating margins
  - Toggles for inline Volume %, Wi-Fi signal %, and Bluetooth battery % labels
  - **Compact & Responsive** controls: item spacing density (`Normal` / `Compact` / `Ultra-compact`), compact date & time, and responsive full-width allocation with crowding protection so numbers never hide when new apps open
  - One-click **Reset to defaults**
- **Glassy Quick Settings & popovers** styled in `stylesheet.css`.

## Installation

### Option 1: GNOME Extensions (extensions.gnome.org)

Install directly from [GNOME Extensions](https://extensions.gnome.org/extension/EGO_ID_PLACEHOLDER/floating-topbar/) *(replace `EGO_ID_PLACEHOLDER` once the EGO submission is approved)*.

### Option 2: Install from GitHub Release

Download `floating-topbar@nilaymallikk.github.com.shell-extension.zip` from the [GitHub Releases](https://github.com/nilaymallikk/floating-topbar/releases) page, or install directly via CLI:

```bash
curl -LO https://github.com/nilaymallikk/floating-topbar/releases/latest/download/floating-topbar@nilaymallikk.github.com.shell-extension.zip
gnome-extensions install --force floating-topbar@nilaymallikk.github.com.shell-extension.zip
```

Then log out and log back in on Wayland (or restart GNOME Shell on X11) and enable the extension:

```bash
gnome-extensions enable floating-topbar@nilaymallikk.github.com
```

### Option 3: Build & Install from Source

```bash
git clone https://github.com/nilaymallikk/floating-topbar.git
cd floating-topbar
gnome-extensions pack --force \
  --extra-source=layoutHelper.js \
  --extra-source=styleBuilder.js \
  --extra-source=LICENSE \
  --extra-source=README.md
gnome-extensions install --force floating-topbar@nilaymallikk.github.com.shell-extension.zip
```

Then log out and log back in on Wayland (or restart GNOME Shell on X11) and run:

```bash
gnome-extensions enable floating-topbar@nilaymallikk.github.com
```

## Open Preferences

Open **Extensions** (or Extension Manager) and click **Settings / Open extension preferences** on **Floating Top Bar**, or run:

```bash
gnome-extensions prefs floating-topbar@nilaymallikk.github.com
```

## Development & Tests

```bash
glib-compile-schemas --strict schemas/
node --test tests/*.test.mjs
```

## License

This project is licensed under the **GNU General Public License v3.0 or later** — see [LICENSE](LICENSE) for details.
