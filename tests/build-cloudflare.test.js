import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { isolatedBuild, isolatedDeploy, scanArtifacts, restoreHeldEnv } from '../scripts/build-cloudflare.mjs';

const fakeSecret = 'synthetic-vworld-secret-for-offline-tests';
async function sandbox(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'sejong-worker-test-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await fs.writeFile(path.join(root, '.env'), `VWORLD_API_KEY=${fakeSecret}\nVWORLD_DOMAIN=https://example.invalid/\n`);
  await fs.writeFile(path.join(root, '.env.example'), 'VWORLD_API_KEY=\n');
  return root;
}

test('isolates credential files during a build and restores them unchanged', async t => {
  const root = await sandbox(t);
  const before = await fs.readFile(path.join(root, '.env'));
  const audit = await isolatedBuild({ root, log: () => {}, execute: async ({ environment }) => {
    await assert.rejects(fs.stat(path.join(root, '.env')), { code: 'ENOENT' });
    assert.ok(await fs.stat(path.join(root, '.env.example')));
    assert.equal(Object.keys(environment).some(name => /^VWORLD_/i.test(name)), false);
    await fs.mkdir(path.join(root, '.open-next'));
    await fs.writeFile(path.join(root, '.open-next', 'worker.js'), 'export default {};');
    return 0;
  } });
  assert.equal(audit.safe, true);
  assert.deepEqual(await fs.readFile(path.join(root, '.env')), before);
  await assert.rejects(fs.stat(path.join(root, '.vworld-cache', 'build-env-held')), { code: 'ENOENT' });
});

test('restores credentials after a failed child build', async t => {
  const root = await sandbox(t);
  await assert.rejects(isolatedBuild({ root, log: () => {}, execute: async () => 3 }), /exit 3/);
  assert.match(await fs.readFile(path.join(root, '.env'), 'utf8'), /synthetic-vworld/);
});

test('refuses leaked build output and reports paths without secret values', async t => {
  const root = await sandbox(t); const logs = [];
  await assert.rejects(isolatedBuild({ root, log: value => logs.push(value), execute: async () => {
    await fs.mkdir(path.join(root, '.open-next'));
    await fs.writeFile(path.join(root, '.open-next', 'leak.js'), `var key='${fakeSecret}'`);
    return 0;
  } }), /credential audit failed/);
  assert.equal(logs.join('\n').includes(fakeSecret), false);
  const audit = JSON.parse(await fs.readFile(path.join(root, '.vworld-cache', 'worker-build-audit.json')));
  assert.deepEqual(audit.secretMatches, ['.open-next/leak.js']);
  assert.ok(await fs.stat(path.join(root, '.env')));
});

test('scans binary bytes across chunk boundaries', async t => {
  const root = await sandbox(t);
  await fs.mkdir(path.join(root, '.open-next'));
  await fs.writeFile(path.join(root, '.open-next', 'chunk.bin'), Buffer.concat([Buffer.alloc(256 * 1024 - 4), Buffer.from(fakeSecret), Buffer.alloc(32)]));
  assert.deepEqual((await scanArtifacts(root, [fakeSecret])).secretMatches, ['.open-next/chunk.bin']);
});

test('refuses an existing recovery directory before touching local credentials', async t => {
  const root = await sandbox(t);
  await fs.mkdir(path.join(root, '.vworld-cache', 'build-env-held'), { recursive: true });
  await assert.rejects(isolatedBuild({ root, log: () => {}, execute: async () => { throw new Error('should not run'); } }), /previous build/);
  assert.ok(await fs.stat(path.join(root, '.env')));
});

test('recovery does not overwrite an environment file saved during the build', async t => {
  const root = await sandbox(t);
  await assert.rejects(isolatedBuild({ root, log: () => {}, execute: async () => {
    await fs.writeFile(path.join(root, '.env'), 'VWORLD_API_KEY=new-synthetic-value\n');
    return 0;
  } }), /Refusing to overwrite/);
  assert.equal(await fs.readFile(path.join(root, '.env'), 'utf8'), 'VWORLD_API_KEY=new-synthetic-value\n');
  await fs.unlink(path.join(root, '.env'));
  await restoreHeldEnv(root);
  assert.match(await fs.readFile(path.join(root, '.env'), 'utf8'), /synthetic-vworld/);
});

async function deployable(root, content = 'export default {};') {
  await fs.mkdir(path.join(root, '.open-next', 'assets'), { recursive: true });
  await fs.writeFile(path.join(root, '.open-next', 'worker.js'), content);
}

test('deploy audits existing output before invoking the adapter and restores env', async t => {
  const root = await sandbox(t);
  await deployable(root);
  let calls = 0;
  const audit = await isolatedDeploy({ root, log: () => {}, execute: async ({ operation, environment }) => {
    calls += 1;
    assert.equal(operation, 'deploy');
    assert.equal(Object.keys(environment).some(name => /^VWORLD_/i.test(name)), false);
    await assert.rejects(fs.stat(path.join(root, '.env')), { code: 'ENOENT' });
    const before = JSON.parse(await fs.readFile(path.join(root, '.vworld-cache', 'worker-deploy-audit.json')));
    assert.equal(before.phase, 'preflight_passed');
    assert.equal(before.safe, true);
    return 0;
  } });
  assert.equal(calls, 1);
  assert.equal(audit.deployExitCode, 0);
  assert.equal(audit.environmentRestored, true);
  assert.ok(await fs.stat(path.join(root, '.env')));
});

test('deploy never invokes the adapter when output contains a secret', async t => {
  const root = await sandbox(t);
  await deployable(root, `var key='${fakeSecret}'`);
  let calls = 0; const logs = [];
  await assert.rejects(isolatedDeploy({ root, log: value => logs.push(value), execute: async () => { calls += 1; return 0; } }), /deployment was not started/);
  assert.equal(calls, 0);
  assert.equal(logs.join('\n').includes(fakeSecret), false);
  assert.ok(await fs.stat(path.join(root, '.env')));
});

test('deploy refuses missing Worker output and restores after an adapter failure', async t => {
  const root = await sandbox(t);
  let calls = 0;
  await assert.rejects(isolatedDeploy({ root, log: () => {}, execute: async () => { calls += 1; return 0; } }), /deployment was not started/);
  assert.equal(calls, 0);
  await deployable(root);
  await assert.rejects(isolatedDeploy({ root, log: () => {}, execute: async () => 2 }), /deploy failed \(exit 2\)/);
  assert.ok(await fs.stat(path.join(root, '.env')));
});
