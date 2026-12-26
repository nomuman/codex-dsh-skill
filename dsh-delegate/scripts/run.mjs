#!/usr/bin/env node
import { isUtf8 } from 'node:buffer';
import { spawn, execFileSync } from 'node:child_process';
import { constants, accessSync, closeSync, fstatSync, mkdirSync, mkdtempSync, openSync, readFileSync, realpathSync, statSync, writeFileSync, writeSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { isAbsolute, join, relative } from 'node:path';
import { tmpdir } from 'node:os';
import { StringDecoder } from 'node:string_decoder';
import { parseEnv } from 'node:util';
import { pathToFileURL } from 'node:url';

const usage = `Usage: node run.mjs --repo /project --task-file /private/task.txt [--check]
  Set DSH_BIN and DSH_HOME to absolute paths outside the clean Git root.
  --check  Validate locally. Skip credentials, logs and DSH.
  Omit --check to send once. Check costs first. Tokens do not cap fees.

  [--route auto|opencode-go|opencode-free] (default: auto)
  [--timeout-seconds 900] [--max-log-bytes 8388608] [--max-tokens 8192]
  [--expect-changes /private/plan.json]  Check tracked paths before sending, then match final changes.
  [--artifacts-dir /existing/private/folder] [-h | --help]
  Node 22+, macOS/Linux. Save the task as UTF-8 outside the project.`;

let activeResult;
const routes = {
  'opencode-go': {
    provider: 'opencode-go', model: 'deepseek-v4.1-flash',
    displayName: 'OpenCode Go (subscription)', apiKeyEnv: 'OPENCODE_GO_API_KEY',
    baseURL: 'https://opencode.ai/inference/go/openai/v1',
  },
  'opencode-free': {
    provider: 'opencode', model: 'deepseek-v4.1-flash-free',
    displayName: 'OpenCode (limited-time free)', apiKeyEnv: 'OPENCODE_API_KEY',
    baseURL: 'https://opencode.ai/inference/openai/v1',
  },
};

function reject(message, advice = 'See --help, then run --check.') {
  const error = new Error(message);
  error.safeMessage = message;
  error.advice = advice;
  throw error;
}
function inside(path, root) {
  const rel = relative(root, path);
  return rel === '' || (!rel.startsWith('../') && rel !== '..' && !isAbsolute(rel));
}
function existing(path, kind) {
  if (!path || !isAbsolute(path)) reject(`${kind} must be an existing absolute path`);
  try { return realpathSync(path); }
  catch { reject(`${kind} must point to an accessible path`); }
}
function git(repo, args) {
  return execFileSync('git', ['--no-optional-locks', '-C', repo, ...args], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
}
function snapshot(repo) {
  return {
    branch: git(repo, ['rev-parse', '--symbolic-full-name', 'HEAD']).trim(),
    head: git(repo, ['rev-parse', '--verify', 'HEAD']).trim(),
    index: createHash('sha256').update(git(repo, ['ls-files', '--stage', '-z'])).digest('hex'),
    status: git(repo, ['status', '--porcelain=v1', '-z', '--untracked-files=all']),
    staged: git(repo, ['diff', '--cached', '--name-only', '-z']),
  };
}
function readPlan(path, repo, taskPath) {
  const file = existing(path, '--expect-changes');
  if (inside(file, repo) || file === taskPath) reject('Use a separate --expect-changes file outside the repository');
  const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const meta = fstatSync(fd);
    const task = statSync(taskPath);
    if (!meta.isFile() || meta.size < 2 || meta.size > 65536 || (meta.dev === task.dev && meta.ino === task.ino)) {
      reject('--expect-changes needs a separate regular file of 2 to 65536 bytes');
    }
    const bytes = readFileSync(fd);
    if (!isUtf8(bytes)) reject('--expect-changes must be UTF-8');
    let plan;
    try { plan = JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/, '')); }
    catch { reject('--expect-changes must contain a JSON array'); }
    if (!Array.isArray(plan)) reject('--expect-changes must contain a JSON array');
    const names = new Set();
    for (const entry of plan) {
      if (!Array.isArray(entry) || entry.length !== 2 || !['add', 'modify', 'delete'].includes(entry[0])) {
        reject('Use [operation, path] pairs with add, modify or delete');
      }
      const name = entry[1];
      if (typeof name !== 'string' || !name.isWellFormed() || /[\0\uFFFD]/.test(name)
          || name.split('/').some(part => !part || part === '.' || part === '..' || part.toLowerCase() === '.git') || names.has(name)) {
        reject('Use unique, literal Git paths relative to the repository root, outside .git');
      }
      names.add(name);
    }
    const retained = new Set(plan.filter(([op]) => op !== 'delete').map(([, name]) => name));
    for (const name of retained) {
      for (let i = name.indexOf('/'); i !== -1; i = name.indexOf('/', i + 1)) {
        if (retained.has(name.slice(0, i))) reject('A planned file cannot also be a directory');
      }
    }
    const tracked = new Set(git(repo, ['ls-files', '--cached', '-z']).split('\0'));
    const alreadyTracked = [];
    const untracked = [];
    plan.forEach(([op, name], i) => {
      if (tracked.has(name)) {
        if (op === 'add') alreadyTracked.push(i + 1);
      } else if (op !== 'add') untracked.push(i + 1);
    });
    const conflicts = [];
    if (alreadyTracked.length) conflicts.push('already tracked (add): ' + alreadyTracked.join(', '));
    if (untracked.length) conflicts.push('untracked (modify/delete): ' + untracked.join(', '));
    if (conflicts.length) reject(
      'Plan entries conflict with Git, ' + conflicts.join('; '),
      'Check the checkout and the numbered plan entries (starting at 1), then run --check again.',
    );
    return plan;
  } finally { closeSync(fd); }
}

function comparePlan(plan, status) {
  const operations = new Map([['??', 'add'], [' M', 'modify'], [' D', 'delete']]);
  const pending = new Map(plan.map(([op, path], i) => [path, { op, number: i + 1 }]));
  const wrongOperation = [];
  let unexpected = 0;
  for (const entry of status.split('\0')) {
    if (!entry) continue;
    const path = entry.slice(3);
    const item = pending.get(path);
    if (!item) { unexpected++; continue; }
    if (operations.get(entry.slice(0, 2)) !== item.op) wrongOperation.push(item.number);
    pending.delete(path);
  }
  const missing = [...pending.values()].map(item => item.number);
  const matched = unexpected === 0 && missing.length === 0 && wrongOperation.length === 0;
  return { matched, missing, wrongOperation, unexpected };
}

function privateFile(path, value, exclusive = true) {
  const fd = openSync(path, constants.O_WRONLY | constants.O_CREAT | constants.O_NOFOLLOW | (exclusive ? constants.O_EXCL : constants.O_TRUNC), 0o600);
  try { writeFileSync(fd, value); } finally { closeSync(fd); }
}
function classify(text) {
  if (/api_key_expired/i.test(text)) return 'api_key_expired';
  if (/"code"\s*:\s*"(?:AUTH|INVALID_CREDENTIAL|MISSING_CREDENTIAL)"/.test(text) || /\b401\b|unauthorized|invalid[_ -]?api[_ -]?key|authentication/i.test(text)) return 'authentication';
  if (/quota|insufficient[_ -]?(credit|balance)|usage[_ -]?limit|subscription[_ -]?limit/i.test(text)) return 'quota';
  if (/\b429\b|rate[_ -]?limit|too many requests/i.test(text)) return 'rate_limit';
  if (/ENOTFOUND|ECONNRESET|ECONNREFUSED|ETIMEDOUT|TRANSPORT|connection error|fetch failed|network error/i.test(text)) return 'transport';
  return 'unknown';
}
const nextSteps = {
  authentication: 'Check the credential for the selected route in DSH. Keep its value private.',
  api_key_expired: 'Check whether the selected credential has expired in the provider console.',
  quota: 'Check the remaining allowance for this route before authorizing another run.',
  rate_limit: 'Check the provider rate limit and any wait period before sending more work.',
  transport: 'Check the network connection and access to the selected provider.',
  max_tokens: 'Review the partial diff. Narrow the task before authorizing more work.',
  scope: 'Compare the expected operations with after.json and review git status. Edits were left in place.',
  integrity: 'Check git status and compare before.json with after.json. Preserve the checkout for review.',
  protocol: 'Check the DSH version and inspect the event order in the private events.jsonl.',
  timeout: 'Check for remaining processes and review partial edits before continuing.',
  line_limit: 'Inspect the last event locally. A single line exceeded the runner limit.',
  output_limit: 'Inspect the partial logs and diff. Request less output if you run the task again.',
  stream_drain_timeout: 'Check for child processes that still have an output stream open.',
  runner_io_error: 'Check free space and permissions on the private output directory.',
  spawn_error: 'Check that DSH_BIN runs on this system and has execute permission.',
  unknown: 'Inspect events.jsonl and stderr.log locally. They may contain private data.',
};

function patch(route, maxTokens) {
  const disabled = ['session-title-llm', 'compaction-basic', 'command-compact', 'image-offload', 'tool-subagent', 'tool-subagent-fork', 'tool-subagent-control', 'tool-subagent-list-agents', 'tool-workflow', 'workflow-ptc', 'subagent-spawn-in-process', 'subagent-fork-in-process', 'goal-round-driver', 'command-goal', 'tool-goal'];
  return `- id: credentials
  disabled: false
- id: llm-pi-ai
  config:
    providers:
      ${route.provider}:
        displayName: ${route.displayName}
        apiKeyEnv: ${route.apiKeyEnv}
        baseURL: ${route.baseURL}
        reasoning: high
        retryPolicy:
          mode: normal
          maxRetries: 0
        models:
          - id: ${route.model}
            maxTokens: ${maxTokens}
- id: agent-default-model
  config:
    provider: ${route.provider}
    model: ${route.model}
    reasoningEffort: high
${disabled.map(id => `- id: ${id}\n  disabled: true\n`).join('')}`;
}

async function resolveRoute(requested, bin, home, repo, env) {
  if (requested !== 'auto') return requested;
  try {
    const modulePath = createRequire(bin).resolve('@deepseek-ai/dsh-credentials-local');
    const { parseCredentialsDocument } = await import(pathToFileURL(modulePath).href);
    if (typeof parseCredentialsDocument !== 'function') throw new Error('Incompatible credential parser');

    const credentialsPath = join(home, '.credentials.yaml');
    let credentials;
    try {
      const fd = openSync(credentialsPath, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      try {
        const metadata = fstatSync(fd);
        if (!metadata.isFile() || metadata.uid !== process.getuid() || (metadata.mode & 0o077) !== 0) throw new Error('Unsafe credential file');
        credentials = readFileSync(fd, 'utf8');
      } finally { closeSync(fd); }
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    if (credentials !== undefined) {
      const document = parseCredentialsDocument(credentials, credentialsPath);
      if (!(document?.refs instanceof Map)) throw new Error('Incompatible credential document');
      if (document.refs.has('OPENCODE_GO_API_KEY')) return 'opencode-go';
    }

    if (env.OPENCODE_GO_API_KEY) return 'opencode-go';
    const dotenv = path => {
      let fd;
      try { fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK); }
      catch (error) { if (error.code === 'ENOENT') return {}; throw error; }
      try {
        if (!fstatSync(fd).isFile()) throw new Error('Invalid dotenv file');
        return parseEnv(readFileSync(fd, 'utf8'));
      } finally { closeSync(fd); }
    };
    const project = dotenv(join(repo, '.env'));
    const state = dotenv(join(home, '.env'));
    const value = Object.hasOwn(project, 'OPENCODE_GO_API_KEY') ? project.OPENCODE_GO_API_KEY : state.OPENCODE_GO_API_KEY;
    return value ? 'opencode-go' : 'opencode-free';
  } catch {
    reject(
      'Automatic route selection could not read compatible local DSH credential metadata',
      'Check the DSH version and local credential file permissions. Do not post the file contents.',
    );
  }
}

async function main() {
  if (process.argv.includes('--help') || process.argv.includes('-h')) { console.log(usage); return; }
  const options = { '--route': 'auto', '--timeout-seconds': '900', '--max-log-bytes': '8388608', '--max-tokens': '8192' };
  const allowed = new Set(['--check', '--repo', '--task-file', '--expect-changes', '--artifacts-dir', ...Object.keys(options)]);
  const supplied = new Set();
  const args = process.argv.slice(2);
  for (let i = 0; i < args.length; i++) {
    const key = args[i];
    if (!allowed.has(key)) reject('Unknown option.');
    if (supplied.has(key)) reject(`Duplicate option ${key}`);
    supplied.add(key);
    if (key === '--check') continue;
    if (!args[i + 1] || args[i + 1].startsWith('--')) reject(`${key} needs a value`);
    options[key] = args[++i];
  }
  if (options['--route'] !== 'auto' && !Object.hasOwn(routes, options['--route'])) reject('--route must be auto, opencode-go, or opencode-free');
  const positive = key => {
    const value = Number(options[key]);
    if (!Number.isSafeInteger(value) || value <= 0 || value > 2147483) reject(`${key} must be an integer between 1 and 2147483`);
    return value;
  };
  const timeoutMs = positive('--timeout-seconds') * 1000;
  const maxTokens = positive('--max-tokens');
  const maxLogBytes = Number(options['--max-log-bytes']);
  if (!Number.isSafeInteger(maxLogBytes) || maxLogBytes < 256 || maxLogBytes > 64 * 1024 * 1024) reject('--max-log-bytes must be between 256 and 67108864');
  if (process.platform === 'win32') reject('This runner requires macOS or Linux process groups');
  const missing = [
    ...['--repo', '--task-file'].filter(key => !options[key]),
    ...['DSH_BIN', 'DSH_HOME'].filter(key => !process.env[key]),
  ];
  if (missing.length) reject(`Missing: ${missing.join(', ')}`, 'Set the missing absolute paths, then run --check.');
  const repo = existing(options['--repo'], '--repo');
  const bin = existing(process.env.DSH_BIN, 'DSH_BIN');
  const home = existing(process.env.DSH_HOME, 'DSH_HOME');
  if (!statSync(bin).isFile()) reject('DSH_BIN must be an executable file');
  if (inside(bin, repo)) reject(
    'DSH_BIN must be outside the repository',
    'Set DSH_BIN to an external DSH installation, then run --check.',
  );
  try { accessSync(bin, constants.X_OK); }
  catch { reject('DSH_BIN must be executable'); }
  if (!statSync(home).isDirectory()) reject('DSH_HOME must be a directory');
  if (inside(home, repo)) reject('DSH_HOME must be outside the repository');
  let root;
  try { root = git(repo, ['rev-parse', '--show-toplevel']).replace(/\n$/, ''); }
  catch { reject('Cannot open --repo as a Git worktree', 'Check git status at the project root.'); }
  if (existing(root, 'Git root') !== repo) reject('--repo must be the exact Git root');
  let before;
  try { before = snapshot(repo); }
  catch { reject('Cannot read HEAD or Git state', 'Use an existing checkout with at least one commit. Check git status.'); }
  if (before.status || before.staged) reject(
    'Repository must have no tracked, staged, or untracked changes',
    'Keep existing changes in place. Use a separate clean worktree at the intended commit.',
  );
  const taskPath = existing(options['--task-file'], '--task-file');
  if (inside(taskPath, repo)) reject('Keep the task file outside the repository');
  const taskFd = openSync(taskPath, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  let task;
  try {
    const metadata = fstatSync(taskFd);
    if (!metadata.isFile() || metadata.size === 0 || metadata.size > 1024 * 1024) reject('Task file must contain 1 to 1048576 bytes');
    const bytes = readFileSync(taskFd);
    if (!isUtf8(bytes) || bytes.includes(0)) {
      reject('Invalid task text', 'Save --task-file as UTF-8 text without NUL bytes, then run --check.');
    }
    task = bytes.toString('utf8').replace(/^\uFEFF/, '');
    if (!task.trim()) reject('Task file must contain a non-whitespace instruction');
  } finally { closeSync(taskFd); }
  const plan = supplied.has('--expect-changes') ? readPlan(options['--expect-changes'], repo, taskPath) : null;
  const parent = existing(options['--artifacts-dir'] || realpathSync(tmpdir()), '--artifacts-dir');
  if (!statSync(parent).isDirectory() || inside(parent, repo) || inside(parent, home)) reject('Artifact parent must be a directory outside the repository and DSH_HOME');
  try { accessSync(parent, constants.W_OK | constants.X_OK); }
  catch { reject('--artifacts-dir must be a writable directory'); }
  if (supplied.has('--check')) {
    console.log(JSON.stringify({ outcome: 'checked', requestedRoute: options['--route'], invoked: false, codexVerified: false }));
    return;
  }
  const selectedRoute = await resolveRoute(options['--route'], bin, home, repo, process.env);
  const route = routes[selectedRoute];
  const runDir = mkdtempSync(join(parent, 'dsh-delegate-'));
  mkdirSync(join(runDir, 'evidence'), { mode: 0o700 });
  const files = Object.fromEntries(['summary.json', 'before.json', 'after.json', 'prompt.txt', 'patch.yml', 'events.jsonl', 'stderr.log', 'answer.txt'].map(name => [name, join(runDir, 'evidence', name)]));
  const result = {
    outcome: 'incomplete', category: 'unknown', codexVerified: false,
    requestedRoute: options['--route'], route: selectedRoute, provider: route.provider, model: route.model,
    runDir, summaryPath: files['summary.json'], exitCode: null, signal: null,
    sessionId: null, lastTurnReason: null, stopReason: null, outputBytes: 0,
    protocolError: false, integrityFailure: false, integrityReasons: [],
  };
  activeResult = result;
  const save = () => privateFile(files['summary.json'], JSON.stringify(result, null, 2) + '\n', false);
  privateFile(files['summary.json'], JSON.stringify(result, null, 2) + '\n');
  privateFile(files['before.json'], JSON.stringify(before, null, 2) + '\n');
  const prompt = `Work only on the task below in the current repository. Preserve unrelated files and secrets.
Do not stage files, switch branches, commit, push, deploy, change credentials or rewrite history.
Report the change, tests run and remaining limitations briefly.
Follow repository instructions. Stop and report when blocked instead of retrying provider requests.
\nTask:\n${task}`;
  privateFile(files['prompt.txt'], prompt);
  privateFile(files['patch.yml'], patch(route, maxTokens));
  const stdoutFd = openSync(files['events.jsonl'], 'wx', 0o600);
  const stderrFd = openSync(files['stderr.log'], 'wx', 0o600);
  let finalText = '';
  let stderrTail = '';
  let eventErrors = '';
  let line = '';
  let finalSeen = false;
  let turnEnded = false;
  let eventIndex = 0;
  let lastEndIndex = -1;
  let finalIndex = -1;
  let lastProgress = 0;
  const decoder = new StringDecoder('utf8');
  const child = spawn(bin, ['headless', '--patch', files['patch.yml'], '--json'], {
    cwd: repo, env: { ...process.env, DSH_HOME: home }, detached: true, stdio: ['pipe', 'pipe', 'pipe'],
  });
  console.error('dsh-delegate: started');
  let stopWait;
  let drainTimer;
  let finishProcess;
  const processFinished = new Promise(done => { finishProcess = done; });
  const boundDrain = () => {
    drainTimer ||= setTimeout(() => {
      result.stopReason ||= 'stream_drain_timeout';
      child.stdin.destroy(); child.stdout.destroy(); child.stderr.destroy();
      child.unref();
      finishProcess();
    }, 2000);
  };
  const killGroup = signal => {
    if (!child.pid) return;
    try { process.kill(-child.pid, signal); }
    catch (error) {
      if (error.code !== 'ESRCH') result.integrityReasons.push(signal === 'SIGTERM' ? 'group_sigterm_failed' : 'group_sigkill_failed');
    }
  };
  const groupExists = () => {
    if (!child.pid) return false;
    try { process.kill(-child.pid, 0); return true; }
    catch (error) {
      if (error.code === 'ESRCH') return false;
      result.integrityReasons.push('group_probe_failed');
      return true;
    }
  };
  const terminateGroup = () => {
    killGroup('SIGTERM');
    return new Promise(done => setTimeout(() => { killGroup('SIGKILL'); done(); }, 1500));
  };
  const stop = reason => {
    if (result.stopReason) return;
    result.stopReason = reason;
    stopWait ||= terminateGroup();
    boundDrain();
  };
  const cancel = signal => stop(signal === 'SIGINT' ? 'cancelled_sigint' : 'cancelled_sigterm');
  const onInt = () => cancel('SIGINT');
  const onTerm = () => cancel('SIGTERM');
  process.on('SIGINT', onInt);
  process.on('SIGTERM', onTerm);
  const timer = setTimeout(() => stop('timeout'), timeoutMs);
  const protocol = () => { result.protocolError = true; stop('protocol'); };
  function event(raw) {
    if (!raw.trim() || result.protocolError) return;
    if (Buffer.byteLength(raw) > Math.min(maxLogBytes, 256 * 1024)) { result.protocolError = true; stop('line_limit'); return; }
    let value;
    try { value = JSON.parse(raw); } catch { protocol(); return; }
    if (!value || typeof value !== 'object' || Array.isArray(value) || typeof value.type !== 'string') { protocol(); return; }
    if (finalSeen) { protocol(); return; }
    eventIndex++;
    if (value.type === 'status' && ['turn_start', 'step_end', 'turn_end'].includes(value.phase) && Date.now() - lastProgress > 1000) {
      console.error(`dsh-delegate: ${value.phase} event=${eventIndex}`); lastProgress = Date.now();
    }
    if (value.type === 'session') {
      if (result.sessionId || typeof value.sessionId !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(value.sessionId) || value.cwd !== repo) protocol();
      else result.sessionId = value.sessionId;
    } else if (!result.sessionId && value.type !== 'error' && !(value.type === 'status' && value.phase === 'error')) protocol();
    if (value.type === 'error' || (value.type === 'status' && value.phase === 'error')) eventErrors += JSON.stringify(value).slice(0, 16384);
    if (value.type === 'status' && value.phase === 'turn_start') turnEnded = false;
    if (value.type === 'status' && value.phase === 'turn_end') {
      result.lastTurnReason = typeof value.reason?.kind === 'string' && /^[a-z_-]{1,64}$/.test(value.reason.kind) ? value.reason.kind : null;
      if (value.reason?.error) eventErrors += JSON.stringify(value.reason.error).slice(0, 16384);
      turnEnded = true; lastEndIndex = eventIndex;
    }
    if (value.type === 'final') {
      if (finalSeen || !turnEnded || typeof value.text !== 'string') protocol();
      finalSeen = true; finalText = typeof value.text === 'string' ? value.text : ''; finalIndex = eventIndex;
    }
  }
  function consume(chunk, fd, stdout) {
    const remaining = Math.max(0, maxLogBytes - result.outputBytes);
    const kept = chunk.subarray(0, remaining);
    if (kept.length) writeSync(fd, kept);
    result.outputBytes += kept.length;
    if (chunk.length > remaining) stop('output_limit');
    if (!stdout) { stderrTail = (stderrTail + kept.toString('utf8')).slice(-65536); return; }
    line += decoder.write(kept);
    let newline;
    while ((newline = line.indexOf('\n')) !== -1) {
      const raw = line.slice(0, newline); line = line.slice(newline + 1); event(raw);
    }
    if (Buffer.byteLength(line) > Math.min(maxLogBytes, 256 * 1024)) { result.protocolError = true; line = ''; stop('line_limit'); }
  }
  const receive = (chunk, fd, stdout) => {
    try { consume(chunk, fd, stdout); } catch { stop('runner_io_error'); }
  };
  child.stdout.on('data', chunk => receive(chunk, stdoutFd, true));
  child.stderr.on('data', chunk => receive(chunk, stderrFd, false));
  child.stdin.on('error', () => {});
  child.stdin.end(prompt);
  child.on('error', () => { result.category = 'spawn_error'; });
  child.once('exit', (code, signal) => {
    result.exitCode = code; result.signal = signal;
    if (!stopWait && groupExists()) stopWait = terminateGroup();
    boundDrain();
  });
  child.once('close', (code, signal) => {
    result.exitCode = code; result.signal = signal;
    clearTimeout(drainTimer);
    finishProcess();
  });
  await processFinished;
  clearTimeout(timer);
  line += decoder.end();
  if (line) event(line);
  if (!stopWait && groupExists()) stopWait = terminateGroup();
  if (stopWait) await stopWait;
  process.off('SIGINT', onInt); process.off('SIGTERM', onTerm);
  closeSync(stdoutFd); closeSync(stderrFd);
  privateFile(files['answer.txt'], finalText);
  let after;
  try {
    after = snapshot(repo);
    privateFile(files['after.json'], JSON.stringify(after, null, 2) + '\n');
    if (after.head !== before.head) result.integrityReasons.push('head_changed');
    if (after.branch !== before.branch) result.integrityReasons.push('branch_changed');
    if (after.index !== before.index) result.integrityReasons.push('index_changed');
    if (after.staged) result.integrityReasons.push('staged_changes');
  } catch { result.integrityReasons.push('post_run_evidence_failed'); }
  result.integrityFailure = result.integrityReasons.length > 0;
  const accepted = result.exitCode === 0 && result.sessionId && result.lastTurnReason === 'completed' && turnEnded && finalSeen && finalIndex > lastEndIndex && !eventErrors && !result.protocolError && !result.stopReason && !result.integrityFailure;
  if (accepted && plan) result.scope = comparePlan(plan, after.status);
  const completed = accepted && (!plan || result.scope.matched);
  result.outcome = completed ? 'completed' : 'failed';
  if (completed) result.category = null;
  else if (result.scope) result.category = 'scope';
  else if (result.integrityFailure) result.category = 'integrity';
  else if (result.stopReason) result.category = result.stopReason;
  else if (result.protocolError) result.category = 'protocol';
  else if (result.lastTurnReason === 'max-tokens') result.category = 'max_tokens';
  else if (result.category !== 'spawn_error') result.category = classify(eventErrors + '\n' + stderrTail);
  if (!completed) result.advice = nextSteps[result.category] || 'Review git status and partial edits before continuing.';
  save();
  console.log(JSON.stringify(result));
  process.exitCode = completed ? 0 : 1;
}

main().catch(error => {
  const result = activeResult || { invoked: false, codexVerified: false };
  result.outcome = 'failed';
  if (error.safeMessage) result.detail = error.safeMessage;
  result.advice = error.advice || (activeResult
    ? 'Review git status and check the private output directory for incomplete evidence.'
    : 'Check access to the project, task file and output directory, then run --check.');
  result.category = activeResult ? 'runner_error' : 'preflight_or_runner_error';
  if (activeResult) {
    result.integrityFailure = result.integrityReasons.length > 0;
    try { privateFile(result.summaryPath, JSON.stringify(result, null, 2) + '\n', false); } catch {}
  }
  console.log(JSON.stringify(result));
  process.exitCode = 1;
});
