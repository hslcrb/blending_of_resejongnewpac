import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { renderJournal } from '../scripts/render-journal.mjs';

const read = (path) => readFile(new URL('../' + path, import.meta.url), 'utf8');
const base = '---\ndate: 2026-12-02\n---\n# 세종문화회관 개발기\n\n저널 표지.\n\n';

test('Markdown is the only text source, with stable unique table-of-contents anchors', async () => {
    const template = await read('journal/index.html');
    const a = renderJournal(template, base + '## 새 소식\n\n원본 문장.\n\n## 새 소식\n\n두 번째.\n');
    const b = renderJournal(template, base + '## 새 장\n\n바뀐 문장.\n');
    assert.match(a, /<time datetime="2026-12-02">2026\.12\.02<\/time>/);
    assert.match(a, /href="#새-소식"/);
    assert.match(a, /id="새-소식-2"/);
    assert.match(a, /원본 문장/);
    assert.match(b, /href="#새-장"/);
    assert.match(b, /바뀐 문장/);
    assert.notEqual(a.match(/data-journal-revision="([^"]+)/)[1], b.match(/data-journal-revision="([^"]+)/)[1]);
    assert.doesNotMatch(a + b, /<!-- JOURNAL_/);
});

test('journal publication escapes raw HTML and refuses an unstructured source', async () => {
    const template = await read('journal/index.html');
    const page = renderJournal(template, base + '## 안전한 기록\n\n<span>raw HTML</span>\n\n[일반 링크](https://example.org/)\n');
    assert.match(page, /&lt;span&gt;raw HTML&lt;\/span&gt;/);
    assert.match(page, /href="https:\/\/example\.org\//);
    assert.doesNotMatch(page, /<span>raw HTML<\/span>|<script/i);
    assert.throws(() => renderJournal(template, '# no date'));
});
