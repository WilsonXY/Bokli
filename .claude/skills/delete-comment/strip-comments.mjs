import fs from "node:fs";
import path from "node:path";
import { ESLint } from "eslint";

const [keepPath, ...files] = process.argv.slice(2);
if (!keepPath || !files.length) throw new Error("usage: node strip-comments.mjs <keep.json|-> <file>...");
const keep = new Set(keepPath === "-" ? [] : JSON.parse(fs.readFileSync(keepPath, "utf8")));
const eslint = new ESLint();
const results = await eslint.lintFiles(files);

for (const r of results) {
  const rel = path.relative(process.cwd(), r.filePath);
  const hits = r.messages.filter((m) => m.ruleId === "local/no-comments" && !keep.has(`${rel}:${m.line}`));
  if (!hits.length) continue;
  let lines = fs.readFileSync(r.filePath, "utf8").split("\n");
  const jsx = /\.[jt]sx$/.test(r.filePath);
  const drop = new Set();
  for (const m of hits.sort((a, b) => b.line - a.line || b.column - a.column)) {
    const s = m.line - 1, e = m.endLine - 1;
    const before = lines[s].slice(0, m.column - 1);
    const after = lines[e].slice(m.endColumn - 1);
    if (jsx && /(^|>)\s*\{\s*$/.test(before) && /^\s*\}/.test(after)) {
      const head = before.replace(/\{\s*$/, ""), rest = after.replace(/^\s*\}/, "");
      if (!head.trim() && !rest.trim()) { for (let i = s; i <= e; i++) drop.add(i); continue; }
      lines[s] = (head.trim() ? head.trimEnd() : head) + rest; for (let i = s + 1; i <= e; i++) drop.add(i); continue;
    }
    if (!before.trim() && !after.trim()) { for (let i = s; i <= e; i++) drop.add(i); continue; }
    if (e > s && before.trim() && after.trim()) {
      lines[s] = before.trimEnd(); lines[e] = before.match(/^\s*/)[0] + after.trimStart();
      for (let i = s + 1; i < e; i++) drop.add(i); continue;
    }
    const joined = before.trim() ? before.trimEnd() + (after.trim() && !/^[,;)\]}]/.test(after.trimStart()) && !/[([{]$/.test(before.trimEnd()) ? " " : "") + after.trimStart() : before + after.trimStart();
    lines[s] = joined.trimEnd() || joined;
    for (let i = s + 1; i <= e; i++) drop.add(i);
  }
  const out = [];
  lines.forEach((l, i) => {
    if (drop.has(i)) { out.push(null); return; }
    out.push(l);
  });
  const res = [];
  for (let i = 0; i < out.length; i++) {
    if (out[i] !== null) { res.push(out[i]); continue; }
    let j = i; while (j < out.length && out[j] === null) j++;
    const prev = res.length ? res[res.length - 1] : undefined;
    const next = out[j];
    const prevBlank = prev === undefined || prev.trim() === "" || /[{([]\s*$/.test(prev);
    const nextBlank = next !== undefined && next !== null && next.trim() === "";
    if (prevBlank && nextBlank) j++;
    else if (prev !== undefined && prev.trim() === "" && next !== undefined && /^\s*[})\]]/.test(next)) res.pop();
    i = j - 1;
  }
  fs.writeFileSync(r.filePath, res.join("\n"));
}
