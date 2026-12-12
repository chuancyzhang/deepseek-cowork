export type Expert = {
  id: string;
  name: string;
  description: string;
  system_prompt: string;
  skill_names: string[];
  enabled: boolean;
  builtin?: boolean;
};
export type Role = {name: string; duty: string};
export type Team = {order: 'parallel' | 'sequential'; roles: Role[]; goal: string};

// The readable instructions are the entire team definition. Old clients can
// use and edit them as an ordinary expert. No metadata goes into the runtime.
const headers = {
  parallel: '团队分工 · 并行协作\n请用协作代理分别处理以下分工，独立开展工作，完成后汇总结果并指出分歧。',
  sequential: '团队分工 · 依次协作\n请按下列顺序使用协作代理，将上一步的结果交给下一位，最后汇总结果。',
};
const rule = '若无法调用协作代理，请说明原因，不要声称已完成分工。';
const normalize = (value: string) => value.replace(/\r\n?/g, '\n').trim();
const indent = (value: string) => normalize(value).split('\n').map(line => '  ' + line).join('\n');

export function teamGuidance(team: Team): string {
  return [
    headers[team.order] + '\n' + rule,
    ...(normalize(team.goal) ? ['团队要求\n' + indent(team.goal)] : []),
    ...team.roles.map((role, index) => `${index + 1}. ${role.name.trim()}\n${indent(role.duty)}`),
  ].join('\n\n');
}

export function readTeam(instructions = ''): Team | null {
  const order = (Object.keys(headers) as Team['order'][]).find(key => instructions.startsWith(headers[key]));
  if (!order) return null;
  const blocks = instructions.split('\n\n').slice(1);
  const lines = (block: string) => block.slice(block.indexOf('\n') + 1).replace(/^  /gm, '');
  const goal = blocks[0]?.startsWith('团队要求\n') ? lines(blocks.shift()!) : '';
  const roles = blocks.map(block => ({name: block.split('\n', 1)[0].replace(/^\d+\. /, ''), duty: lines(block)}));
  const team = {order, goal, roles};
  // Never silently rewrite a prompt that the user edited elsewhere.
  return roles.length >= 2 && roles.every(role => role.name.trim() && role.duty.trim())
    && instructions === teamGuidance(team) ? team : null;
}

export function teamIssue(team: Team) {
  if (team.roles.length < 2) return '请至少安排两位成员。';
  const names = new Set<string>();
  for (const [index, role] of team.roles.entries()) {
    const name = role.name.trim();
    if (!name || /[\r\n]/.test(name) || !role.duty.trim()) return `请补全第 ${index + 1} 位成员的名称和分工。`;
    if (names.has(name)) return '请为每位成员使用不同的名称，方便区分分工。';
    names.add(name);
  }
  return '';
}

export const maxMethodBytes = 256 * 1024;
export type Method = {name: string; instructions: string};
const methodFormat = 'cowork.expert.v1';

function checkMethod(method: Method) {
  if (typeof method.name !== 'string' || typeof method.instructions !== 'string'
    || !method.name.trim() || !method.instructions.trim()) throw Error('请填写名称和工作指引。');
  const text = method.name + '\n' + method.instructions;
  const credentials = /(?:api[_-]?key|secret|password|access[_-]?token|cookie|authorization|密钥|密码|令牌|凭据)["']?\s*[:=：]|token["']?\s*[:=：](?![ \t]*(?:数量|总数|用量|消耗量|计数|长度|count|usage)(?=$|[\s，。；、,;]))|\bbearer\s+\S+|-----BEGIN [^\n]*PRIVATE KEY-----|\b(?:sk-|ghp_|github_pat_|xox[baps]-|AKIA)[\w-]{8,}|https?:\/\/[^/\s]+:[^/\s]+@/i;
  const localReference = /\bfile:\/\/|\b[a-z]:[\\/]|\\\\[^\\\n]+\\|\/(?:home|Users|mnt|private|root|tmp|var|etc)\//i;
  if (credentials.test(text) || localReference.test(text)) throw Error('做法里可能有凭据或本机路径，请删除后再试。');
}

function checkSize(text: string) {
  if (new TextEncoder().encode(text).byteLength > maxMethodBytes) throw Error('做法文件不能超过 256 KB。');
}

export function exportMethod(method: Method): string {
  checkMethod(method);
  // Explicit projection: even a full profile passed as input cannot export
  // local IDs, skills, connection data, enterprise bindings or attachments.
  const text = JSON.stringify({format: methodFormat, name: method.name.trim(), instructions: method.instructions.trim()}, null, 2);
  checkSize(text);
  return text;
}

export function importMethod(text: string): Method {
  checkSize(text);
  let data;
  try { data = JSON.parse(text.trim()); } catch { throw Error('无法读取这份做法，请选择导出的 JSON 文件或粘贴完整内容。'); }
  if (data?.format !== methodFormat || Object.keys(data).some(key => !['format', 'name', 'instructions'].includes(key))) {
    throw Error('请使用 Cowork 导出的专家或团队做法。');
  }
  checkMethod(data);
  return {name: data.name.trim(), instructions: data.instructions.trim()};
}

type SharedTask = {name: string; prompt: string; requires_files?: boolean};

export function exportTask({name,prompt,requires_files}: SharedTask) {
  checkMethod({name,instructions:prompt});
  const text = JSON.stringify({kind:'cowork-task',version:1,name:name.trim(),prompt:prompt.trim(),
    requires_files:!!requires_files},null,2);
  checkSize(text);
  return text;
}

export function importTask(text: string): SharedTask {
  checkSize(text);
  let data;
  try { data = JSON.parse(text); } catch { throw Error('请粘贴完整的做法。'); }
  if (data?.kind !== 'cowork-task' || data.version !== 1 || typeof data.requires_files !== 'boolean' ||
    Object.keys(data).some(key=>!['kind','version','name','prompt','requires_files'].includes(key))) {
    throw Error('请使用常用任务里分享的做法。专家或团队请到「能力 → 专家」中导入。');
  }
  checkMethod({name:data.name,instructions:data.prompt});
  return {name:data.name.trim(),prompt:data.prompt.trim(),requires_files:data.requires_files};
}

export function copyName(name: string, experts: Expert[]) {
  const names = new Set(experts.map(expert => expert.name));
  if (!names.has(name)) return name;
  let candidate = name + '（副本）';
  for (let i = 2; names.has(candidate); i++) candidate = name + `（副本 ${i}）`;
  return candidate;
}
