'use strict';

const fs = require('node:fs');
const { execFileSync } = require('node:child_process');
const root = require('node:path').resolve(__dirname, '..');

// Compare only recognisable UI sinks. Never print literal values or runtime data.
function controls(line) {
  const items = new Map();
  if (/^\s*(?:\/\/|\*|console\.|\w*log\w*\()/i.test(line)) return items;
  const id = line.match(/\bid="([^"]+)"/)?.[1] || '';
  for (const match of line.matchAll(/\b(title|aria-label|placeholder)="([^"]*)"|>([^<>]*[\u3400-\u9fff][^<>]*)</g)) {
    items.set(id + ':' + (match[1] || 'text'), match[2] || match[3]);
  }
  const sink = line.match(/\b(showHUD|showToast|confirmDialog|setAttribute|setStatus|showMinorSuccessToast|indentedTableItem|tableItem|menuGroupTitle|alert|confirm|button|notice)\s*\(|([\w.]+\.(?:textContent|innerText|title|placeholder))\s*=|\b(message|label|error)\s*:/);
  if (sink) items.set(sink[0], line.slice(sink.index + sink[0].length));
  return items;
}

function compare(before, after) {
  const issues = [];
  const old = controls(before);
  const tokens = value => value.match(/\$\{[^}]+\}|\\n|%[ds@]|\{\w+\}/g) || [];
  for (const [key, value] of controls(after)) {
    const previous = old.get(key);
    if (value === previous) continue;
    const next = tokens(value);
    if (previous && tokens(previous).some(token => {
      const index = next.indexOf(token);
      if (index < 0) return true;
      next.splice(0, index + 1);
      return false;
    })) {
      issues.push('阻止：请保留变量顺序及换行');
    }
    if (/已清除所有预设|合并失败，请刷新后重试|该 Source 下无模型列表（或未配置 Key）/.test(value)) {
      issues.push('阻止：恢复了会误导操作的旧提示');
    } else if (/\b(?:Source|Native|Key|HUD)\b|默认已采用推荐|操作失败|\.message\b|自动保存|下次继续使用/.test(value)) {
      issues.push('提示：核对术语、错误来源或实际行为');
    }
  }
  return issues;
}

function checkReset(source) {
  const prompt = source.match(/async function resetUsage\(\)[\s\S]*?MNUtil\.confirm\(([\s\S]*?)\);/)?.[1] || '';
  return /覆盖本机旧记录/.test(prompt) && /不会自动留副本/.test(prompt);
}

function main() {
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 32 << 20 });
  let errors = 0;
  const read = file => fs.readFileSync(root + '/' + file, 'utf8');
  if (!checkReset(read('src/modules/toolbarUsageExport.js'))) {
    console.error('阻止：重新统计前必须说明覆盖旧记录且不会自动留副本');
    errors++;
  }
  // A clean checkout (including CI) must still examine the latest commit.
  let base = process.env.UI_COPY_BASE || 'HEAD';
  if (!process.env.UI_COPY_BASE && !git('diff', '--name-only', 'HEAD', '--', 'src')) {
    base = git('rev-list', '--parents', '-1', 'HEAD').trim().split(' ')[1];
    if (!base) {
      console.error('没有父提交，未扫描历史差异。');
      return;
    }
  }
  const diff = git('diff', '--no-ext-diff', '--no-color', '-U0', base, '--', 'src/*.js', 'src/web/*.html',
    ':(exclude)src/resources/**', ':(exclude)**/vendor/**', ':(exclude)**/*.min.js');
  let file, line, removed = [];
  for (const row of diff.split('\n')) {
    if (row.startsWith('+++ b/')) file = row.slice(6);
    else if (row.startsWith('@@')) {
      line = Number(row.match(/\+(\d+)/)[1]);
      removed = [];
    } else if (row.startsWith('-')) removed.push(row.slice(1));
    else if (row.startsWith('+')) {
      for (const issue of compare(removed.shift() || '', row.slice(1))) {
        console.error(file + ':' + line, issue);
        if (issue.startsWith('阻止')) errors++;
      }
      line++;
    }
  }
  if (errors) process.exitCode = 1;
  else console.log('文案预检通过（统计覆盖警示及相对 ' + base + ' 的变更）');
}

if (require.main === module) {
  try { main(); } catch {
    console.error('文案预检未完成，请检查 Git 基线和源码文件。');
    process.exitCode = 1;
  }
}
module.exports = { compare, checkReset };
