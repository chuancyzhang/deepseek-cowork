import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {EventEmitter} from 'node:events';
import {createRequire} from 'node:module';
import {mkdir, mkdtemp, rm} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
const require = createRequire(import.meta.url);
const {monitorDiagnosticStreams} = require('../electron/diagnostic-streams.cjs');
const directory = path.dirname(fileURLToPath(import.meta.url));

test('a disconnected launcher cannot break Electron WebContents logging', {timeout: 25000}, async () => {
  const root = path.resolve(directory, '../../.tmp/diagnostic-pipes');
  await mkdir(root, {recursive: true});
  const data = await mkdtemp(path.join(root, 'case-'));
  const env = {...process.env, COWORK_APP_DATA_DIR: data};
  delete env.ELECTRON_RUN_AS_NODE;
  const child = spawn(require('electron'), [path.join(directory, 'diagnostic-streams.fixture.cjs')],
    {env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe']});
  try {
    let output = '';
    child.stdout.on('data', chunk => { output += chunk; });
    child.stderr.destroy();
    const code = await new Promise((resolve, reject) => {
      child.once('exit', resolve);
      child.once('error', reject);
    });
    assert.equal(code, 0, output);
    assert.match(output, /stderr disconnected still alive/);
  } finally {
    await rm(data, {recursive: true, force: true, maxRetries: 3});
  }
});

test('reports each broken diagnostic pipe once and propagates other errors', () => {
  const stdout = new EventEmitter(), stderr = new EventEmitter(), closed = [];
  monitorDiagnosticStreams(name => closed.push(name), {stdout, stderr});
  for (const stream of [stdout, stdout, stderr]) stream.emit('error', {code: 'EPIPE'});
  assert.deepEqual(closed, ['stdout', 'stderr']);
  assert.throws(() => stderr.emit('error', new Error('unrelated')), /unrelated/);
});
