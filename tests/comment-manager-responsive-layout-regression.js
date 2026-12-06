const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const html = fs.readFileSync(path.join(root, 'comment-manager.html'), 'utf8');
const css = fs.readFileSync(path.join(root, 'styles', 'comment-manager.css'), 'utf8');
const core = fs.readFileSync(path.join(root, 'scripts', 'comment-manager', 'core.js'), 'utf8');

['selection', 'organize', 'fields'].forEach((panel) => {
  assert.match(html, new RegExp(`data-compact-panel="${panel}"`));
});
assert.match(html, /id="selectionToolsPanel"/);
assert.match(html, /id="organizeToolsPanel"/);
assert.match(html, /id="compactPanelBackdrop"/);

assert.match(core, /function openCompactToolsPanel/);
assert.match(core, /function closeCompactToolsPanel/);
assert.match(core, /function setCompactPanelTitle/);
assert.match(core, /setCompactPanelTitle\(\);/);
assert.match(core, /replaceChildren\(index, document\.createTextNode\(label\)\)/);
assert.doesNotMatch(core, /window\.innerWidth >= 1000/);
const workspaceCss = fs.readFileSync(path.join(root, 'styles/comment-interactions.css'), 'utf8');
assert.match(workspaceCss, /\.comment-workspace \.sidebar, \.comment-workspace \.right-sidebar \{ display: none/);
assert.match(workspaceCss, /@media \(max-height: 479px\)/);
assert.match(workspaceCss, /min-height: 44px/);
assert.match(workspaceCss, /\.sidebar\.compact-open/);
assert.match(workspaceCss, /--comment-viewport-height/);
assert.match(html, /id="selectionActionBar" hidden/);
assert.match(html, /id="commentSearch"/);
assert.match(core, /aria-expanded/);
assert.match(core, /function trapFocusInTopModal/);

console.log('comment manager responsive layout regression ok');
