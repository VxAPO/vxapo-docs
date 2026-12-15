## 七、`object/` 模块规范（最终版）

**边界**：胶水层。Windows 加载 DLL 时创建的 COM 对象。允许依赖所有模块。

**允许依赖**：所有其他模块（`sys/`、`pipeline/`、`install/`、`config/`、`utils/`、`telemetry/`）

---

### 完整模块树

```
object/
├── apo.rs              # APO 核心模块入口（ApoObject + 四个 _Impl 接口实现）
│   └── apo/
│       ├── state.rs        # ApoState / StateCell / TransitionError / LockGuard
│       ├── inner.rs        # ApoObjectInner + build_dsp_context + 启动淡入
│       ├── init.rs         # Initialize + GetRegistrationProperties（+ sysfx 自愈）
│       ├── negotiate.rs    # 格式协商（extract_format_ref / check_format_supported）
│       ├── process.rs      # APOProcess / LockForProcess / Calc frames / Reset / GetLatency
│       ├── reload.rs       # WatcherState + start_watcher / stop_watcher / hot_reload_impl
│       ├── config.rs       # per-device 配置路径解析 + 诊断日志
│       ├── lock_key.rs     # config_stamp（mtime, size）——重锁链复用键
│       ├── rtdump.rs       # RT 诊断转储（内存缓冲，Unlock 时落盘）
│       ├── test_pipe.rs    # DeviceTestPipeName 通知（测试插桩）
│       ├── aggregate.rs    # COM 聚合外壳（NApo / 非委托 IUnknown）
│       ├── child.rs        # 子 APO COM 生命周期管理（类型化接口持有）
│       └── process/tests.rs
├── factory.rs          # #[implement(IClassFactory)] + LOCK_COUNT
├── ref_count.rs        # INST_COUNT 原子计数
├── vx_reg_props.rs     # REG_PROPS ×2 + 查询辅助 + COM 注册条目
└── dll_exports.rs      # DllMain + 五个 COM 导出函数 + register_apo_with_path
```

---

### 引用约束总表

> v9.17（单一事实源）：本表不再独立维护——以主规范
> `模块引用规范（无详细模块版）.md` 第十一节「引用约束总表」为唯一基线，
> object 各文件的允许/禁止依赖逐行见主规范。

> 较原规范变更：`dll_exports.rs` 不再依赖 `installation/clsid_entries`，改为依赖 `object/vx_reg_props`（注册条目已合并）。

---

### 7.1 `object/apo.rs` — ApoObject 定义

**职责**：ApoObject 实现三个 APO 接口，持有完整生命周期状态（原子状态机 + 双链过渡 + 互斥保护）。

**引用来源**：
- `crate::sys::com::apo_interfaces::*`（三个 APO trait + IAudioMediaType）
- `crate::sys::com::apo_types::*`（POD 类型）
- `crate::sys::com::prelude::*`（IUnknown、implement、HRESULT 常量）
- `crate::sys::registry::RegKey`
- `crate::object::child::ChildApo`
- `crate::object::vx_reg_props::{CLSID_VXAPO_PRE_MIX, CLSID_VXAPO_POST_MIX, props_for_clsid}`
- `crate::object::ref_count`
- `crate::pipeline::process::{process_audio, process_chain_interleaved, ProcessParams, ProcessStatistics}`
- `crate::pipeline::chain::Chain`
- `crate::pipeline::context::PipelineContext`
- `crate::pipeline::format::{extract_format, is_float_format, AudioFormat}`
- `crate::sys::audio_defs::get_channel_names`
- `crate::sys::com::apo_types::APOInitSystemEffects`（Initialize 初始化数据，v7.2）
- `crate::sys::com::prelude::guid_to_string`（设备 GUID 格式化，v7.2）
- `crate::pipeline::dsp::filter::{DspContext, DeviceType, ProcessingStage}`
- `crate::pipeline::dsp::transition::{SmoothingProvider, mix_buffers, default_smoothing_length}`
- `crate::config::parser::ConfigParser`
- `crate::config::watcher::ConfigWatcher`
- `crate::install::audiodg::ensure_can_load`
- `crate::utils::vx_error::*`
- `crate::telemetry::logger::Logger`

---

#### 7.1.1 特殊 GUID 常量

```rust
/// FxProperties 键不存在。
///
/// 设备注册表路径下根本没有 FxProperties 子键。
/// init.rs 在此状态下回退到默认初始化逻辑。
pub const APOGUID_NOKEY: GUID = GUID::from_values(
    0x00000000, 0x0000, 0x0000,
    [0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x01],
);

/// FxProperties 值为空或被其他 APO 占据。
///
/// FxProperties 键存在，但目标 GUID 槽位值为空字符串、
/// 或者已被系统 APO / 第三方 APO 写入了非 VxAPO 的 GUID。
/// apo_conf.rs 在此状态下跳过子 APO 创建。
pub const APOGUID_NOVALUE: GUID = GUID::from_values(
    0x00000000, 0x0000, 0x0000,
    [0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x02],
);

/// 空 GUID（全零），用于初始化和比较。
pub const GUID_NULL: GUID = GUID::from_values(
    0x00000000, 0x0000, 0x0000,
    [0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00],
);
```

**查询辅助**：

```rust
/// 判断给定 GUID 是否为特殊值（NOKEY / NOVALUE）。
pub fn is_special_guid(guid: &GUID) -> bool;

/// 判断给定 GUID 是否为有效的 APO CLSID（非特殊值、非空）。
pub fn is_valid_apo_guid(guid: &GUID) -> bool;

/// 判断两个 GUID 是否代表同一个 APO。特殊值之间不相等（NOKEY ≠ NOVALUE）。
pub fn guid_matches(a: &GUID, b: &GUID) -> bool;
```

---

#### 7.1.2 ApoObjectState（已移除）

> **代码实证移除**：本节先前描述的 `ApoObjectState` 结构体与 `ap_state: Mutex<ApoObjectState>`
> 字段**已不存在**（全仓搜索 0 处）。其格式 / 通道 / 锁定簿记并入如下：
> - 格式与通道数 → `PipelineContext`（位于 `ApoObjectInner` 内，mutex 保护）
> - 锁定状态 → `StateCell`（原子量，`ApoState::Locked`）
> - CLSID → `ApoObject.clsid`（不可变字段）
> - `allow_silent_buffer_modification` → 静音缓冲策略由 `pipeline/buffer.rs::evaluate_buffer`
>   （BufferAction）与处理路径处理。
>
> 下方结构体仅作历史参考保留。

```rust
pub struct ApoObjectState {   // 已移除——仅历史参考
    pub clsid: GUID,
    pub child_apo_clsid: Option<GUID>,
    pub is_locked: bool,
    pub sample_rate: u32,
    pub input_channel_count: u32,
    pub output_channel_count: u32,
    pub channel_mask: u32,
    pub bits_per_sample: u32,
    pub allow_silent_buffer_modification: bool,
}
```

> **v9.15 修订（SILENT 输入权威化 + 诊断）**：输入 `BUFFER_SILENT` 时**内容不可信**
> （引擎可能复用上一帧缓冲，残留本 APO 上一帧输出）——正常路径与过渡路径均按全零处理，
> 输出强制清零 + `BUFFER_SILENT`（对齐 EAPO C11）；UNLOCK 日志记录最近 8
> 次调用的输入/输出峰值与缓冲标志（首列为调用序号）、锁定周期峰值高水位 `hot=(out,in,call)` 及脏静音缓冲计数
> `silent_dirty=(calls,max_in)`；`call` 为高水位帧的调用序号（v9.15 爆音定位实证）。
>
> **RT 诊断口径**：`last_calls` 为最近 8 次调用的环形数组 `(seq,frames,in_flags,in_peak,out_flags,out_peak)`，
> 首列 `seq` 由 RT 侧 `last_call_idx + 1` 维护，同一锁定周期内从 1 起逐次递增，记录路径不读系统时钟；
> `hot_out_peak` / `hot_in_peak` / `hot_call_seq` 输出为 `hot=(out,in,call)`。
> `UnlockForProcess` 的 `UNLOCK` 日志不含耗时或秒级字段，只输出调用序号、峰值与计数：
> `silent_dirty=(calls,max_in)` 与 `clamped=(normal,rt)` 保持统计语义。

> **`reload_event` 生命周期**：重载请求事件是 `ApoObject` 的字段（`AtomicUsize` 原子镜像，
> auto-reset，初态 non-signaled）。`ApoObject::new` 经 `reload::create_reload_event` 创建，随对象存续；
> RT 侧 `signal_reload` 只做原子读 + `SetEvent`（零分配、零锁、零 I/O，满足 RT 契约），`0` 表示创建失败时跳过置位；
> watcher 线程在 `wait_event` 周期借用同一句柄，不拥有关闭权。`ApoObject` 的 `Drop` 先经 `stop_watcher_state`
> 停 watcher 并 join，再经 `close_reload_event` 原子交换清零并 `CloseHandle` 一次（重复关闭无副作用）；
> `reload_event_closes` 为测试观测计数。

---

#### 7.1.3 ApoObject 字段（对照代码核实）

```rust
#[implement(
    IAudioProcessingObject,
    IAudioProcessingObjectRT,
    IAudioProcessingObjectConfiguration,
    IAudioSystemEffects
)]
pub struct ApoObject {
    /// 此实例的 CLSID（PreMix 或 PostMix；不可变）。
    pub(crate) clsid: GUID,
    /// 原子状态机（Created → Initialized → Locked）。
    pub(crate) state_cell: StateCell,
    /// 核心运行时状态（双链过渡、缓冲区、规格指纹）。
    /// Arc<Mutex>：spawn 的线程可克隆它（hot_reload_impl 独立访问）。
    pub(crate) mutex: Arc<Mutex<ApoObjectInner>>,
    /// 延迟采样数（控制线程写；GetLatency 读——v8.3 起实际未用：
    /// GetLatency 委托给子 APO 或返回 0）。
    pub(crate) latency_samples: AtomicU32,
    /// 延迟帧数（CalcInputFrames / CalcOutputFrames，免锁）。
    pub(crate) latency_frames_atomic: AtomicU32,
    /// 处理统计（error_count）。
    pub(crate) process_stats: ProcessStatistics,
    /// 配置文件路径（Initialize 时确定；per-device
    /// C:\ProgramData\VxAPO\{GUID}\config.toml）。Arc<Mutex> 供 watcher 线程使用。
    pub(crate) config_path: Arc<Mutex<String>>,
    /// watcher 运行时状态（外部驱动模型）：Lock 末尾启动，Unlock 时停止。
    /// Arc<Mutex>：&self 可写 + 可移入线程。
    watcher_state: Arc<Mutex<WatcherState>>,
    /// 重载请求事件句柄的原子镜像（auto-reset）：ApoObject::new 创建，Drop 关闭。
    /// RT 侧只读 + SetEvent；watcher 周期只借用同一句柄。0 表示创建失败。
    reload_event: AtomicUsize,
    /// 子 APO（Initialize 时创建；失败降级为 None）。
    /// Arc<Mutex>：&self 可写；RT 路径在锁 inner 前先短暂取锁。
    pub(crate) child_apo: Arc<Mutex<Option<ChildApo>>>,
}

impl ApoObject {
    pub fn new(clsid: GUID) -> Self { /* ref_count::increment(); ... */ }
    /// 请求 watcher 线程补做一次待处理重载（RT 侧调用）。只做原子读 + `SetEvent`
    /// （零分配、零锁、零 I/O；0 句柄跳过）。重载解析本体是模块级
    /// `reload.rs::hot_reload_impl`，只在 watcher 线程执行（非 RT）。
    pub(crate) fn signal_reload(&self);
}
impl Drop for ApoObject { /* 先停 watcher 并 join，再关闭 reload_event 一次；最后 ref_count::decrement() */ }

pub struct ApoObjectInner {
    pub current_chain: Box<Chain>,
    pub outgoing_chain: Option<Box<Chain>>,
    /// 退役链（R1/v6.9，EAPO `previousConfig` 借鉴）：过渡完成帧由 RT 线程
    /// 将 outgoing_chain **移入**（`.take()`，零析构），再由控制线程
    /// （hot_reload / UnlockForProcess / Reset）在锁内统一 drop。
    /// 重型滤波器析构绝不留在 RT 线程。
    pub retired_chain: Option<Box<Chain>>,
    pub transition: Option<SmoothingProvider>,
    pub pipeline_context: PipelineContext,
    pub temp_buffers: Vec<Vec<f32>>,
    pub temp_buffer_old: Vec<f32>,
    pub temp_buffer_new: Vec<f32>,
    pub pending_reload: bool,
    /// 加载中标志（R2/v6.9，EAPO loadSemaphore 对齐）：解析在途期间新变更请求
    /// 被忽略，避免 pending_reload 被连续变更覆盖；`hot_reload_impl` 以
    /// `ReloadingClear` RAII 在任意提前返回路径复位。
    pub reloading: bool,
    /// 生效配置指纹（v7.9，P0-4 配置变更检测）——
    /// **当前正在生效的音频处理链的 filter_spec 有序序列**（config 6.1 定义）。
    /// - LockForProcess：建立基线（本次解析产出）
    /// - hot_reload_impl：解析成功后**立即**更新（与 current_chain 指向新链同步）
    /// - 过渡在途时不变更（hot_reload_impl 记 pending 并返回，无竞态）
    /// - UnlockForProcess / Reset：清空（重新 Lock 重新建基线）
    /// 类型：`Vec<config::parser::FilterSpec>`（FilterSpec = String）。
    pub active_spec: Vec<String>,
}
```

> **R1（退役链，v6.9）**：过渡完成帧 RT 线程只做 `inner.retired_chain = inner.outgoing_chain.take()`——
> 移动 Box 所有权（零析构）。`current_chain = next` 后，旧链在 `retired_chain` 挂起，
> 由**控制线程**（下一次 hot_reload_impl / UnlockForProcess / Reset 的锁内）统一 `drop`。
> 这是 EAPO `previousConfig` 槽的本质：把 RT 线程的析构开销与竞态窗口完全消除。

> **R2（阻塞式重载，v6.9，EAPO 信号量对齐）**：`hot_reload_impl` 检测到
> `transition.is_some()` 或 `reloading` 时**直接返回不构建**（不再先 parse_file 后排队）——与 EAPO
> `loadSemaphore` 一致：过渡期间不加载。过渡完成帧 RT 侧只置 `pending_reload = true` 并调用
> `signal_reload()` 唤醒 watcher 线程；watcher 线程在待重载期间以 `wait_event_timeout(250ms)`
> 等事件或超时后重试 `hot_reload_impl`。`reloading` 标志确保同一时刻至多一次解析在途；
> 消除了排队式的重复解析与 pending_reload 覆盖漏洞。
> 在 10ms 过渡窗口下，"阻塞到过渡完成的解析延迟"完全可忽略（调用方决策，R2 理由）。

```rust
// SAFETY: 音频引擎保证 LockForProcess / UnlockForProcess / APOProcess 不重叠。
// pipeline 操作通过 mutex 保护。
// latency_samples 和 latency_frames_atomic 是 AtomicU32。
unsafe impl Send for ApoObject {}
unsafe impl Sync for ApoObject {}

impl ApoObject {
    pub fn new(clsid: GUID) -> Self {
        object::ref_count::increment();
        // ...
    }
}

impl Drop for ApoObject {
    fn drop(&mut self) {
        object::ref_count::decrement();
    }
}
```

---

#### 7.1.4 原子状态机

```rust
/// APO 生命周期状态（对应 Windows 引擎驱动顺序）。
#[repr(u8)]
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum ApoState {
    Created     = 0,   // 对象已创建，Initialize 未调用
    Initialized = 1,   // Initialize 成功；LockForProcess 未调用或已 Unlock
    Locked      = 2,   // LockForProcess 成功；APOProcess 可调用
}

impl ApoState {
    /// `true` 当且仅当 `Locked`（APOProcess 合法）。
    pub const fn allows_process(self) -> bool { matches!(self, ApoState::Locked) }
}

/// 状态转换失败详情（v6.6 补全，tympan-apo 借鉴）。
///
/// 携带 期望态 / 尝试目标态 / 实际观测态 三要素，便于定位状态机问题。
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub struct TransitionError {
    pub expected: ApoState,
    pub attempted: ApoState,
    pub actual: ApoState,
}

/// 原子状态机载体。
pub struct StateCell {
    state: AtomicU8,
}

impl StateCell {
    pub fn new() -> Self;   // 初始 Created

    /// 获取当前状态（Acquire 序，RT 路径可安全调用）。
    pub fn current(&self) -> ApoState;

    /// CAS 转换：成功返回 Ok，失败返回 TransitionError{expected, attempted, actual}。
    pub fn transition(&self, from: ApoState, to: ApoState) -> Result<(), TransitionError>;
}
```

**状态转换规则**：
- `Initialize`：要求 `Created` → `Initialized`
- `LockForProcess`：要求 `Initialized` → `Locked`
- `APOProcess`：要求 `Locked`（不改变状态）
- `UnlockForProcess`：要求 `Locked` → `Initialized`

> **v6.6 设计说明（O2）**：引入 `TransitionError`（expected/attempted/actual）替代原
> `VxApoError::State("非法状态转换")` 纯字符串，便于快速定位状态机偏差； `release()` 保证 DLL
> 卸载时无论对象处于何种状态都可安全复位终态。错误转换为 `HRESULT` 时统一
> `State(TransitionError)` 映射为 `APOERR_ALREADY_INITIALIZED` 等对应码（实现端确定）。

---

#### 7.1.5 RAII 回退守卫

```rust
struct LockForProcessGuard<'a> {
    apo: &'a ApoObject,
    is_active: bool,
}

impl<'a> LockForProcessGuard<'a> {
    fn new(apo: &'a ApoObject) -> Self {
        Self { apo, is_active: true }
    }
    fn disarm(mut self) {
        self.is_active = false;
    }
}

impl<'a> Drop for LockForProcessGuard<'a> {
    fn drop(&mut self) {
        if self.is_active {
            if let Err(e) = self.apo.state_cell.transition(ApoState::Locked, ApoState::Initialized) {
                self.apo.logger.log(LogLevel::Error, "LockForProcess: state rollback failed");
            }
        }
    }
}
```

---

#### 7.1.6 格式提取辅助

```rust
/// 从 `IAudioMediaType*` 提取 WAVEFORMATEX 信息。
///
/// 返回 `(sample_rate, channels, channel_mask, bits_per_sample)`。
///
/// 通过 `#[interface]` trait 方法 `IAudioMediaType::GetAudioFormat()` 安全调用，
/// 不使用裸 vtable 索引。
unsafe fn extract_format_from_media_type(format_ptr: *mut c_void) -> Option<(u32, u32, u32, u32)>;
```

---

#### 7.1.7 格式协商业务类型

```rust
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FormatSupportResult {
    Supported,
    UnsupportedWithAlternative,
    Unsupported,
}

#[derive(Debug, Clone)]
pub struct FormatNegotiation {
    pub input_channels: u32,
    pub output_channels: u32,
    pub input_sample_rate: u32,
    pub output_sample_rate: u32,
    pub input_bits_per_sample: u32,
    pub output_bits_per_sample: u32,
    pub input_channel_mask: u32,
    pub output_channel_mask: u32,
}

pub fn check_format_support(neg: &FormatNegotiation) -> FormatSupportResult;

/// 连接格式描述（LockForProcess 参数的简化表示）。
#[derive(Debug, Clone)]
pub struct ConnectionFormat {
    pub channel_count: u32,
    pub sample_rate: u32,
    pub bits_per_sample: u32,
    pub channel_mask: u32,
}

/// LockForProcess 的输入输出描述。
#[derive(Debug, Clone)]
pub struct LockConfig {
    pub inputs: Vec<ConnectionFormat>,
    pub outputs: Vec<ConnectionFormat>,
}
```

---

#### 7.1.8 `Initialize`（含 per-device 配置路径解析，v7.2）

**职责**：初始化。解析 `APOInitSystemEffects`（提取子 APO CLSID + 设备 GUID），
确定 per-device 配置路径并确保 `C:\ProgramData\VxAPO\{GUID}\config.toml` 存在
（v8.9 方案 A：系统级路径——audiodg 跑在**服务账户（`NT AUTHORITY\LOCAL SERVICE`，令牌带
`NT SERVICE\Audiosrv` 服务 SID）**，没有用户级 Documents，链路断裂）。

```rust
fn Initialize(&self, cb_data_size: u32, pby_data: *mut u8) -> HRESULT {
    // 1. 参数校验：pby_data 非空、cb_data_size >= size_of::<APOInitSystemEffects>()
    //    非法 → 不返回错误，**降级默认配置**（log::warn + resolve_config_path(None)），
    //    仍返回 Ok（v7.6 修订，P0-3 实现对齐②）：Initialize 失败会使 APO 无法加载、
    //    音频流停摆；降级到默认 passthrough 比硬失败更稳健（SDK 容错惯例）。
    // 2. state_cell.transition(Created, Initialized)；失败 → 对应 HRESULT
    // 3. 解析 APOInitSystemEffects（强制类型转换 pby_data）：
    //    - pAPOSystemEffectsProperties（IPropertyStore）→ GetValue(PKEY_AudioEndpoint_GUID)
    //      → PROPVARIANT（VT_CLSID）→ puuid → 设备 endpoint GUID（v7.6 修订，P0-3 现实反馈①）
    //    - **子 APO GUID 不在 APOInitSystemEffects 内**（v8.4 修正，P0-6 三处矛盾消解）：
    //      APOInitSystemEffects 仅含 APOInit/pAPOEndpointProperties/pAPOSystemEffectsProperties/
    //      pReserved/pDeviceCollection——**无任何子 APO 字段**（对齐 EAPO：EqualizerAPO.cpp
    //      同样只从 APOInitSystemEffects 取端点 GUID，再查 childApoPath 安装信息区）。
    //      正确路径：用步骤 3 取得的**端点 GUID** → 读注册表
    //      `HKLM\SOFTWARE\VxAPO\Child APOs\{deviceGuid}\{PreMixChild|PostMixChild}`
    //      （v8.4 路径隔离修正：对齐 EAPO DeviceAPOInfo.cpp 332-337 的**机制**，但用 VxAPO
    //      独立路径 **HKLM\SOFTWARE\VxAPO**（≠ EAPO 的 HKLM\SOFTWARE\EqualizerAPO，RegistryHelper.h 33）
    //      ——禁止读写 EAPO 安装信息区；依赖声明见下方「引用来源（v8.4）」）。
    //    - 子 APO GUID 为空/特殊值（APOGUID_NULL/NOKEY/NOVALUE）→ None（降级模式 Note 57）
    // 4. 如有子 APO GUID，创建 ChildApo（失败降级为无子 APO，不阻塞初始化）
    // 4b. 运行期自愈（v9.4）：Windows 重新枚举/重启后可能从驱动模板把微软 CAPX
    //     重新灌回 `MSFX\N`（与 VxAPO 同时加载 → 断断续续/慢放）。按端点 GUID
    //     定位 MMDevices 路径，调用 `install/device/sysfx::ensure_takeover_for_endpoint`：
    //     仅当端点 FxProperties 已装 VxAPO 才动作；只替换/删除微软 CAPX CLSID，
    //     绝不覆盖第三方 APO；同时删除 DisableEnhancements / Disable_SysFx 强制启用
    //     增强链。失败仅降级日志，不阻塞初始化（控制线程，非 RT）。
    // 5. 确定 per-device 配置路径（load_device_config，v8.9 方案 A——系统级 CONFIG_ROOT）：
    //    a. CONFIG_ROOT = `C:\ProgramData\VxAPO`（全用户共享，服务账户 + 当前用户都可读写；
    //       **不用用户级 Documents**——APO 真实运行在 audiodg（LOCAL SERVICE + Audiosrv 服务 SID），
    //       它调 documents_folder()（v8.9 前实现，已移除）拿到的是服务账户的 Documents，读不到 CLI（用户进程）写入
    //       的文件，导致「改 Documents 的 config 没效果」；ProgramData 与快照目录同根）
    //    b. 设备 GUID → 大写格式字符串（guid_to_string：{XXXXXXXX-...}）
    //    c. 拼接：{CONFIG_ROOT}\{GUID}\  → config_path
    //    d. 目录不存在 → std::fs::create_dir_all 创建（失败 → 回退 DEFAULT_CONFIG_PATH）
    //    e. config.toml 不存在 → 写入默认 passthrough（空文件或仅注释行）
    // 6. 记录 config_path（watcher **不在 Initialize 启动**——v7.9 修订：
    //    此时未锁定（无 current_chain/active_spec），hot_reload_impl 无处放新链；
    //    watcher 改在 LockForProcess 末尾启动（7.1.9），生命周期随锁定周期）
    // 7. self.config_path = path；返回 S_OK
}
```

**watcher 启动约定（v7.9 修订，P0-4——v7.8 事件驱动 + v7.9 生命周期随锁定周期）**：
> - 监控对象 = **config_path 父目录**（`C:\ProgramData\VxAPO\{GUID}`，v8.9），**非 config.toml 文件本身**——
>   监控文件在文件被删除重建时句柄可能失效，监控目录天然健壮（对齐 EAPO `FindFirstChangeNotificationW` 目录用法）
> - **事件驱动**（v7.8，`config 6.2`）：`FindFirstChangeNotificationW` + `WaitForMultipleObjects`
>   阻塞等待，替代旧 2000ms 轮询——延迟 10ms 级、无空闲 CPU
> - **去重窗口 10ms**（v7.8，对齐 EAPO + 旧框架 Note 72）：编辑器「写临时文件 + rename」的多次通知在 10ms 内合并——但**内容未变的变更（注释/空白/重存）经 spec 比对短路跳过**（7.1.18）
> - **事件触发 → `hot_reload_impl`（7.1.18）**：目录级通知**不提供具体文件名**（`FindFirstChangeNotificationW`
>   语义限制），不做逐文件过滤；`hot_reload_impl` 内 128KB 闸门 + spec 指纹比对决定是否真正切换
> - **生命周期随锁定周期（v7.9 修订）**：`LockForProcess` 末尾**启动**（7.1.9）、
>   `UnlockForProcess` **停止**（7.1.10，`SetEvent` + join）；unlocked 期间无音频流，
>   配置更新无意义，重新 Lock 必然重读 config 建立新基线——unlocked 期间的变更在重新 Lock 时自然生效
> - **退出**：APO 实例持有 `shutdown_event`，UnlockForProcess 时 `SetEvent` + join watcher 线程
> - `watcher_state`（线程句柄 + shutdown_event）与 `reload_event` 由 `ApoObject` 持有，
>   生命周期与对象一致；watcher 线程借用这些句柄，线程退出时 `ConfigWatcher` Drop 关闭通知句柄
> - **防自旋（v9.4）**：`FindNextChangeNotification` 重置失败 → 尝试重建通知句柄，重建也失败则
>   返回 `Shutdown` 干净退出（等效不监控），**绝不无限重载**；`hot_reload_impl` 内部 128KB 闸门 +
>   spec 指纹比对决定是否真正切换
> - **待重载节拍（0b652be）**：`pending_reload` 且过渡未结束时，watcher 线程用
>   `wait_event_timeout(250ms)` 等事件或节拍到期重试；过渡结束帧由 RT 侧 `signal_reload`
>   立即唤醒，目录事件与 shutdown 同样立即唤醒
> - **v9.15 简化（回归 EAPO 语义）**：移除 v9.4 的 (mtime,size) 文件级预检/去重表与实验性进程级
>   `RELOAD_LOCK` 串行锁/try 变体——每实例独立重载 + 10ms 去重 + spec
>   指纹短路（内容未变直接跳过，不重建链）；消除对象地址复用撞旧去重条目、 Unlock join
>   被重载队列拖住两类隐患；`diag_append` 增加进程级写锁防多线程花屏

**config_path 确定规则（v7.2，P0-3；v8.9 方案 A 修订——系统级 ProgramData）**：

```
C:\ProgramData\VxAPO\{GUID}\config.toml
```

- **为什么系统级（v8.9，2026-08-04 确认；身份口径 2026-10-02 更正）**：`{Documents}\VxAPO\{GUID}` 是**用户级路径**——
  APO 真实运行在 **audiodg**，其进程账户是 **`NT AUTHORITY\LOCAL SERVICE`**（`Audiosrv` 服务的登录账户；
  令牌还带 `NT SERVICE\Audiosrv` 服务 SID——MMDevices `FxProperties` 的 ACL 正是据此授予
  `SetValue/CreateSubKey/Delete`），**不是 SYSTEM**。实测：APO 自建的
  `C:\ProgramData\VxAPO\{guid}\config.toml` 属主即 `NT AUTHORITY\LOCAL SERVICE`。
  它调 `documents_folder()`（v8.9 前实现，已移除）拿到的是服务账户的 Documents，读不到 CLI（用户进程）
  写入的文件，导致「改 Documents 的 config 没效果」。
  `C:\ProgramData\VxAPO` **全用户共享**（服务账户 + 当前用户都可读写），与快照目录同根。
- `{GUID}`：从 `APOInitSystemEffects.pAPOSystemEffectsProperties`（`IPropertyStore`）取
  `PKEY_AudioEndpoint_GUID`（PROPVARIANT VT_CLSID 的 `puuid`）获得端点 GUID（v7.6 修订），
  经 `sys/com/prelude::guid_to_string` 格式化为大写 `{XXXXXXXX-XXXX-XXXX-XXXX-XXXXXXXXXXXX}`
- **目录自动创建**：`{CONFIG_ROOT}\{GUID}` 目录不存在时 `std::fs::create_dir_all` 创建
- **config 默认写入**：config.toml 不存在时写入默认 passthrough（空文件或仅注释行，
  DLL 不创建预设——预设由 App/CLI 管理，dll 只兜底 passthrough）
- **无设备 GUID 兜底**：`PKEY_AudioEndpoint_GUID` 提取失败 / 值为空（无端点属性）时，
  回退单实例共用路径 `C:\ProgramData\VxAPO\_default\config.toml`（日志告警，不阻断初始化）
- **目录创建失败兜底**：`create_dir_all` 失败 → 回退**固定单实例路径**
  `C:\ProgramData\VxAPO\config.toml`（`DEFAULT_CONFIG_PATH` 常量，非 `_default` 子目录）

**引用来源**（追加）：
- `crate::sys::com::apo_types::APOInitSystemEffects`
- `crate::sys::com::prelude::guid_to_string`
- `crate::install::device::slots`（v8.4 新增，P0-6 三处矛盾消解——子 APO GUID 读取路径）：
  **运行期子 APO GUID 读取** = 端点 GUID → `HKLM\SOFTWARE\VxAPO\Child APOs\{deviceGuid}\{PreMixChild|PostMixChild}`
  （v8.4 路径隔离：对齐 EAPO `childApoPath` 机制（DeviceAPOInfo.cpp 43/332-337），但用 **VxAPO 独立路径**
  `HKLM\SOFTWARE\VxAPO\Child APOs`（≠ EAPO `HKLM\SOFTWARE\EqualizerAPO\Child APOs`）——禁止读写 EAPO
  安装信息区；非 FxProperties 下 childGuid 值）
- `std::fs`（create_dir_all / 默认 config 写入）

---

#### 7.1.9 `LockForProcess`

**完整流程**：

```rust
fn LockForProcess(&self, num_input, pp_inputs, num_output, pp_outputs) -> HRESULT {
    let mut inner = self.mutex.lock().unwrap();

    // 状态转换
    if let Err(e) = self.state_cell.transition(ApoState::Initialized, ApoState::Locked) {
        return e.into();
    }

    // RAII 回退守卫：所有 ? 失败时自动回退状态
    let guard = LockForProcessGuard::new(self);

    // 提取格式（通过 #[interface] trait 方法，非裸 vtable）
    let input_desc = unsafe { &**pp_inputs };
    let output_desc = unsafe { &**pp_outputs };
    let input_format = extract_format(input_desc.format)?;
    let output_format = extract_format(output_desc.format)?;
    if input_format.sample_rate != output_format.sample_rate {
        return E_INVALIDARG;
    }

    // 强制要求输入输出通道数相同
    if input_format.channels != output_format.channels {
        return APOERR_INVALID_CONNECTION_FORMAT;
    }

    // 构建 PipelineContext（不含 latency_frames）
    let ctx = PipelineContext {
        sample_rate: input_format.sample_rate,
        input_channels: input_format.channels,
        output_channels: output_format.channels,
        channel_mask: input_format.channel_mask,
        max_frame_count: input_desc.max_frame_count as usize,
    };

    // 加载配置 → 构建 Chain
    let dsp_ctx = DspContext {
        sample_rate: input_format.sample_rate,
        channel_count: input_format.channels,
        channel_mask: input_format.channel_mask,
        max_frame_count: input_desc.max_frame_count,
        channel_names: get_channel_names(input_format.channel_mask),
        bits_per_sample: input_format.bits_per_sample,
        device_type: if is_capture { DeviceType::Capture } else { DeviceType::Render },
        stage: ProcessingStage::None,
        variables: HashMap::new(),
    };
    // v7.9 修订：parse_file_with_spec → (滤波器列表, spec chain) 双返回。
    // active_spec 即本次解析产出的配置指纹（LockForProcess 建立基线）。
    // v9.4：**PostMix 实例默认直通**——Windows 对渲染设备同时挂 SFX(PreMix)+EFX(PostMix)
    // 两个 VxAPO 实例，若都加载同一 config 会把用户配置应用两次（GraphicEQ 双重卷积：
    // 音量异常偏低 + 双倍隐藏延迟/CPU）。PostMix 不解析 config（空链直通），保留
    // child APO 委托（前任 EFX APO 仍生效），且**不启动 watcher**（无配置可热重载）。
    let (filters, spec_chain) = self.config_parser.parse_file_with_spec(&self.config_path, &dsp_ctx)?;
    let mut chain = Chain::new();
    for f in filters { chain.add_filter(f)?; }
    chain.initialize(dsp_ctx.sample_rate, &dsp_ctx.channel_names); // 预计算 DSP 系数/状态（GraphicEQ/PEQ/IIR/Delay/Convolution）
    let total_latency = chain.total_latency();

    // 预分配过渡缓冲区（v7.8 修订，杜绝 RT 线程 resize 扩容——EAPO 对齐：
    // 所有缓冲区 initialize 阶段预分配，RT 零分配。按最大帧数 × 输出通道数
    // 预分配充足容量，保证过渡模式 process_chain_interleaved 写入不触发扩容）
    let max_ch = ctx.input_channels.max(ctx.output_channels) as usize;
    let max_samples = ctx.max_frame_count * max_ch;
    let temp_buffer_old = vec![0.0f32; max_samples];
    let temp_buffer_new = vec![0.0f32; max_samples];

    // 检查 DisableProtectedAudioDG
    ensure_can_load()?;

    // 写入 inner
    inner.current_chain = Box::new(chain);
    inner.outgoing_chain = None;
    inner.retired_chain = None;   // R1：新锁定周期无退役链
    inner.transition = None;
    inner.pipeline_context = ctx;
    inner.temp_buffers = vec![vec![0.0f32; ctx.max_frame_count]; max_ch];
    inner.temp_buffer_old = temp_buffer_old;
    inner.temp_buffer_new = temp_buffer_new;
    inner.pending_reload = false;
    inner.reloading = false;      // R2：新锁定周期无加载在途
    // v7.9：active_spec 建立基线（当前生效链的配置指纹）。
    // 此后 hot_reload_impl 与此基线比较决定是否真正切换。
    inner.active_spec = spec_chain;

    // 写入两个原子延迟值
    self.latency_samples.store(total_latency, Ordering::SeqCst);
    self.latency_frames_atomic.store(total_latency, Ordering::SeqCst);

    // 子 APO LockForProcess 委托
    if let Some(ref child) = self.child_apo {
        // 构造最小描述符委托子 APO 锁定
        // 子 APO 拒绝锁定时降级（不阻塞父 APO，Note 57）
    }

    // 成功：disarm guard，不回退
    guard.disarm();

    // v7.9（P0-4）：LockForProcess 末尾**启动 watcher**（事件驱动热重载）。
    // - 启动时机：此处而非 Initialize——此刻 state=Locked、
    //   config_path/current_chain/active_spec 三件套就绪，hot_reload_impl 运行时
    //   所有依赖必存在，杜绝"未锁定时新链无处放"分支。
    // - 前置 I/O 已完成：Initialize 的目录创建/默认 config 写入不会触发 watcher 空转。
    // - 对齐 EAPO：startMonitorThread() 在 LockForProcess 内调用。
    // - watch_dir = config_path 父目录（C:\ProgramData\VxAPO\{GUID}，v8.9）；
    //   shutdown_event 由 APO 实例持有（UnlockForProcess 时 SetEvent + join）。
    // - 启动失败：降级（不启动线程，仅日志），不阻塞锁定——配置热重载失效但音频链路正常。
    //   watcher 启动由 object/apo/reload.rs::start_watcher 承担（见 7.1.9 注）。
    // v9.4：PostMix 直通实例跳过 watcher（无配置可热重载，避免双实例重复解析）。
    if !self.is_postmix && let Err(e) = self.start_watcher() {
        self.logger.log(LogLevel::Warn, &format!("LockForProcess: watcher start failed: {e}"));
    }
    S_OK
}
```

> **`start_watcher` 定义（实现见 `object/apo/reload.rs`，外部驱动模型）**：
> `ConfigWatcher` **不自启线程**（config 6.2）；`reload::start_watcher(apo)` 负责**创建线程并驱动**：
>
> ```rust
> /// 启动 watcher 线程（外部驱动模型；幂等：已有线程则直接返回）。
> ///
> /// 1. 读取 ApoObject 持有的 reload_event（0 = 创建失败 → 记录告警并放弃启动），
> ///    ResetEvent 清除上一周期残留置位
> /// 2. 创建 shutdown_event（CreateEventW，manual-reset，初始非触发态）
> /// 3. 创建 ConfigWatcher::new(watch_dir = config_path 父目录, shutdown_event, reload_event)
> ///    通知句柄无效（目录不存在等）→ 关闭 shutdown_event，记录告警并降级返回
> /// 4. spawn watcher 线程：
> ///    loop {
> ///        if watcher.wait_event() == WatchEvent::Shutdown { break; }  // shutdown/句柄失效 → 退出
> ///        loop {
> ///            hot_reload_impl(&cfg, &inner, clsid, obj_ptr);          // 目录变更或 reload_event → 重载
> ///            if !inner.lock().pending_reload { break; }
> ///            match watcher.wait_event_timeout(PENDING_RETRY_WAIT_MS) {  // 250ms 节拍
> ///                WatchEvent::Shutdown => return,
> ///                WatchEvent::DirectoryChanged | WatchEvent::Timeout => {} // 继续重试
> ///            }
> ///        }
> ///    }
> ///    // 线程退出：watcher 已 move 进线程，Drop 关闭 notify_handle
> /// 5. 将 shutdown_event 与线程句柄存入 apo.watcher_state（Arc<Mutex<WatcherState>>）
> ///
> /// 重载事件归 ApoObject 所有（new 创建、Drop 关闭），本函数重置并借用句柄。
> /// 启动失败不阻塞锁定——配置热重载失效但音频链路正常（7.1.9 共识）。
> pub(crate) fn start_watcher(apo: &ApoObject_Impl) -> Result<()>;
> ```
>
> **RT 侧不调用 `start_watcher` / `hot_reload_impl`**：过渡完成帧只置 `pending_reload = true`
> 并调用 `signal_reload()`（仅原子读 + `SetEvent`）唤醒 watcher 线程。
```

---

#### 7.1.10 `UnlockForProcess`

```rust
fn UnlockForProcess(&self) -> HRESULT {
    // 子 APO UnlockForProcess 委托。
    // 子解锁失败不阻塞父解锁（与 Note 57 降级立场一致）：
    // UnlockForProcess 无重试语义，子 APO 可能已部分解锁，
    // 父 APO 继续执行自身解锁流程，失败仅记录日志用于诊断。
    if let Some(ref child) = self.child_apo {
        let hr = child.unlock_for_process();
        if hr.0 != 0 {
            self.logger.log(LogLevel::Warn, "child APO UnlockForProcess failed");
        }
    }

    let mut inner = self.mutex.lock().unwrap();
    if let Err(e) = self.state_cell.transition(ApoState::Locked, ApoState::Initialized) {
        return e.into();
    }
    inner.current_chain = Box::new(Chain::new());
    inner.outgoing_chain = None;
    // R1（v6.9）：退役链由控制线程在锁内统一析构。
    inner.retired_chain = None;
    inner.transition = None;
    inner.pipeline_context = PipelineContext::new();
    inner.temp_buffers.clear();
    inner.temp_buffer_old.clear();
    inner.temp_buffer_new.clear();
    // v7.9：释放配置指纹基线（重新 Lock 时重建）。
    inner.active_spec.clear();
    self.latency_samples.store(0, Ordering::SeqCst);
    self.latency_frames_atomic.store(0, Ordering::SeqCst);

    // v7.9（P0-4）：**停止 watcher**（生命周期随锁定周期，7.1.8 约定）。
    // unlocked 期间无音频流，配置热重载无意义；重新 Lock 必然重读 config
    // 建立新基线，unlocked 期间的变更在重新 Lock 时自然生效。
    // stop_watcher（stop_watcher_state：take → SetEvent → join → CloseHandle）：
    // 停 watcher 线程并关闭本次锁周期创建的 shutdown 事件；reload_event 归 ApoObject 所有。
    drop(inner);
    self.stop_watcher();
    S_OK
}
```

> **`stop_watcher` 定义（实现见 `object/apo/reload.rs::stop_watcher` → `stop_watcher_state`）**：
> `ConfigWatcher` 的 Drop 只关闭通知句柄，不 join 线程——join 由停止路径负责：
>
> ```rust
> /// 停止 watcher 线程并释放本次周期资源。
> ///
> /// 1. 锁内 take 出 shutdown_event 与线程句柄，释放 watcher_state 锁
> /// 2. SetEvent(shutdown_event)     → wait_event / wait_event_timeout 返回 Shutdown → 线程退出循环
> /// 3. join(watcher_thread)         → 确保线程已退出（线程内 watcher Drop 关闭 notify_handle）
> /// 4. CloseHandle(shutdown_event)  → 释放本次周期创建的事件；reload_event 仍归 ApoObject
> ///
> /// 幂等：状态中无线程（未启动/启动失败/已停止）时直接返回，不 panic。
> pub(crate) fn stop_watcher_state(state: &Mutex<WatcherState>);
> ```
>
> **线程退出时序**：`SetEvent(shutdown_event)` → 线程内 `wait_event`（或待重载期间
> `wait_event_timeout`）观察到 `Shutdown` → 退出循环 → 调用方 `join` 回收 → `CloseHandle`。
> 不存在 RT 竞态：解析/分配/取锁都在 watcher 线程执行，RT 侧只置 `pending_reload` 并
> `signal_reload()`；`hot_reload_impl` 自身有 R2 闸门 + mutex 保护。

---

#### 7.1.11 `APOProcess`

> **catch_unwind 入口保护（v8.2，P0-5；v8.3 语义澄清）**：APOProcess 是 `extern "system"` RT 入口（`#[implement]` 生成），
> 跨 FFI 边界 unwind = UB。**防护分三层，职责各不相同**：
> 1. **编译期约束（第一道，O1）**：RT 路径无分配/无锁/无 IO（主规范十五 O1），正常路径**不 panic**——这是避免崩溃的源头；
> 2. **debug 测试态 `catch_unwind`（第二道，`panic="unwind"`）**：捕获 → 安全降级输出，验证「即便 panic 也不跨 FFI 传播」的防御路径（DoD 测试即此态）；
> 3. **release 兜底（第三道，`panic="abort"`，主规范十五 O3）**：任何漏网 panic → **确定性进程终止**——将「跨 FFI unwind = UB（静默内存损坏）」变为「可恢复的进程重启」，绝无 UB 传播；`telemetry/panic.rs` panic hook 在 abort 前记录栈——**它是诊断工具，不是防线**。
> 捕获行为（仅 debug 态生效，release 空操作）：输出缓冲清零 +
> `output_props[0].u32BufferFlags = BUFFER_SILENT` + `stats.error_count++` + 日志（RT 零分配：
> telemetry 定长环形缓冲，不可用 `format!`/`Box`）。

**完整伪代码**：

```rust
fn APOProcess(&self, input_props, output_props, params: &ProcessParams) {
    // 0. catch_unwind 入口包裹（v8.2，P0-5——跨 FFI unwind 防御，见上注）
    let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        self.apo_process_inner(input_props, output_props, params)
    }));
    if result.is_err() {
        // panic 捕获：安全降级输出（RT 零分配）
        if !output_props.is_empty() {
            let out = &mut output_props[0];
            out.u32BufferFlags = APO_BUFFER_FLAGS::Silent;
            // 输出区清零（不分配）
        }
        self.process_stats.error_count.fetch_add(1, Ordering::Relaxed);
        return;
    }
}

fn apo_process_inner(&self, input_props, output_props, params: &ProcessParams) {
    // 1. 状态检查
    if self.state_cell.current() != ApoState::Locked { return; }

    // 2. 提取输入切片（系统级 APO 硬性要求单输入）
    let input_slice = BufferInfo::from_prop(&input_props[0], params.input_channels).as_slice();

    // 3. 子 APO 前置委托（v8.1，P0-6 定稿——EAPO childRT->APOProcess 先跑对齐）：
    //    每帧一次作用于输入缓冲（就地或写 temp_buffer_child）；其输出即 VxAPO 链输入。
    //    child 不在 current/outgoing 任一链内（独立持有），双链共享同一份 child 输出。
    //    无 child（降级模式）→ 跳过此步，纯 VxAPO 处理。
    //    （不再每帧调 childRT->CalcInputFrames——那是引擎按需调用的纯查询 COM 方法，
    //    每帧预调结果被丢弃，徒增一次跨 vtable 调用；伪代码已同步删除。）
    if let Some(ref child) = self.child_apo {
        child_rt_process(child, input_slice, params);       // childRT->APOProcess（实现端具体化）
    }

    // 4. 获取锁
    let mut inner = self.mutex.lock().unwrap();

    // 5. 过渡模式检查
    if let Some(outgoing) = &mut inner.outgoing_chain {
        let channels = params.input_channels as usize;
        let frames = params.valid_frame_count;
        let input_info = BufferInfo::from_prop(&input_props[0], channels);
        let input_slice = input_info.as_slice();

        // 旧链 → temp_buffer_old
        let result_old = process_chain_interleaved(
            inner.outgoing_chain.as_mut().unwrap(),
            input_slice, &mut inner.temp_buffer_old,
            channels, frames, &mut inner.temp_buffers,
        );
        apply_error_policy(result_old, input_slice, &mut inner.temp_buffer_old,
            params.error_policy, &self.process_stats);

        // 新链 → temp_buffer_new
        let result_new = process_chain_interleaved(
            &mut inner.current_chain,
            input_slice, &mut inner.temp_buffer_new,
            channels, frames, &mut inner.temp_buffers,
        );
        apply_error_policy(result_new, input_slice, &mut inner.temp_buffer_new,
            params.error_policy, &self.process_stats);

        // 混合
        let factor = inner.transition.as_mut().unwrap().advance().unwrap_or(1.0);
        let output_info = BufferInfo::from_prop_mut(&mut output_props[0], params.output_channels as usize);
        unsafe {
            mix_buffers(
                inner.temp_buffer_old.as_ptr(),
                inner.temp_buffer_new.as_ptr(),
                output_info.as_slice_mut().as_mut_ptr(),
                frames * channels, factor,
            );
        }
        output_props[0].u32BufferFlags = APO_BUFFER_FLAGS::Valid;

        // 过渡完成帧（R1 + RT 唤醒）：
        // - 旧链移入退役槽（R1，仅移动所有权零析构，控制线程锁内统一 drop）
        // - 清 transition、写回 temp 缓冲；RT 路径只置 pending_reload 并调用
        //   signal_reload() 唤醒 watcher 线程（解析/分配/取锁都在 watcher 线程完成）。
        // - 防御 pending 残留但 transition 已被清空（无混合器）→ 直接复制输入到输出
        //   （bypass，APO 契约：每帧必须写输出）+ 旧链退役 + 同样置 pending_reload/signal_reload。
        // - advance() 返回 None（过渡已达上限）→ 按 factor=1.0（纯新链）输出。
        if finished {
            // R1：旧链移入退役槽（零析构），控制线程锁内统一析构。
            inner.retired_chain = outgoing.take();
            inner.transition = None;
            // RT 只保留 pending 并唤醒 watcher；不在实时线程解析/分配/取锁。
            if pending {
                inner.pending_reload = true;
                self.signal_reload();
            }
            return;
        }
    } else {
        // 正常模式
        let result = process_audio(input_props, output_props, params, &mut inner.current_chain, &self.process_stats, &mut inner.temp_buffers)
        if let Err(e) = result {
            self.logger.log(LogLevel::Error, "APOProcess: process_audio failed");
        }
    }
}

/// 统一处理链错误。
fn apply_error_policy(
    result: Result<()>,
    input_slice: &[f32],
    output_buffer: &mut [f32],
    policy: ErrorPolicy,
    stats: &ProcessStatistics,
) {
    match result {
        Ok(()) => {}
        Err(_) => {
            stats.error_count.fetch_add(1, Ordering::Relaxed);
            match policy {
                ErrorPolicy::Bypass => {
                    debug_assert!(input_slice.len() <= output_buffer.len());
                    output_buffer[..input_slice.len()].copy_from_slice(input_slice);
                    if output_buffer.len() > input_slice.len() {
                        output_buffer[input_slice.len()..].fill(0.0);
                    }
                }
                ErrorPolicy::Silence => {
                    output_buffer.fill(0.0);
                }
            }
        }
    }
}
```

---

#### 7.1.12 `CalcInputFrames` / `CalcOutputFrames`（无锁设计）

> **catch_unwind 保守返回值（v8.2，P0-5；v8.3 语义澄清）**：两入口同为 `extern "system"` RT 调用（引擎每帧请求帧数），
> debug（`panic="unwind"`）下 catch_unwind 包裹，panic 时返回**保守值**（宁可多算不 panic、可丢帧不可越界）：
> - `CalcInputFrames` panic → 返回 `output_frames`（保守值；panic 分支不二次读延迟，避免二次 panic）；正常路径为 `output_frames + latency_frames_atomic`（`object/apo/process.rs::calc_input_frames`）；
> - `CalcOutputFrames` panic → 返回 `0`（不越界写输出缓冲区）。
> release（`panic="abort"`）`catch_unwind` 空操作（主规范十五 O3）——任何漏网 panic 直接 abort 终止进程
> （确定性进程重启，非 UB 传播）；panic hook 仅负责 abort 前记录现场（诊断工具，非防线）。
> 与 7.1.11 同样适用三层防护语义：编译期 RT 不 panic（O1）→ debug catch_unwind → release abort 兜底。

```rust
fn CalcInputFrames(&self, output_frames: u32) -> u32 {
    std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        let latency = self.latency_frames_atomic.load(Ordering::Acquire);
        output_frames + latency
    })).unwrap_or_else(|_| {
        // panic 保守值：多请求输入帧（v8.2，P0-5）
        let latency = self.latency_frames_atomic.load(Ordering::Acquire);
        output_frames + latency
    })
}

fn CalcOutputFrames(&self, input_frames: u32) -> u32 {
    std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        let latency = self.latency_frames_atomic.load(Ordering::Acquire);
        if input_frames >= latency { input_frames - latency } else { 0 }
    })).unwrap_or_else(|_| {
        // panic 保守值：返回 0（不越界，v8.2，P0-5）
        0
    })
}
```

> 通过 `latency_frames_atomic`（`AtomicU32`）实现免锁帧数计算，RT 路径无需获取 mutex。
> **实现注**：panic 分支不再 load（避免死锁/二次 panic）——`CalcOutputFrames` 直接 0；
> `CalcInputFrames` 的保守值可简化为 `output_frames`（panic 场景罕见，宁可少不少多亦可，
> 以「不 panic + 不越界」为第一约束，具体保守策略由实现端在 DoD 测试中锁定）。


---

#### 7.1.13 `Reset`

```rust
fn Reset(&self) -> HRESULT {
    let mut inner = self.mutex.lock().unwrap();
    inner.current_chain = Box::new(Chain::new());
    inner.outgoing_chain = None;
    // R1（v6.9）：退役链由控制线程在锁内统一析构。
    inner.retired_chain = None;
    inner.transition = None;
    inner.pipeline_context = PipelineContext::new();
    inner.temp_buffers.clear();
    inner.temp_buffer_old.clear();
    inner.temp_buffer_new.clear();
    // v7.9：清空配置指纹基线（重新 Lock 重新建立）。
    inner.active_spec.clear();
    self.latency_samples.store(0, Ordering::SeqCst);
    self.latency_frames_atomic.store(0, Ordering::SeqCst);
    S_OK
}
```

---

#### 7.1.14 `GetLatency`

> **v8.3 修正（EAPO 源码对齐，EqualizerAPO.cpp 82-95）**：EAPO 语义为 `*pTime=0` 后
> **有 child 才委托** `childAPO->GetLatency`；**无 child 返回 0**（EAPO 不维护自身延迟值）。
> VxAPO 对齐：有 child → 委托 child，输出即 child 延迟；无 child → 返回 0。

```rust
fn GetLatency(&self, p_latency: *mut REFERENCE_TIME) -> HRESULT {
    if p_latency.is_null() { return E_POINTER; }

    unsafe { *p_latency = 0 };  // v8.3：初始化为 0（对齐 EAPO EqualizerAPO.cpp 90）

    // 有 child → 委托 childAPO->GetLatency（v8.3，EAPO 91-92 对齐）
    if let Some(ref child) = self.child_apo {
        let latency = child.get_latency();
        unsafe { *p_latency = latency };
    }
    // 无 child → 返回 0（v8.3：不再读自身 latency_samples——对齐 EAPO 不维护自身延迟值）

    S_OK
}
```

---

#### 7.1.15 `GetRegistrationProperties`

```rust
fn GetRegistrationProperties(&self, pp_props: *mut *mut APO_REG_PROPERTIES) -> HRESULT {
    if pp_props.is_null() { return E_POINTER; }
    // CLSID 是构造时确定的不可变字段，直接读取（无需取锁）
    let props = match props_for_clsid(&self.clsid) {
        Some(p) => p,
        None => return E_FAIL,
    };
    // 使用 CoTaskMemAlloc 分配副本（调用方负责 CoTaskMemFree 释放）
    let size = std::mem::size_of::<APO_REG_PROPERTIES>();
    unsafe {
        let mem = windows::Win32::System::Com::CoTaskMemAlloc(size);
        if mem.is_null() { return E_OUTOFMEMORY; }
        std::ptr::copy_nonoverlapping(props as *const _ as *const u8, mem as *mut u8, size);
        *pp_props = mem as *mut APO_REG_PROPERTIES;
    }
    S_OK
}
```

> **内存管理约定**：返回的 `APO_REG_PROPERTIES` 由 `CoTaskMemAlloc` 分配，调用方必须通过 `CoTaskMemFree` 释放。与 Windows COM 标准惯例一致。

---

#### 7.1.16 `IsInputFormatSupported` / `IsOutputFormatSupported`

> **关键时序约束（v7.7 修订，P0-3 实现缺陷反馈）**：`IsInputFormatSupported`/`IsOutputFormatSupported`
> 由 Windows 引擎在**格式协商阶段**调用，**早于 `LockForProcess`**——此时 `pipeline_context` 仍为
> `PipelineContext::new()`（全零默认值）。因此本方法**禁止依赖 `pipeline_context` 做等值比较**
> （如 `fmt.channels == ctx.input_channels`——请求的真实格式 vs 全零永远不等 → 拒绝所有格式，
> APO 无法协商）。正确做法是对请求格式做**独立属性检查**（下述浮点格式 + 通道数范围；不设采样率硬限制），
> 而这些属性在协商时即已确定、与锁定后上下文无关。

```rust
fn IsInputFormatSupported(&self, p_opposite, p_requested, pp_supported) -> HRESULT {
    if pp_supported.is_null() { return E_POINTER; }
    unsafe { *pp_supported = std::ptr::null_mut(); }
    if p_requested.is_null() { return E_INVALIDARG; }

    // 浮点格式检查
    if !is_float_format(p_requested) {
        return APOERR_FORMAT_NOT_SUPPORTED;
    }

    let format = match extract_format(p_requested) {
        Ok(f) => f,
        Err(_) => return APOERR_FORMAT_NOT_SUPPORTED,
    };

    // 采样率：不设硬限制——协商仅校验 float 格式与 1–8 声道，拒绝 downmix/upmix
    // （object/apo/negotiate.rs：采样率随 float + 通道数检查通过即放行）

    // 通道数范围：1 ~ 8
    if format.channels == 0 || format.channels > 8 {
        return APOERR_FORMAT_NOT_SUPPORTED;
    }

    S_OK
}

fn IsOutputFormatSupported(&self, p_opposite, p_requested, pp_supported) -> HRESULT {
    // 输出格式与输入格式使用相同的检查逻辑
    self.IsInputFormatSupported(p_opposite, p_requested, pp_supported)
}
```

---

#### 7.1.17 `GetInputChannelCount`

```rust
fn GetInputChannelCount(&self, p_count: *mut u32) -> HRESULT {
    if p_count.is_null() { return E_POINTER; }
    if self.state_cell.current() != ApoState::Locked {
        return APOERR_NOT_INITIALIZED;
    }
    let inner = self.mutex.lock().unwrap();
    unsafe { *p_count = inner.pipeline_context.input_channels };
    S_OK
}
```

---

#### 7.1.18 `hot_reload`（`reload.rs::hot_reload_impl`，仅在 watcher 线程执行）

**实现位置（源码核实）**：模块级函数 `object/apo/reload.rs::hot_reload_impl(config_path, inner, clsid, obj_ptr)`；
`ApoObject` 不暴露 `hot_reload` 方法，RT 侧只调用 `signal_reload()` 唤醒 watcher 线程。
函数入口 `rt_require_non_rt!("hot_reload_impl")`——取锁、文件 I/O、分配均不得在实时线程执行。

```rust
fn hot_reload_impl(
    config_path: &Arc<Mutex<String>>,
    inner: &Arc<Mutex<ApoObjectInner>>,
    clsid: GUID,
    obj_ptr: usize,
) {
    // 1. 短锁检查（R2/v6.9，EAPO 信号量对齐）：
    //    transition 在途或 reloading → 不构建新链。
    //    - 过渡已完成（counter >= length）但未被清掉 → 清陈旧 transition 后继续本次解析
    //    - 否则 pending_reload = true（仅首次从无到有时写 RELOAD pending(transition) 诊断），
    //      返回由 watcher 线程待重载节拍重试。
    //    空闲 → reloading = true（ReloadingClear RAII 保证所有提前返回路径复位）。
    //
    // 2. 锁外解析：ConfigParser::new().parse_file_with_spec(&config_path, &dsp_ctx)
    //    → (filters, new_spec)；128KB 逐文件闸门在 parse 内统一执行。
    //    Err（解析失败/Include 失败/超限）→ 保留旧链、不更新 active_spec，写 warn 日志 + 诊断。
    //
    // 3. spec 指纹短路（短锁读取 active_spec 与 new_spec 逐项比较）：
    //    相同 → 记 RELOAD spec-same（debug 日志），跳过构建与过渡。
    //
    // 4. 锁外构建新链：add_filter × N + initialize(sample_rate, channel_names)；
    //    add_filter 失败 → 保留旧链并返回。
    //
    // 5. 短锁交换（仅指针交换）：
    //    解析期间已有新过渡启动 → pending_reload = true 并返回；
    //    否则 active_spec = new_spec，current_chain/outgoing_chain 交换，
    //    transition = Some(SmoothingProvider::new(default_smoothing_length(...)))，
    //    pending_reload = false，reloading = false，同步 last_lock_key；
    //    旧链由过渡完成帧移入 retired_chain，控制线程锁内统一析构。
    //    锁外写 RELOAD applied 诊断（含 filters/spec 计数）。
}
```

> **触发与重试**：watcher 线程 `wait_event()` 返回 `DirectoryChanged`（目录变更或 RT 侧
> `signal_reload` 置位 reload_event）后调用 `hot_reload_impl`；若返回后 `pending_reload`
> 仍为 true，则用 `wait_event_timeout(250ms)` 等待事件或节拍到期并重试，直到无待重载
> 或收到 `Shutdown`。RT 侧不直接调用本函数。

> **解析失败语义（v7.9 修订，P0-4）**：`parse_file_with_spec` 返回 `Err`（语法错误 /
> Include 失败 / 任一文件超 128KB）→ **整体解析失败 → 保留旧链、不更新 active_spec**
> （v7.8 对齐 EAPO：log::warn + 返回；v7.9 明确 Include 失败 = 整体失败，杜绝
> "残缺 spec 污染基线"）。仅 LockForProcess **首次加载**失败才建空链直出（无旧链可保留）。
>
> **规格：128KB 逐文件上限**（v7.9，P0-4，`config 6.1`）：`MAX_CONFIG_FILE_SIZE` 常量；
> 主文件与每个 Include 子文件分别 check，任一超限 → 整体解析失败。
>
> **spec 比对位置**（v7.9）：在**短锁内**比较 `new_spec == active_spec`（避免锁外读取
> 与交换的 TOCTOU）；比较在构建链以先（成本 O(n) 字符串相等，远小于解析/构建）。
```

---

#### 7.1.19 编译期断言

```rust
const _: () = {
    // 三个特殊 GUID 互不相同
    assert!(APOGUID_NOKEY.data1 != APOGUID_NOVALUE.data1
        || APOGUID_NOKEY.data4[7] != APOGUID_NOVALUE.data4[7]);
    assert!(GUID_NULL.data1 != APOGUID_NOKEY.data1
        || GUID_NULL.data4[7] != APOGUID_NOKEY.data4[7]);
    assert!(GUID_NULL.data1 != APOGUID_NOVALUE.data1
        || GUID_NULL.data4[7] != APOGUID_NOVALUE.data4[7]);
};
```

---

### 7.2 `object/apo/child.rs` — 子 APO COM 生命周期管理

**职责**：管理子 APO 的 COM 接口持有和方法委托。

**子 APO 来源（v8.1 定稿 + v8.4 路径隔离修正，P0-6 EAPO 对齐）**：
- 子 APO = **安装时被 VxAPO 接管槽位的前任 APO**（`PreMixChild`/`PostMixChild` 值，存
  **VxAPO 独立安装信息区** `HKLM\SOFTWARE\VxAPO\Child APOs\{deviceGuid}`——对齐 EAPO `DeviceAPOInfo`
  childApoPath 的**机制**，但**路径隔离**：**禁止写入 EAPO 的 `HKLM\SOFTWARE\EqualizerAPO\Child APOs`
  （RegistryHelper.h 33）**——写 EAPO 路径会污染其安装信息区（EAPO 读到 VxAPO 写的 PreMixChild/PostMixChild，
  重装/卸载 EAPO 时被覆盖或语义混淆）。备份全部槽位供回退、但子 APO 仅对应实际装入槽位）。
- 运行期 `Initialize`（7.1.8）：读该备份值（v8.4 明确：**VxAPO 路径** `HKLM\SOFTWARE\VxAPO\Child APOs\{deviceGuid}`，
  非 EAPO 路径），非空且非特殊 GUID（APOGUID_NULL/NOKEY/NOVALUE）
  → `ChildApo::create`；否则 `child_apo = None`（无子 APO，降级直出，Note 57）。
- **槽位失守检测（v8.1 定稿 + v8.5 精确定性，调用方决策——应用层，非 watcher）**：CLI/GUI 在 **启动 / 切换设备**
  时检测当前设备**安装模式用到的 fx 槽位**（`InstallMode::premix_slot` + `postmix_slot`，如 SfxEfx → SFX+EFX；
  **非全部 5 槽**）是否仍为 VxAPO CLSID；非 VxAPO CLSID → 提示「需重新安装」。
  **重装前（槽位覆盖备份，v8.5）**：把**被夺占的对应安装槽位当前值**（非 VxAPO GUID）**覆盖备份**为新的
  `PreMixChild/PostMixChild`（**最新前任**——即使 VxAPO 已被多个软件轮番顶替也能正确回退），
  再覆盖槽位为 VxAPO CLSID（`install_endpoint`）。
  **全量/非全量判定（v8.5）**：`install_endpoint` 据 `install/device/slots::child_apo_key_exists`——
  childapo 键不存在 = 全量备份路径（初始/完全卸载后安装）；存在 = 非全量（失守重装覆盖 childapo）。
  **卸载必删 childapo 键**（v8.5，产品意图确认）——再次安装回全量路径。
  对齐 EAPO：Configurator 切换设备时检测安装态（`DeviceAPOInfo`），`watchRegistry` 仅用于
  readReg 引用键（VxAPO config 纯文件，无 readReg 命令 → **VxAPO 不需要注册表监视**）。
- **运行期委托**：childRT->APOProcess **前置每帧一次**（作用于输入缓冲）→ VxAPO 双链处理其输出；
  child 不在 current/outgoing 任一链内（独立持有），过渡只切父内链。
- **GetLatency 委托语义（v8.3 修正，EAPO 源码 82-95）**：`*pTime=0` 后**有 child 才委托** `childAPO->GetLatency(pTime)`；
  **无 child 时返回 0**（EAPO 不维护自身延迟值——VxAPO 对齐）。

**引用来源**：
- `crate::sys::com::prelude::*`
- `crate::sys::com::apo_interfaces::*`
- `crate::sys::com::apo_types::*`
- `windows::core::{GUID, IUnknown}`
- `windows::Win32::System::Com::{CoCreateInstance, CLSCTX_ALL}`

**结构体**：

```rust
/// 子 APO COM 对象持有者。
///
/// 持有类型化的 COM 接口引用，通过 #[interface] trait 方法调用，
/// 无需手动维护 vtable 索引。Drop 时自动释放三个 COM 接口引用。
pub struct ChildApo {
    iapo: IAudioProcessingObject,
    iapo_rt: IAudioProcessingObjectRT,
    iapo_cfg: IAudioProcessingObjectConfiguration,
}

unsafe impl Send for ChildApo {}
unsafe impl Sync for ChildApo {}
```

**方法**：

```rust
impl ChildApo {
    /// 创建子 APO 实例。
    ///
    /// CoCreateInstance → IUnknown → QI 三个接口 → drop IUnknown。
    ///
    /// # Safety
    /// - COM 必须已初始化（CoInitializeEx）
    /// - clsid 必须指向有效的 APO CLSID
    pub unsafe fn create(clsid: &GUID) -> Result<Self, HRESULT>;

    /// 是否有效（三个接口均非 null）。
    pub fn is_valid(&self) -> bool;

    // ── IAudioProcessingObject 委托 ──────────────────────────────────
    pub fn get_latency(&self) -> REFERENCE_TIME;
    pub fn reset(&self) -> HRESULT;
    pub unsafe fn get_registration_properties(&self, pp_props: *mut *mut APO_REG_PROPERTIES) -> HRESULT;
    pub unsafe fn initialize(&self, cb_data_size: u32, pby_data: *mut u8) -> HRESULT;
    // v8.6（执行端建议采纳）：输入参数由 `*mut IAudioMediaType` 改为 `Option<&IAudioMediaType>`
    // ——可空借用语义用安全的引用表达（p_opposite 可为 None=无对端；p_requested 由父转发非空），
    // 与 windows-rs #[interface] 对可空接口参数的 Option<&> 风格一致；
    // 输出参数 `pp_supported: *mut *mut IAudioMediaType` 是 COM 输出（调用方分配、子 APO 写入）
    // ——必须保留裸指针，本方法因此仍标 unsafe。
    pub unsafe fn is_input_format_supported(&self, p_opposite: Option<&IAudioMediaType>, p_requested: Option<&IAudioMediaType>, pp_supported: *mut *mut IAudioMediaType) -> HRESULT;
    pub unsafe fn is_output_format_supported(&self, p_opposite: Option<&IAudioMediaType>, p_requested: Option<&IAudioMediaType>, pp_supported: *mut *mut IAudioMediaType) -> HRESULT;
    pub fn get_input_channel_count(&self, p_count: *mut u32) -> HRESULT;

    // ── IAudioProcessingObjectRT 委托 ────────────────────────────────
    pub fn calc_input_frames(&self, output_frames: u32) -> u32;
    pub fn calc_output_frames(&self, input_frames: u32) -> u32;

    // ── IAudioProcessingObjectConfiguration 委托 ─────────────────────
    pub unsafe fn lock_for_process(&self, num_input: u32, pp_inputs: *mut *mut APO_CONNECTION_DESCRIPTOR, num_output: u32, pp_outputs: *mut *mut APO_CONNECTION_DESCRIPTOR) -> HRESULT;
    pub fn unlock_for_process(&self) -> HRESULT;
}

// Drop 自动管理：三个 COM 接口引用各自 Release，无需手动管理。
```

---

### 7.3 `object/factory.rs` — ApoFactory

**职责**：`IClassFactory` 实现 + `LOCK_COUNT` 管理。

**引用来源**：
- `crate::sys::com::prelude::*`
- `crate::sys::com::apo_interfaces::*`
- `crate::object::apo::ApoObject`
- `crate::object::vx_reg_props::is_vxapo_clsid`

---

#### LOCK_COUNT

```rust
static LOCK_COUNT: AtomicU32 = AtomicU32::new(0);

pub fn lock_increment() -> u32;
pub fn lock_decrement() -> u32;
pub fn lock_count() -> u32;
pub fn lock_is_zero() -> bool;

#[cfg(test)]
pub fn lock_reset_for_test();
```

---

#### ClassFactory

```rust
#[implement(IClassFactory)]
pub struct ClassFactory {
    target_clsid: GUID,
}

impl IClassFactory_Impl for ClassFactory_Impl {
    fn CreateInstance(
        &self,
        punkouter: Ref<'_, IUnknown>,
        riid: *const GUID,
        ppvobject: *mut *mut c_void,
    ) -> windows_core::Result<()> {
        // 1. 输出指针初始化为 null
        // 2. 参数校验（riid / ppvobject null 检查）
        // 3. 聚合检查（punkouter 非空 → CLASS_E_NOAGGREGATION）
        // 4. 创建 ApoObject（传入 self.target_clsid）
        // 5. 转为 IUnknown 并 QI 获取请求的接口
        // 6. 释放临时引用
    }

    fn LockServer(&self, flock: BOOL) -> windows_core::Result<()> {
        if flock.as_bool() { lock_increment(); }
        else { lock_decrement(); }
        Ok(())
    }
}
```

---

#### 工厂创建辅助

```rust
/// 根据 CLSID 创建 ClassFactory。不匹配则返回 None。
pub fn create_factory(clsid: &GUID) -> Option<IClassFactory> {
    if is_vxapo_clsid(clsid) {
        Some(ClassFactory { target_clsid: *clsid }.into())
    } else {
        None
    }
}
```

---

### 7.4 `object/ref_count.rs`

**职责**：`INST_COUNT` 原子计数，追踪当前存活的 APO COM 对象实例数。

**引用来源**：`core`（`AtomicU32`、`Ordering`）

**公开 API**：

```rust
static INST_COUNT: AtomicU32 = AtomicU32::new(0);

/// 创建实例时递增。调用时机：ClassFactory::CreateInstance / ApoObject::new。
/// 返回递增后的值（用于调试日志）。
pub fn increment() -> u32;

/// 实例析构时递减。调用时机：ApoObject Drop。
/// 返回递减后的值（用于调试日志）。
pub fn decrement() -> u32;

/// 读取当前活跃实例数。
pub fn get() -> u32;

/// 检查是否没有活跃实例。
pub fn is_zero() -> bool;
```

**`DllCanUnloadNow` 判定**：`inst_count::is_zero() && factory::lock_is_zero()` → `S_OK`

---

### 7.5 `object/vx_reg_props.rs`

**职责**：VxAPO 自身的 CLSID 定义、APO 注册属性、COM 注册条目与路径生成。

**引用来源**：
- `crate::sys::com::prelude::GUID`
- `crate::sys::com::apo_types::{APO_FLAG, APO_REG_PROPERTIES, IID_IAPO}`

**导出给**：`object/apo.rs`（`props_for_clsid`）、`object/factory.rs`（`is_vxapo_clsid`）、`object/dll_exports.rs`（CLSID 路由 + 注册条目）

---

#### CLSID 常量（2 个，v7.5 正式 GUID）

> **v7.5 变更（确定正式 GUID）**：CLSID 由占位值替换为正式生成值——
> `PRE_MIX = 41C34613-D391-459D-A039-72B2B15A1A1D`、`POST_MIX = B4A97313-ABC0-45ED-9C33-428B20D39428`。
> 变更涉及面：`vxapo.def` 导出、`sys/com/apo_types` 的 APOInitSystemEffects 路由、
> `install/device/slots` 设备绑定、`object/vx_reg_props`（本文件）——同步更新。

```rust
pub const CLSID_VXAPO_PRE_MIX: GUID = GUID::from_values(
    0x41C34613, 0xD391, 0x459D,
    [0xA0, 0x39, 0x72, 0xB2, 0xB1, 0x5A, 0x1A, 0x1D],
);

pub const CLSID_VXAPO_POST_MIX: GUID = GUID::from_values(
    0xB4A97313, 0xABC0, 0x45ED,
    [0x9C, 0x33, 0x42, 0x8B, 0x20, 0xD3, 0x94, 0x28],
);
```

---

#### APO 名称、版权、标志位

```rust
const APO_NAME: &str = "VxAPO";
const APO_COPYRIGHT: &str = "VxAPO Project";

/// APO 标志位：采样率必须匹配 | 位深必须匹配 | 支持 inplace
const APO_FLAGS: APO_FLAG = APO_FLAG(
    APO_FLAG::FRAMESPERSECOND_MUST_MATCH.0
    | APO_FLAG::BITSPERSAMPLE_MUST_MATCH.0
    | APO_FLAG::INPLACE.0,
);
```

---

#### 注册属性实例（2 个）

```rust
pub static REG_PROPS_PRE_MIX: APO_REG_PROPERTIES = APO_REG_PROPERTIES {
    clsid: CLSID_VXAPO_PRE_MIX,
    flags: APO_FLAGS,
    sz_friendly_name: str_to_u16_256(APO_NAME),
    sz_copyright_info: str_to_u16_256(APO_COPYRIGHT),
    major_version: 1,
    minor_version: 0,
    min_input_connections: 1,
    max_input_connections: 1,
    min_output_connections: 1,
    max_output_connections: 1,
    max_instances: 1,
    num_apo_interfaces: 3,
    iid_apo_interface_list: [IID_IAPO],
};

/// PostMix（与 PreMix 共享名称和标志，仅 CLSID 不同）。
pub static REG_PROPS_POST_MIX: APO_REG_PROPERTIES = APO_REG_PROPERTIES {
    clsid: CLSID_VXAPO_POST_MIX,
    ..REG_PROPS_PRE_MIX
};
```

---

#### UTF-16 编码辅助（编译期）

```rust
/// 编译期将 &str 转为 [u16; 256]（UTF-16，null 填充）。
const fn str_to_u16_256(s: &str) -> [u16; 256];
```

---

#### 查询辅助

```rust
/// 根据 CLSID 查找对应的注册属性。
pub fn props_for_clsid(clsid: &GUID) -> Option<&'static APO_REG_PROPERTIES>;

/// 判断是否为 VxAPO 的 CLSID（PreMix 或 PostMix）。
pub fn is_vxapo_clsid(clsid: &GUID) -> bool;

/// 返回所有支持的 CLSID 列表。
pub fn supported_clsids() -> &'static [GUID];
```

---

#### COM 注册条目

**注册表路径常量**：

```rust
const CLSID_ROOT: &str = r"CLSID";
const INPROC_SERVER: &str = "InprocServer32";
const THREADING_MODEL_VALUE: &str = "ThreadingModel";
const THREADING_MODEL_BOTH: &str = "Both";
```

**注册表结构**：

```text
HKCR\CLSID\{GUID}\InprocServer32
    (Default) = "C:\...\vxapo.dll"
    ThreadingModel = "Both"
```

**`ClsidEntry` 结构体**：

```rust
/// 单个 CLSID 的注册信息。
#[derive(Debug)]
pub struct ClsidEntry {
    /// CLSID GUID
    pub clsid: GUID,
    /// 格式化后的 CLSID 字符串 {xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx}
    pub clsid_str: String,
}

impl ClsidEntry {
    pub fn new(clsid: GUID) -> Self {
        Self {
            clsid,
            clsid_str: format!("{clsid}"),  // GUID 实现了 Display
        }
    }

    /// HKCR\CLSID\{GUID}
    pub fn clsid_key_path(&self) -> String {
        format!("{CLSID_ROOT}\\{}", self.clsid_str)
    }

    /// HKCR\CLSID\{GUID}\InprocServer32
    pub fn inproc_server_path(&self) -> String {
        format!("{CLSID_ROOT}\\{}\\{INPROC_SERVER}", self.clsid_str)
    }

    /// 注册所需的值列表。
    pub fn registration_entries(&self, dll_path: &str) -> Vec<(&'static str, String, String)> {
        vec![
            ("Default", String::new(), dll_path.to_owned()),
            ("ThreadingModel", THREADING_MODEL_VALUE.to_owned(), THREADING_MODEL_BOTH.to_owned()),
        ]
    }
}
```

**注册/注销顺序**：

```rust
/// 注册顺序：PostMix → PreMix（Note 29：先注册 PostMix，失败时回滚）。
pub fn registration_order() -> Vec<ClsidEntry>;

/// 注销顺序：PreMix → PostMix（与注册相反，Note 30）。
pub fn unregistration_order() -> Vec<ClsidEntry>;
```

---

#### 编译期断言

```rust
const _: () = {
    // APO_FLAGS 组合值：FRAMESPERSECOND(0x04) | BITSPERSAMPLE(0x08) | INPLACE(0x01) = 0x0D
    assert!(APO_FLAGS.0 == 0x0000_000D);
    assert!(REG_PROPS_PRE_MIX.sz_friendly_name[0] != 0);
    assert!(REG_PROPS_PRE_MIX.flags.0 == REG_PROPS_POST_MIX.flags.0);
    assert!(REG_PROPS_PRE_MIX.max_input_connections == REG_PROPS_POST_MIX.max_input_connections);
    // CLSID 互不相同
    assert!(CLSID_VXAPO_PRE_MIX.data1 != CLSID_VXAPO_POST_MIX.data1);
};
```

---

### 7.6 `object/dll_exports.rs`

**职责**：DLL 导出函数。

**引用来源**：
- `crate::object::factory`
- `crate::object::ref_count`
- `crate::object::vx_reg_props`
- `crate::sys::com::prelude::*`
- `crate::sys::registry`（CLSID 键写入，HKCR 根键）
- `crate::telemetry`

---

#### 全局状态

```rust
/// DLL 模块句柄（DllMain 中保存，Note 59）。
/// 用于 GetModuleFileNameW 获取 DLL 路径，供注册/注销使用。
static MODULE_HANDLE: AtomicPtr<std::ffi::c_void> = AtomicPtr::new(std::ptr::null_mut());
```

---

#### `DllMain`（Note 59）

```rust
#[no_mangle]
pub unsafe extern "system" fn DllMain(
    h_module: HMODULE,
    ul_reason_for_call: u32,
    _lp_reserved: *mut c_void,
) -> BOOL;
```

**DllMain 约束**（Note 59）：
- `DLL_PROCESS_ATTACH`：仅保存 `MODULE_HANDLE`（`AtomicPtr` 原子写入），不做任何其他操作
- `DLL_PROCESS_DETACH`：当前无需特殊清理
- `DLL_THREAD_ATTACH` / `DLL_THREAD_DETACH`：忽略
- 始终返回 `TRUE`

**禁止在 `DLL_PROCESS_ATTACH` 中**：
- 初始化 COM（`CoInitializeEx`）
- 创建线程（`std::thread::spawn`）
- 触发全局 `static` 的复杂初始化（`once_cell::Lazy::force()` 等）
- 使用 `#[ctor]` 宏标注的初始化函数
- 调用任何 `windows-rs` 的 COM 初始化宏

所有 COM 初始化与 APO 对象构造延迟到 `DllGetClassObject` 或 `CreateInstance` 被首次调用时执行。

---

#### `DllGetClassObject`（Note 4）

```rust
#[no_mangle]
pub unsafe extern "system" fn DllGetClassObject(
    rclsid: *const GUID,
    riid: *const GUID,
    ppv: *mut *mut c_void,
) -> HRESULT;
```

**流程**：
1. 参数校验（null 检查）
2. 输出指针初始化为 null
3. 读取 `rclsid`，调用 `factory::create_factory(&clsid)`
4. 不匹配返回 `CLASS_E_CLASSNOTAVAILABLE`
5. QI 获取 `riid` 请求的接口
6. 释放工厂临时引用

---

#### `DllCanUnloadNow`（Note 2）

```rust
#[no_mangle]
pub extern "system" fn DllCanUnloadNow() -> HRESULT {
    if inst_count::is_zero() && factory::lock_is_zero() {
        S_OK
    } else {
        S_FALSE
    }
}
```

---

#### `DllRegisterServer`（Note 29）

```rust
#[no_mangle]
pub extern "system" fn DllRegisterServer() -> HRESULT;
```

**职责边界（v7.1 澄清）**：`regsvr32` 调用本函数时**无设备参数**，因此本函数**只能**完成
**全局 COM 类注册**——使 DLL 可被 `CoCreateInstance` 实例化（`object/factory.rs`）。
**不包含** APO 设备挂载 / FxProperties 绑定——那属于 `install_endpoint`（`install 5.5.2`），
由 `vxapo-cli install -d <device>` 触发。二者分层，`regsvr32` 不绑定设备。

**流程**：
1. 获取 DLL 路径（`GetModuleFileNameW` + `MODULE_HANDLE`；失败 → `SELFREG_E_CLASS`）
2. 按 `vx_reg_props::registration_order()`（PostMix → PreMix）逐个注册 CLSID
3. 每个 CLSID：
   - 创建/打开 `HKCR\CLSID\{GUID}\InprocServer32`（经 `sys/registry`）
   - 写 `(Default)` = DLL 路径，`ThreadingModel` = `"Both"`
4. **幂等性**：键已存在时覆盖写入（重复 `regsvr32` 安全）
5. 任一步失败 → 按已注册条目的逆序回滚 → 返回 `SELFREG_E_CLASS`
6. 全部成功 → `S_OK`

**禁止**：
- 触碰 `MMDevices` / `FxProperties`（设备绑定属 `install_endpoint`）
- 在函数内创建线程 / 初始化 COM（`CoInitializeEx` 由 regsvr32 宿主进程负责）

---

#### `DllUnregisterServer`（Note 30）

```rust
#[no_mangle]
pub extern "system" fn DllUnregisterServer() -> HRESULT;
```

**职责边界**：仅删除 `DllRegisterServer` 创建的全局 COM 类键。**不触碰设备关联**。

**流程**：
1. 按 `vx_reg_props::unregistration_order()`（PreMix → PostMix，与注册相反）
2. 每个 CLSID：先删 `InprocServer32` 子键，再删 `CLSID\{GUID}` 父键
3. **幂等性**：键不存在视为成功（重复 `regsvr32 /u` 安全）
4. 尽力清理：某条目失败也继续后续
5. 全部完成 → `S_OK`

---

#### 内部辅助

```rust
/// 获取当前 DLL 文件路径。使用 GetModuleFileNameW + MODULE_HANDLE。
fn get_dll_path() -> Option<String>;

/// 注册单个 CLSID 的 COM 类。
///
/// 写入 `HKCR\CLSID\{GUID}\InprocServer32`（创建/打开 + 写值，经 `sys/registry`）。
/// 失败返回具体 HRESULT，由 `DllRegisterServer` 统一回滚。
fn register_com_class(entry: &vx_reg_props::ClsidEntry, dll_path: &str) -> Result<(), HRESULT>;

/// 注销单个 CLSID 的 COM 类。
///
/// 先删 `InprocServer32` 子键，再删 `CLSID\{GUID}` 父键；键不存在视为成功（幂等）。
fn unregister_com_class(entry: &vx_reg_props::ClsidEntry) -> Result<(), HRESULT>;

/// 将字符串转为注册表所需的 null-terminated UTF-16 字节数组。
fn to_registry_bytes(s: &str) -> Vec<u8>;
```
