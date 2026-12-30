#!/usr/bin/env node
// Трассируемость: критерии приёмки из спецификаций <-> тесты и код.
// Формат разметки — в spec/traceability.md.
//
// Запуск:
//   node scripts/trace-check.mjs [--docs spec] [--tests tests,scripts] [--code web,src] [--list | --index]
//   --list   коды по документам: состояние и тесты
//   --index  все действующие и запланированные утверждения с текстом одним списком
//   --root   корень репозитория; по умолчанию — каталог над тем, где лежит скрипт
// Нужен Node 18+, зависимостей нет, package.json не нужен. Несуществующие каталоги пропускаются.
// Запускать можно из любого каталога: пути считаются от корня репозитория.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const args = process.argv.slice(2);
const option = (name, fallback) => {
  const index = args.indexOf(`--${name}`);
  return index >= 0 && args[index + 1] ? args[index + 1].split(',') : fallback;
};
const ROOT = resolve(option('root', [join(dirname(fileURLToPath(import.meta.url)), '..')])[0]);
process.chdir(ROOT);
const DOC_DIRS = option('docs', ['spec']);
const TEST_DIRS = option('tests', ['tests', 'test', 'scripts', 'e2e']);
const CODE_DIRS = option('code', ['web', 'server', 'src', 'app', 'lib']);
const LIST = args.includes('--list');
const INDEX = args.includes('--index');
const SELF = fileURLToPath(import.meta.url);
const SKIP = new Set(['node_modules', '.git', 'dist', 'build', '.venv', 'venv', '__pycache__']);
const MAX_BYTES = 1024 * 1024;

const ID = '[A-Z]{2,5}-[A-Z]\\d+';
// Определение: строка списка вида "- **GS-A1.** текст"
const DEF = new RegExp(`^\\s*[-*]\\s+\\*\\*(${ID})\\.?\\*\\*(.*)$`);
// Код документа: "Код документа: GS" или "Код документа: GS (план)"
const DOC_CODE = /^Код документа:\s*([A-Z]{2,5})(\s*\(план\))?\s*$/;
const REF = /\b([A-Z]{2,5})-([A-Z]\d+)\b/g;
const RETIRED = new RegExp(`\\[(?:отменён|заменён\\s+(${ID}))\\]`);
const MANUAL = '[ручная]';
const DEBT = '[нет теста]';
const FENCE = /^\s*(```|~~~)/;
const LIST_ITEM = /^\s*([-*+]|\d+[.)])\s/;

// Строка, на которой заканчивается текущий пункт списка с отступом indent.
function stops(line, indent) {
  return (
    DEF.test(line) ||
    FENCE.test(line) ||
    /^\s*#{1,6}\s/.test(line) ||
    /^\s*\|/.test(line) ||
    DOC_CODE.test(line.trim()) ||
    (LIST_ITEM.test(line) && line.search(/\S/) <= indent)
  );
}

function* walk(dir) {
  if (!existsSync(dir)) return;
  for (const name of readdirSync(dir).sort()) {
    if (SKIP.has(name)) continue;
    const path = join(dir, name);
    const stat = statSync(path);
    if (stat.isDirectory()) yield* walk(path);
    else if (stat.size <= MAX_BYTES) yield path;
  }
}

const errors = [];
const notes = [];
const defined = new Map(); // id -> { file, status, replacedBy, text, docPlanned }
const docs = new Map(); // код документа -> { file, planned }

for (const dir of DOC_DIRS) {
  for (const file of walk(dir)) {
    if (!file.endsWith('.md')) continue;
    let fenced = false;
    let docCode = null;
    let planned = false;
    const ownIds = [];
    const lines = readFileSync(file, 'utf8').split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (FENCE.test(line)) {
        fenced = !fenced;
        continue;
      }
      if (fenced) continue; // примеры в блоках кода не считаются
      const code = DOC_CODE.exec(line.trim());
      if (code) {
        docCode = code[1];
        planned = Boolean(code[2]);
        if (docs.has(docCode)) errors.push(`${docCode}: код документа занят (${docs.get(docCode).file}, ${file})`);
        else docs.set(docCode, { file, planned });
        continue;
      }
      const match = DEF.exec(line);
      if (!match) continue;
      const id = match[1];
      // Утверждение может занимать несколько строк: собираем весь пункт списка.
      const indent = line.search(/\S/);
      const parts = [match[2].trim()];
      let j = i + 1;
      for (; j < lines.length; j++) {
        if (!lines[j].trim()) {
          // Пустая строка продолжает пункт, только если за ней идёт абзац с отступом глубже маркера.
          let k = j + 1;
          while (k < lines.length && !lines[k].trim()) k++;
          if (k >= lines.length || lines[k].search(/\S/) <= indent || stops(lines[k], indent)) break;
          j = k - 1;
          continue;
        }
        if (stops(lines[j], indent)) break;
        parts.push(lines[j].trim());
      }
      i = j - 1;
      const rest = parts.filter(Boolean).join(' ');
      if (defined.has(id)) {
        errors.push(`${id}: определён дважды (${defined.get(id).file}, ${file})`);
        continue;
      }
      const retired = RETIRED.exec(rest);
      const status = retired ? 'retired' : rest.includes(MANUAL) ? 'manual' : rest.includes(DEBT) ? 'debt' : 'active';
      defined.set(id, { file, status, replacedBy: retired?.[1] ?? null, text: rest.trim(), docPlanned: false });
      ownIds.push(id);
    }
    if (ownIds.length && !docCode) errors.push(`${file}: есть коды, но нет строки «Код документа: XX»`);
    for (const id of ownIds) {
      const entry = defined.get(id);
      entry.docPlanned = planned;
      if (planned && entry.status === 'active') entry.status = 'planned';
      if (docCode && !id.startsWith(`${docCode}-`)) errors.push(`${id}: префикс не совпадает с кодом документа ${docCode} (${file})`);
    }
  }
}

const prefixes = new Set([...defined.keys()].map((id) => id.split('-')[0]));

function references(dirs) {
  const found = new Map(); // id -> Set(files)
  for (const dir of dirs) {
    for (const file of walk(dir)) {
      if (SELF.endsWith(file)) continue;
      const text = readFileSync(file, 'utf8');
      for (const [, prefix, tail] of text.matchAll(REF)) {
        if (!prefixes.has(prefix)) continue; // SHA-256, UTF-8 и подобное не трогаем
        const id = `${prefix}-${tail}`;
        if (!found.has(id)) found.set(id, new Set());
        found.get(id).add(file);
      }
    }
  }
  return found;
}

const inTests = references(TEST_DIRS);
const inCode = references(CODE_DIRS);
const isAcceptance = (id) => /-A\d+$/.test(id);
const files = (set) => [...set].join(', ');
const cycles = new Set();

for (const [id, { file, status, replacedBy }] of defined) {
  const tests = inTests.get(id);
  if (status === 'retired') {
    if (tests) errors.push(`${id}: отменён или заменён, но на него ссылаются тесты (${files(tests)})`);
    const target = replacedBy ? defined.get(replacedBy) : null;
    if (replacedBy && !target) errors.push(`${id}: заменён на ${replacedBy}, которого нет`);
    if (target?.docPlanned) errors.push(`${id}: заменён на ${replacedBy}, но тот документ ещё в состоянии (план)`);
    // Преемник сам может быть заменён или отменён позже: A1 → A2 → A3. Старая ссылка при этом
    // не переписывается. Ошибка только одна — цепочка, которая замкнулась.
    const path = [id];
    for (let next = replacedBy; next && defined.has(next); next = defined.get(next).replacedBy) {
      if (path.includes(next)) {
        const loop = path.slice(path.indexOf(next));
        const start = loop.indexOf([...loop].sort()[0]);
        const ordered = [...loop.slice(start), ...loop.slice(0, start)];
        cycles.add(`цикл замен: ${[...ordered, ordered[0]].join(' → ')}`);
        break;
      }
      path.push(next);
    }
    continue;
  }
  if (!isAcceptance(id)) continue;
  if (status === 'active' && !tests) errors.push(`${id}: нет ссылки в тестах (${file})`);
  if (status === 'manual' && tests) errors.push(`${id}: помечен ${MANUAL}, но на него ссылаются тесты (${files(tests)})`);
  if (status === 'debt' && tests) errors.push(`${id}: помечен ${DEBT}, но на него ссылаются тесты (${files(tests)}) — снимите пометку`);
}
errors.push(...cycles);
for (const [id, set] of [...inTests, ...inCode]) {
  if (!defined.has(id)) errors.push(`${id}: упомянут в ${files(set)}, но не определён в спецификациях`);
}

const acceptance = [...defined].filter(([id]) => isAcceptance(id));
const count = (status) => acceptance.filter(([, entry]) => entry.status === status).length;

// Скрипт видит только упоминание кода в файлах тестов. Запускался ли тест и прошёл ли он, ему неизвестно.
const referenced = acceptance.filter(([id, entry]) => entry.status === 'active' && inTests.has(id)).length;
const unreferenced = count('active') - referenced;

// Подсказка: запланированный документ, на все критерии которого уже есть ссылки.
for (const [code, { file, planned }] of docs) {
  if (!planned) continue;
  const pending = acceptance.filter(([, entry]) => entry.file === file && entry.status === 'planned');
  if (pending.length && pending.every(([id]) => inTests.has(id))) {
    notes.push(`${code}: на все критерии есть ссылки в тестах. Если тесты проходят, можно снять (план) в ${file}`);
  }
}

const heading = (code, { file, planned }) => `${code} — ${file}${planned ? ' (план)' : ''}`;

if (LIST) {
  const label = { planned: 'план', manual: 'ручная', debt: DEBT, retired: 'отменён' };
  for (const [code, doc] of [...docs].sort()) {
    console.log(`\n${heading(code, doc)}`);
    for (const [id, entry] of defined) {
      if (entry.file !== doc.file) continue;
      const tests = inTests.get(id);
      const where = tests ? files(tests) : entry.replacedBy ? `→ ${entry.replacedBy}` : '';
      const shown = isAcceptance(id) || entry.status === 'retired';
      const state = !shown ? '' : entry.status === 'active' ? (tests ? 'есть ссылка' : 'НЕТ ССЫЛКИ') : label[entry.status];
      console.log(`  ${id.padEnd(10)} ${state.padEnd(12)} ${where}`);
    }
  }
  console.log('');
}

if (INDEX) {
  // Отменённые и заменённые не выводятся: противоречия ищутся среди действующих и запланированных.
  for (const [code, doc] of [...docs].sort()) {
    console.log(`\n## ${heading(code, doc)}`);
    for (const [id, entry] of defined) {
      if (entry.file === doc.file && entry.status !== 'retired') console.log(`- ${id}. ${entry.text}`);
    }
  }
  console.log('');
}

if (!docs.size) {
  const found = DOC_DIRS.filter((dir) => existsSync(dir));
  console.log(
    `Корень: ${ROOT}. Каталоги спецификаций: ${found.length ? found.join(', ') : `не найдены (искал ${DOC_DIRS.join(', ')}; задайте --docs)`}.`,
  );
}
console.log(
  `Документов с кодами: ${docs.size}. Критериев приёмки: ${acceptance.length} — ` +
    `со ссылкой в тестах ${referenced}, без ссылки ${unreferenced}, в плане ${count('planned')}, ` +
    `ручных ${count('manual')}, ${DEBT} ${count('debt')}, отменённых ${count('retired')}.`,
);
for (const note of notes) console.log(`  • ${note}`);
if (errors.length) {
  console.error(errors.map((line) => `  ✗ ${line}`).join('\n'));
  process.exit(1);
}
