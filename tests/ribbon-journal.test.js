import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { RIBBON, ribbonPose } from '../src/ribbonField.js';

test('the reference ribbon starts exactly at its base pose, and moves continuously without spinning', () => {
    assert.deepEqual(ribbonPose(0), { angle: 135, clock: 20.75 });
    assert.deepEqual(RIBBON.palette, ['#AFF33E', '#FFFFFF', '#94E59C', '#9FE694', '#FFFFFF', '#A3E635', '#FFFFFF']);
    assert.ok(Math.abs(ribbonPose(Math.PI / 1.2).angle - 138.92) < 1e-9);
    assert.ok(Math.abs(ribbonPose(Math.PI / 0.4).angle - 131.08) < 1e-9);
    assert.ok(Math.abs(ribbonPose(1).clock - 21.95) < 1e-9);
    assert.notEqual(ribbonPose(0.001).angle, 135);
    for (const [i, [left, right]] of RIBBON.edges.entries()) {
        assert.ok(left < right);
        if (i) assert.ok(left > RIBBON.edges[i - 1][1]);
    }
});

test('the landing uses one journal link and journal remains a standalone static entry', async () => {
    const [main, journal, font] = await Promise.all([
        readFile(new URL('../src/main.jsx', import.meta.url), 'utf8'),
        readFile(new URL('../journal/index.html', import.meta.url), 'utf8'),
        readFile(new URL('../public/fonts/wanted-sans.css', import.meta.url), 'utf8'),
    ]);
    assert.doesNotMatch(main, /theatre=1|TheatreExperience|api\/weather|intro-copy|experience-controls/);
    assert.match(main, /className="journal-link" href="\/journal\/"/);
    assert.match(main, /createSkyMaterial\(\)/);
    assert.match(main, /sky\.position\.copy\(camera\.position\)/);
    assert.doesNotMatch(main, /ribbonField|journalRibbon/);
    assert.doesNotMatch(journal, /\/src\/main|\bthree\b/i);
    assert.match(journal, /journalRibbon\.js/);
    assert.match(journal, /<canvas class="journal-backdrop"/);
    assert.match(journal, /href="\/fonts\/wanted-sans.css"/);
    assert.match(journal, /href="\/"/);
    assert.match(font, /\/fonts\/WantedSansVariable\.woff2/);
});
