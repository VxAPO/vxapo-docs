#!/usr/bin/env node
// 文档引用审计：把 vxapo-docs 里的代码引用拿去源码仓验证。
// 用法：node scripts/check-docs-refs.mjs [--full] [--fail-on-issue] [--no-fail]
//
// 语料来自三个源码仓与 docs 仓的 git 跟踪文件；docs 只扫跟踪的 md，跳过 archive/、installer/、debug/、changelog.md。
// A. 引用检查：反引号内的「路径 / 标识符」是否在对应仓存在（路径按整路径判，
//    整路径不存在但同名文件存在 → 记为 path-moved）。A 段出现未标注失效或悬空互链时退出码 1。
// B. 移除项检查：从 changelog 里抽出「移除/删除/改名」的完整标识符，再看其它文档是否仍在提。
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const SCRIPTS = path.dirname(fileURLToPath(import.meta.url));
const DOCS = path.resolve(SCRIPTS, "..");
const ROOT = path.resolve(DOCS, "..");
const FULL = process.argv.includes("--full");
const NO_FAIL = process.argv.includes("--no-fail");

function gitFiles(repo) {
  try {
    const out = execFileSync(
      "git",
      ["-C", repo, "-c", "core.quotepath=false", "ls-files", "-z"],
      { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
    );
    return out.split("\0").filter(Boolean);
  } catch (e) {
    console.error("✗ 无法列出跟踪文件：" + repo + "（" + (e.message || e) + "）");
    process.exit(2);
  }
}

const TEXT_EXT = /\.(rs|ts|tsx|js|mjs|cjs|json|toml|css|nsh|nsi|ps1|bat|cmd|md|html|yml|yaml|txt|def|rc|h|cpp|hpp)$/i;
const REPO_DIRS = { driver: "vxapo-driver", cli: "vxapo-cli", app: "vxapo-app" };
const corpus = {}, baseNames = {}, relPaths = {};
for (const [name, dir] of Object.entries(REPO_DIRS)) {
  const repo = path.join(ROOT, dir);
  const files = gitFiles(repo).map((f) => path.join(repo, f)).filter((f) => fs.existsSync(f));
  let text = "";
  baseNames[name] = new Set();
  relPaths[name] = new Set();
  for (const f of files) {
    if (TEXT_EXT.test(f)) {
      try { text += fs.readFileSync(f, "utf8") + "\n"; } catch {}
    }
    baseNames[name].add(path.basename(f));
    relPaths[name].add(f.split(/[\\/]/).slice(-3).join("/"));
  }
  corpus[name] = text;
  corpus.all = (corpus.all || "") + text;
  baseNames.all = new Set([...(baseNames.all || []), ...baseNames[name]]);
}

// 用户数据 / 外部文件，非仓内文件，白名单
const IGNORE = new Set([
  "config.toml", "snapshot.json", "Cargo.lock", ".gitignore", "Settings.json",
  "RegistryHelper.h", "FilterEngine.cpp", "DeviceAPOInfo.cpp", "notificationThread",
  "APO_Project", "lang.txt",
]);
// 外部仓路径前缀，跳过
const EXTERNAL_PATH = /^[A-Za-z]:[\\/]|^(\.\.?[\\/])|(^|\/)(src-tauri|packages|equalizerapo-code)\//;
// 占位符 / 编号 / 硬件 ID 片段 / 流程用语，不作为失效项
const JUNK = /^X{6,}$|^S\d{2,}$|^[0-9A-F]{24,}$|^\d+$|^Spec-?(Drafting|Finalized)$|^Backlog$|^Implementing$|^Done$|^\d+(\.\d+)?k?Hz$|^\d+(\.\d+)?(dB|ms|s)$|^[A-Za-z]+_\d+$/;

// 邻近出现这些词，说明该处是「有意保留的历史条目」，不算过时
const ANNOT = /历史上|Historical|历史|已删除|已移除|已废弃|废弃|不再存在|不存在|已迁移|迁移至|废除|下线|历史参考|历史上|留档|~~|v\d+\.\d+ (起|已)|删除死代码|不再依赖|不再采用|已合并|合并至|实验性|移除|过时|removed|deprecated|deleted|historical|no longer|former /;

// 邻近出现这些词，说明引用的是 EAPO / Windows / 第三方源码，本仓搜不到属正常
const EXTERNAL = /childAPO|childCfg|childRT|realChannelCount|outFormat|inFormat|pTime|AUTHORITY|loadAllInfos|EAPO|Equalizer\s?APO|EqualizerAPO|FilterEngine|FilterConfiguration|DeviceAPOInfo|RegistryHelper|EqualizerAPO\.cpp|DeviceSelector|loadAllInfos|\.cpp|\.h\b|源码|IFilter|IMMDevice|IAudioClient|IKs|IPropertyStore|APOInit|windows-rs|Win32|HRESULT|\*mut |\*const |tympan-apo|IAudioMediaType/;

const STOP = new Set([
  "App", "CLI", "Driver", "TOML", "Windows", "GUID", "COM", "APO", "DSP", "PEQ", "IIR", "FIR", "FFT",
  "HKLM", "REG_SZ", "REG_BINARY", "REG_DWORD", "Next", "Yes", "No", "Rust", "Node", "npm", "pnpm",
  "cargo", "git", "bash", "curl", "zh", "en", "README", "docs", "src", "true", "false", "null", "NaN",
  "JSON", "HTTP", "HTTPS", "UTF", "URL", "UI", "API", "ID", "OK", "ERR", "DB", "MS", "MB", "KB", "Hz",
  "kHz", "dB", "ms", "s", "VxAPO", "Equalizer", "audiodg", "ProductName", "VendorName",
]);

const targets = (rel) => {
  const top = rel.split(/[\\/]/)[0];
  if (top === "driver") return ["driver"];
  if (top === "cli") return ["cli"];
  if (top === "app") return ["app"];
  return ["all"];
};

const trackedDocs = gitFiles(DOCS);
const docs = trackedDocs
  .filter((f) => /\.md$/.test(f) && !/^(archive|installer|debug)\//.test(f) && f !== "changelog.md")
  .map((f) => path.join(DOCS, f))
  .filter((f) => fs.existsSync(f));
const allDocNames = new Set(trackedDocs.filter((f) => /\.md$/.test(f)).map((f) => path.basename(f)));
const report = [];

for (const f of docs) {
  const rel = f.replace(DOCS + path.sep, "").replace(/\\/g, "/");
  const src = fs.readFileSync(f, "utf8");
  const lines = src.split(/\r?\n/);
  const targets_ = targets(rel);
  const bad = new Map();
  const moved = new Map();
  const cross = new Map();
  const annotatedHist = new Map();
  const deadLinks = new Map();
  const extRefs = new Map();

  const HEAD = /^#{2,4} /;
  const DEAD_HEAD = /~~|已删除|已移除|已废弃|作废|不再存在|历史参考|历史|removed|historical|deprecated/i;
  const sectionAnnot = (() => {
    const out = new Array(lines.length).fill(false);
    let cur = false;
    for (let i = 0; i < lines.length; i++) {
      if (HEAD.test(lines[i])) cur = DEAD_HEAD.test(lines[i]);
      else if (ANNOT.test(lines[i])) cur = cur || true;
      out[i] = cur;
    }
    return out;
  })();
  const ctxOf = (i) => lines.slice(Math.max(0, i - 4), i + 2).join(" ");
  const annotatedAt = (i) => sectionAnnot[i] || ANNOT.test(ctxOf(i));
  const externalAt = (i) => EXTERNAL.test(ctxOf(i));

  lines.forEach((line, i) => {
    for (const m of line.matchAll(/`([^`\n]+)`/g)) {
      const span = m[1].trim();
      const pm = span.match(/^([\w./\\-]+)\.(rs|ts|tsx|js|mjs|cjs|toml|json|css|md|ps1|bat|cmd|html|yml|yaml|txt)$/);
      if (pm) {
        const full = span.replace(/\\/g, "/");
        if (IGNORE.has(path.basename(full))) continue;
        if (EXTERNAL_PATH.test(full)) continue;
        if (/\.md$/.test(span.trim())) {
          const s = span.trim().replace(/[（(].*$/, "");
          const cand = [path.join(path.dirname(f), s), path.join(DOCS, s), path.join(ROOT, s)];
          const anywhere = allDocNames.has(path.basename(s));
          if (anywhere || cand.some((c) => fs.existsSync(c))) continue;
          (annotatedAt(i) ? annotatedHist : deadLinks).set(s, i + 1);
          continue;
        }
        const last3 = full.split("/").slice(-3).join("/");
        const layers = ["driver", "cli", "app"];
        const hitFullIn = layers.filter((t) => [...relPaths[t]].some((p) => p.endsWith(last3)));
        if (hitFullIn.length) {
          if (!targets_.some((t) => hitFullIn.includes(t))) cross.set(span, { line: i + 1, where: hitFullIn.join("/") });
          continue;
        }
        const hitBaseIn = layers.filter((t) => baseNames[t].has(path.basename(full)));
        if (hitBaseIn.length) {
          if (!targets_.some((t) => hitBaseIn.includes(t))) cross.set(span, { line: i + 1, where: hitBaseIn.join("/") });
          else if (!moved.has(span)) moved.set(span, i + 1);
          continue;
        }
        (annotatedAt(i) ? annotatedHist : bad).set(span, annotatedAt(i) ? i + 1 : { kind: "path", line: i + 1 });
        continue;
      }
      for (const tok of span.split(/[\s()[\],.:：，、|<>&\\/*"'={}]+/)) {
        const t = tok.replace(/[^A-Za-z0-9_]/g, "");
        if (t.length < 4 || STOP.has(t) || IGNORE.has(t) || JUNK.test(t)) continue;
        if (/\\\\\?\\|usb#|\\\\VID|%s|…|\{[A-Za-z_]+\}/.test(span)) continue;
        const codeLike = t.includes("_") || (/^[A-Z][a-z]+[A-Z]/.test(t)) || /^[A-Z0-9_]{4,}$/.test(t) || /[a-z][A-Z]/.test(t);
        if (!codeLike) continue;
        const foundIn = ["driver", "cli", "app"].filter((k) => corpus[k].includes(t));
        if (!foundIn.length) {
          if (annotatedAt(i)) { if (!annotatedHist.has(t)) annotatedHist.set(t, i + 1); }
          else if (externalAt(i)) { if (!extRefs.has(t)) extRefs.set(t, i + 1); }
          else if (!bad.has(t)) bad.set(t, { kind: "ident", line: i + 1 });
        } else if (!targets_.some((k) => foundIn.includes(k))) {
          if (!cross.has(t)) cross.set(t, { line: i + 1, where: foundIn.join("/") });
        }
      }
    }
  });
  report.push({ rel, lines: lines.length, bad, moved, cross, annotatedHist, deadLinks, extRefs });
}

report.sort((a, b) => b.bad.size - a.bad.size);

console.log("=== A. 引用检查（文档 ≠ 代码）===");
let totalBad = 0, totalMoved = 0, totalDead = 0;
for (const r of report) {
  totalBad += r.bad.size; totalMoved += r.moved.size; totalDead += r.deadLinks.size;
  console.log(`\n${r.rel}  (${r.lines} 行)  未标注失效=${r.bad.size}  悬空互链=${r.deadLinks.size}  已标注历史=${r.annotatedHist.size}  外部引用=${r.extRefs.size}  路径已迁=${r.moved.size}`);
  for (const [t, ln] of (FULL ? [...r.deadLinks] : [...r.deadLinks].slice(0, 4))) console.log(`   ✗ 悬空文档: ${t}   @${ln}`);
  const show = FULL ? [...r.bad] : [...r.bad].slice(0, 20);
  for (const [t, v] of show) console.log(`   ✗ ${t}   @${v.line}`);
  if (!FULL && r.bad.size > show.length) console.log(`   … 另有 ${r.bad.size - show.length} 条`);
  if (r.moved.size) {
    const ms = FULL ? [...r.moved] : [...r.moved].slice(0, 5);
    for (const [t, ln] of ms) console.log(`   ~ 路径已迁: ${t}   @${ln}`);
  }
  if (FULL && r.cross.size) {
    for (const [t, v] of [...r.cross].slice(0, 12)) console.log(`   - 他仓(${v.where}): ${t}   @${v.line}`);
  }
}
console.log(`\n合计：失效引用 ${totalBad} 条 / 悬空互链 ${totalDead} 条 / 路径已迁 ${totalMoved} 条，涉及 ${report.length} 个文档`);

// === B. 移除项检查 ===
console.log("\n=== B. changelog 中的「移除/改名」项，是否仍被其它文档提及 ===");
const clPath = path.join(DOCS, "changelog.md");
const removed = new Map();
if (fs.existsSync(clPath)) {
  const CL = fs.readFileSync(clPath, "utf8").split(/\r?\n/);
  CL.forEach((l, i) => {
    const m = l.match(/(?:移除|删除|弃用|下线|不再)([^，。;；]{2,60})/);
    if (!m) return;
    const seg = m[1];
    const terms = [];
    for (const b of seg.matchAll(/`([^`]+)`/g)) terms.push(b[1].trim());
    if (terms.length === 0) {
      for (const raw of seg.split(/[、/／或]/)) terms.push(raw.trim());
    }
    for (const t of terms) {
      const clean = t.replace(/^[（(]+|[）)]+$/g, "").trim();
      if (!/^[A-Za-z_][A-Za-z0-9_]*(?:\/[A-Za-z0-9_.-]+)*$/.test(clean)) continue;
      if (clean.length < 4) continue;
      removed.set(clean, i + 1);
    }
  });
}
let hits = 0;
for (const [term, clLine] of removed) {
  const re = term.includes("/") ? null : new RegExp("(?<![A-Za-z0-9_])" + term + "(?![A-Za-z0-9_])");
  const holders = [];
  for (const f of docs) {
    const rel = f.replace(DOCS + path.sep, "").replace(/\\/g, "/");
    if (rel === "changelog.md") continue;
    const src = fs.readFileSync(f, "utf8");
    const ln = src.split(/\r?\n/).findIndex((l) => (re ? re.test(l) : l.includes(term))) + 1;
    if (ln > 0) holders.push(`${rel}@${ln}`);
  }
  if (holders.length) {
    hits++;
    if (hits <= (FULL ? 999 : 25)) console.log(`  「${term}」(changelog@${clLine}) 仍见于: ${holders.slice(0, 4).join(", ")}${holders.length > 4 ? ` …+${holders.length - 4}` : ""}`);
  }
}
console.log(`\n移除项 ${removed.size} 个，其中 ${hits} 个仍被其它文档提及。`);

// === C. zh/en 结构对照（提示项，不参与退出码） ===
console.log("\n=== C. zh/en 成对文档章节数对照（提示项） ===");
const PAIRS = [
  ["app/zh/App 引用规范.md", "app/en/App Reference Specification.md"],
  ["cli/zh/CLI 引用规范.md", "cli/en/CLI Reference Specification.md"],
  ["driver/zh/架构与模块规范.md", "driver/en/Architecture and Module Specification.md"],
  ["driver/zh/配置与DSP设计.md", "driver/en/Configuration and DSP Design.md"],
  ["driver/zh/安装与排障.md", "driver/en/Installation and Troubleshooting.md"],
  ["driver/zh/代码格式规范.md", "driver/en/Code Format Specification.md"],
  ["driver/zh/代码审查摘要.md", "driver/en/Code Review Summary.md"],
  ["driver/zh/模块引用规范/config 模块规范.md", "driver/en/Module Reference Specification/config Module Specification.md"],
  ["driver/zh/模块引用规范/install 模块规范.md", "driver/en/Module Reference Specification/install Module Specification.md"],
  ["driver/zh/模块引用规范/object 模块规范.md", "driver/en/Module Reference Specification/object Module Specification.md"],
  ["driver/zh/模块引用规范/pipeline 模块规范.md", "driver/en/Module Reference Specification/pipeline Module Specification.md"],
  ["driver/zh/模块引用规范/sys 模块规范.md", "driver/en/Module Reference Specification/sys Module Specification.md"],
  ["driver/zh/模块引用规范/telemetry 模块规范.md", "driver/en/Module Reference Specification/telemetry Module Specification.md"],
  ["driver/zh/模块引用规范/utils 模块规范.md", "driver/en/Module Reference Specification/utils Module Specification.md"],
  ["overview/zh/项目概览.md", "overview/en/Project Overview.md"],
];
const headingCount = (rel) => {
  const full = path.join(DOCS, rel);
  if (!fs.existsSync(full)) return null;
  return fs.readFileSync(full, "utf8").split(/\r?\n/).filter((l) => /^#{1,4} /.test(l)).length;
};
let parityDiff = 0;
for (const [zh, en] of PAIRS) {
  const a = headingCount(zh);
  const b = headingCount(en);
  if (a === null || b === null) continue;
  const line = `${zh}  ${a} 标题  ↔  ${en}  ${b} 标题`;
  if (a !== b) { parityDiff++; console.log(`  ~ ${line}（差 ${Math.abs(a - b)}）`); }
}
console.log(`章节数不一致的成对文档：${parityDiff} / ${PAIRS.length}`);

if (totalBad > 0 || totalDead > 0) {
  if (NO_FAIL) process.exit(0);
  console.error(`\n✗ 文档引用检查未通过：未标注失效 ${totalBad} 条，悬空互链 ${totalDead} 条。`);
  process.exit(1);
}
process.exit(0);
