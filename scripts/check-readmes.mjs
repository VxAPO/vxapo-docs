#!/usr/bin/env node
// 三个 README 的自检：围栏配对、冒号残句接表、版本号/日期戳；可选 STE 检查。
// 用法：node scripts/check-readmes.mjs [--ste]
// --ste 时用 PYTHON（默认 python）运行 STE_LINT（默认 ~/.codebuddy/skills/asd-ste100/scripts/ste-lint.py），
// 找不到脚本或出现硬违规均退出非 0。
// 结构类问题（围栏未配对、冒号残句接表、版本号/日期戳）任一出现即退出码 1。
import { readFileSync, existsSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPTS = dirname(fileURLToPath(import.meta.url));
const DOCS = resolve(SCRIPTS, "..");
const ROOT = resolve(DOCS, "..");
const WITH_STE = process.argv.includes("--ste");
const PY = process.env.PYTHON || "python";
const LINT = process.env.STE_LINT || join(homedir(), ".codebuddy", "skills", "asd-ste100", "scripts", "ste-lint.py");
const files = ["vxapo-driver/README.md", "vxapo-cli/README.md", "vxapo-app/README.md"];

if (WITH_STE && !existsSync(LINT)) {
  console.error("✗ 找不到 STE 检查脚本：" + LINT + "（设置 STE_LINT 或去掉 --ste）");
  process.exit(2);
}

let failed = false;
for (const f of files) {
  const full = join(ROOT, f);
  const lines = readFileSync(full, "utf8").replace(/^\uFEFF/, "").split(/\r?\n/);
  let inFence = false;
  let fences = 0;
  let proseAscii = 0;
  let proseCjk = 0;
  let table = 0;
  const hits = [];
  lines.forEach((l, i) => {
    if (/^\s*```/.test(l)) {
      inFence = !inFence;
      fences++;
      return;
    }
    if (inFence) return;
    const ascii = (l.match(/;/g) || []).length;
    const cjk = (l.match(/；/g) || []).length;
    if (ascii + cjk === 0) return;
    if (/^\s*\|/.test(l)) table += ascii + cjk;
    else {
      proseAscii += ascii;
      proseCjk += cjk;
      hits.push(`${i + 1}`);
    }
  });

  let lint = "-";
  let lintHard = 0;
  if (WITH_STE) {
    let out = "";
    try {
      out = execFileSync(PY, [LINT, full], { encoding: "utf8" });
    } catch (e) {
      out = (e.stdout || "").toString();
      if (!out) {
        console.error("✗ 无法运行 STE 检查：" + (e.message || e));
        process.exit(2);
      }
    }
    lint = (out.match(/(\d+) violations/) || [])[1] ?? "0";
    lintHard = Number((out.match(/\((\d+) hard, baseline/) || [])[1] ?? 0);
  }

  const colonTable = [];
  for (let i = 0; i < lines.length - 1; i++) {
    const cur = lines[i].trim();
    if (cur.startsWith("|") || !/[：:]$/.test(cur)) continue;
    for (let j = i + 1; j < lines.length; j++) {
      const nx = lines[j].trim();
      if (!nx) continue;
      if (nx.startsWith("|")) colonTable.push(i + 1);
      break;
    }
  }

  const verMarks = [];
  const dates = [];
  {
    let fence = false;
    lines.forEach((l, i) => {
      if (/^\s*```/.test(l)) { fence = !fence; return; }
      if (fence) return;
      if (/\bv\d+(\.\d+)?\b/.test(l)) verMarks.push(i + 1);
      if (/\b20\d{2}-\d{2}-\d{2}\b/.test(l)) dates.push(i + 1);
    });
  }

  console.log(
    `${f.padEnd(24)} 行=${String(lines.length).padStart(4)}  围栏=${fences}${fences % 2 ? "(未配对!)" : ""}  ` +
      `散文分号=${proseAscii + proseCjk}(ASCII ${proseAscii} / 全角 ${proseCjk})  表格内=${table}  STE违规=${lint}  ` +
      `冒号接表=${colonTable.length}  版本号=${verMarks.length}  日期=${dates.length}`,
  );
  if (hits.length) console.log(`   散文分号所在行：${hits.join(", ")}`);
  if (colonTable.length) { console.log(`   冒号残句接表格所在行：${colonTable.join(", ")}`); failed = true; }
  if (verMarks.length) { console.log(`   ✗ 版本号标注所在行：${verMarks.join(", ")}`); failed = true; }
  if (dates.length) { console.log(`   ✗ 日期戳所在行：${dates.join(", ")}`); failed = true; }
  if (fences % 2) { console.log("   ✗ 代码围栏未配对"); failed = true; }
  if (WITH_STE && lintHard > 0) { console.log(`   ✗ STE 硬违规 ${lintHard} 条`); failed = true; }
}

process.exit(failed ? 1 : 0);
