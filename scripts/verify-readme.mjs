// README 结构校验：框线字符残留、过时措辞、代码围栏配对、标题清单。
import { readFileSync } from "node:fs";

const file = process.argv[2];
const L = readFileSync(file, "utf8").replace(/^\uFEFF/, "").split(/\r?\n/);
console.log(`总行数=${L.length}`);

const box = L.map((l, i) => [i + 1, l]).filter(([, l]) => /[┌┐└┘─│├┤┬┴▼▲↑]/.test(l));
console.log(`残留框线字符行=${box.length}${box.length ? " -> " + box.map(([n]) => n).join(",") : ""}`);

for (const kw of ["生态位", "工程价值", "取舍", "定位"]) {
  const hit = L.map((l, i) => [i + 1, l]).filter(([, l]) => l.includes(kw));
  console.log(
    `含「${kw}」行=${hit.length}` +
      (hit.length ? " -> " + hit.map(([n, l]) => `${n}: ${l.trim().slice(0, 70)}`).join(" | ") : ""),
  );
}

const fences = L.filter((l) => /^\s*```/.test(l)).length;
console.log(`代码围栏=${fences}${fences % 2 ? " (奇数：有未闭合)" : " (偶数：配对)"}`);
console.log(`mermaid 块=${L.filter((l) => /^\s*```mermaid/.test(l)).length}`);

console.log("--- 标题 ---");
L.forEach((l, i) => {
  if (/^#{1,2} /.test(l)) console.log(`${String(i + 1).padStart(4)}: ${l}`);
});

console.log("--- 交叉引用 ---");
L.forEach((l, i) => {
  if (/§\d/.test(l)) console.log(`${String(i + 1).padStart(4)}: ${l.trim().slice(0, 100)}`);
});
