## 六、`config/` 模块规范

**边界**：不知道 `install/`、`object/`。只负责解析配置文件，构建 Filter 链。**不直接操作 `Chain`**。

**允许依赖**：
- `sys/`
- `utils/`
- `pipeline/dsp/filter.rs`（Filter trait + DspContext）
- `pipeline/dsp/model.rs`（ChainModel / EffectType，v9.11 转换目标）
- `pipeline/dsp/factory.rs`（`create_from_model` 静态分派，v9.11）
- （通道名由调用方注入 `DspContext.channel_names`，config **不直接依赖** `sys/audio_defs`）

**禁止依赖**：
- `install/`、`object/`
- `pipeline/process.rs`、`pipeline/chain.rs`、`pipeline/context.rs`
- **任何 `pipeline/dsp/*.rs` 具体实现文件（如 `peq_hybrid.rs`、`wide.rs`）**

---

### 完整模块树

```
config/
├── parser.rs              # TOML 配置解析（FileModel → ChainModel → 链）
├── model.rs               # FileModel（serde，含 name/group/meta APP 元数据）
├── error.rs               # ConfigError 错误类型
├── watcher.rs             # 配置文件变更监控
```

### 6.0 v9.11 TOML 配置模型（现行，取代旧逐行命令）

> v9.11 起配置文件为 `config.toml`（per-device `C:\ProgramData\VxAPO\{GUID}\config.toml`）。
> 旧 `config.txt` 逐行命令体系（`config/commands/*`、EAPO 对齐、GraphicEQ: 等）
> 全部移除；迁移工具 `vxapo-cli config convert` 做一次性转换。

**双模型分层（定稿）**：
- `FileModel`（`config/model.rs`）：TOML 反序列化目标，含 `version` /
  顶层 `enabled`（v9.18 总开关，false = 整链 passthrough）/ `[meta]` /
  `[[effects]]`（`name`/`group` 为 APP 元数据）；
- `ChainModel`（`pipeline/dsp/model.rs`）：纯 DSP 语义模型（类型、参数、
  `enabled`、`channels`），无 APP 元数据；
- 转换（`FileModel → ChainModel`，含范围/段数/声道名校验）是 **config 层职责**；依赖方向保持
  `config → pipeline/dsp`。

**Schema（v1）**：

```toml
version = 1

[meta]
app = "vxapo"
schema = 1

[[effects]]
type = "peq"
name = "脚步声增强"          # 可选，APP 元数据，driver 忽略
group = "FPS 预设"           # 可选，APP 元数据，driver 忽略
crossover_hz = 200
[[effects.bands]]
fc = 1000
gain_db = 3.0
q = 1.0
```

**效果器类型（v1 保留集）**：`peq`（混合式，见 `pipeline 4.22`）、`preamp`、
`aural`、`reverb`、`compressor`、`wide`、`loudness`；`enabled = false` 旁路；
`channels = ["FL", "FR"]` 限定作用声道（缺省全部）。旧 `maximizer` / `leveler`
类型与旧参数键被接受但忽略，映射为 `compressor` 默认参数。

**校验**：未知 type / 未知键 / 不适用字段 / 缺必填键 / 超范围 / PEQ 段数不在 [1, 31] /
声道名重复或不存于设备 → 整文件解析失败，保留旧链。

> **段数上限按块计（v9.x 现状，勿写成「全局合计 ≤ 31」）**：单块 1–31；**声道未声明**的块共享
> 31 段预算（`unscoped 'peq' bands count 32 exceeds max 31`）；**声明声道**的块按声道各自 31
> 段（`channel 'L' peq bands count 32 exceeds max 31`）——因此 `L 20 + R 20` 合法，
> 跨声道合计可超 31。依据：`config/model/tests.rs`——
> `total_peq_band_cap_enforced`（未声明声道共享预算，报
> `unscoped 'peq' bands count 32 exceeds max 31`）、`per_channel_peq_band_cap`（按声道各自 31，
> `L 20 + R 20` 通过、单声道 32 报 `channel 'L' peq bands count 32 exceeds max 31`）、
> `band_count_out_of_range_rejected`（单块 32 段报 `out of range [1, 31]`）、
> `single_band_peq_accepted`（单块下限 1 段合法）。App 侧 `addBand` / `applyPreset`
> 按同一口径校验：未开通道选择器按整设备计数，开启后按当前声道计数。

**指纹与热重载**：spec 指纹 = `EffectConfig::spec()`（DSP 字段稳定序列化，
`name`/`group`/`meta` 不参与）；watcher 监控 `config.toml`。
```

---

### 引用约束总表

> v9.17（单一事实源）：本表不再独立维护——以主规范
> `模块引用规范（无详细模块版）.md` 第十一节「引用约束总表」为唯一基线，
> config 各文件的允许/禁止依赖逐行见主规范。

---

### 6.1 `config/error.rs`

**职责**：配置解析专用错误类型。

**引用来源**：无外部依赖

**导出给**：`config/` 所有子模块

**公开 API**：

```rust
#[derive(Debug, Clone)]
pub enum ConfigError {
    /// 文件 I/O 错误。
    IoError { path: String, message: String },
    /// 命令语法错误（含文件名和行号）。
    SyntaxError { file: String, line: usize, message: String },
    /// TOML 反序列化失败（v9.11）。
    TomlError { file: String, message: String },
    /// FileModel → ChainModel 转换/校验失败（v9.11）。
    ModelError { file: String, message: String },
    /// AbortFile 终止（Device: 命令设置）。
    AbortFile,
}

impl std::fmt::Display for ConfigError { ... }
impl std::error::Error for ConfigError {}
```

> `ConditionFalse` 为历史变体，仅作参考保留；不作为错误返回——条件不满足时跳过行即可，不影响解析流程。

---

### 6.2 `config/parser.rs`

**职责**：配置文件解析器（v9.11 TOML）。读取 `config.toml` → `toml::from_str::<FileModel>`
→ `to_chain_model`（校验）→ `factory::create_from_model` 构造 Filter 链，并产出配置指纹
（`EffectConfig::spec()` 序列——供 object 层热重载判定配置是否实质变化）。

**引用来源**：
- `crate::config::error::ConfigError`
- `crate::config::model::FileModel`
- `crate::pipeline::dsp::model::{ChainModel, EffectType}`
- `crate::pipeline::dsp::filter::{Filter, DspContext}`
- `crate::pipeline::dsp::factory::create_from_model`
- （通道名由 `DspContext.channel_names` 注入，config 不直接依赖 `sys/audio_defs`）

**导出给**：`object/apo.rs`（Lock/热重载）

---

#### ConfigParser

> **本节以下 API 列表为 v9.11 前的文本命令实现（已全部移除）**：`normalize_tokens`、`normalize_number`、
> `split_command_value`、`produce_spec`、`is_known_dsp_command` 以及 `XxxFactory` 动态注册表——
> **这些符号现均不存在**（全仓搜索为 0 处）。现行解析器 API 见 `config/parser.rs`：
> `ConfigParser::parse_file_with_spec(path, ctx) -> (Vec<Box<dyn Filter>>, SpecChain)`，流程为
> `toml::from_str::<FileModel>` → `FileModel::to_chain_model` → `factory::create_from_model`。
> 本节保留的 v7.9 / v7.11 / v8.3 沿革与 EAPO 对比注记属**历史依据**，仍然有效；旧文本格式的
> 转换入口在 CLI（`vxapo-cli/src/commands/convert.rs`，EAPO txt → TOML）。

```rust
/// 配置指纹（v9.11）：`EffectConfig::spec()` 稳定序列化（DSP 字段，
/// `name`/`group`/`meta` 不参与）。有序 spec chain 逐项比较用于热重载判定。
pub type FilterSpec = String;

/// 配置指纹（spec chain）：一次完整解析产出的 filter_spec 有序序列
/// （`[[effects]]` 数组表顺序即处理顺序）。
pub type SpecChain = Vec<FilterSpec>;

/// 配置文件解析器。
/// v9.11：无状态（模型校验在 config/model.rs），TOML → FileModel → ChainModel
/// → `factory::create_from_model` 构造 Filter 链。
pub struct ConfigParser;

impl ConfigParser {
    pub fn new() -> Self;

    /// 解析配置文件（config.toml）。缺失 = passthrough（v9.12）；
    /// 语法/模型校验失败 → 整文件失败（调用方按场景降级：Lock → passthrough，
    /// 热重载 → 保留旧链）。
    /// 返回 Vec<Box<dyn Filter>>。
    pub fn parse_file(&self, path: &str, ctx: &DspContext) -> Result<Vec<Box<dyn Filter>>, ConfigError>;

    /// 解析配置文件，同时产出配置指纹（v7.9，P0-4 配置变更检测主入口）。
    /// 返回 `(滤波器列表, SpecChain)` 双元组；128KB 上限 `MAX_CONFIG_FILE_SIZE`。
    pub fn parse_file_with_spec(&self, path: &str, ctx: &DspContext)
        -> Result<(Vec<Box<dyn Filter>>, SpecChain), ConfigError>;

    /// 解析配置字符串（TOML）。
    pub fn parse_string(&self, content: &str, ctx: &DspContext) -> Result<Vec<Box<dyn Filter>>, ConfigError>;

    /// 解析行列表（兼容入口：按换行拼接后走 TOML 解析）。
    pub fn parse_lines(&self, lines: &[String], ctx: &DspContext) -> Result<Vec<Box<dyn Filter>>, ConfigError>;
}
```

---

##### filter_spec 产出契约（v7.9，P0-4；v9.11 起为 `EffectConfig::spec()`）

**原则**：spec 是**文本指纹**，非 "DSP 语义等价"——v9.11 起由模型层
`EffectConfig::spec()` 统一产出（type/enabled/channels/全部参数，`{:.6}` 定精度），
`name`/`group`/`meta` 不参与（APP 元数据变化不触发热重载）。

```rust
/// 产出单条 filter_spec。**统一在分发层调用**（显式 handle 命令与裸注册表命令同走此路径）。
fn produce_spec(cmd: &str, value: &str) -> String {
    let sep = '\x1F';
    if value.is_empty() {
        // v7.11：无冒号行已提前 Err（split_command_value 单冒号校验），
        // 此分支保留为防御（正常不会再走到）。
        normalize_tokens(cmd, sep)
    } else {
        // 有冒号行（Preamp: -6.0 dB）：命令名小写 + 分隔符 + 参数体 token 规范化
        format!("{}{}{}", cmd.to_ascii_lowercase(), sep, normalize_tokens(value, sep))
    }
}
```

> **单位 token 边界**：token 规范化只对可 parse 为 f64 的 token 做 `normalize_number`，
> **不剥离单位**（`-6.0 dB` → `-6\x1FdB` ≠ `-6`）。单位 token 属 DSP 知识，
> 剥离会违背「spec 由 parser 产出、零 DSP 知识」原则。单位差异（`-6.0 dB` vs `-6.0`）
> 触发一次过渡——手动改文件本就是边缘场景，过渡有升余弦无听感爆音，可接受（overview/项目概览.md）。

**裸命令可达性修正反转（v7.11，执行端潜在问题② → 产品决策）**：
> **无冒号行不应被解析**（overview/项目概览.md「语法严格性」：冒号前字符串决定解析目标，必须是严格关键字）。
> **EAPO 行为事实（v8.3 补注，S5）**：EAPO 对无冒号行是**静默跳过**（FilterEngine.cpp 329-330：
> `pos = line.find(':')`，`pos==-1` 时整行不解析、无错误）——**VxAPO「拒绝报错」比 EAPO 更严格**，
> 属**有意差异**（intent「输入严格保证解析宽容」：写错必有反馈），非对齐。详见 `配置与DSP设计.md` §5「EqualizerAPO 行为参考」C23 条（`Equalizer 行为文档` 自 v9.11 起退役、v9.15 后随文档重组移除）。
> 因此 **v7.9 的裸命令可达性修正删除**：
> - `split_command_value` 零冒号 → `SyntaxError「缺少冒号」`（整体失败），不落 registry、不产出 spec；
> - 效果：`BogusCommand`（无冒号）→ 明确「缺少冒号」错误，而非被 Convolution 宽容语义
>   误接为「路径加载失败」；`Convolution: ir.wav -6` 只能通过显式冒号触发。
> - `produce_spec(cmd, "")` 分支保留为防御（正常不会再走到——零冒号已提前 Err）。
> - 旧 v7.9 文本「值空且非条件/配置关键字时 try_create(cmd)（整行作参数）」**废弃**。

```rust
/// token 级规范化：按逗号/空格拆 token；可 parse 为 f64 的经 normalize_number，
/// 其余原样（'dB'、路径 'impulse.wav' 等不变）；用 sep 重新连接。
fn normalize_tokens(s: &str, sep: char) -> String { ... }

/// 数值规范化：去尾零 + 统一有效数字精度（如 6 位），
/// 使 `1000.0`/`1e3`/`1000` 归一为同一 spec。
fn normalize_number(f: f64) -> String { ... }
```

**产出规则**：

| 行格式 | 例子 | 产出 |
|--------|------|------|
| 冒号分隔 | `Preamp: -6.0 dB` | `preamp\x1F-6\x1FdB` |
| 注释/空行 | `# 注释` | 不产出 |
| 纯配置命令（Device/If/Eval/Stage/Channel） | `Device: AbortFile` | 不产出自身；仅间接影响后续命令 |
| Include | `Include: "sub.txt"` | 不产出自身；递归展开子文件，子文件命令各自产出并内联 |
| DSP 显式 handle（Filter/GraphicEQ/Preamp/Copy/Delay/REW） | `Filter: OFF PK Fc 500 Hz Gain 0 dB Q 1.0` | `filter\x1Foff\x1Fpk\x1F500\x1F0\x1F1`（分发层对**原始行**产出，标准化由 handle 解析后的语义归一） |

> **单位 token 边界**：token 规范化只对可 parse 为 f64 的 token 做 `normalize_number`，
> **不剥离单位**（`-6.0 dB` → `-6\x1FdB` ≠ `-6`）。单位 token 属 DSP 知识，
> 剥离会违背「spec 由 parser 产出、零 DSP 知识」原则。单位差异（`-6.0 dB` vs `-6.0`）
> 触发一次过渡——手动改文件本就是边缘场景，过渡有升余弦无听感爆音，可接受（overview/项目概览.md）。

> **无冒号行在产出表中不再出现**（v7.11）：无冒号行已被 `split_command_value` 单冒号
> 校验拒绝（SyntaxError 整体失败），不产出 spec、不落 registry。旧 v7.9「裸命令可达性
> 修正」段落已废弃删除（见「裸命令可达性修正反转」注）。

---

#### 解析流程（现行）

当前解析器只做 TOML 解析：`toml::from_str::<FileModel>` → `FileModel::to_chain_model`（校验）→
`factory::create_from_model` 构造 Filter 链，`EffectConfig::spec()` 序列即配置指纹。
文件缺失按直通（空链）处理，语法或模型校验失败整文件失败，调用方按场景降级。

旧逐行命令体系的命令解析与命令处理器已整体移除，见 6.4。

---


### 6.3 `config/watcher.rs`

**职责**：配置文件变更监控（**Win32 事件驱动**，v7.8 修订——对齐 EAPO `notificationThread`）。
**不再使用轮询模式**（旧 2000ms 轮询延迟高、浪费 CPU）。

**引用来源**：
- `crate::config::error::ConfigError`
- `crate::utils::vx_error::VxApoError`
- `windows::Win32::Storage::FileSystem::{FindFirstChangeNotificationW, FindNextChangeNotification, FindCloseChangeNotification}`
- `windows::Win32::System::Threading::{WaitForMultipleObjects, WaitForSingleObject, CreateEventW, SetEvent}`
- `windows::Win32::Foundation::{HANDLE, WAIT_OBJECT_0}`

**导出给**：`object/apo.rs`

**公开 API**：

```rust
/// 监控到的变更事件类型。
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum WatchEvent {
    /// 目录发生变更（去重窗口已过，通知句柄已重置）或重载请求事件置位。
    DirectoryChanged,
    /// 限时等待到期且无事件，调用方据此做待重载的节拍重试。
    Timeout,
    /// shutdown 事件置位或句柄失效，调用方应退出循环。
    Shutdown,
}

/// 配置目录变更监控器（v7.8/v7.9/v7.10 事件驱动——**外部驱动模型**）。
///
/// 核心：监控 **目录**（非文件——文件被删除重建时句柄失效，目录天然健壮）。
/// **线程模型（v7.10 澄清，P0-4 执行端反馈①）**：
///   - `ConfigWatcher` **不自启线程**——只管理监控句柄 + 阻塞等待 API；
///   - 线程由**调用方**（`object/apo/reload.rs::start_watcher`，7.1.9）创建并驱动：
///     循环 `wait_event()`（目录变更 / 重载请求 / shutdown）→ `DirectoryChanged` 时
///     调用 `hot_reload_impl`（7.1.18）
///   - 去重窗口 10ms（对齐 EAPO：FindNextChangeNotification 后 WaitFor(1,10ms)
///     合并编辑器「写临时文件 + rename」的多次通知）
///   - 退出：shutdown_event 置位（或通知句柄失效）→ `wait_event` 返回 `Shutdown` →
///     调用方线程退出（UnlockForProcess 时 SetEvent + join 线程，v7.9 生命周期随锁定周期）
pub struct ConfigWatcher { ... }

impl ConfigWatcher {
    /// 创建监控器（**不启动线程**，v7.10 澄清）——句柄创建 + 状态初始化。
    ///
    /// - watch_dir：**监控目录**（如 `C:\ProgramData\VxAPO\{GUID}`），非 config.toml 文件本身
    /// - shutdown_event：外部持有的退出事件句柄（由 APO 实例持有；UnlockForProcess 时
    ///   `SetEvent` → `wait_event` 返回 `Shutdown` → 调用方 join 线程——v7.9 生命周期随锁定周期）
    /// - reload_event：重载请求事件（auto-reset；RT 侧 `signal_reload` 置位唤醒等待）
    /// - 去重窗口固定 10ms（v7.8，对齐 EAPO 实战；旧 500ms 过保守，延迟过高）
    ///
    /// **调用方接线（object 7.1.9 start_watcher）**：
    ///   spawn 线程 → 循环 `wait_event()`：
    ///   1. FindFirstChangeNotificationW(watch_dir, TRUE, FILE_NAME | LAST_WRITE)
    ///   2. WaitForMultipleObjects(shutdown_event | notify_handle | reload_event) → 异步等事件（非轮询）
    ///   3. 目录变更（**目录级，不区分文件**）或 reload_event 置位 → 返回 `DirectoryChanged`
    ///      → 调用 hot_reload_impl；仅 shutdown/句柄失效返回 `Shutdown`
    ///   4. FindNextChangeNotification + WaitForMultipleObjects(10ms)【去重】；重置失败先尝试
    ///      重建通知句柄，重建也失败才返回 `Shutdown`（绝不自旋）
    ///   5. 循环（spec 指纹短路 + reloading 防覆盖）；待重载期间用
    ///      `wait_event_timeout(250ms)` 区分 `DirectoryChanged`/`Timeout` 重试与 `Shutdown` 退出
    pub fn new(watch_dir: PathBuf, shutdown_event: HANDLE, reload_event: HANDLE) -> Self;

    /// 等待下一个事件：目录变更、重载请求或 shutdown（无限等待）。
    pub fn wait_event(&mut self) -> WatchEvent;

    /// 限时等待目录变更、重载请求或 shutdown，最多 timeout_ms；超时返回 Timeout。
    pub fn wait_event_timeout(&mut self, timeout_ms: u32) -> WatchEvent;

    /// 测试辅助：wait_event 的布尔包装（true = DirectoryChanged）。
    #[cfg(test)]
    pub fn wait_and_handle(&mut self) -> bool;

    /// 测试辅助：置位 shutdown 并关闭通知句柄（shutdown_event 由调用方持有并关闭）。
    #[cfg(test)]
    pub fn shutdown(&mut self);
}
```

> **待重载节拍**：watcher 线程在 `pending_reload=true` 且过渡未结束时，用
> `wait_event_timeout(250ms)` 等事件或节拍到期后重试，重试频率上限约 4 次/秒；
> 过渡结束帧由 RT 侧 `signal_reload` 置位 reload_event 立即唤醒，目录事件与
> shutdown 同样立即唤醒。`pending(transition)` 诊断日志仅在待重载由无到有时写一次，
> 避免过渡卡住时日志刷屏；`RELOAD spec-same` 每次事件仍按实际检查记录。

> **目录级语义（v7.9 澄清，P0-4）**：`FindFirstChangeNotificationW` 是**目录级通知**——
> 只告知"监控目录下有变更"，**不提供具体文件名**（文件名信息只有 `ReadDirectoryChangesW`
> 扩展才有）。因此 `WatchEvent::ConfigFileChanged(PathBuf)` / 文件名校验（旧 6.2）
> **无法实现**，v7.9 移除，统一为 `DirectoryChanged(watch_dir)`。
> object 层 `hot_reload`（7.1.18）对任何目录变更：128KB 闸门 → 重新解析 →
> spec 指纹比对（与 active_spec 逐项比较）——内容未变（无关文件/注释/重存）幂等跳过。
>
> **生命周期（v7.9）**：`ConfigWatcher` 由 `ApoObject.watcher: Option<ConfigWatcher>` 持有，
> `LockForProcess` 末尾创建（7.1.9）、`UnlockForProcess` `SetEvent` + join（7.1.10）。
> unlocked 期间无音频流，配置热重载无意义；重新 Lock 必然重读 config 建立新基线。
>
> **旧轮询模式废弃（v7.8）**：`poll()` / `should_poll()` / `poll_interval_ms` / `Deduplicator(500ms)`
> 移除——事件驱动 + 10ms 去重启用了相同防雨强语义，但延迟从 2000ms 级降至 10ms 级且无空闲 CPU。
> 仅 `poll_registry`（哈希比对）保留，因配置目录监控不依赖注册表、频次极低，无实时性要求。

---

### 6.4 历史命令体系（已删除）

v9.11 起，`config/commands/*` 逐行命令体系已整体移除。当前解析只使用 TOML 模型，
效果器由 `pipeline/dsp/factory.rs` 静态分派构造。旧命令语法、`GraphicEQ:`、
`Channel:` 等行命令不再作为运行时格式；迁移由 `vxapo-cli config convert` 完成。

详细效果器参数与 DSP 行为见 `driver/zh/配置与DSP设计.md`。
