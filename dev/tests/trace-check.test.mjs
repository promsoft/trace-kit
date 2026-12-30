// Тесты scripts/trace-check.mjs. Запуск из корня репозитория:
//   node --test dev/tests/*.test.mjs
// Каждый тест собирает проект во временном каталоге и запускает скрипт с --root.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'scripts', 'trace-check.mjs');
const created = [];
after(() => created.forEach((dir) => rmSync(dir, { recursive: true, force: true })));

function project(files) {
  const root = mkdtempSync(join(tmpdir(), 'trace-kit-'));
  created.push(root);
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return root;
}

function run(root, ...args) {
  const result = spawnSync(process.execPath, [SCRIPT, '--root', root, ...args], { encoding: 'utf8' });
  return { status: result.status, out: result.stdout, err: result.stderr };
}

const doc = (code, body, { plan = false } = {}) =>
  `# Документ\n\nКод документа: ${code}${plan ? ' (план)' : ''}\n\n## Критерии приёмки\n\n${body}\n`;
const mentions = (...codes) => codes.map((code) => `test('${code} проверка', () => {});`).join('\n');

// --- Связь критериев и тестов ---

test('пустой проект проходит', () => {
  const { status, out } = run(project({}));
  assert.equal(status, 0);
  assert.match(out, /Документов с кодами: 0/);
});

test('критерий со ссылкой в тестах проходит', () => {
  const root = project({
    'spec/a.md': doc('GS', '- **GS-A1.** Рамка выделяет объекты.'),
    'tests/a.test.js': mentions('GS-A1'),
  });
  assert.equal(run(root).status, 0);
});

test('критерий без ссылки в тестах — ошибка с его кодом', () => {
  const root = project({ 'spec/a.md': doc('GS', '- **GS-A1.** Рамка выделяет объекты.') });
  const { status, err } = run(root);
  assert.equal(status, 1);
  assert.match(err, /GS-A1/);
});

test('ссылка в тестах на несуществующий код — ошибка', () => {
  const root = project({
    'spec/a.md': doc('GS', '- **GS-A1.** Рамка выделяет объекты.'),
    'tests/a.test.js': mentions('GS-A1', 'GS-A9'),
  });
  const { status, err } = run(root);
  assert.equal(status, 1);
  assert.match(err, /GS-A9/);
});

test('ссылка в исходниках на несуществующий код — ошибка', () => {
  const root = project({
    'spec/a.md': doc('GS', '- **GS-D1.** Рамка добавляет, а не заменяет.'),
    'src/group.js': '// GS-D7: причина\n',
  });
  const { status, err } = run(root);
  assert.equal(status, 1);
  assert.match(err, /GS-D7/);
});

test('строки с неизвестным префиксом ссылками не считаются', () => {
  const root = project({
    'spec/a.md': doc('GS', '- **GS-A1.** Рамка выделяет объекты.'),
    'tests/a.test.js': `${mentions('GS-A1')}\n// SHA-256, UTF-8, ISO-A4\n`,
  });
  assert.equal(run(root).status, 0);
});

test('решения и предложения тестов не требуют', () => {
  const root = project({
    'spec/a.md': doc('GS', '- **GS-D1.** Рамка добавляет, а не заменяет.\n- **GS-S1.** Подсказка на кнопке.'),
  });
  assert.equal(run(root).status, 0);
});

// --- Пометки ---

test('[ручная] без теста проходит, с тестом — ошибка', () => {
  const spec = { 'spec/a.md': doc('GS', '- **GS-A1.** Перо запускает жест. [ручная]') };
  assert.equal(run(project(spec)).status, 0);
  const withTest = run(project({ ...spec, 'tests/a.test.js': mentions('GS-A1') }));
  assert.equal(withTest.status, 1);
  assert.match(withTest.err, /GS-A1/);
});

test('[нет теста] без теста проходит, с тестом — ошибка', () => {
  const spec = { 'spec/a.md': doc('GS', '- **GS-A1.** Предел 200 объектов. [нет теста]') };
  assert.equal(run(project(spec)).status, 0);
  const withTest = run(project({ ...spec, 'tests/a.test.js': mentions('GS-A1') }));
  assert.equal(withTest.status, 1);
  assert.match(withTest.err, /GS-A1/);
});

test('документ в плане тестов не требует', () => {
  const root = project({ 'spec/a.md': doc('GS', '- **GS-A1.** Рамка выделяет объекты.', { plan: true }) });
  assert.equal(run(root).status, 0);
});

test('[отменён] со ссылкой в тестах — ошибка', () => {
  const root = project({
    'spec/a.md': doc('GS', '- **GS-A1.** Старая кнопка. [отменён]'),
    'tests/a.test.js': mentions('GS-A1'),
  });
  const { status, err } = run(root);
  assert.equal(status, 1);
  assert.match(err, /GS-A1/);
});

test('замена на действующий критерий проходит', () => {
  const root = project({
    'spec/a.md': doc('GS', '- **GS-A1.** Лимит 100. [заменён GS-A2]\n- **GS-A2.** Лимит 200.'),
    'tests/a.test.js': mentions('GS-A2'),
  });
  assert.equal(run(root).status, 0);
});

test('замена на несуществующий код — ошибка', () => {
  const root = project({ 'spec/a.md': doc('GS', '- **GS-A1.** Лимит 100. [заменён GS-A5]') });
  const { status, err } = run(root);
  assert.equal(status, 1);
  assert.match(err, /GS-A5/);
});

test('замена на критерий из документа в плане — ошибка', () => {
  const root = project({
    'spec/old.md': doc('GR', '- **GR-A1.** Лимит 100. [заменён GS-A1]'),
    'spec/new.md': doc('GS', '- **GS-A1.** Лимит 200.', { plan: true }),
  });
  const { status, err } = run(root);
  assert.equal(status, 1);
  assert.match(err, /GR-A1/);
});

// --- Целостность разметки ---

test('код, определённый дважды, — ошибка', () => {
  const root = project({
    'spec/a.md': doc('GS', '- **GS-D1.** Первое.\n- **GS-D1.** Второе.'),
  });
  const { status, err } = run(root);
  assert.equal(status, 1);
  assert.match(err, /GS-D1/);
});

test('один код документа в двух файлах — ошибка', () => {
  const root = project({
    'spec/a.md': doc('GS', '- **GS-D1.** Первое.'),
    'spec/b.md': doc('GS', '- **GS-D2.** Второе.'),
  });
  assert.equal(run(root).status, 1);
});

test('коды без строки «Код документа» — ошибка', () => {
  const root = project({ 'spec/a.md': '# Документ\n\n- **GS-D1.** Решение.\n' });
  const { status, err } = run(root);
  assert.equal(status, 1);
  assert.match(err, /a\.md/);
});

test('префикс кода не совпадает с кодом документа — ошибка', () => {
  const root = project({ 'spec/a.md': doc('GS', '- **GX-D1.** Чужой префикс.') });
  const { status, err } = run(root);
  assert.equal(status, 1);
  assert.match(err, /GX-D1/);
});

// --- Разбор Markdown ---

test('пометка на последней строке многострочного пункта распознаётся', () => {
  const root = project({
    'spec/a.md': doc('GS', '- **GS-A1.** Первая строка\n  и вторая строка,\n  и третья. [ручная]'),
  });
  assert.equal(run(root).status, 0);
});

test('--index выводит многострочный пункт целиком', () => {
  const body = [
    '- **GS-D1.** Первая строка',
    '  и вторая строка.',
    '- **GS-D2.** С отступом',
    'и без отступа.',
    '',
    '  Второй абзац того же пункта.',
    '- **GS-D3.** С подпунктами:',
    '  - первый;',
    '  - второй.',
    '',
    'Абзац после списка в пункт не входит.',
    '',
    '- **GS-D4.** Последний',
    '  перед заголовком.',
    '## Следующий раздел',
    'Текст раздела в пункт не входит.',
  ].join('\n');
  const { status, out } = run(project({ 'spec/a.md': doc('GS', body) }), '--index');
  assert.equal(status, 0);
  assert.match(out, /GS-D1\. Первая строка и вторая строка\.\n/);
  assert.match(out, /GS-D2\. С отступом и без отступа\. Второй абзац того же пункта\.\n/);
  assert.match(out, /GS-D3\. С подпунктами: - первый; - второй\.\n/);
  assert.match(out, /GS-D4\. Последний перед заголовком\.\n/);
  assert.doesNotMatch(out, /в пункт не входит/);
});

test('примеры в блоках кода определениями не считаются', () => {
  const root = project({
    'spec/guide.md': '# Руководство\n\n```markdown\nКод документа: GS\n\n- **GS-A1.** Пример.\n```\n',
  });
  const { status, out } = run(root);
  assert.equal(status, 0);
  assert.match(out, /Документов с кодами: 0/);
});

test('файл с переводами строк Windows разбирается так же', () => {
  const root = project({
    'spec/a.md': doc('GS', '- **GS-A1.** Первая строка\n  и вторая. [ручная]').replace(/\n/g, '\r\n'),
  });
  const { status, out } = run(root, '--list');
  assert.equal(status, 0);
  // Проверяем, что распознан сам критерий с пометкой, а не только строка с кодом документа.
  assert.match(out, /GS-A1\s+ручная/);
});

// --- Каталоги и режимы ---

test('каталог docs по умолчанию не читается, с --docs читается', () => {
  const root = project({ 'docs/a.md': doc('GS', '- **GS-D1.** Решение.') });
  assert.match(run(root).out, /Документов с кодами: 0/);
  assert.match(run(root, '--docs', 'docs').out, /Документов с кодами: 1/);
});

test('без --root корень — каталог над скриптом, текущий каталог не важен', () => {
  const root = project({ 'spec/a.md': doc('GS', '- **GS-D1.** Решение.'), 'scripts/.keep': '' });
  copyFileSync(SCRIPT, join(root, 'scripts', 'trace-check.mjs'));
  const result = spawnSync(process.execPath, ['trace-check.mjs'], { cwd: join(root, 'scripts'), encoding: 'utf8' });
  assert.equal(result.status, 0);
  assert.match(result.stdout, /Документов с кодами: 1/);
});

test('--index не выводит отменённые и заменённые пункты', () => {
  const root = project({
    'spec/a.md': doc('GS', '- **GS-A1.** Лимит 100. [заменён GS-A2]\n- **GS-A2.** Лимит 200.\n- **GS-A3.** Кнопка. [отменён]'),
    'tests/a.test.js': mentions('GS-A2'),
  });
  const { status, out } = run(root, '--index');
  assert.equal(status, 0);
  assert.match(out, /GS-A2\. Лимит 200\./);
  assert.doesNotMatch(out, /GS-A1\./);
  assert.doesNotMatch(out, /GS-A3\./);
});

test('--list показывает файл теста и преемника заменённого пункта', () => {
  const root = project({
    'spec/a.md': doc('GS', '- **GS-A1.** Лимит 100. [заменён GS-A2]\n- **GS-A2.** Лимит 200.'),
    'tests/a.test.js': mentions('GS-A2'),
  });
  const { status, out } = run(root, '--list');
  assert.equal(status, 0);
  assert.match(out, /GS-A1.*→ GS-A2/);
  assert.match(out, /GS-A2.*a\.test\.js/);
});

// --- Сводка: ссылки, а не результаты тестов ---

test('сводка считает ссылки на критерии и сходится с их общим числом', () => {
  const root = project({
    'spec/a.md': doc('GS', '- **GS-A1.** Первый.\n- **GS-A2.** Второй.\n- **GS-A3.** Третий. [ручная]\n- **GS-A4.** Четвёртый. [нет теста]'),
    'tests/a.test.js': mentions('GS-A1'),
  });
  const { status, out } = run(root);
  assert.equal(status, 1);
  assert.match(out, /Критериев приёмки: 4 — со ссылкой в тестах 1, без ссылки 1, в плане 0, ручных 1, \[нет теста\] 1, отменённых 0\./);
});

test('--list отличает критерий со ссылкой от критерия без неё', () => {
  const root = project({
    'spec/a.md': doc('GS', '- **GS-A1.** Первый.\n- **GS-A2.** Второй.'),
    'tests/a.test.js': mentions('GS-A1'),
  });
  const { out } = run(root, '--list');
  assert.match(out, /GS-A1\s+есть ссылка/);
  assert.match(out, /GS-A2\s+НЕТ ССЫЛКИ/);
});

// --- Повторная замена ---

const chain = '- **GS-A1.** Лимит 100. [заменён GS-A2]\n- **GS-A2.** Лимит 200. [заменён GS-A3]\n- **GS-A3.** Лимит 300.';

test('повторная замена проходит без правки старой ссылки', () => {
  const root = project({ 'spec/a.md': doc('GS', chain), 'tests/a.test.js': mentions('GS-A3') });
  const { status, out } = run(root, '--list');
  assert.equal(status, 0);
  assert.match(out, /GS-A1.*→ GS-A2/);
  assert.match(out, /GS-A2.*→ GS-A3/);
});

test('ссылка в тестах на первое звено цепочки преемнику не засчитывается', () => {
  const root = project({ 'spec/a.md': doc('GS', chain), 'tests/a.test.js': mentions('GS-A1') });
  const { status, err } = run(root);
  assert.equal(status, 1);
  assert.match(err, /GS-A1: отменён или заменён/);
  assert.match(err, /GS-A3: нет ссылки в тестах/);
});

test('замена, преемник которой позже отменён, проходит', () => {
  const root = project({
    'spec/a.md': doc('GS', '- **GS-A1.** Лимит 100. [заменён GS-A2]\n- **GS-A2.** Лимит 200. [отменён]'),
  });
  assert.equal(run(root).status, 0);
});

test('цикл замен — одна ошибка с перечнем звеньев', () => {
  const root = project({
    'spec/a.md': doc('GS', '- **GS-A0.** Вход. [заменён GS-A2]\n- **GS-A1.** Первый. [заменён GS-A2]\n- **GS-A2.** Второй. [заменён GS-A1]'),
  });
  const { status, err } = run(root);
  assert.equal(status, 1);
  assert.equal(err.match(/цикл замен/g).length, 1);
  assert.match(err, /цикл замен: GS-A1 → GS-A2 → GS-A1/);
});

test('замена критерия самим собой — ошибка', () => {
  const root = project({ 'spec/a.md': doc('GS', '- **GS-A1.** Лимит 100. [заменён GS-A1]') });
  const { status, err } = run(root);
  assert.equal(status, 1);
  assert.match(err, /цикл замен: GS-A1 → GS-A1/);
});
