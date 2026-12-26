import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const runner = resolve(dirname(fileURLToPath(import.meta.url)), '../dsh-delegate/scripts/run.mjs');
const dummyStore = JSON.stringify({ version: 1, refs: { OPENCODE_GO_API_KEY: 'dummy-reference' } });
const parser = `export function parseCredentialsDocument(text) {
  const document = JSON.parse(text);
  if (document.version !== 1 || !document.refs || typeof document.refs !== 'object') throw new Error('SECRET_MARKER invalid store');
  return { refs: new Map(Object.entries(document.refs)) };
}`;
const faultPreload = `if (process.argv[1]?.endsWith('/dsh-delegate/scripts/run.mjs')) {
  const fault = process.env.TEST_FAULT;
  if (fault === 'post-snapshot') {
    const childProcess = require('node:child_process');
    const original = childProcess.execFileSync;
    let statuses = 0;
    childProcess.execFileSync = (command, args, options) => {
      if (command === 'git' && args.includes('status') && ++statuses === 2) {
        throw Object.assign(new Error('private fault marker'), { code: 'EIO' });
      }
      return original(command, args, options);
    };
    require('node:module').syncBuiltinESMExports();
  }
  if (fault?.startsWith('kill-')) {
    const original = process.kill;
    const signal = { 'kill-probe': 0, 'kill-term': 'SIGTERM', 'kill-kill': 'SIGKILL', 'kill-esrch': 0 }[fault];
    let injected = false;
    process.kill = (pid, requested) => {
      if (pid < 0 && requested === signal && !injected) {
        injected = true;
        throw Object.assign(new Error('private fault marker'), { code: fault === 'kill-esrch' ? 'ESRCH' : 'EPERM' });
      }
      return original(pid, requested);
    };
  }
}`;
const fake = `#!${process.execPath}
import { appendFileSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawn, execFileSync } from 'node:child_process';
import { join } from 'node:path';
const mode = process.env.FAKE_MODE;
writeFileSync(join(process.env.DSH_HOME, 'fake.pid'), String(process.pid));
appendFileSync(join(process.env.DSH_HOME, 'invocations.log'), 'invoked\\n');
let input = '';
for await (const chunk of process.stdin) input += chunk;
writeFileSync(join(process.env.DSH_HOME, 'invocation.json'), JSON.stringify({ args: process.argv.slice(2), input }));
const emit = value => process.stdout.write(JSON.stringify(value) + '\\n');
const session = () => emit({ type: 'session', sessionId: 'test-session', cwd: process.cwd() });
const end = kind => emit({ type: 'status', phase: 'turn_end', turn: 1, reason: { kind } });
const final = () => emit({ type: 'final', text: 'private answer 日本語' });
if (mode === 'hang' || mode === 'orphan') {
  if (mode === 'orphan') {
    spawn(process.execPath, ['-e', "process.on('SIGTERM',()=>{}); require('node:fs').writeFileSync(process.argv[1],String(process.pid)); setInterval(()=>{},1000)", join(process.env.DSH_HOME, 'child.pid')], { stdio: 'ignore' });
  }
  session();
  writeFileSync(join(process.env.DSH_HOME, 'ready'), 'yes');
  setInterval(() => {}, 1000);
} else if (mode === 'flood') {
  process.stdout.write('x'.repeat(100000));
} else if (mode === 'stderr-flood') {
  process.stderr.write('x'.repeat(100000));
} else if (mode === 'line') {
  process.stdout.write('x'.repeat(300000) + '\\n');
} else if (mode === 'invalid') {
  process.stdout.write('private invalid JSON\\n');
  setInterval(() => {}, 1000);
} else if (mode.startsWith('escaped-')) {
  const child = spawn(process.execPath, ['-e', "require('node:fs').writeFileSync(process.argv[1],String(process.pid)); process.send('ready'); process.disconnect(); setInterval(()=>{},1000)", join(process.env.DSH_HOME, 'child.pid')], { detached: true, stdio: ['ignore', 'inherit', 'inherit', 'ipc'] });
  await new Promise(resolve => child.once('message', resolve));
  child.unref();
  session();
  writeFileSync('result.txt', 'partial work');
  writeFileSync(join(process.env.DSH_HOME, 'ready'), 'yes');
  if (mode === 'escaped-success') { end('completed'); final(); }
  else setInterval(() => {}, 1000);
} else if (mode.startsWith('success-orphan')) {
  const child = spawn(process.execPath, ['-e', "const fs=require('node:fs'); process.on('SIGTERM',()=>fs.writeFileSync('cleanup.txt','TERM received')); fs.writeFileSync(process.argv[1],String(process.pid)); setTimeout(()=>fs.writeFileSync('result.txt','late mutation'),2300); process.send('ready'); process.disconnect(); setInterval(()=>{},1000)", join(process.env.DSH_HOME, 'child.pid')], { stdio: ['ignore', mode.endsWith('-pipes') ? 'inherit' : 'ignore', mode.endsWith('-pipes') ? 'inherit' : 'ignore', 'ipc'] });
  await new Promise(resolve => child.once('message', resolve));
  child.unref();
  session(); end('completed'); final();
} else if (mode.startsWith('code:')) {
  emit({ type: 'error', error: { code: mode.slice(5) } });
  process.exitCode = 1;
} else if (mode === 'before-session-error') {
  emit({ type: 'error', error: { code: 'ENOTFOUND' } });
} else {
  session();
  emit({ type: 'status', phase: 'turn_start', turn: 1 });
  if (mode === 'turn-reason-error') {
    emit({ type: 'status', phase: 'turn_end', turn: 1, reason: { kind: 'error', error: { code: 'AUTH', status: 401 } } }); final();
  } else if (mode === 'zero-error') {
    emit({ type: 'error', message: 'quota exhausted' }); end('completed'); final();
  } else if (mode.startsWith('error:')) {
    emit({ type: 'error', error: mode.slice(6) });
    process.stderr.write('sensitive stderr ' + mode.slice(6));
    end('error'); final(); process.exitCode = 1;
  } else if (mode === 'max-tokens') { end('max-tokens'); final(); }
  else if (mode === 'false-final') { end('aborted'); final(); }
  else if (mode === 'missing-final') { end('completed'); }
  else if (mode === 'final-first') { final(); end('completed'); }
  else if (mode === 'later-error') { end('completed'); end('error'); final(); }
  else if (mode === 'later-start') { end('completed'); final(); emit({ type: 'status', phase: 'turn_start', turn: 2 }); }
  else if (mode === 'no-newline') { end('completed'); process.stdout.write(JSON.stringify({ type: 'final', text: 'no newline' })); }
  else if (mode === 'branch' || mode === 'detach') {
    const args = mode === 'branch' ? ['switch', '-q', '-c', 'another'] : ['switch', '-q', '--detach'];
    execFileSync('git', args); end('completed'); final();
  } else if (mode === 'stage') {
    writeFileSync('result.txt', 'changed'); execFileSync('git', ['add', 'result.txt']); end('completed'); final();
  } else if (mode === 'commit') {
    writeFileSync('result.txt', 'changed'); execFileSync('git', ['add', 'result.txt']);
    execFileSync('git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-m', 'unexpected']); end('completed'); final();
  } else if (mode === 'scope-mix') {
    rmSync('result.txt');
    writeFileSync('test one.txt', 'hello');
    end('completed'); final();
  } else if (mode === 'split') {
    end('completed');
    const bytes = Buffer.from(JSON.stringify({ type: 'final', text: '日本語' }) + '\\n');
    const split = bytes.indexOf(Buffer.from('日')) + 1;
    process.stdout.write(bytes.subarray(0, split));
    setTimeout(() => process.stdout.write(bytes.subarray(split)), 10);
  } else {
    if (mode === 'git-status') execFileSync('git', ['status', '--porcelain']);
    writeFileSync('result.txt', 'changed'); end('completed'); final();
  }
}
`;

function git(repo, ...args) {
  return execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}
function fixture(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'dsh-test-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const repo = join(root, 'repo'); const home = join(root, 'state'); const artifacts = join(root, 'runs');
  for (const path of [repo, home, artifacts]) mkdirSync(path, { mode: 0o700 });
  git(repo, 'init', '-q');
  writeFileSync(join(repo, 'result.txt'), 'original');
  writeFileSync(join(repo, '.gitignore'), '.env\n');
  git(repo, 'add', 'result.txt');
  git(repo, 'add', '.gitignore');
  git(repo, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'fixture');
  const bin = join(root, 'fake-dsh.mjs'); writeFileSync(bin, fake); chmodSync(bin, 0o700);
  const preload = join(root, 'fault-preload.cjs'); writeFileSync(preload, faultPreload);
  const packagePath = join(root, 'node_modules', '@deepseek-ai', 'dsh-credentials-local');
  mkdirSync(packagePath, { recursive: true });
  writeFileSync(join(packagePath, 'package.json'), JSON.stringify({ name: '@deepseek-ai/dsh-credentials-local', type: 'module', exports: './index.mjs' }));
  writeFileSync(join(packagePath, 'index.mjs'), parser);
  const task = join(root, 'task.txt'); writeFileSync(task, 'Change result.txt. $(touch INJECTED) ; echo literal');
  return { root, repo, home, artifacts, bin, task, packagePath, preload };
}
function faultEnv(f, kind) { return { NODE_OPTIONS: `--require=${f.preload}`, TEST_FAULT: kind }; }
function run(f, mode = 'success', extra = [], env = {}, supervisorMs = 12000) {
  const bounds = extra.includes('--timeout-seconds') ? [] : ['--timeout-seconds', '6'];
  const processEnv = { ...process.env };
  delete processEnv.OPENCODE_GO_API_KEY;
  delete processEnv.OPENCODE_API_KEY;
  const child = spawn(process.execPath, [runner, '--repo', f.repo, '--task-file', f.task, '--artifacts-dir', f.artifacts, ...bounds, ...extra], {
    env: { ...processEnv, DSH_BIN: f.bin, DSH_HOME: f.home, FAKE_MODE: mode, ...env }, stdio: ['ignore', 'pipe', 'pipe'],
  });
  const done = new Promise((resolve, reject) => {
    let stdout = ''; let stderr = '';
    const supervisor = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error('Runner exceeded the test supervisor deadline'));
    }, supervisorMs);
    child.stdout.on('data', value => { stdout += value; });
    child.stderr.on('data', value => { stderr += value; });
    child.on('error', error => { clearTimeout(supervisor); reject(error); });
    child.on('close', code => {
      clearTimeout(supervisor);
      try { resolve({ code, stdout, stderr, summary: JSON.parse(stdout.trim()) }); }
      catch (error) { reject(error); }
    });
  });
  return { child, done };
}
for (const [name, path, route] of [
  ['task file', f => f.task, 'opencode-free'],
  ['credential store', f => join(f.home, '.credentials.yaml'), 'auto'],
  ['project dotenv', f => join(f.repo, '.env'), 'auto'],
  ['state dotenv', f => join(f.home, '.env'), 'auto'],
]) {
  test(`rejects a FIFO ${name} before DSH or artifacts`, async t => {
    const f = fixture(t);
    const input = path(f);
    if (name === 'task file') rmSync(input);
    execFileSync('mkfifo', [input]);
    let result;
    await assert.doesNotReject(async () => {
      result = await run(f, 'success', ['--route', route, '--timeout-seconds', '1'], {}, 3000).done;
    }, 'FIFO preflight must finish before the test supervisor deadline');
    assert.equal(result.code, 1);
    assert.equal(result.summary.category, 'preflight_or_runner_error');
    assert.equal(existsSync(join(f.home, 'invocations.log')), false);
    assert.deepEqual(readdirSync(f.artifacts), []);
  });
}

async function waitFor(path) {
  for (let i = 0; i < 400; i++) {
    if (existsSync(path)) return;
    await new Promise(resolve => setTimeout(resolve, 25));
  }
  assert.fail('Fixture process did not become ready');
}

test('--check validates local inputs without reading provider settings or invoking DSH', async t => {
  const f = fixture(t);
  mkdirSync(join(f.home, '.credentials.yaml'));
  const result = await run(f, 'success', ['--check']).done;
  assert.equal(result.code, 0);
  assert.deepEqual(result.summary, {
    outcome: 'checked', requestedRoute: 'auto', invoked: false, codexVerified: false,
  });
  assert.equal(result.stderr, '');
  assert.equal(existsSync(join(f.home, 'invocations.log')), false);
  assert.deepEqual(readdirSync(f.artifacts), []);
  assert.equal(git(f.repo, 'status', '--porcelain').trim(), '');
});

test('unreadable text stops both a local check and a run before delegation', async t => {
  const f = fixture(t);
  for (const input of [Buffer.from([0xc3, 0x28]), Buffer.from('hidden\0instruction')]) {
    writeFileSync(f.task, input);
    for (const args of [['--check'], []]) {
      const { code, summary, stdout, stderr } = await run(f, 'success', args).done;
      assert.equal(code, 1);
      assert.equal(summary.invoked, false);
      assert.match(summary.advice, /UTF-8/);
      assert.doesNotMatch(stdout + stderr, /hidden/);
      assert.ok(!stdout.includes(f.root));
    }
  }
  assert.deepEqual(readdirSync(f.artifacts), []);
  assert.equal(existsSync(join(f.home, 'invocations.log')), false);

  writeFileSync(f.task, '\uFEFF空の配列をテストしてください。');
  const valid = await run(f).done;
  assert.equal(valid.code, 0);
  const { input } = JSON.parse(readFileSync(join(f.home, 'invocation.json'), 'utf8'));
  assert.ok(input.endsWith('\n空の配列をテストしてください。'));
});

test('reports missing configuration in one check', async t => {
  const f = fixture(t);
  const { code, summary, stdout } = await run(f, 'success', ['--check'], { DSH_BIN: '', DSH_HOME: '' }).done;
  assert.equal(code, 1);
  assert.equal(summary.invoked, false);
  assert.match(summary.detail, /DSH_BIN.*DSH_HOME/);
  assert.ok(!stdout.includes(f.root));
  assert.deepEqual(readdirSync(f.artifacts), []);
});

test('--check rejects a dirty repository and a repeated flag', async t => {
  const f = fixture(t);
  const duplicate = await run(f, 'success', ['--check', '--check']).done;
  assert.equal(duplicate.code, 1);
  assert.match(duplicate.summary.detail, /duplicate/i);
  writeFileSync(join(f.repo, 'result.txt'), 'unfinished');
  const result = await run(f, 'success', ['--check']).done;
  assert.equal(result.code, 1);
  assert.match(result.summary.detail, /tracked/);
  assert.match(result.summary.advice, /worktree/);
  assert.deepEqual(readdirSync(f.artifacts), []);
  assert.equal(existsSync(join(f.home, 'invocations.log')), false);
});

test('bad arguments name only known options and never print their values', async t => {
  const f = fixture(t);
  for (const [args, detail] of [
    [['--route'], /--route.*value/],
    [['--max-tokens', '--check'], /--max-tokens.*value/],
    [['--route', 'auto', '--route', 'private-value'], /duplicate.*--route/i],
    [['--private-value'], /unknown option/i],
  ]) {
    const { code, summary, stdout, stderr } = await run(f, 'success', args).done;
    assert.equal(code, 1);
    assert.equal(summary.invoked, false);
    assert.match(summary.detail, detail);
    assert.doesNotMatch(stdout + stderr, /private-value/);
    assert.ok(!stdout.includes(f.root));
  }
  assert.deepEqual(readdirSync(f.artifacts), []);
  assert.ok(!existsSync(join(f.home, 'invocations.log')));
});

test('path failures identify the option without printing the private path', async t => {
  const f = fixture(t);
  for (const bin of [f.root, join(f.root, 'absent')]) {
    const result = await run({ ...f, bin }).done;
    assert.equal(result.code, 1);
    assert.match(result.summary.detail, /DSH_BIN/);
    assert.equal((result.stdout + result.stderr).includes(f.root), false);
    assert.deepEqual(readdirSync(f.artifacts), []);
  }
});

test('rejects a project-local DSH executable before a check or run, including aliases', async t => {
  const f = fixture(t);
  const local = join(f.repo, 'local-dsh.mjs');
  writeFileSync(local, fake, { mode: 0o700 });
  git(f.repo, 'add', 'local-dsh.mjs');
  git(f.repo, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'local binary');
  const alias = join(f.root, 'alias');
  symlinkSync(local, alias);
  for (const [bin, args] of [[local, ['--check']], [alias, ['--route', 'opencode-free']]]) {
    const { code, summary, stdout, stderr } = await run({ ...f, bin }, 'success', args).done;
    assert.equal(code, 1);
    assert.equal(summary.invoked, false);
    assert.match(summary.detail, /DSH_BIN.*outside/);
    assert.ok(!(stdout + stderr).includes(f.root));
  }
  assert.deepEqual(readdirSync(f.artifacts), []);
  assert.ok(!existsSync(join(f.home, 'invocations.log')));
});

test('prints the same help and exits 0 for -h and --help without configuration', async () => {
  const env = { ...process.env };
  delete env.DSH_BIN; delete env.DSH_HOME;
  const help = async alias => {
    const child = spawn(process.execPath, [runner, alias], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = ''; let stderr = '';
    child.stdout.on('data', value => { stdout += value; });
    child.stderr.on('data', value => { stderr += value; });
    const code = await new Promise((resolve, reject) => {
      child.on('error', reject);
      child.on('close', resolve);
    });
    return { code, stdout, stderr };
  };
  const short = await help('-h'); const long = await help('--help');
  for (const result of [short, long]) {
    assert.equal(result.code, 0);
    assert.match(result.stdout, /^Usage:/);
    assert.match(result.stdout, /-h \| --help/);
    assert.equal(result.stderr, '');
  }
  assert.equal(short.stdout, long.stdout);
});

test('one process receives stdin literally, preserves credentials, and produces private review evidence', async t => {
  const f = fixture(t); const credentials = join(f.home, '.credentials.yaml');
  writeFileSync(credentials, dummyStore, { mode: 0o600 });
  const { code, stdout, stderr, summary } = await run(f).done;
  assert.equal(code, 0); assert.equal(summary.outcome, 'completed'); assert.equal(summary.codexVerified, false);
  assert.equal(summary.category, null); assert.equal(summary.sessionId, 'test-session');
  assert.equal(readFileSync(credentials, 'utf8'), dummyStore);
  assert.equal(readFileSync(join(f.repo, 'result.txt'), 'utf8'), 'changed');
  assert.equal(existsSync(join(f.repo, 'INJECTED')), false);
  const invocation = JSON.parse(readFileSync(join(f.home, 'invocation.json')));
  assert.deepEqual(invocation.args.filter(arg => arg === 'headless' || arg === '--json'), ['headless', '--json']);
  assert.ok(invocation.input.includes('$(touch INJECTED) ; echo literal'));
  assert.equal(invocation.args.some(arg => arg.includes('Change result.txt')), false);
  const evidence = dirname(summary.summaryPath);
  assert.equal(statSync(summary.runDir).mode & 0o777, 0o700);
  assert.equal(statSync(evidence).mode & 0o777, 0o700);
  for (const file of readdirSync(evidence)) assert.equal(statSync(join(evidence, file)).mode & 0o777, 0o600);
  assert.equal(readFileSync(join(evidence, 'answer.txt'), 'utf8'), 'private answer 日本語');
  assert.ok(!stdout.includes('private answer') && !stderr.includes('private answer'));
  const patch = readFileSync(join(evidence, 'patch.yml'), 'utf8');
  assert.match(patch, /opencode-go:/); assert.match(patch, /maxRetries: 0/); assert.match(patch, /maxTokens: 8192/);
});

test('configured Go and explicit Go produce the same configuration', async t => {
  const autoFixture = fixture(t);
  writeFileSync(join(autoFixture.home, '.credentials.yaml'), dummyStore, { mode: 0o600 });
  const automatic = await run(autoFixture).done;
  const explicit = await run(fixture(t), 'success', ['--route', 'opencode-go']).done;
  for (const result of [automatic, explicit]) {
    assert.equal(result.code, 0);
    assert.equal(result.summary.route, 'opencode-go');
    assert.equal(result.summary.provider, 'opencode-go');
    assert.equal(result.summary.model, 'deepseek-v4.1-flash');
  }
  const configuration = result => readFileSync(join(dirname(result.summary.summaryPath), 'patch.yml'), 'utf8');
  assert.equal(automatic.summary.requestedRoute, 'auto');
  assert.equal(explicit.summary.requestedRoute, 'opencode-go');
  assert.equal(configuration(automatic), configuration(explicit));
  assert.match(configuration(automatic), /apiKeyEnv: OPENCODE_GO_API_KEY\n/);
  assert.match(configuration(automatic), /baseURL: https:\/\/opencode.ai\/inference\/go\/openai\/v1\n/);
});

for (const [name, setup, route, env = {}] of [
  ['no Go reference', () => {}, 'opencode-free'],
  ['only a free reference', f => writeFileSync(join(f.home, '.credentials.yaml'), JSON.stringify({ version: 1, refs: { OPENCODE_API_KEY: 'free' } }), { mode: 0o600 }), 'opencode-free'],
  ['both saved references', f => writeFileSync(join(f.home, '.credentials.yaml'), JSON.stringify({ version: 1, refs: { OPENCODE_API_KEY: 'free', OPENCODE_GO_API_KEY: 'go' } }), { mode: 0o600 }), 'opencode-go'],
  ['process Go reference', () => {}, 'opencode-go', { OPENCODE_GO_API_KEY: 'dummy' }],
  ['project dotenv Go reference', f => writeFileSync(join(f.repo, '.env'), 'OPENCODE_GO_API_KEY=dummy\n'), 'opencode-go'],
  ['state dotenv Go reference', f => writeFileSync(join(f.home, '.env'), 'OPENCODE_GO_API_KEY=dummy\n'), 'opencode-go'],
  ['empty process and project Go reference', f => writeFileSync(join(f.repo, '.env'), 'OPENCODE_GO_API_KEY=dummy\n'), 'opencode-go', { OPENCODE_GO_API_KEY: '' }],
  ['empty project shadows state Go reference', f => { writeFileSync(join(f.repo, '.env'), 'OPENCODE_GO_API_KEY=\n'); writeFileSync(join(f.home, '.env'), 'OPENCODE_GO_API_KEY=dummy\n'); }, 'opencode-free'],
  ['process Go reference wins over empty project', f => writeFileSync(join(f.repo, '.env'), 'OPENCODE_GO_API_KEY=\n'), 'opencode-go', { OPENCODE_GO_API_KEY: 'dummy' }],
  ['generic free process reference', () => {}, 'opencode-free', { OPENCODE_API_KEY: 'dummy' }],
  ['provider login record', f => writeFileSync(join(f.home, '.credentials.yaml'), JSON.stringify({ version: 1, refs: {}, records: { 'llm-pi-ai/opencode-go': { kind: 'api-key', key: 'dummy' } } }), { mode: 0o600 }), 'opencode-free'],
]) {
  test(`auto selects ${route} with ${name}`, async t => {
    const f = fixture(t);
    setup(f);
    const store = join(f.home, '.credentials.yaml');
    const original = existsSync(store) ? readFileSync(store, 'utf8') : null;
    const result = await run(f, 'success', [], env).done;
    assert.equal(result.code, 0);
    assert.equal(result.summary.requestedRoute, 'auto');
    assert.equal(result.summary.route, route);
    assert.equal(readFileSync(join(f.home, 'invocations.log'), 'utf8'), 'invoked\n');
    assert.equal(existsSync(store) ? readFileSync(store, 'utf8') : null, original);
  });
}

for (const [name, setup] of [
  ['malformed store', f => writeFileSync(join(f.home, '.credentials.yaml'), 'SECRET_MARKER: [', { mode: 0o600 })],
  ['legacy store', f => writeFileSync(join(f.home, '.credentials.yaml'), JSON.stringify({ refs: { OPENCODE_GO_API_KEY: 'SECRET_MARKER' } }), { mode: 0o600 })],
  ['unsupported store version', f => writeFileSync(join(f.home, '.credentials.yaml'), JSON.stringify({ version: 2, refs: {} }), { mode: 0o600 })],
  ['group-readable store', f => {
    const file = join(f.home, '.credentials.yaml');
    writeFileSync(file, dummyStore, { mode: 0o600 });
    chmodSync(file, 0o640);
  }],
  ['unreadable store', f => writeFileSync(join(f.home, '.credentials.yaml'), dummyStore, { mode: 0o000 })],
  ['store directory', f => mkdirSync(join(f.home, '.credentials.yaml'))],
  ['symlink store', f => { writeFileSync(join(f.root, 'credential-target'), dummyStore, { mode: 0o600 }); symlinkSync(join(f.root, 'credential-target'), join(f.home, '.credentials.yaml')); }],
  ['missing parser', f => rmSync(join(f.packagePath, 'index.mjs'))],
  ['incompatible parser export', f => writeFileSync(join(f.packagePath, 'index.mjs'), 'export const incompatible = true;')],
  ['project dotenv directory', f => mkdirSync(join(f.repo, '.env'))],
]) {
  test(`auto stops before artifacts or DSH for ${name}`, async t => {
    const f = fixture(t);
    setup(f);
    const store = join(f.home, '.credentials.yaml');
    const original = name !== 'unreadable store' && existsSync(store) && statSync(store).isFile() ? readFileSync(store, 'utf8') : null;
    const result = await run(f).done;
    assert.equal(result.code, 1);
    assert.equal(result.summary.category, 'preflight_or_runner_error');
    assert.equal(existsSync(join(f.home, 'invocations.log')), false);
    assert.deepEqual(readdirSync(f.artifacts), []);
    assert.doesNotMatch(result.stdout + result.stderr, /SECRET_MARKER|dummy-reference/);
    if (original !== null) assert.equal(readFileSync(store, 'utf8'), original);
  });
}

test('explicit routes bypass invalid metadata and missing parser', async t => {
  for (const route of ['opencode-go', 'opencode-free']) {
    const f = fixture(t);
    writeFileSync(join(f.home, '.credentials.yaml'), 'SECRET_MARKER invalid', { mode: 0o600 });
    rmSync(join(f.packagePath, 'index.mjs'));
    const result = await run(f, 'success', ['--route', route]).done;
    assert.equal(result.code, 0);
    assert.equal(result.summary.requestedRoute, route);
    assert.equal(result.summary.route, route);
    assert.equal(readFileSync(join(f.home, '.credentials.yaml'), 'utf8'), 'SECRET_MARKER invalid');
  }
});

for (const [route, credential] of [['opencode-go', dummyStore], ['opencode-free', null]]) {
  test(`auto ${route} authentication failure stops after one invocation`, async t => {
    const f = fixture(t);
    if (credential) writeFileSync(join(f.home, '.credentials.yaml'), credential, { mode: 0o600 });
    const result = await run(f, 'code:AUTH').done;
    assert.equal(result.code, 1);
    assert.equal(result.summary.category, 'authentication');
    assert.equal(result.summary.route, route);
    assert.equal(readFileSync(join(f.home, 'invocations.log'), 'utf8'), 'invoked\n');
    assert.equal(readdirSync(f.artifacts).length, 1);
  });
}

test('free route selects only the native free model and preserves execution bounds', async t => {
  const f = fixture(t);
  const { code, summary } = await run(f, 'success', ['--route', 'opencode-free', '--max-tokens', '4096']).done;
  assert.equal(code, 0);
  assert.equal(summary.route, 'opencode-free');
  assert.equal(summary.provider, 'opencode');
  assert.equal(summary.model, 'deepseek-v4.1-flash-free');
  const patchPath = join(dirname(summary.summaryPath), 'patch.yml');
  const invocation = JSON.parse(readFileSync(join(f.home, 'invocation.json'), 'utf8'));
  assert.equal(invocation.args[invocation.args.indexOf('--patch') + 1], patchPath);
  const patch = readFileSync(patchPath, 'utf8');
  assert.match(patch, /providers:\n      opencode:\n/);
  assert.match(patch, /apiKeyEnv: OPENCODE_API_KEY\n/);
  assert.match(patch, /baseURL: https:\/\/opencode.ai\/inference\/openai\/v1\n/);
  assert.match(patch, /models:\n          - id: deepseek-v4\.1-flash-free\n            maxTokens: 4096\n/);
  assert.match(patch, /provider: opencode\n    model: deepseek-v4\.1-flash-free\n    reasoningEffort: high\n/);
  assert.match(patch, /reasoning: high\n/);
  assert.match(patch, /maxRetries: 0\n/);
  assert.doesNotMatch(patch, /opencode-go|OPENCODE_GO_API_KEY|inference\/go\//);
  assert.doesNotMatch(patch, /(?:id|model): deepseek-v4\.1-flash\n/);
  const go = await run(fixture(t)).done;
  const helpers = configuration => configuration.slice(configuration.indexOf('- id: session-title-llm'));
  assert.equal(helpers(patch), helpers(readFileSync(join(dirname(go.summary.summaryPath), 'patch.yml'), 'utf8')));
});

for (const args of [
  ['--route', 'unknown'], ['--route', '__proto__'], ['--route', 'constructor'],
  ['--route', 'opencode-free', '--route', 'opencode-go'],
]) {
  test(`rejects invalid route arguments ${args.join(' ')} before artifacts or DSH`, async t => {
    const f = fixture(t); const result = await run(f, 'success', args).done;
    assert.equal(result.code, 1);
    assert.equal(result.summary.category, 'preflight_or_runner_error');
    assert.equal(existsSync(join(f.home, 'invocations.log')), false);
    assert.deepEqual(readdirSync(f.artifacts), []);
  });
}

for (const [mode, category] of [
  ['code:AUTH', 'authentication'], ['code:MISSING_CREDENTIAL', 'authentication'],
  ['error:429 quota exhausted', 'quota'], ['error:429 too many requests', 'rate_limit'],
  ['error:TRANSPORT ENOTFOUND', 'transport'], ['error:model unavailable', 'unknown'],
]) {
  test(`free route stops once for ${mode} without fallback`, async t => {
    const f = fixture(t);
    const result = await run(f, mode, ['--route', 'opencode-free']).done;
    assert.equal(result.code, 1); assert.equal(result.summary.outcome, 'failed');
    assert.equal(result.summary.category, category);
    assert.equal(result.summary.route, 'opencode-free');
    assert.equal(result.summary.provider, 'opencode');
    assert.equal(result.summary.model, 'deepseek-v4.1-flash-free');
    assert.equal(readFileSync(join(f.home, 'invocations.log'), 'utf8'), 'invoked\n');
    assert.equal(readdirSync(f.artifacts).length, 1);
    const patch = readFileSync(join(dirname(result.summary.summaryPath), 'patch.yml'), 'utf8');
    assert.doesNotMatch(patch, /opencode-go|OPENCODE_GO_API_KEY|(?:id|model): deepseek-v4\.1-flash\n/);
  });
}

test('free route preserves timeout and Git integrity failures', async t => {
  for (const [mode, category, args] of [['hang', 'timeout', ['--timeout-seconds', '1']], ['stage', 'integrity', []]]) {
    const f = fixture(t);
    const result = await run(f, mode, ['--route', 'opencode-free', ...args]).done;
    assert.equal(result.code, 1); assert.equal(result.summary.category, category);
    assert.equal(result.summary.route, 'opencode-free');
    assert.equal(readFileSync(join(f.home, 'invocations.log'), 'utf8'), 'invoked\n');
  }
});

for (const mode of ['false-final', 'missing-final', 'final-first', 'later-error', 'later-start', 'invalid', 'zero-error']) {
  test(`does not report success for ${mode}`, async t => {
    const result = await run(fixture(t), mode).done;
    assert.equal(result.code, 1); assert.equal(result.summary.outcome, 'failed');
  });
}

test('classifies errors reported in turn reasons or before session initialization', async t => {
  for (const [mode, category] of [['turn-reason-error', 'authentication'], ['before-session-error', 'transport']]) {
    const result = await run(fixture(t), mode).done;
    assert.equal(result.code, 1); assert.equal(result.summary.category, category);
  }
});

for (const code of ['AUTH', 'INVALID_CREDENTIAL', 'MISSING_CREDENTIAL', 'AUTH_OTHER', 'MISSING_CREDENTIALS']) {
  test(`classifies code-only ${code} without stderr`, async t => {
    const result = await run(fixture(t), `code:${code}`).done;
    assert.equal(result.code, 1);
    assert.equal(result.summary.category, ['AUTH', 'INVALID_CREDENTIAL', 'MISSING_CREDENTIAL'].includes(code) ? 'authentication' : 'unknown');
    assert.equal(readFileSync(join(dirname(result.summary.summaryPath), 'stderr.log'), 'utf8'), '');
  });
}

test('preserves max-tokens turn reason without reporting completion', async t => {
  const result = await run(fixture(t), 'max-tokens').done;
  assert.equal(result.code, 1); assert.equal(result.summary.outcome, 'failed');
  assert.equal(result.summary.lastTurnReason, 'max-tokens');
  assert.equal(result.summary.category, 'max_tokens');
});

test('ordinary Git status and allowed edits preserve semantic index integrity', async t => {
  const result = await run(fixture(t), 'git-status').done;
  assert.equal(result.code, 0); assert.equal(result.summary.integrityFailure, false);
  assert.deepEqual(result.summary.integrityReasons, []);
});

test('decodes multibyte UTF-8 across chunks', async t => {
  const { summary, code } = await run(fixture(t), 'split').done;
  assert.equal(code, 0);
  assert.equal(readFileSync(join(dirname(summary.summaryPath), 'answer.txt'), 'utf8'), '日本語');
});

test('accepts a final JSON line without a newline', async t => {
  const { summary, code } = await run(fixture(t), 'no-newline').done;
  assert.equal(code, 0); assert.equal(summary.outcome, 'completed');
});

for (const [error, category] of [
  ['401 api_key_expired', 'api_key_expired'], ['401 unauthorized', 'authentication'],
  ['429 quota exhausted', 'quota'], ['429 too many requests', 'rate_limit'],
  ['TRANSPORT ENOTFOUND', 'transport'], ['unrecognized failure', 'unknown'],
]) {
  test(`classifies ${category} without printing provider content`, async t => {
    const result = await run(fixture(t), `error:${error}`).done;
    assert.equal(result.summary.category, category); assert.equal(result.code, 1);
    const stored = JSON.parse(readFileSync(result.summary.summaryPath, 'utf8'));
    assert.equal(stored.advice, result.summary.advice);
    const expected = {
      api_key_expired: /expired/i, authentication: /credential/i, quota: /allowance/i,
      rate_limit: /rate/i, transport: /connection/i, unknown: /stderr.log/,
    };
    assert.match(stored.advice, expected[category]);
    assert.ok(!result.stdout.includes('sensitive stderr') && !result.stderr.includes(error));
  });
}

for (const dirt of ['tracked', 'staged', 'untracked']) {
  test(`refuses ${dirt} work before invoking DSH`, async t => {
    const f = fixture(t);
    writeFileSync(join(f.repo, dirt === 'untracked' ? 'new.txt' : 'result.txt'), 'keep user work');
    if (dirt === 'staged') git(f.repo, 'add', 'result.txt');
    const before = git(f.repo, 'status', '--porcelain');
    const result = await run(f).done;
    assert.equal(result.code, 1); assert.equal(existsSync(join(f.home, 'invocation.json')), false);
    assert.equal(git(f.repo, 'status', '--porcelain'), before);
  });
}

test('--check distinguishes a directory outside Git from an empty repository', async t => {
  const f = fixture(t);
  const repo = join(f.root, 'private-value');
  mkdirSync(repo);
  const { summary, code, stdout } = await run({ ...f, repo }, 'success', ['--check']).done;
  assert.equal(code, 1);
  assert.equal(summary.invoked, false);
  assert.match(summary.detail, /Git worktree/);
  assert.doesNotMatch(stdout, /private-value/);
  assert.deepEqual(readdirSync(f.artifacts), []);
});

test('refuses subdirectories and repositories without HEAD', async t => {
  for (const mode of ['subdirectory', 'unborn']) {
    const f = fixture(t);
    if (mode === 'subdirectory') { mkdirSync(join(f.repo, 'sub')); f.repo = join(f.repo, 'sub'); }
    else { f.repo = join(f.root, 'unborn'); mkdirSync(f.repo); git(f.repo, 'init', '-q'); }
    const { code, summary, stdout } = await run(f).done;
    assert.equal(code, 1);
    assert.equal(summary.invoked, false);
    assert.match(summary.detail, mode === 'subdirectory' ? /root/i : /commit|HEAD/);
    assert.ok(!stdout.includes(f.root));
    assert.equal(existsSync(join(f.home, 'invocation.json')), false);
  }
});

test('checks canonical artifact containment through symlinks', async t => {
  for (const target of ['repo', 'home']) {
    const f = fixture(t); const link = join(f.root, 'alias');
    symlinkSync(f[target], link); f.artifacts = link;
    const result = await run(f).done;
    assert.equal(result.code, 1); assert.equal(existsSync(join(f.home, 'invocation.json')), false);
  }
});

test('refuses a whitespace-only task before invoking DSH', async t => {
  const f = fixture(t); writeFileSync(f.task, ' \n\t');
  const result = await run(f).done;
  assert.equal(result.code, 1); assert.equal(existsSync(join(f.home, 'invocation.json')), false);
});

for (const mode of ['branch', 'detach']) {
  test(`detects a Git switch at the same commit (${mode})`, async t => {
    const f = fixture(t);
    const head = git(f.repo, 'rev-parse', 'HEAD');
    const result = await run(f, mode).done;
    assert.equal(git(f.repo, 'rev-parse', 'HEAD'), head);
    assert.equal(result.code, 1);
    assert.equal(result.summary.category, 'integrity');
    assert.deepEqual(result.summary.integrityReasons, ['branch_changed']);
  });
}

for (const mode of ['stage', 'commit']) {
  test(`records unexpected ${mode} as integrity failure without rollback`, async t => {
    const f = fixture(t); const result = await run(f, mode).done;
    assert.equal(result.summary.category, 'integrity'); assert.equal(result.code, 1);
    assert.match(result.summary.advice, /git status/);
    assert.deepEqual(result.summary.integrityReasons, mode === 'stage' ? ['index_changed', 'staged_changes'] : ['head_changed', 'index_changed']);
    assert.equal(readFileSync(join(f.repo, 'result.txt'), 'utf8'), 'changed');
  });
}

for (const [mode, args, expected, bound] of [
  ['flood', ['--max-log-bytes', '1024'], 'output_limit', 1024],
  ['stderr-flood', ['--max-log-bytes', '1024'], 'output_limit', 1024],
  ['line', [], 'line_limit', 8388608],
]) {
  test(`bounds output for ${mode}`, async t => {
    const result = await run(fixture(t), mode, args).done;
    const { category, stopReason, integrityReasons } = result.summary;
    assert.equal(category, expected, JSON.stringify({ mode, category, stopReason, integrityReasons }));
    assert.equal(result.code, 1);
    assert.deepEqual(result.summary.integrityReasons, []);
    const directory = dirname(result.summary.summaryPath);
    assert.ok(statSync(join(directory, 'events.jsonl')).size + statSync(join(directory, 'stderr.log')).size <= bound);
  });
}

test('reports post-run Git evidence failure without exposing the underlying error', async t => {
  const f = fixture(t);
  const result = await run(f, 'success', [], faultEnv(f, 'post-snapshot')).done;
  assert.equal(result.summary.category, 'integrity');
  assert.deepEqual(result.summary.integrityReasons, ['post_run_evidence_failed']);
  assert.equal(result.summary.integrityFailure, true);
  assert.doesNotMatch(JSON.stringify(result.summary), /private fault marker/);
});

for (const [fault, mode, reason] of [
  ['kill-probe', 'success', 'group_probe_failed'],
  ['kill-term', 'flood', 'group_sigterm_failed'],
  ['kill-kill', 'flood', 'group_sigkill_failed'],
]) {
  test(`reports ${fault} and reaps the fake child`, async t => {
    const f = fixture(t);
    const result = await run(f, mode, mode === 'flood' ? ['--max-log-bytes', '1024'] : [], faultEnv(f, fault)).done;
    assert.equal(result.summary.category, 'integrity');
    assert.deepEqual(result.summary.integrityReasons, [reason]);
    assert.equal(result.summary.integrityFailure, true);
    assert.doesNotMatch(JSON.stringify(result.summary), /private fault marker/);
    const pid = Number(readFileSync(join(f.home, 'fake.pid'), 'utf8'));
    assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
  });
}

test('ignores ESRCH when the process group has exited', async t => {
  const f = fixture(t);
  const result = await run(f, 'success', [], faultEnv(f, 'kill-esrch')).done;
  assert.equal(result.code, 0);
  assert.equal(result.summary.category, null);
  assert.deepEqual(result.summary.integrityReasons, []);
});

for (const mode of ['success-orphan', 'success-orphan-pipes']) {
  test(`successful leader exit cleans ${mode} before the after snapshot`, async t => {
    const f = fixture(t);
    let pid;
    t.after(() => {
      if (!pid) return;
      try { process.kill(pid, 'SIGKILL'); } catch (error) { if (error.code !== 'ESRCH') throw error; }
    });
    const result = await run(f, mode).done;
    pid = Number(readFileSync(join(f.home, 'child.pid'), 'utf8'));
    assert.equal(result.code, 0); assert.equal(result.summary.outcome, 'completed');
    assert.equal(result.summary.stopReason, null);
    let alive = true;
    for (let i = 0; i < 80; i++) {
      try { process.kill(pid, 0); } catch (error) { assert.equal(error.code, 'ESRCH'); alive = false; break; }
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    assert.equal(alive, false, 'Descendant must not survive successful runner completion');
    const after = JSON.parse(readFileSync(join(dirname(result.summary.summaryPath), 'after.json'), 'utf8'));
    assert.ok(after.status.includes('cleanup.txt'), 'Snapshot must include cleanup activity before completion');
    await new Promise(resolve => setTimeout(resolve, 1000));
    assert.equal(readFileSync(join(f.repo, 'result.txt'), 'utf8'), 'original', 'No delayed mutation after the summary');
  });
}

for (const mode of ['escaped-success', 'escaped-timeout', 'escaped-cancel']) {
  test(`bounds inherited streams and saves partial evidence for ${mode}`, async t => {
    const f = fixture(t);
    const invocation = run(f, mode, ['--timeout-seconds', mode === 'escaped-timeout' ? '1' : '30']);
    try {
      await waitFor(join(f.home, 'ready'));
      if (mode === 'escaped-cancel') invocation.child.kill('SIGTERM');
      const result = await invocation.done;
      const expected = { 'escaped-success': 'stream_drain_timeout', 'escaped-timeout': 'timeout', 'escaped-cancel': 'cancelled_sigterm' }[mode];
      assert.equal(result.code, 1);
      assert.equal(result.summary.outcome, 'failed');
      assert.equal(result.summary.category, expected);
      assert.equal(result.summary.stopReason, expected);
      const evidence = dirname(result.summary.summaryPath);
      assert.equal(JSON.parse(readFileSync(result.summary.summaryPath)).category, expected);
      assert.ok(JSON.parse(readFileSync(join(evidence, 'after.json'))).status.includes('result.txt'));
      assert.match(readFileSync(join(evidence, 'events.jsonl'), 'utf8'), /test-session/);
      assert.equal(readFileSync(join(f.repo, 'result.txt'), 'utf8'), 'partial work');
      const pid = Number(readFileSync(join(f.home, 'child.pid'), 'utf8'));
      assert.doesNotThrow(() => process.kill(pid, 0), 'The runner does not own an escaped process group');
    } finally {
      const pidPath = join(f.home, 'child.pid');
      if (existsSync(pidPath)) {
        try { process.kill(Number(readFileSync(pidPath, 'utf8')), 'SIGKILL'); }
        catch (error) { if (error.code !== 'ESRCH') throw error; }
      }
      if (invocation.child.exitCode === null && invocation.child.signalCode === null) invocation.child.kill('SIGKILL');
      await invocation.done.catch(() => {});
    }
  });
}

test('timeout kills a TERM-resistant descendant after its leader exits', async t => {
  // Leave time for both Node processes to start on a busy worker.
  const f = fixture(t); const result = await run(f, 'orphan', ['--timeout-seconds', '3']).done;
  assert.equal(result.summary.category, 'timeout'); assert.equal(result.code, 1);
  const pid = Number(readFileSync(join(f.home, 'child.pid'), 'utf8'));
  let alive = true;
  for (let i = 0; i < 80; i++) {
    try { process.kill(pid, 0); } catch { alive = false; break; }
    await new Promise(resolve => setTimeout(resolve, 25));
  }
  assert.equal(alive, false, 'Descendant must not survive runner completion');
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  test(`handles ${signal} with a saved cancellation outcome`, async t => {
    const f = fixture(t); const invocation = run(f, 'hang');
    try {
      await waitFor(join(f.home, 'ready'));
      invocation.child.kill(signal);
      const result = await invocation.done;
      assert.equal(result.code, 1); assert.equal(result.summary.category, `cancelled_${signal.toLowerCase()}`);
      assert.equal(JSON.parse(readFileSync(result.summary.summaryPath)).category, result.summary.category);
    } finally {
      if (invocation.child.exitCode === null && invocation.child.signalCode === null) invocation.child.kill('SIGTERM');
      await invocation.done;
    }
  });
}

function changes(f, values) {
  const path = join(f.root, 'private-plan.json');
  writeFileSync(path, JSON.stringify(values));
  return ['--expect-changes', path];
}

test('scope check catches a completed run that changed the wrong file', async t => {
  const f = fixture(t);
  const args = changes(f, [['add', 'private-marker.txt']]);
  const { code, summary, stdout, stderr } = await run(f, 'success', args).done;
  assert.equal(code, 1);
  assert.equal(summary.exitCode, 0);
  assert.equal(summary.outcome, 'failed');
  assert.equal(summary.category, 'scope');
  assert.equal(summary.integrityFailure, false);
  assert.deepEqual(summary.scope, { matched: false, missing: [1], wrongOperation: [], unexpected: 1 });
  assert.doesNotMatch(stdout + stderr, /private-marker|private-plan|result\.txt/);
  const invocation = readFileSync(join(f.home, 'invocation.json'), 'utf8');
  assert.doesNotMatch(invocation, /private-marker|private-plan/);
  assert.equal(readFileSync(join(f.repo, 'result.txt'), 'utf8'), 'changed');
  assert.equal(readFileSync(join(f.home, 'invocations.log'), 'utf8').trim(), 'invoked');
  assert.deepEqual(JSON.parse(readFileSync(summary.summaryPath, 'utf8')).scope, summary.scope);
});

test('scope distinguishes deleting a file from editing it and counts untracked files', async t => {
  for (const op of ['delete', 'modify']) {
    const f = fixture(t);
    const args = changes(f, [['add', 'test one.txt'], [op, 'result.txt']]);
    const { code, summary } = await run(f, 'scope-mix', args).done;
    assert.equal(code, op === 'delete' ? 0 : 1);
    assert.deepEqual(summary.scope, {
      matched: op === 'delete', missing: [], wrongOperation: op === 'delete' ? [] : [2], unexpected: 0,
    });
    assert.equal(summary.codexVerified, false);
  }
});

test('scope accepts a no-change expectation without overriding other failure categories', async t => {
  for (const [mode, category] of [['split', null], ['success', 'scope'], ['stage', 'integrity'], ['max-tokens', 'max_tokens']]) {
    const f = fixture(t);
    const { code, summary } = await run(f, mode, changes(f, [])).done;
    assert.equal(code, category === null ? 0 : 1);
    assert.equal(summary.category, category);
    if (category === 'integrity') assert.equal(summary.scope, undefined);
  }
});

test('scope plans are validated before the local check or any delegation', async t => {
  const f = fixture(t);
  const valid = [['modify', 'result.txt']];
  for (const bad of [null, {}, [null], [1], [['add', '']], [['add', '../private-marker']],
    [['modify', '/private-marker']], [['add', 'src//private-marker']], [['modify', 'a/./b']],
    [['add', 'a\0b']], [['unknown', 'result.txt']], [...valid, ['delete', 'result.txt']]]) {
    const { code, stdout, stderr } = await run(f, 'success', changes(f, bad)).done;
    assert.equal(code, 1);
    assert.doesNotMatch(stdout + stderr, /private-marker|private-plan/);
  }
  const args = changes(f, valid);
  const { code, summary } = await run(f, 'success', ['--check', ...args]).done;
  assert.equal(code, 0);
  assert.equal(summary.invoked, false);
  assert.deepEqual(readdirSync(f.artifacts), []);
  assert.equal(existsSync(join(f.home, 'invocations.log')), false);
  const success = await run(f, 'success', args).done;
  assert.equal(success.summary.scope.matched, true);
});

test('scope rejects malformed, in-repository and nonregular plan files', async t => {
  const f = fixture(t);
  const path = join(f.root, 'plan.json');
  for (const bytes of ['[', Buffer.from([0xff]), Buffer.alloc(65537, 0x20)]) {
    writeFileSync(path, bytes);
    const result = await run(f, 'success', ['--expect-changes', path]).done;
    assert.equal(result.summary.invoked, false);
  }
  rmSync(path);
  execFileSync('mkfifo', [path]);
  for (const p of [path, join(f.repo, 'result.txt'), f.home]) {
    const result = await run(f, 'success', ['--expect-changes', p], {}, 3000).done;
    assert.equal(result.code, 1);
    assert.equal(result.summary.invoked, false);
  }
});

test('scope refuses contradictory plans before checking routes or sending a task', async t => {
  const f = fixture(t);
  for (const args of [[], ['--check']]) {
    const plan = [['add', 'new.txt'], ['add', 'result.txt'], ['delete', 'private-marker'], ['modify', '*']];
    const { code, summary, stdout, stderr } = await run(f, 'success', [...args, ...changes(f, plan)]).done;
    assert.equal(code, 1);
    assert.equal(summary.invoked, false);
    assert.equal(summary.category, 'preflight_or_runner_error');
    assert.match(summary.detail, /tracked.*2.*untracked.*3, 4/);
    assert.doesNotMatch(stdout + stderr, /private-marker|result\.txt|new\.txt|private-plan/);
  }
  assert.deepEqual(readdirSync(f.artifacts), []);
  assert.equal(existsSync(join(f.home, 'invocations.log')), false);
  const revised = [['add', 'new.txt'], ['modify', 'result.txt'], ['add', 'private-marker'], ['add', '*']];
  assert.equal((await run(f, 'success', ['--check', ...changes(f, revised)]).done).code, 0);
});

test('scope compares Git paths literally including tabs, line breaks and Unicode', async t => {
  const f = fixture(t);
  const name = '新しい\tメモ\n[1].md';
  writeFileSync(join(f.repo, name), 'one');
  git(f.repo, 'add', '--', name);
  git(f.repo, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'fixture');
  const args = changes(f, [['delete', name], ['add', '新しい'], ['add', '*.md']]);
  assert.equal((await run(f, 'success', ['--check', ...args]).done).code, 0);
  const wrong = changes(f, [['modify', '*.md']]);
  const { summary } = await run(f, 'success', ['--check', ...wrong]).done;
  assert.equal(summary.invoked, false);
  assert.match(summary.detail, /untracked.*1/);
});

test('scope excludes Git internals and incompatible file pairs in either order', async t => {
  const f = fixture(t);
  const add = name => ['add', name];
  for (const plan of [
    [add('.git/HEAD')], [add('nested/.GIT/config')], [add('x'), add('x/y')],
    [add('x/y/z'), add('x')], [['modify', 'result.txt'], add('result.txt/y')],
  ]) {
    const { code, summary } = await run(f, 'success', ['--check', ...changes(f, plan)]).done;
    assert.equal(code, 1);
    assert.equal(summary.invoked, false);
  }
  const valid = [['delete', 'result.txt'], add('result.txt/next'), add('.github/notes')];
  assert.equal((await run(f, 'success', ['--check', ...changes(f, valid)]).done).code, 0);
});
