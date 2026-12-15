# VxAPO Project Overview

## 1. Positioning

VxAPO is a Windows audio APO (Audio Processing Object) DSP engine that provides:

- Real-time audio DSP: EQ, gain, loudness, reverb, dynamic compression, stereo widening, etc.
- Per-device configuration: one `config.toml` per audio endpoint.
- User-facing tools for different levels: CLI and GUI App.
- Hot reload with dual-chain transition: no pops or interruptions when changing configuration.

## 2. Components

| Component | Description |
|-----------|-------------|
| `vxapo-driver` | Windows APO DLL; core DSP and install logic |
| `vxapo-cli` | Command-line tool for device enumeration, install/uninstall, config, snapshot |
| `vxapo-app` | Electron 44 + React desktop application for end users |

## 3. Current architecture

```text
vxapo-app (React/Electron)
    |
    | config.toml / CLI --json
    v
vxapo-cli --------------------> vxapo-driver (install layer)
    |
    | config.toml
    v
Windows audiodg.exe
    |
    v
vxapo_driver.dll (APO)
    -> config parser -> Filter chain -> real-time DSP
```

## 4. Documentation map

- `app/`: App reference specification and UI design.
- `cli/`: CLI reference specification and commands.
- `driver/`: Driver architecture, module specification, configuration/DSP design, installation/troubleshooting.
- `overview/`: this overview.

## 5. Current status

- Driver: TOML config model, hybrid PEQ, DSP numerical safety, install/uninstall, hot reload;
  effects are peq/preamp/aural/reverb/compressor/wide/loudness, plus stale-GUID detection,
  migration and cleanup (device instance ID as the stable identity).
- CLI: `list/status`, `install` (with `--verify`), `uninstall`, `register`, `effects schema`,
  `config` (`show` / `set` / `convert`), `snapshot` (`diff` for change listing; `restore` uninstalls VxAPO first and writes baseline third-party GUIDs back into empty slots, restoring only the 5 slot occupancies and reporting a `RestoreReport`), `stale list/migrate/cleanup/fix-acl`.
- App: device list, config read/write, auto-save, install/uninstall, import/export, i18n, and a
  stale-GUID banner (migrate/cleanup + ACL self-repair).
- Driver exposes facade recovery APIs: `restore_snapshot_baseline` (uninstall first, then write baseline GUIDs into empty slots), `RestoreReport`, `parse_snapshot_guid`, plus registry path constants/functions `VXAPO_REG_ROOT`, `DEVICE_TEST_PIPE_VALUE`, `clsid_inproc_server_path`, `audio_engine_apo_path`; `RtSafe` constrains RT-reachable methods of `Filter::process` / `Chain::process`, and RT diagnostics record call sequence numbers in `last_calls` / `hot=(out,in,call)`.
- Production build: `panic = "abort"`, `codegen-units = 1`.

## 6. Key design principles

- Audio is real-time: RT path has zero allocation, zero locks, zero I/O.
- Configuration is per-device: each endpoint has its own independent configuration.
- Changing configuration does not interrupt sound: hot reload + raised-cosine transition.
- Three-layer separation: driver does not depend on UI; App/CLI interact through the file system and CLI.
