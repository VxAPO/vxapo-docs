# CLI 引用规范

> **目的**：定义 VxAPO CLI（`vxapo-cli`）的规范边界、现有能力、修改路线与执行约束。
> **定位**：CLI 是**开发者工具**（overview/项目概览.md「三层分离」五节），依赖 vxapo-driver（as library）经
> **安装层 API** 操作设备，不触碰 pipeline/RT；面向调试自动化与 P0 端到端验证，不面向终端用户。
> **依据**：源码实读 `D:\APO_Project\VxAPO\vxapo-cli`（v0.3.0）+ `D:\APO_Project\VxAPO\vxapo-driver`（2026-08-13）。

---

## 一、现有 CLI 现状（源码实读）

### 1.1 源码结构（vxapo-cli，当前模块划分）

```text
vxapo-cli/
├── Cargo.toml          # workspace 根：vxapo-driver path 依赖 + vxapo-protocol + windows + serde
├── protocol/           # vxapo-protocol crate：CLI 与 App 共用的 --json 输出契约
└── src/
    ├── main.rs         # 入口与 help 文本：无参数 → 交互菜单；带子命令 → 命令行自动化
    ├── args/           # 参数解析与分派（parser.rs / dispatch.rs）
    ├── commands/       # 命令层：install / uninstall / status / config / snapshot / stale / register / effects / admin / device / convert
    ├── verify.rs + verify/   # install --verify：事件、管道、触发、计分、看门狗、回滚判定
    ├── mode.rs         # InstallMode 文本映射
    ├── i18n.rs         # 中英文文案
    ├── knowledge/      # GUID/CLSID 知识库与属性解码
    ├── tui.rs + tui/   # 交互终端菜单
    └── viewer/         # 端点只读查看、注册表转储、探测辅助
```

### 1.2 现有命令能力

| 命令 | 行为 | 现状 |
|------|------|------|
| 无参数启动 | 交互式菜单：1 查看模式 / 2 Driver 模式 / q 退出 | 有 |
| `list` / `status` | 枚举设备并显示 GUID、版本、模式、5 槽位、EAPO/失守状态；支持 `--json`（含 `device_id` 设备实例 ID） | 有 |
| `install -d <device> [--mode ...] [--no-child] [--verify] [--timeout=<sec>] [--progress-file=<path>]` | 安装/重装（自动探测模式、快照基线、自动注册 driver、自动导入 config；`--verify` 走验证闭环） | 有 |
| `uninstall -d <device>` | 卸载（停止音频服务、清槽位、回读验证、快照 diff；端点键已被移除时转残留清理） | 有 |
| `config set/show/convert` | 写/读 `C:\ProgramData\VxAPO\{GUID}\config.toml`、旧文本配置转 TOML | 有 |
| `snapshot diff/restore/create`（别名 `changes`/`baseline`） | 注册表基线快照、diff、restore（先卸载 VxAPO，再按基线把非 VxAPO 第三方 GUID 写回空槽，见 4.4.2 与 Phase C） | 有 |
| `stale list/migrate/cleanup/fix-acl` | 旧 GUID 残留列表、迁移到当前端点、清理孤儿记录、修 config ACL | 有 |
| `help` / `--help` / `-h` | 打印子命令与选项帮助（含 `snapshot restore` 新语义） | 有 |
| `[x]` 查看注册表 | 转储端点注册表键 | 有 |
| `[r]` 刷新 / `[q]` 退出 | 重新枚举 / 退出 | 有 |

**现状**：CLI 已具备 install/uninstall/config/snapshot/status 能力，并依赖 `vxapo-driver` 的
`install::device::info::enumerate_devices`、`install::selector::operation` 等 API；不再只是纯交互式诊断工具。

> `help` 文本已列出 `list/status`、`install`、`uninstall`、`config set/show/convert`、
> `snapshot diff/restore/create`、`stale list|migrate|cleanup|fix-acl`、`register`、`effects schema`、`--json` 与 `--lang`。

---

## 二、driver 可复用 API（源码实读确认）

`vxapo-driver` 的模块全部是 `pub(crate)`，对外只经 `src/lib.rs` 末尾的 facade（16 条 `pub use`，
48 个对外条目）暴露。CLI 只能调用 facade 登记过的条目，例如 `vxapo_driver::enumerate_devices`、
`vxapo_driver::install_endpoint`、`vxapo_driver::RegKey`；需要新的内部 API 时先在 driver 的
`lib.rs` 登记。facade 全量清单：

| 分组 | 条目 |
|---|---|
| 音频服务与 audiodg（`install/audiodg`） | `ensure_audio_service_running`、`restart_audio_service_wait`、`start_audio_service_with_dependents`、`stop_audio_service`、`stop_audio_service_with_dependents`、`wait_for_audiodg_exit` |
| 端点与格式（`install/device/endpoint`、`format`） | `EndpointInfo`、`EndpointState`、`Flow`、`AudioFormat` |
| 设备枚举（`install/device/info`） | `DeviceInfo`、`detect_mode_for_guid`、`enumerate_devices`、`find_endpoint_path` |
| 槽位（`install/device/slots`） | `ChildApoKind`、`InstallMode`、`SlotValue`、`child_apo_key_exists`、`read_child_apo_guid` |
| 残留记录（`install/device/stale`） | `MigrationReport`、`StaleInstall`、`cleanup_orphan`、`fix_config_acl`、`list_stale_installs`、`snapshot_dir` |
| 配置路径（`object/apo/config`） | `device_config_path` |
| 效果器参数表（`pipeline/dsp/specs`） | `EffectParamSpec`、`EffectSpec`、`effect_param_specs` |
| 安装事务与快照恢复（`install/selector/operation`） | `InstallConfig`、`RestoreReport`、`install_endpoint`、`migrate_install`、`restore_snapshot_baseline`、`uninstall_endpoint`、`write_install_config` |
| COM 注册（`object/dll_exports`、`object/vx_reg_props`） | `register_apo_with_path`、`CLSID_VXAPO_POST_MIX`、`CLSID_VXAPO_PRE_MIX` |
| GUID 与注册表（`sys/com/prelude`、`sys/registry`） | `guid_to_string`、`RegKey`、`RegValue` |
| 注册表路径与值名（`sys/reg_paths`） | `VXAPO_REG_ROOT`、`DEVICE_TEST_PIPE_VALUE`、`clsid_inproc_server_path`、`audio_engine_apo_path` |
| 快照 GUID 解析（`utils/guid`） | `parse_snapshot_guid` |
| 错误类型（`utils/vx_error`） | `VxApoError` |

以下各节按分组列出 CLI 实际调用的入口与签名：

### 2.1 安装/卸载（install/selector/operation.rs）

```rust
pub struct InstallConfig {
    pub install_premix: bool,
    pub install_postmix: bool,
    pub install_mode: InstallMode,       // SfxEfx 默认
    pub use_original_apo_premix: bool,   // 保留前任 PreMix 为子 APO
    pub use_original_apo_postmix: bool,  // 保留前任 PostMix 为子 APO
    pub allow_silent_buffer: bool,
    pub auto_adjust: bool,               // 默认 false
}
// default_config(): SfxEfx, 双向安装, use_original 均 false, allow_silent=true, auto_adjust=false

// Note 47 完整 7 步注册表写入（Transaction 保护，失败自动回滚）+ v8.5 全量/非全量判定
pub fn write_install_config(device_guid: &str, device_name: &str, connection_name: &str,
                            config: &InstallConfig) -> Result<()>;
// 纯注册表写入（不含尾部端点重启 / AudioSrv 确保 / CoCreateInstance 自检）——
// `install --verify` 只调本函数，随后自行整服重启 + 管道验证。

// install_endpoint = write_install_config + 尾部（pnputil 端点重启 + ensure AudioSrv
// 运行）+ 可选 CoCreateInstance 自检（verify=true，非 --verify 调用方保留）
pub fn install_endpoint(device_guid: &str, device_name: &str, connection_name: &str,
                        config: &InstallConfig, verify: bool) -> Result<()>;
pub fn uninstall_endpoint(device_guid: &str) -> Result<()>;
```

> **v8.5 全量判定内建**：`install_endpoint` 开头检查 `HKLM\SOFTWARE\VxAPO\Child APOs\{deviceGuid}`
> 键存在性——不存在=全量备份路径、存在=非全量（失守重装槽位覆盖 childapo）。

### 2.2 设备查询（install/device/info.rs + slots.rs）

```rust
pub struct DeviceInfo {
    pub endpoint: Option<EndpointInfo>,
    pub install_mode: InstallMode,
    pub slots: [SlotValue; 5],
    pub format: Option<AudioFormat>,
    pub installed_version: String,
}
// is_installed() / can_be_upgraded() / is_disabled() / is_unplugged()

pub fn enumerate_devices() -> Result<Vec<DeviceInfo>>;   // 设备枚举唯一入口

// 槽位 + 安装信息区（install/device/slots.rs，仅 facade 登记项可调用）
pub enum ChildApoKind { PreMix, PostMix }
pub fn child_apo_key_exists(device_guid: &str) -> bool;                    // 全量/非全量判定依据
pub fn read_child_apo_guid(device_guid: &str, kind: ChildApoKind) -> Option<GUID>;
```

> `read_all_slots` / `get_original_pre_mix` / `get_original_post_mix` 在 driver 内部存在，
> **不经 facade 导出**；CLI 不能直接调用它们，槽位值随 `DeviceInfo.slots` 返回。

### 2.3 audiodg（install/audiodg.rs）

```rust
pub fn stop_audio_service_with_dependents(stop_timeout_secs: u32) -> Result<()>;
// 先停 AudioSrv 活动依赖服务（如 AudioEndpointBuilder）再停 AudioSrv，轮询 STOPPED
pub fn start_audio_service_with_dependents(start_timeout_secs: u32) -> Result<()>;
// 启动 AudioSrv 并轮询 RUNNING（5s 无进展重试一次），再启动依赖服务
pub fn restart_audio_service_wait(stop_timeout_secs: u32, start_timeout_secs: u32) -> Result<()>;
// 依赖服务感知整服重启（uninstall 收尾 / 普通 install 收尾复用）
pub fn ensure_audio_service_running() -> Result<()>;   // 幂等
pub fn wait_for_audiodg_exit(timeout_ms: u32) -> bool; // 事件驱动 audiodg 退出等待
```

### 2.4 config 层（config/parser.rs）

driver 的 `ConfigParser`（`parse_file_with_spec` / `parse_string`）**不经 facade 导出**。CLI 侧读回验证
因此只到文件级：文件已写入且可读回；DSP 语义校验由 driver 在解析配置时执行。

---

## 三、CLI 边界（intent 三层分离 + P0-7 定位）

| 层面 | CLI 可做 | CLI 不做 |
|------|----------|----------|
| install 层 API | 依赖 vxapo-driver 调用 `write_install_config`/`install_endpoint`/`uninstall_endpoint`/`enumerate_devices`/`audiodg::*_with_dependents` | 不自行写注册表（经 driver 事务）；SCM 服务操作经 driver audiodg 模块 |
| 槽位失守检测 | 经 `enumerate_devices` + `read_all_slots` 检测**安装模式槽位**（v8.5） | 提示重装 + 触发 `install_endpoint` 覆盖备份 childapo；不直接写 childApoPath |
| config 管理 | `config set` 写 `C:\ProgramData\VxAPO\{GUID}\config.toml`（v8.9 系统级根，v9.11 起 TOML）；`config show` 读回验证；`config convert` 旧 txt → TOML 一次性迁移 | 不解析 DSP 语义（读回一致性仅文件级） |
| pipeline/RT | **不触碰** | 不做实时音频处理 |
| 回滚 | 对 driver 改动前 snapshot（注册表/配置状态） | — |

**验证边界（P0-7）**：config show 验证「文件已写入可读回」；真正 DSP 热重载生效由 P0-4 手动听感验证；
child 委托链完整验证需真实 audiodg + 已注册 APO（P0-6 遗留，CLI 端到端联调覆盖）。

### 已知边界与取舍（源码核实）

- **验证管道 DACL 仍含 Everyone**（SDDL 中 `SY` + `BA` + `WD` 三项）：`install --verify` 的测试管道为随机名
  `VxAPODeviceTest_<pid>_<nanos>`、消息模式、8 个服务端实例，`PIPE_REJECT_REMOTE_CLIENTS`
  拒绝远端；收集端按当前端点 `deviceGuid` 过滤消息（大小写不敏感，忽略其他端点或空 `deviceGuid`）。
  DACL 仍保留 Everyone 可写，是因为实测 audiodg 的访问身份匹配不上 SYSTEM/Administrators ACE
  （`CreateFileW` 返回 `ERROR_ACCESS_DENIED=5`），EAPO 的验证管道同样允许 Everyone；管道名随机且
  仅存活数秒。这是已知安全取舍（不是遗漏收紧项）。
- **`Device.connection` 固定为空字符串**：协议契约（`vxapo-cli/protocol` 的 `Device`）保留该字段
  供 App 展示，当前恒为空串；`resolve_device` 返回的 `connection_name` 同样为空串，
  `install_endpoint` / `write_install_config` 仍按签名接收该参数。
- **验证失败回滚直接写注册表的已文档化例外**：`install --verify` 全部失败且已写过配置时，
  `verify/rollback.rs::rollback_install` 先调 driver `uninstall_endpoint`，再经 facade 暴露的
  `RegKey` / `RegValue` 直接把安装前捕获的槽位原值写回 `FxProperties` 当前仍为空的槽位
  （保留原值类型；不覆盖安装期间接管槽位的第三方 APO；无法恢复项记告警）。原因：driver
  `uninstall_endpoint` 不恢复第三方父槽位；driver 的 `snapshot restore` / `restore_snapshot_baseline`
  是另一条独立路径（先卸载再按基线写回空槽）。这是“CLI 不自行写注册表”硬约束的唯一已文档化例外。
- **`snapshot restore` 只恢复 5 个 FxProperties 槽位**：driver `restore_snapshot_baseline` 先
  `uninstall_endpoint` 卸载 VxAPO，再在事务内仅把基线中非 VxAPO 的第三方 GUID 写入当前为空的槽位；
  不重建 Child APOs 信息区，`ProcessingModes` 与配置开关保持卸载后的状态；当前被其他 APO 占用或
  基线记录为 VxAPO 自身 CLSID 的槽位保留现状并记入 `skipped_slots`。
- **未机器验证与作用域**：公开 facade `restore_snapshot_baseline` 在真实 HKLM + 第三方槽位占用场景的
  端到端恢复尚未机器验证（现有单测仅覆盖 `restore_slots_at` 的 HKCU 路径）；验证失败回滚只在本次
  CLI 进程生命周期内生效（备份保存在进程内存；超时看门狗 abort 或进程退出不会自动回滚）。

---

## 四、CLI 修改路线（分阶段）

### Phase A：依赖接入 + 诊断增强（P0-7 前置）

1. **Cargo.toml 增加 vxapo-driver 依赖**（path = `../vxapo-driver`）——CLI 由独立 winreg
   枚举改为经 `install::device::info::enumerate_devices` 统一枚举（去除自实现 endpoint.rs
   的重复逻辑）
2. **status/list 命令**：调用 `enumerate_devices` 展示设备列表 + `is_installed`/`is_disabled`/
   `installed_version`/安装模式/5 槽位值（**标注哪些槽位被接管**）
3. **槽位失守检测接入（v8.5 产品意图）**：CLI 启动 / 切换设备时，检测 `DeviceInfo.install_mode`
   的 premix/postmix 槽位值 ≠ VxAPO CLSID → 提示「需重新安装」→ 确认 → `install_endpoint`
   （内部先 `child_apo_key_exists` 判定全量/非全量 → 失守重装覆盖备份 childapo 最新前任）

### Phase B：核心命令（P0-7 端到端）

#### 4.4.1 命令参数定义（补充 2026-08-04）

**`<device>` 参数：接受两种形式，统一经 `resolve_device` 映射为 `(device_guid, device_name, connection_name)`**

| 形式 | 写法 | 说明 | 优先级 |
|------|------|------|--------|
| **GUID（规范形式，推荐）** | `{XXXXXXXX-XXXX-XXXX-XXXX-XXXXXXXXXXXX}` | 稳定唯一；等于 `EndpointInfo.endpoint_guid`（注册表 `MMDevices\Audio\Render\{guid}` 键名），直接传给 `install_endpoint` 第一参数 | 优先匹配 GUID 格式（`{}` 开头） |
| **枚举序号** | 非负整数 `0..N-1` | `list/status` 输出顺序的序号（交互便捷，但随枚举顺序不稳定）；`resolve_device` 经 `enumerate_devices()[n].endpoint.endpoint_guid` 映射 | 数字命中序号 |

```
resolve_device(device_ref) -> (device_guid, device_name, connection_name)
  1. device_ref 以 '{' 开头 → 直接作 GUID（校验格式），name/connection 从 enumerate_devices 匹配（找不到则空串）
  2. device_ref 可解析数字 n → enumerate_devices()[n] → endpoint_guid / friendly_name / connection_name
  3. 均不匹配 → 报错「未知设备：<device_ref>」（附 list 提示）
```

**`<file>` 参数（仅 `config set -f`）**：**源文件**（要写入目标 config.toml 的内容来源）

- 接受**绝对路径**或**相对路径**（相对当前工作目录）；含空格的路径用引号包裹（shell 层处理）
- 文件必须存在且可读；CLI 读取内容后**原样写入** `C:\ProgramData\VxAPO\{GUID}\config.toml`
- 目标路径拼装：固定 `C:\ProgramData\VxAPO\{GUID}\config.toml`（v8.9 系统级 CONFIG_ROOT——**不用用户级
  Documents**：audiodg 的服务账户是 `NT AUTHORITY\LOCAL SERVICE`（令牌带 `NT SERVICE\Audiosrv`
  服务 SID；身份口径 2026-10-02 更正），它调 `documents_folder()`（v8.9 前实现，已移除）拿到服务账户的
  Documents，读不到 CLI（用户进程）写入的文件，导致「改 Documents 的 config 没效果」；ProgramData 全用户共享，
  与快照目录同根）；`{GUID}` 为设备 GUID（大写花括号格式）；目录不存在则创建
- **CLI 不修改文件内容**（纯复制）；语法合法性由 driver（Lock/热重载解析）承担，CLI 只做文件级读回

#### 4.4.2 命令表

| 命令 | 行为 | driver API |
|------|------|-----------|
| `install -d <device> [--mode LfxGfx\|SfxMfx\|SfxEfx] [--no-child] [--verify] [--timeout=<sec>] [--progress-file=<path>]` | 安装（默认 SfxEfx + use_original=true 保留前任为子 APO；`--verify` 走验证闭环：写入→整服重启→管道验证→计分重试，见 5.1b） | `write_install_config`（--verify）/ `install_endpoint`（普通） |
| `uninstall -d <device>` | 卸载（含删除 childApoPath 键，v8.5） | `uninstall_endpoint` |
| `config set -d <device> -f <file>` | 写 `C:\ProgramData\VxAPO\{GUID}\config.toml`（v8.9/v9.11） | 文件写（driver 不提供 config 写——CLI 直接写文件） |
| `config show -d <device>` | 读回 config.toml 内容（文件级验证） | 文件读回 |
| `config convert <old.txt> [out.toml]` | 旧 EAPO 风格 txt → config.toml（GraphicEQ/Preamp/Wide/Aural/Reverb/Maximizer/Loudness） | 文件写 |
| `snapshot create -d <device>` | 基线不存在时建立（已存在不覆盖；`baseline` 为别名） | 注册表读取 + 写 `%ProgramData%\VxAPO\snapshots\{guid}.json` |
| `snapshot diff -d <device>` | 基线 vs 当前注册表变更（`--json` 输出 `{entries, summary}`） | 注册表读取 |
| `snapshot restore -d <device>` | 先卸载 VxAPO，再把基线中非 VxAPO 的第三方 GUID 写回空槽位（仅 5 槽位，不重建 Child APOs 信息区；基线保留；输出 `RestoreReport` 清单） | `restore_snapshot_baseline`（返回 `RestoreReport`） |
| `register` | 注册 COM CLSID 绑定与 AudioEngine APO 键 | `register_apo_with_path`、`clsid_inproc_server_path`、`audio_engine_apo_path` |
| `stale list / migrate / cleanup / fix-acl` | 旧 GUID 残留列表 / 迁移 / 清理 / 修 config ACL | `list_stale_installs`、`migrate_install`、`cleanup_orphan`、`fix_config_acl` |
| `effects schema [--json]` | 效果器参数表 | `effect_param_specs` |

### Phase C：快照 = 变更对比 + 基线保持（补充 2026-08-04）+ 注册表转储保留

**快照的真实功能 = 列出更改项目（diff）**，非纯备份。

> **范围限定（v8.8 范围修正）**：快照**只捕获注册表改动**——config 文件的比对**不属于 CLI 快照**，
> 由 **driver 自身**经目录监控 + filter_spec 序列对齐检测（P0-4/v7.9：「目录变更 → 重新解析 →
> spec 序列与 active_spec 逐项比较」config 6.1 + object 7.1.18，非哈希）。

1. **快照内容（`capture_snapshot(guid)`）**：捕获设备**注册表**状态，存为 JSON 对象：
   - `slots`：FxProperties 5 槽位值（`slot_0..slot_4`，含 NoKey/NoValue 占位）
   - `child_premix` / `child_postmix`（GUID，缺省空串）+ `child_apo_key_exists`（bool）
   - **不含 config 文件**（config 比对归 driver spec 序列对齐，见上注）；不含安装信息区其余字段
     （AllowSilentBufferModification / DisableAutomaticAdjustment / Version）与 DisableEnhancements
2. **快照持久化**：存 `%ProgramData%\VxAPO\snapshots\{guid}.json`（**首个快照 = 安装前基线**，已存在时不覆盖）
3. **change 列示（`snapshot diff`，别名 `snapshot changes`）**：`diff_snapshots(baseline, current)`——
   对比当前注册表状态与基线，**纯文本前缀**输出（无 ANSI 彩色），末尾附一行变更统计；
   `snapshot diff --json` 输出 `{entries: [{key, baseline, current}], summary}`：

   | 变更类型 | 显示 |
   |----------|------|
   | 新增（快照无 → 当前有） | `+ 值名 = 值` |
   | 删除（快照有 → 当前无） | `- 值名 = （已删除）` |
   | 修改（值不同） | `~ 值名 = 旧值 → 新值` |
   | 无变化 | 缩进 `    值名 = 值` |
   | 统计行 | 变更摘要（新增/删除/修改/无变化 计数） |

4. **基线保持语义（明确）**：
   - **安装前**：`snapshot create`（别名 `snapshot baseline`，`snapshot_device(replace=true)`）建立/替换基线
   - **安装后**：可 `snapshot diff` 列出本次安装产生的全部注册表更改（可读验证）
   - **卸载时**：对比**仍用最开始的基线**（非卸载前重照）——展示「卸载是否恢复原状/清除了什么」；
     **快照只在「下一次重新安装」时才替换**为新基线（新安装前重照）
5. **快照基线恢复（`snapshot restore`）**：CLI 先 `require_admin()` 并读取基线文件 `%ProgramData%\VxAPO\snapshots\{guid}.json`；无基线 → 拒绝（「无基线可恢复」）。
   槽位文本由 `parse_snapshot_guid` 解析（带/不带花括号两种 GUID；`(NoKey)` / `(NoValue)` 保持哨兵语义），以 `[SlotValue; 5]` 传给 driver `restore_snapshot_baseline(guid, &slots)`，返回 `RestoreReport`。
   - driver 先经 `uninstall_endpoint` 卸载 VxAPO（清 VxAPO CLSID、恢复微软 SysFx 模板、删 Child APOs 信息区、删 `ProcessingModes` 与旧配置值），再在 `Transaction` 内仅对 FxProperties 5 个槽位写回：
     基线中非 VxAPO 的第三方 GUID 写入当前为空的槽位；当前已是同一 GUID 视为已满足；当前被其他 APO 占用、或基线记录为 VxAPO 自身 CLSID 的槽位保留现状并记入 `skipped_slots`；
     基线为空且当前仍为空记入 `empty_slots`；实际写回的槽位名记入 `restored_slots`；告警记入 `warnings`。写失败时事务回滚到卸载后的状态并返回 `Err`（不重新安装 VxAPO）。
   - 不重建 Child APOs 信息区；`ProcessingModes`、配置开关保持卸载后的状态；仅恢复 5 槽位占用。
   - 基线文件保留供 `snapshot diff` 对照；回到安装态由 `install` 承担。
   - 文本输出（中/英文按 `--lang`）依次打印成功行、`写回槽位（N）`、`空槽位（N）`、可选的 `跳过槽位（N）` 与 `告警（N）`，末行提示仅恢复 5 槽位、基线保留且需运行 `install` 回到安装态。
6. **保留现有 `[x]` 注册表转储 + 诊断**：regdump/reg 辅助保留（调试工具价值）

### Phase D：P1 扩展（预留，不改 P0-7 主链）

- `preset list/apply/set-intensity`（P1-2）；EAPO config.txt 迁移由 `config convert` 承担（v9.11 已实现）
- 引导至 GUI App 的交互式向导（可选）

---

## 四.5 GUID 友好名称（补充 2026-08-04）

CLI 的 `knowledge/clsid.rs` 需**扩充 APO CLSID → 产品名映射**，使 `list/status` 能友好显示槽位中被
EAPO/VxAPO 占用的 CLSID（当前 `SYSTEM_APO_CLSIDS` 无友好名，槽位显示只有 `{d04e05a6...}` 属性名）。

### 4.5.1 EAPO / VxAPO pre/postmix CLSID（源码确认）

| 产品 | 类型 | CLSID | 来源 |
|------|------|-------|------|
| **EAPO** | PreMix（pre_mix） | `{EACD2258-FCAC-4FF4-B36D-419E924A6D79}` | RegistryHelper.h 29（源码实读） |
| **EAPO** | PostMix（post_mix） | `{EC1CC9CE-FAED-4822-828A-82A81A6F018F}` | RegistryHelper.h 31（源码实读） |
| **VxAPO** | PreMix | `{41C34613-D391-459D-A039-72B2B15A1A1D}` | vx_reg_props.rs（v7.5 正式 GUID） |
| **VxAPO** | PostMix | `{B4A97313-ABC0-45ED-9C33-428B20D39428}` | vx_reg_props.rs（v7.5 正式 GUID） |

> **实现**：`knowledge/clsid.rs` 增加 `KNOWN_APO_CLSIDS: HashMap<&str, &str>`（CLSID → "Equalizer APO PreMix" /
> "Equalizer APO PostMix" / "VxAPO PreMix" / "VxAPO PostMix"），`friendly_name`/槽位标注优先查此表。

### 4.5.2 Premix / PostMix 具体用法（二次明确）

| 概念 | 定义 | Windows 音频链位置 | 典型槽位（SfxEfx） | VxAPO 用法 |
|------|------|-------------------|---------------------|-----------|
| **Premix（前置混合）** | 在系统**混音器之后、效果链起点**处理的 APO | 引擎先跑 Premix 再混入其他流 | **SFX(2)**（Win10+）/ LFX(0)（Legacy） | VxAPO PreMix 实例：处理**独立流/输入源**（如单应用或捕获），child 前置委托每帧一次 |
| **PostMix（后置混合）** | 在**所有流混音之后、端点输出前**处理的 APO | 引擎混完所有流后跑 PostMix | **EFX(4)**（默认）/ MFX(3)（蓝牙）/ GFX(1)（Legacy） | VxAPO PostMix 实例：处理**最终混合输出**（系统全局 EQ/效果） |

**关键区分**：
- **EAPO 语义**：`preMix` 标志经 `APOInitSystemEffects.APOInit.clsid` 判定（EqualizerAPO.cpp 122）；
  安装时 `installPostMix = !input`（渲染设备才装 PostMix，DeviceAPOInfo.cpp 254）。
- **VxAPO 对齐**：PreMix 实例（`CLSID_VXAPO_PRE_MIX`）处理混音前流；PostMix 实例（`CLSID_VXAPO_POST_MIX`）
  处理混音后最终输出；两者共用同一 config.toml（per-device），child 委托均前置。
- **CLI 显示**：`list/status` 标注槽位占用时应显示「VxAPO PreMix/PostMix」「EAPO PreMix/PostMix」，
  便于用户快速识别哪个 APO 接管了哪个槽位（配合 v8.5 槽位失守检测提示重装）。

---

## 五、CLI 行为流（补充 2026-08-04——安装/验证/卸载，具体到函数、层次分明）

> **分层**：CLI 命令（参数解析/流程）→ CLI 辅助（resolve/snapshot/io）→ driver API（install 层唯一写入口）
> → driver 内部（Transaction/注册表）。行为流**只经 driver 公开 API**，不触碰 driver 内部实现。

### 5.1 安装流（`vxapo-cli install -d <device> [--mode ...] [--no-child]`）

```
main
 └─ cli::install(args)
     ├─ 1. require_admin()                                 # 非管理员 → 报错退出（约束 5）
     ├─ 2. (guid, name, conn) = resolve_device(args.device)  # 4.4.1：GUID 或枚举序号 → 三元组
     ├─ 3. config = InstallConfig::default_config()
     │      config.install_mode  = parse_mode(args.mode)     # --mode → InstallMode（缺省 SfxEfx）
     │      config.use_original_apo_premix  = !args.no_child # 默认 true：保留前任 PreMix 为子 APO
     │      config.use_original_apo_postmix = !args.no_child # 默认 true：保留前任 PostMix 为子 APO
     ├─ 4. snapshot_device(guid, replace=true)               # Phase C：**安装前建立/替换基线（只注册表）**
     │        #   5 槽位 + child_premix/child_postmix/child_apo_key_exists（JSON 对象）
     │        #   持久化 %ProgramData%\VxAPO\snapshots\{guid}.json（已存在不覆盖）
     │        #   （config 比对不属 CLI 快照——driver 目录监控 + spec 序列对齐，见 Phase C 注）
     ├─ 5. auto_register_driver()                            # 每次安装刷新全局 APO 注册（幂等，补全 AudioEngine 键）
     ├─ 6. install_endpoint(&guid, &name, &conn, &config, true)  # driver：Note 47 七步 + v8.5 全量/非全量判定 + verify=true 管线自检
     │     └─（driver 内部，CLI 不可见）：
     │        internal: child_apo_key_exists(guid)           # → 全量备份 / 非全量（失守覆盖 childapo）路径
     │        internal: Transaction 保护（失败逆序回滚）
     │        internal: write FxProperties 槽位 + childApoPath 安装信息区 + 处理模式 GUID
     │        internal: DisableProtectedAudioDG=1            # 第三方 APO 可加载前置
     │        internal: verify=true → 激活 IAudioClient 管线自检（E3.4 v8.3：GetMixFormat + Initialize）
     │        internal: restart AudioSrv                     # 新槽位拓扑生效（EAPO 安装对齐）
     ├─ 7. 成功 → 打印「已安装 <guid>（模式 <mode>，子 APO 保留=...）」；失败 → 打印 driver Err + 建议 snapshot 恢复
     └─ 8. （可选）config set / config show 验证安装后配置（见 5.2 后续步骤）
```

> **`--verify` 分支**：`--verify` 不走 `install_endpoint` 尾部重启/自检，改走 5.1b 验证闭环
> （写入 → 整服重启 → 命名管道验证 → 计分重试）；App 提权路径以 `--progress-file`
> 增量读取事件，stdout 直连路径逐行读 JSON。

### 5.1b 验证安装流（`install --verify`，2026-08-19 新增）

**签名**：`install -d <device> [--mode ...] [--no-child] [--verify] [--timeout=<sec>] [--progress-file=<path>]`

**事件协议**：每行一条 JSON，同时输出到 stdout 与 `--progress-file`（追加 + flush）：

| 事件 | 字段 | 语义 |
|------|------|------|
| `{"event":"install_write","mode":"SfxMfx"}` | mode | 已写入注册表（`write_install_config`，覆盖安装；mode 输出为大写） |
| `{"event":"service","action":"stopping\|stopped\|starting\|running"}` | action | 整服重启阶段（依赖服务感知，poll STOPPED/RUNNING） |
| `{"event":"test","pipe":"VxAPODeviceTest_<pid>_<nanos>","mode":"..."}` | pipe | 随机管道名（`VxAPODeviceTest_{pid}_{nanos}`，`nanos` 取自系统时钟纳秒）已建 + `HKLM\SOFTWARE\VxAPO\DeviceTestPipeName` 已写，开始触发 |
| `{"event":"test","mode":"..."}` | mode | 进入验证阶段（用户端不含计分字段；计分仅 CLI 内部用于重试与 complete） |
| `{"event":"retry","from":"...","to":"...","reason":"..."}` | from/to | 未满分 → 覆写下一模式重试 |
| `{"event":"phase","name":"admin"}` | name | 安装前阶段事件（`admin` / `resolve` / `snapshot` / `register` / `config` / `verify`；仅提供 `--progress-file` 时输出） |
| `{"event":"trace","step":"..."}` | step 等 | 诊断用调试事件（进度文件与 stdout；App 忽略未知类型） |
| `{"event":"complete","success":true,"mode":"...","score":33,"attempts":1}` | success | 成功，退出码 0 |
| `{"event":"complete","success":false,"best_mode":"...","best_score":30,"attempts":3}` | best_* | 全部失败，保留最高分配置，退出码 1 |

**流程**：

```
 install_verify(dev, config, timeout, progress_file, json)
 ├─ timeout_secs = max(--timeout, 1)；deadline = now + timeout_secs（溢出则无预算上限）
 ├─ watchdog = Watchdog::start(watchdog_secs(timeout_secs))
 │    watchdog_secs = max(20s, timeout_secs + 30s)，封顶 24h；到点 std::process::abort()
 ├─ saved_slots = capture_pre_install_slots(guid)   # 安装前 5 槽位原值（保留值类型）
 ├─ 模式序 = [preferred] + [sfx_efx, sfx_mfx, lfx_gfx] 去掉 preferred（EAPO 回退序）
 ├─ 每模式（超过 deadline 即停止）:
 │    ├─ write_install_config（纯注册表写入，事务保护）
 │    ├─ stop_audio_service_with_dependents(3) → start_audio_service_with_dependents(5)
 │    │    （约 300ms 静默后进入管道验证）
 │    ├─ 清理上次残留的 DeviceTestPipeName → 建随机命名管道 VxAPODeviceTest_<pid>_<nanos>
 │    │    （8 个服务端实例；DACL = SYSTEM + Administrators + Everyone（WD）；消息模式；
 │    │     PIPE_REJECT_REMOTE_CLIENTS 拒绝远端客户端，仅本机可连）
 │    │   + 写 HKLM\SOFTWARE\VxAPO\DeviceTestPipeName → emit test{pipe}
 │    ├─ trigger_apo_load：IMMDevice→IAudioClient→GetMixFormat→Initialize(shared, 100ms)
 │    │   （仅 Initialize 不启动流，对齐 EAPO；E_PENDING/DEVICE_INVALIDATED 重试 5×500ms；
 │    │   无触发级超时，慢设备不受限；触发在线程中执行，按设备 GUID 过滤）
 │    ├─ 管道收集 ≤2s（按截止时间；收到全部预期阶段提前结束）：只接受 deviceGuid 匹配当前
 │    │   端点（大小写不敏感）的消息，其他端点或空 deviceGuid 忽略；driver DLL Initialize 上报阶段 JSON
 │    ├─ 计分：premix_init 20 / postmix_init 10 / child_premix 2 / child_postmix 1
 │    │   满分 render=33、capture=22；子 APO 判据 = 注册表期望存在且收到 child_apo
 │    │   （或期望为空视为通过——无原始 APO 的干净安装也拿满分）
 │    └─ 清理：删 DeviceTestPipeName + 关管道（finally 恒清理）
 ├─ score == max → complete success:true（带 mode/score），退出 0；--json 时追加打印 CliOk 行
 │    （不额外重启端点——服务重启已重建端点图，避免安装期间二次打断音频）
 └─ 全部失败或中途错误 → fail_verify：
      if attempts > 0 && wrote_any → rollback_install：uninstall_endpoint 卸载 VxAPO，
      再把 saved_slots 中仍为空的槽位写回安装前原值（不覆盖安装期间接管槽位的第三方 APO，按原值类型写；
      无法恢复项作为告警返回）→ start_audio_service_with_dependents + ensure_audio_service_running
      → complete success:false（带 best_mode/best_score/attempts）→ 退出 1（错误文本经 stderr 或 --json CliError）
```
**超时**：全局看门狗为 `max(20s, --timeout + 30s)` 封顶 24h；`--timeout` 下限 1s。阶段预算：停服 3s、启动 5s、管道收集 ≤2s、触发仅 E_PENDING/DEVICE_INVALIDATED 重试 5×500ms（无触发级超时）。


### 5.2 验证流（`install` 后 → `config set` + `config show` + `status`）

```
vxapo-cli config set -d <device> -f <file>
 └─ cli::config_set(args)
     ├─ 1. (guid, ..) = resolve_device(args.device)
     ├─ 2. path = C:\ProgramData\VxAPO\{guid}\config.toml       # v8.9 系统级 CONFIG_ROOT（audiodg/SYSTEM + 用户进程共用）
     ├─ 3. fs::create_dir_all(parent) + 读源文件 args.file 内容原样写 path（纯复制，不改写）
     └─ 4. 写回后自检：`config show` 读回（文件级）；DSP 合法性由 driver 热重载承担

vxapo-cli config show -d <device>
 └─ cli::config_show(args)
     ├─ 1. resolve_device → guid
     ├─ 2. path = C:\ProgramData\VxAPO\{guid}\config.toml       # v8.9 系统级 CONFIG_ROOT
     ├─ 3. fs::read_to_string(path) → 打印内容
     └─ 4. 打印 config.toml 内容（文件级读回验证，不解析 DSP 语义）

vxapo-cli status / list
 └─ cli::status() / cli::list()
     ├─ 1. devices = enumerate_devices()                        # driver：唯一枚举入口
     └─ 2. 逐设备打印：endpoint 名 / installed_version / install_mode / 5 槽位占用（knowledge::KNOWN_APO_CLSIDS
            友好名「VxAPO PreMix/PostMix」「EAPO PreMix/PostMix」）/ is_disabled / is_unplugged
     └─ 3. 槽位失守标注（v8.5）：安装模式 premix/postmix 槽位 ≠ VxAPO CLSID → 「⚠ 已被 <友好名> 接管，需重装」
         （触发 install 重装 → install_endpoint 内建覆盖备份 childapo 最新前任）
```

### 5.3 卸载流（`vxapo-cli uninstall -d <device>`）

```
main
 └─ cli::uninstall(args)
     ├─ 1. require_admin()
     ├─ 2. (guid, ..) = resolve_device(args.device)
     ├─ 2b. **残留兜底**：`find_endpoint_path(guid)` 失败且该 guid 在 `stale list` 中
     │         → 直接转 `stale_cleanup(guid)`，清 Child APOs 键 + 配置目录后返回
     ├─ 3. **不重照快照**（基线保持，明确）——`diff_snapshots(baseline, current)` 用**最开始的基线**
     │        # 展示「卸载是否恢复原状/清除了什么」；基线只在下次重新安装时替换（`snapshot_device(replace=true)`）
     ├─ 3b. **卸载前置停服（CLI 层）**：`stop_audio_service` →
     │        `audiodg::wait_for_audiodg_exit(5000)` **事件驱动等待**
     │        （Toolhelp 取 PID → OpenProcess(SYNCHRONIZE) → WaitForSingleObject；
     │         实测 7 ms 返回，旧实现是固定 `sleep(1500)`），目的是释放
     │         `vxapo_driver.dll` 模块映像（见 ④ 说明），**不是**"解锁槽位值"
     ├─ 4. uninstall_endpoint(&guid)                            # driver：停服务 → 删除 FxProperties 槽位 VxAPO CLSID → 重启端点/服务
     │     └─（driver 内部）停止 AudioSrv —— 不是为"能删值"（删值只需 KEY_SET_VALUE
     │          句柄；实测 DLL 已加载 + audiodg 持有点端时删值仍成功），而是为
     │          ①释放 vxapo_driver.dll 模块映像（否则随后重装/换 DLL 无法覆盖；
     │          NSIS installer-hooks 同样为此停服务）②让端点重启后 APO 链立刻重建
     │     └─（driver 内部）删除 childApoPath\{guid} 整个键（v8.5 卸载必删——再次安装回全量路径）
     │     └─（driver 内部）重启 AudioSrv（恢复输出）
     ├─ 5. 成功 → 打印「已卸载 <guid>」+ `snapshot diff`（`+`/`-`/`~` 前缀逐项 + 变更统计行）
     └─ 6. 失败 → 打印 driver Err（步骤级错误 → 5.4）+ `snapshot diff` + 建议 `snapshot restore`
```

### 5.4 命令状态流（补充 2026-08-04）

> **目标**：明确每个命令执行**需要判断什么**、命令执行把**输入窗口变成哪几种状态**、
> 每种状态**可执行的命令**、以及**状态切换逻辑**——保证每步骤**绝对严格 + 可读反馈 + 错误检验**（要求）。

#### 5.4.1 状态定义（CLI 设备的生命周期态）

| 状态 | 判定依据（`DeviceInfo` + 快照存在性） | 含义 |
|------|--------------------------------------|------|
| **U**nmanaged（未管理） | `!is_installed()` && 无快照 | 设备从未被 VxAPO 安装/管理 |
| **B**aselined（已基线） | `!is_installed()` && 有快照（基线） | 曾安装已卸载/仅建基线，当前槽位非 VxAPO |
| **I**nstalled（已安装） | `is_installed()` && 有快照（基线） | VxAPO 已接管槽位 + 安装前基线存在 |
| **L**ost（失守） | `is_installed()`（版本非空）但**安装模式槽位 ≠ VxAPO CLSID** | 槽位被第三方顶替（v8.5 失守） |

> 无快照 + `is_installed()` = 异常态（快照文件被删）——按 `L` 处理并提示「快照缺失，重装将重建基线」。

#### 5.4.2 命令 × 状态 矩阵（每种状态可执行的命令）

| 命令 | U | B | I | L | 前置判断（不满足 → 拒绝 + 可读错误） |
|------|---|---|---|---|--------------------------------------|
| `list` / `status` | ✅ | ✅ | ✅ | ✅ | 无（纯只读） |
| `config show` | ✅ | ✅ | ✅ | ✅ | 目标 config 存在性（不存在 → 提示「未配置」） |
| `snapshot diff` | ✅ | ✅ | ✅ | ✅ | 快照存在（无 → 「无基线，先 install」）；不存在 → 报错 |
| `install` | ✅ | ✅ | ✅ | ✅ | ① 管理员 ② resolve_device 成功 ③ `is_installed()` 时确认「重装将替换基线」 |
| `config set` | ✅* | ✅* | ✅ | ✅ | ① 目标目录可创建 ② 源文件存在可读 ③ **若非 I 态 → 警告「设备未安装，配置不会生效」仍执行**（*U/B 允许但告警） |
| `uninstall` | ❌ | ✅ | ✅ | ✅ | ① 管理员 ② 快照存在（无 → 拒绝「无基线可对比」）③ `is_installed()` 或 L 态才可卸 |
| `snapshot restore` | ❌ | ✅ | ✅ | ✅ | 快照存在（无 → 拒绝）；恢复后再 `status` 校验 |

#### 5.4.3 状态切换逻辑（命令执行后的状态转移）

```
U ── install（建立基线 + 安装）──────────► I
U ── snapshot diff（无基线）→ 拒绝（错误）→ 仍 U
B ── install（replace 基线 + 安装）──────► I
B ── uninstall（无槽位可卸）→ 拒绝 → 仍 B
I ── 槽位被第三方改写 ──────────────────► L（status 检测发现：安装模式槽位 ≠ VxAPO CLSID）
I ── uninstall（删槽位 + 删 childApoPath 键；基线保持）─► B
L ── install（失守重装：覆盖备份 childapo 最新前任 + 重装）─► I
L ── uninstall（清槽位；基线保持）──────► B
任意 ── 重新 install 且已安装 → 替换基线 + 重新安装 → I
```

**每步骤绝对严格错误检验（要求）**：任何命令失败不得静默——

1. driver 返回 `Err` ≠ 空 → 打印**错误码 + 错误消息 + 所属步骤**（如 `install_endpoint 步骤 4（写子 APO 配置）失败：...`）
2. 每步骤操作前**断言前置**（见 5.4.2「前置判断」列），失败 → 打印「拒绝：<原因>」并**不进入下一步**
3. 成功后**打印明确反馈**（如 `✓ 已安装 <guid>`、`✓ config 已写入（<N> 字节），语法有效`），失败打印 `✗ <错误>`
4. `snapshot diff` 每次执行后**打印统计行**：`变更：+N 新增 / -M 删除 / ~K 修改 / 0 无变化`（可读性）
5. 涉及写操作（install/uninstall/config set/snapshot restore）失败时**提示恢复路径**（快照 restore / 重试命令）

### 5.5 端到端验证索引（P0-7 DoD 对应）

```
① install → status                    # 验证 FxProperties 槽位被 VxAPO CLSID 接管 + childApoPath 键创建
② install → config set → config show  # 验证 config 写入 + 语法可读回
③ install → config set → 播放音频     # P0-4 手动听感验证（热重载生效、无爆音）
④ install（use_original=true）→ 播放  # P0-6 child 委托链端到端联调（真实 audiodg + 已注册 APO）
⑤ uninstall → status                  # 验证槽位还原/清空 + childApoPath 键删除 + 再安装回全量路径
⑥ 槽位失守模拟：手动改槽位为非 VxAPO → status 标注失守 → install 重装 → childapo 覆盖为最新前任（P0-6 ④）
```

### 5.6 旧 GUID 残留流（`stale`，2026-09-10 新增）

**签名**：

```text
vxapo-cli stale list [--json]
vxapo-cli stale migrate --from <oldGuid> --to <newGuid> [--config-from <guid>] [--snapshot-from <guid>] [--json]
vxapo-cli stale cleanup -d <guid> [--json]
vxapo-cli stale fix-acl -d <guid> [--json]
```

```text
stale list（只读，无需提权）
 └─ driver install::device::stale::list_stale_installs()
     扫描 HKLM\SOFTWARE\VxAPO\Child APOs\{旧GUID} + C:\ProgramData\VxAPO\{旧GUID}
     + snapshots\{旧GUID}.json，按**分层身份**匹配活跃端点（v9.24：
       端点历史属性 → 老端点键实例 ID → 记录落盘身份 → 硬件 ID+产品名唯一命中；
       歧义/未命中维持 unmatched，不猜）
     → 输出 StaleInstall[]（target_state = matched_healthy / matched_partial / unmatched，
       matched_by = endpoint_history / device_instance_id / stored_identity / hardware_id / null）

stale migrate（需管理员）
 └─ 1. require_admin
    2. **不停服**（2026-09-16 实测：写/删 FxProperties 值只需 KEY_SET_VALUE 句柄，
       audiodg 持有点端不影响；停服只是历史误解）
    3. migrate_install(from, to, config_from, snapshot_from)
         · 来源缺省：同设备实例的旧记录 vs 目标现有文件 → 最新 config、最早 snapshot
         · 迁移 config.toml + snapshot → 修复新 GUID 安装状态 → 删旧 GUID 记录
         · 刷新目标记录身份值并把 EndpointHistory 写回并集（含新 GUID，供下次 GUID 刷新认回）
         · 目标已有文件先备份到 C:\ProgramData\VxAPO\_migration_backup\{guid}\
         · 修复分支写完后 driver 调 restart_endpoint_device 让槽位改写生效（引擎缓存 APO 链）
    4. 输出 MigrationReport（success/config_migrated/snapshot_migrated/install_repaired/
       removed_guids/warnings）；收尾确保 audiosrv 运行（幂等）

stale cleanup（需管理员）
 └─ cleanup_orphan(guid)：清理无法匹配活跃端点的旧记录

stale fix-acl（需管理员）
 └─ fix_config_acl(guid)：给交互用户授予 config/snapshot 的 Modify（icacls SID *S-1-5-4）
```

> 迁移走提权 CLI，config.toml 可能继承管理员 ACL；App 首次写入被拒时会自动调用
> `stale fix-acl` 再重试（见 App 引用规范 §4.4）。

---

## 六、修改约束（硬性）

1. **不触碰 pipeline/RT**：CLI 仅依赖 `install/` + `config/parser`（读回验证）+ `sys/`（经 driver）；
   违反 overview/项目概览.md 三层分离禁止。
2. **不自行写注册表**：install/uninstall 一律走 `install_endpoint`/`uninstall_endpoint`（Transaction 保护）；
   槽位失守检测只读（`enumerate_devices` + `read_all_slots`），写动作经 driver。
3. **不重复实现**：端点枚举用 `enumerate_devices`（唯一入口，install 5.4）；废弃 CLI 自实现 winreg 枚举。
4. **config 写归 CLI**：driver 只兜底 default config（object 7.1.8）；CLI 负责 config set（intent
   「应用层写文件」）。
5. **权限**：install/uninstall 需管理员（写入 HKLM）；CLI 检测非管理员运行时应提示并拒绝操作。
6. **残留迁移属安装层写操作**：`stale migrate/cleanup/fix-acl` 需管理员，且只经
   `install::device::stale` + `install::selector::operation` 提供的 API，不自行写注册表。

---

## 七、关联

- P0-7（roadmap）：CLI 端到端验证——本规范落地后 P0-7 可进入 Implementing
- P0-6 遗留：child 委托链完整测试 + P0-4 听感验证——均靠 CLI（install/config set）端到端联调覆盖
- overview/项目概览.md 五节（三层分离）/ 七节（槽位失守检测 v8.5）/ 十一（config.toml 模型）——CLI 行为上位约束
