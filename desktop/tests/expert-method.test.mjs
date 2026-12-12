import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createRequire} from 'node:module';
import {mkdir, mkdtemp, rm} from 'node:fs/promises';
import path from 'node:path';
import {teamGuidance, readTeam, teamIssue, exportMethod, importMethod, maxMethodBytes, copyName} from '../src/management/expertMethod.ts';

const roles = [
  {name: '拟稿', duty: '写出完整大纲。\n\n1. 核对主题\n  2. 列出资料缺口'},
  {name: '复核', duty: '对照大纲审查。\n\n3. 这是内容，不是另一位成员。'},
];

test('real desktop creates, exports, imports and selects a team without sending a message', {skip: !process.env.COWORK_PYTHON, timeout: 65000}, async () => {
  const root = path.resolve(import.meta.dirname, '../../.tmp/next-cowork/capabilities');
  await mkdir(root, {recursive: true});
  const data = await mkdtemp(path.join(root, 'case-'));
  try {
    const env = {...process.env, NO_PROXY:'127.0.0.1,localhost,::1', COWORK_APP_DATA_DIR: data, APPDATA: path.join(data,'roaming'), LOCALAPPDATA: path.join(data,'local'), TEMP: data, TMP: data};
    delete env.ELECTRON_RUN_AS_NODE;
    const child = spawn(createRequire(import.meta.url)('electron'), [path.join(import.meta.dirname, 'expert-method.fixture.cjs')], {env, windowsHide:true});
    let output = '';
    child.stdout.on('data', chunk => output += chunk);
    child.stderr.on('data', chunk => output += chunk);
    const result = await new Promise((resolve, reject) => {child.on('exit',resolve); child.on('error',reject);});
    assert.equal(result,0,output);
    assert.match(output,/EXPERT_METHOD_OK/);
  } finally {
    assert.equal(path.dirname(path.resolve(data)), root);
    assert.match(path.basename(data), /^case-[a-z0-9]+$/i);
    await rm(data, {recursive:true,force:true,maxRetries:5,retryDelay:300});
  }
});

test('expert teams round-trip through ordinary profile text, including multiline work instructions', () => {
  for (const order of ['parallel', 'sequential']) {
    const team = {order, roles, goal: '保留资料来源。\n\n提出下一步。'};
    const prompt = teamGuidance(team);
    assert.deepEqual(readTeam(prompt), team);
    assert.deepEqual(readTeam(teamGuidance({...team, goal: '', roles: [...roles].reverse()})).roles, [...roles].reverse());
    assert.equal(readTeam(prompt + '\n\n另加一段外部修改'), null);
  }
  assert.equal(readTeam('只是一份普通的工作指引。'), null);
  assert.equal(teamIssue({roles}), '');
  assert.ok(teamIssue({roles: [roles[0]]}));
  assert.ok(teamIssue({roles: [roles[0], roles[0]]}));
  assert.ok(teamIssue({roles: [roles[0], {name: '复核', duty: ' '}]}));
});

test('expert sharing projects only reviewed name and instructions, never bindings or local documents', () => {
  const method = {name: '撰稿团队', instructions: teamGuidance({order: 'parallel', goal: '', roles})};
  const encoded = exportMethod({...method, id: 'private', description: '附带客户数据', env: {token: 'secret'},
    skill_names: ['internal'], auth: {password: 'value'}, builtin: true, enabled: true, files: ['client.pdf']});
  assert.deepEqual(Object.keys(JSON.parse(encoded)), ['format', 'name', 'instructions']);
  assert.deepEqual(importMethod(encoded), method);
  assert.deepEqual(readTeam(importMethod(encoded).instructions)?.roles, roles);
  assert.equal(copyName('撰稿团队', [{name: '撰稿团队'}, {name: '撰稿团队（副本）'}]), '撰稿团队（副本 2）');
  assert.equal(copyName('全新版本', []), '全新版本');
});

test('reject unsafe, over-sized or malformed inputs before saving, and allow public references', () => {
  const method = {name: '公开研究', instructions: 'https://example.com/research'};
  const payload = JSON.parse(exportMethod(method));
  for (const text of ['{', '{}', 'null', '[]', '甲'.repeat(maxMethodBytes),
    JSON.stringify({...payload, format: 'future'}), JSON.stringify({...payload, instructions: null}),
    JSON.stringify({...payload, id: 'existing'}), JSON.stringify({...payload, skill_names: ['x']})]) {
    assert.throws(() => importMethod(text));
  }
  for (const value of ['API_KEY=test', 'https://me:secret@example.org', 'authorization: Bearer abc', 'sk-testtesttesttest',
    'file:///secret.txt', 'D:\\customer\\input.docx', '/Users/alice/record', '\\\\server\\share\\secret']) {
    assert.throws(() => exportMethod({...method, instructions: value}));
    assert.throws(() => importMethod(JSON.stringify({...payload, name: value})));
  }
});
