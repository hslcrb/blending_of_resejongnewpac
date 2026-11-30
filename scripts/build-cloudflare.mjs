/** Build OpenNext without allowing local credential files into standalone output. */
import { spawn } from 'node:child_process';
import { promises as fs } from 'node:fs';
import { createReadStream } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const envName = name => { const lower = name.toLowerCase(); return (lower === '.env' || lower.startsWith('.env.')) && lower !== '.env.example'; };
const credentialName = name => /(?:API_KEY|TOKEN|SECRET|PASSWORD|PASSWD|PRIVATE_KEY|DATABASE_URL)$/i.test(name) && !name.startsWith('NEXT_PUBLIC_');
const exists = async name => fs.lstat(name).then(() => true, error => { if (error.code === 'ENOENT') return false; throw error; });

function secretsFromText(text) {
  const values = [];
  for (const line of text.split(/\r?\n/)) {
    const match = line.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (!match || !credentialName(match[1])) continue;
    let value = match[2];
    if (/^["']/.test(value) && value.at(-1) === value[0]) value = value.slice(1, -1);
    else value = value.replace(/\s+#.*$/, '');
    if (value.length >= 8) values.push(value);
  }
  return values;
}

export async function restoreHeldEnv(root = projectRoot) {
  root = path.resolve(root);
  const held = path.join(root, '.vworld-cache', 'build-env-held');
  const manifestPath = path.join(held, 'manifest.json');
  const manifest = JSON.parse(await fs.readFile(manifestPath, 'utf8'));
  if (manifest.version !== 1 || !Array.isArray(manifest.files)) throw new Error('Invalid environment recovery manifest.');
  for (const entry of manifest.files) {
    if (!envName(entry.name) || path.basename(entry.name) !== entry.name || entry.original !== path.join(root, entry.name) || entry.held !== path.join(held, entry.name)) {
      throw new Error('Environment recovery path failed workspace validation.');
    }
    if (await exists(entry.held)) {
      if (await exists(entry.original)) throw new Error(`Refusing to overwrite a newer ${entry.name}; recovery copy remains in .vworld-cache/build-env-held.`);
      await fs.rename(entry.held, entry.original);
    } else if (!await exists(entry.original)) {
      throw new Error(`Cannot locate ${entry.name}; keep the recovery manifest for investigation.`);
    }
  }
  await fs.unlink(manifestPath);
  await fs.rmdir(held);
}

async function fileContainsSecret(filename, buffers) {
  if (!buffers.length) return false;
  const overlap = Math.max(...buffers.map(value => value.length)) - 1;
  let tail = Buffer.alloc(0);
  for await (const chunk of createReadStream(filename, { highWaterMark: 256 * 1024 })) {
    const combined = Buffer.concat([tail, chunk]);
    if (buffers.some(secret => combined.includes(secret))) return true;
    tail = combined.subarray(Math.max(0, combined.length - overlap));
  }
  return false;
}

export async function scanArtifacts(root, secrets) {
  const report = { scannedFiles: 0, secretMatches: [], unexpectedEnvFiles: [], symlinks: [] };
  const buffers = [...new Set(secrets)].filter(Boolean).map(value => Buffer.from(value));
  async function visit(directory) {
    if (!await exists(directory)) return;
    for (const entry of await fs.readdir(directory, { withFileTypes: true })) {
      const filename = path.join(directory, entry.name);
      const relative = path.relative(root, filename).split(path.sep).join('/');
      if (entry.isSymbolicLink()) { report.symlinks.push(relative); continue; }
      if (entry.isDirectory()) { await visit(filename); continue; }
      if (!entry.isFile()) continue;
      report.scannedFiles += 1;
      if (envName(entry.name)) report.unexpectedEnvFiles.push(relative);
      if (await fileContainsSecret(filename, buffers)) report.secretMatches.push(relative);
    }
  }
  await visit(path.join(root, '.next', 'standalone'));
  await visit(path.join(root, '.open-next'));
  return report;
}

function executeOpenNext({ root, environment, secrets, log, operation }) {
  const npmCli = process.env.npm_execpath;
  if (!npmCli || !path.isAbsolute(npmCli)) throw new Error('Run this wrapper through npm run build:worker or npm run deploy:worker so the installed npm CLI is available.');
  const scrub = value => secrets.reduce((text, secret) => text.split(secret).join('[REDACTED]'), value);
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [npmCli, 'exec', '--', 'opennextjs-cloudflare', operation], {
      cwd: root, env: environment, shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
    });
    for (const stream of [child.stdout, child.stderr]) {
      let pending = '';
      stream.setEncoding('utf8');
      stream.on('data', chunk => {
        pending += chunk;
        const lines = pending.split('\n'); pending = lines.pop();
        for (const line of lines) log(scrub(line));
      });
      stream.on('end', () => { if (pending) log(scrub(pending)); });
    }
    const interrupt = () => child.kill('SIGTERM');
    process.once('SIGINT', interrupt);
    process.once('SIGTERM', interrupt);
    child.once('error', error => {
      process.off('SIGINT', interrupt); process.off('SIGTERM', interrupt);
      reject(new Error(`Unable to start OpenNext (${error.code || 'process error'}).`));
    });
    child.once('close', code => {
      process.off('SIGINT', interrupt); process.off('SIGTERM', interrupt);
      resolve(code ?? 1);
    });
  });
}

export async function isolatedBuild({ root = projectRoot, execute = executeOpenNext, log = console.log, operation = 'build' } = {}) {
  if (!['build', 'deploy'].includes(operation)) throw new Error('Unsupported OpenNext operation.');
  root = path.resolve(root);
  const cache = path.join(root, '.vworld-cache');
  const held = path.join(cache, 'build-env-held');
  if (await exists(held)) throw new Error('A previous build has held environment files. Review .vworld-cache/build-env-held/manifest.json, then run node scripts/build-cloudflare.mjs --restore-env.');
  const names = (await fs.readdir(root)).filter(envName);
  const secrets = Object.entries(process.env).filter(([name, value]) => credentialName(name) && value?.length >= 8).map(([, value]) => value);
  const files = [];
  for (const name of names) {
    const original = path.join(root, name);
    if (!(await fs.lstat(original)).isFile()) throw new Error(`Environment path ${name} must be a regular file.`);
    secrets.push(...secretsFromText(await fs.readFile(original, 'utf8')));
    files.push({ name, original, held: path.join(held, name) });
  }
  await fs.mkdir(cache, { recursive: true });
  await fs.mkdir(held); // Exclusive directory creation prevents concurrent builds.
  const manifestPath = path.join(held, 'manifest.json');
  await fs.writeFile(manifestPath, JSON.stringify({ version: 1, operation, startedAt: new Date().toISOString(), files }, null, 2), { flag: 'wx' });
  const environment = { ...process.env };
  for (const name of Object.keys(environment)) if (/^VWORLD_/i.test(name)) delete environment[name];
  log(`Temporarily isolating ${files.length} local environment file(s).`);
  let audit;
  const auditPath = path.join(cache, `worker-${operation}-audit.json`);
  try {
    for (const entry of files) await fs.rename(entry.original, entry.held);
    if (operation === 'deploy') {
      log('Checking existing Worker artifacts before starting deployment.');
      audit = { operation, phase: 'preflight', ...(await scanArtifacts(root, secrets)), missingOutputs: [] };
      for (const filename of ['.open-next/worker.js', '.open-next/assets']) {
        if (!await exists(path.join(root, filename))) audit.missingOutputs.push(filename);
      }
      audit.safe = !audit.secretMatches.length && !audit.unexpectedEnvFiles.length && !audit.symlinks.length && !audit.missingOutputs.length;
      await fs.writeFile(auditPath, JSON.stringify(audit, null, 2));
      if (!audit.safe) {
        log(JSON.stringify(audit));
        throw new Error('Worker artifact credential audit failed; deployment was not started.');
      }
      audit.phase = 'preflight_passed';
      await fs.writeFile(auditPath, JSON.stringify(audit, null, 2));
    }
    const exitCode = await execute({ root, environment, secrets: [...new Set(secrets)], log, operation });
    if (operation === 'build') {
      log('Checking standalone and Worker output for local credentials.');
      audit = { operation, buildExitCode: exitCode, ...(await scanArtifacts(root, secrets)) };
      audit.safe = exitCode === 0 && !audit.secretMatches.length && !audit.unexpectedEnvFiles.length && !audit.symlinks.length;
    } else {
      audit.deployExitCode = exitCode;
      audit.safe = exitCode === 0;
    }
    audit.phase = exitCode === 0 ? 'completed' : 'command_failed';
    await fs.writeFile(auditPath, JSON.stringify(audit, null, 2));
    if (!audit.safe) {
      log(JSON.stringify(audit)); // Paths/counts only; never matched values.
      throw new Error(exitCode !== 0 ? `OpenNext ${operation} failed (exit ${exitCode}).` : 'Worker artifact credential audit failed; deployment must not proceed.');
    }
  } finally {
    await restoreHeldEnv(root);
    log('Restored local environment files.');
  }
  audit.environmentRestored = true;
  await fs.writeFile(auditPath, JSON.stringify(audit, null, 2));
  log(JSON.stringify(audit));
  return audit;
}

export const isolatedDeploy = options => isolatedBuild({ ...options, operation: 'deploy' });

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    if (process.argv.includes('--restore-env') && process.argv.includes('--deploy')) throw new Error('Use either --restore-env or --deploy, not both.');
    if (process.argv.includes('--restore-env')) { await restoreHeldEnv(); console.log('Restored held environment files.'); }
    else if (process.argv.includes('--deploy')) await isolatedDeploy();
    else await isolatedBuild();
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
