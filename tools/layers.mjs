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
// The only globals a deterministic layer may name: the plain objects of the language. Everything else (the platform's
// clocks, events, storage, network, Node's process) is refused, known to us or not.
const PLAIN_GLOBALS = new Set(('Math Number String Boolean Array Object Symbol BigInt JSON Map Set WeakMap WeakSet Promise ' +
  'Error TypeError RangeError ArrayBuffer DataView Int8Array Uint8Array Uint8ClampedArray Int16Array Uint16Array Int32Array ' +
  'Uint32Array Float32Array Float64Array BigInt64Array BigUint64Array Infinity NaN undefined isNaN isFinite parseInt parseFloat').split(' '));
// Host functions a file needs by its nature, each with its reason.
const ALSO = new Map([
  ['src/core/jobs/inline.js', ['structuredClone']],   // inline jobs must detach and refuse as real workers do; never simulation
]);

// The names a scope declares, with var and function hoisting.
function bound(pattern, into) {
  if (!pattern) return;
  if (pattern.type === 'Identifier') into.add(pattern.name);
  else if (pattern.type === 'ObjectPattern') for (const p of pattern.properties) bound(p.type === 'RestElement' ? p.argument : p.value, into);
  else if (pattern.type === 'ArrayPattern') for (const e of pattern.elements) bound(e, into);
  else if (pattern.type === 'RestElement') bound(pattern.argument, into);
  else if (pattern.type === 'AssignmentPattern') bound(pattern.left, into);
}
function declarations(node) {
  const names = new Set();
  const isFunction = (n) => /Function/.test(n.type) && n.type !== 'FunctionType';
  const hoisted = (n) => {   // var, wherever it is below, short of another function
    if (!n || typeof n.type !== 'string' || isFunction(n)) return;
    if (n.type === 'VariableDeclaration' && n.kind === 'var') for (const d of n.declarations) bound(d.id, names);
    for (const k in n) for (const c of Array.isArray(n[k]) ? n[k] : [n[k]]) if (c && typeof c.type === 'string') hoisted(c);
  };
  const lexical = (list) => {
    for (let s of list) {
      if (s.type === 'ExportNamedDeclaration' || s.type === 'ExportDefaultDeclaration') s = s.declaration;
      if (!s) continue;
      if (s.type === 'VariableDeclaration') for (const d of s.declarations) bound(d.id, names);
      else if (s.type === 'FunctionDeclaration' || s.type === 'ClassDeclaration') bound(s.id, names);
      else if (s.type === 'ImportDeclaration') for (const i of s.specifiers) bound(i.local, names);
    }
  };
  if (node.type === 'Program') { lexical(node.body); node.body.forEach(hoisted); }
  else if (isFunction(node)) {
    for (const p of node.params) bound(p, names);
    bound(node.id, names);
    if (node.type !== 'ArrowFunctionExpression') names.add('arguments');
    if (node.body.type === 'BlockStatement') { lexical(node.body.body); node.body.body.forEach(hoisted); }
  } else if (node.type === 'BlockStatement' || node.type === 'StaticBlock') lexical(node.body);
  else if (node.type === 'SwitchStatement') lexical(node.cases.flatMap((c) => c.consequent));
  else if (node.type === 'ForStatement' && node.init?.type === 'VariableDeclaration') lexical([node.init]);
  else if ((node.type === 'ForOfStatement' || node.type === 'ForInStatement') && node.left.type === 'VariableDeclaration') lexical([node.left]);
  else if (node.type === 'CatchClause') bound(node.param, names);
  else if (node.type === 'ClassExpression') bound(node.id, names);
  return names;
}

function visit(node, parent, key, fn, scopes = []) {
  const names = declarations(node), inner = names.size ? [...scopes, names] : scopes;
  fn(node, parent, key, inner);
  for (const k in node) {
    const v = node[k];
    if (Array.isArray(v)) { for (const c of v) if (c && typeof c.type === 'string') visit(c, node, k, fn, inner); }
    else if (v && typeof v.type === 'string') visit(v, node, k, fn, inner);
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

    visit(tree, tree, '', (n, p, key, scopes) => {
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
        if (strict && !PLAIN_GLOBALS.has(n.name) && !scopes.some((names) => names.has(n.name)) && !ALSO.get(file)?.includes(n.name)) {
          at('platform-global', `${n.name} is not a plain part of the language: a deterministic layer may not name it`);
        }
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
