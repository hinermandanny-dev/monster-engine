// The layer guard (plan.md section 2). It parses every file under src, so spelling tricks and comments cannot fool it.
//   node tools/layers.mjs        prints every violation as file:line rule message
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join, dirname, resolve, relative, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parse } from 'acorn';

export const LAYERS = ['core', 'platform', 'rhi', 'render', 'assets', 'scene', 'world', 'sim', 'game', 'app'];   // low to high
const PURE = new Set(['core', 'world', 'sim', 'game', 'scene']);
const IMPURE = new Set(['platform', 'rhi', 'render', 'app']);
const PAGE = 'src/app/page.html';
// When a load ends differs between runs, so the simulation may not see it (plan.md section 11).
const LOADS = 'src/assets/registry.js';
// Only results that IEEE 754 or the language fixes exactly. Everything else differs between machines.
const EXACT_MATH = new Set('abs floor ceil round trunc sign min max sqrt fround imul clz32 PI E LN2 LN10 SQRT2'.split(' '));
const PLATFORM_GLOBALS = new Set(('Date performance window document navigator localStorage fetch setTimeout setInterval ' +
  'requestAnimationFrame Intl crypto globalThis self eval Function').split(' '));

function visit(node, parent, key, fn) {
  fn(node, parent, key);
  for (const k in node) {
    const v = node[k];
    if (Array.isArray(v)) { for (const c of v) if (c && typeof c.type === 'string') visit(c, node, k, fn); }
    else if (v && typeof v.type === 'string') visit(v, node, k, fn);
  }
}
// An Identifier that names a binding, not a property, label or module member.
function isReference(n, p, key) {
  if (p.type === 'MemberExpression') return key === 'object' || p.computed;
  if (p.type === 'Property' || p.type === 'MethodDefinition' || p.type === 'PropertyDefinition') return key === 'value' || p.computed;
  if (p.type === 'ImportSpecifier') return key === 'local';
  return !['ExportSpecifier', 'ExportAllDeclaration', 'LabeledStatement', 'BreakStatement', 'ContinueStatement', 'MetaProperty'].includes(p.type);
}
// The property a member access or destructuring pattern names, if it can be known without running.
function memberName(n, p) {
  const prop = n.type === 'MemberExpression' ? n.property : n.type === 'Property' && p.type === 'ObjectPattern' ? n.key : null;
  if (!prop) return null;
  if (prop.type === 'Literal') return String(prop.value);
  return prop.type === 'Identifier' && !n.computed ? prop.name : null;
}
const posix = (p) => p.split(sep).join('/');

export function checkLayers(root) {
  const faults = [], src = join(root, 'src'), graph = new Map();
  const report = (file, line, rule, message) => faults.push({ file, line, rule, message });
  const files = existsSync(src) ? readdirSync(src, { recursive: true, withFileTypes: true }).filter((e) => !e.isDirectory())
    .map((e) => posix(relative(root, join(e.parentPath, e.name)))).sort() : [];
  const layerOf = (file) => { const parts = file.split('/'); return parts.length > 2 && LAYERS.includes(parts[1]) ? parts[1] : null; };

  for (const file of files) {
    const layer = layerOf(file);
    if (!layer) { report(file, 1, 'unknown-folder', `every file lives in src/<layer>/, layers are ${LAYERS.join(' ')}`); continue; }
    if (file === PAGE) continue;
    if (!file.endsWith('.js')) { report(file, 1, 'file-type', 'only .js files (and the page template) belong in src'); continue; }
    let tree;
    try { tree = parse(readFileSync(join(root, file), 'utf8'), { ecmaVersion: 'latest', sourceType: 'module', locations: true }); }
    catch (e) { report(file, e.loc?.line ?? 1, 'parse', e.message); continue; }
    const strict = layer === 'core' || PURE.has(layer), edges = [];
    graph.set(file, edges);

    visit(tree, tree, '', (n, p, key) => {
      const at = (rule, message) => report(file, n.loc.start.line, rule, message);
      if (n.type === 'ImportExpression') at('dynamic-import', 'import() hides a dependency from this guard and from the build');
      if (n.source && /^(ImportDeclaration|ExportNamedDeclaration|ExportAllDeclaration)$/.test(n.type)) {
        const spec = n.source.value;
        if (!/^\.\.?\//.test(spec)) return at('bare-import', `"${spec}" is not a relative path: the game has no library`);
        const to = posix(relative(root, resolve(root, dirname(file), spec))), target = layerOf(to);
        if (!target || !to.startsWith('src/') || !to.endsWith('.js') || !existsSync(join(root, to))) return at('bad-import', `"${spec}" is not a .js file in a layer of src`);
        edges.push({ to, line: n.loc.start.line });
        if (LAYERS.indexOf(target) > LAYERS.indexOf(layer)) at('upward-import', `${layer} may not import ${target}`);
      }
      if (strict && ((n.type === 'BinaryExpression' && n.operator === '**') || (n.type === 'AssignmentExpression' && n.operator === '**='))) {
        at('power', `${n.operator} differs between engines: use dmath.pow`);
      }
      if (n.type === 'Identifier' && isReference(n, p, key)) {
        if (strict && n.name === 'Math' && !(p.type === 'MemberExpression' && key === 'object' && !p.computed && EXACT_MATH.has(p.property.name))) {
          at('math', 'only Math.<exact function> is allowed here: use dmath');
        }
        if (strict && PLATFORM_GLOBALS.has(n.name)) at('platform-global', `${n.name} does not exist in a deterministic layer`);
        if (layer !== 'rhi' && /^(GPU|WebGL)/.test(n.name)) at('gpu', `${n.name}: only rhi touches a GPU API`);
      }
      const name = memberName(n, p);
      if (name !== null) {
        // Columns are reached through a system's context, and changes through commands: both check the declarations.
        if (!file.startsWith('src/sim/ecs/') && /^(cols$|apply(Set|Add|Remove|Destroy)$)/.test(name)) at('private', `${name} belongs to sim/ecs: use the context and its commands`);
        if (strict && /^(toLocale|localeCompare$)/.test(name)) at('locale', `${name} depends on the machine's language`);
        if (layer !== 'rhi' && /^(getContext$|GPU|WebGL)/.test(name)) at('gpu', `${name}: only rhi touches a GPU API`);
      }
    });
  }

  // A pure file may not reach an impure layer by any path, even one made only of downward imports.
  for (const start of graph.keys()) {
    if (!PURE.has(layerOf(start))) continue;
    const seen = new Set([start]), queue = [[start]];
    for (let i = 0; i < queue.length; i++) {
      for (const { to, line } of graph.get(queue[i].at(-1)) ?? []) {
        if (seen.has(to)) continue;
        seen.add(to);
        const path = [...queue[i], to];
        if (to === LOADS && layerOf(start) === 'sim') report(start, path.length === 2 ? line : 1, 'load-state', `the simulation reaches load state: ${path.join(' -> ')}`);
        if (IMPURE.has(layerOf(to))) report(start, path.length === 2 ? line : 1, 'impure-closure', `pure code reaches ${layerOf(to)}: ${path.join(' -> ')}`);
        else queue.push(path);
      }
    }
  }
  return faults;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const faults = checkLayers(process.cwd());
  for (const f of faults) console.log(`${f.file}:${f.line} ${f.rule} ${f.message}`);
  process.exit(faults.length ? 1 : 0);
}
