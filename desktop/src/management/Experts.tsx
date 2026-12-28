import {useCallback, useEffect, useRef, useState} from 'react';
import {ArrowDown, ArrowLeft, ArrowUp, Check, CircleUserRound, Copy, Download, Pencil, Plus, Share2, Trash2, Upload, Users} from 'lucide-react';
import {ErrorState, Field, useFormDraft} from '../Management';
import {rpc} from '../managementApi';
import {useHostField} from '../host/context';
import {sameFormValue} from '../host/forms';
import {copyName, exportMethod, importMethod, maxMethodBytes, readTeam, teamGuidance, teamIssue, type Expert, type Method, type Role, type Team} from './expertMethod';
import {TeamTrial} from './TeamTrial';
import './experts.css';

type Confirm = (title: string, detail: string, choices: string[]) => Promise<number>;
type Target = {mode: 'edit' | 'team' | 'import' | 'share' | 'trial'; item?: Expert};
type Props = {
  selected: Target;
  select: (target: Target | null) => void;
  experts: Expert[];
  confirm: Confirm;
  onDirty: (value: boolean) => void;
  saved: (message: string) => void;
};
type Skill = {name: string; display_name?: string; enabled: boolean};
const manager = 'agent-manager';
const newRole = (): Role => ({name: '', duty: ''});

export function ExpertRow({item, busy, select, use, remove}: {
  item: Expert; busy: boolean; select: Props['select']; use: () => void; remove: () => void;
}) {
  const team = readTeam(item.system_prompt);
  const edit = () => select({mode: 'edit', item});
  const Icon = team ? Users : CircleUserRound;
  return <article className="resource-card expert-row">
    <div className="resource-symbol"><Icon size={20}/></div>
    <div className="resource-body">
      <button className="resource-title" onClick={edit}>{item.name}</button>
      {item.description && <p>{item.description}</p>}
      <small>{team ? '专家团队 · ' + (team.order === 'parallel' ? '并行' : '依次') + ' · ' + team.roles.map(role => role.name).join('、')
        : item.builtin ? '内置专家' : '自建专家'}{!item.enabled && ' · 已停用'}</small>
    </div>
    <div className="resource-actions">
      {team&&item.enabled&&<button className="secondary" disabled={busy} onClick={()=>select({mode:'trial',item})}>团队试用</button>}
      {item.enabled && <button className="secondary" disabled={busy} onClick={use} aria-label={'在聊天中使用 ' + item.name}>在聊天中使用</button>}
      {item.builtin ? <button className="secondary" onClick={edit}>查看</button> : <>
        <button className="icon-button" title="编辑" aria-label={'编辑 ' + item.name} onClick={edit}><Pencil size={16}/></button>
        <button className="icon-button" title="分享做法" aria-label={'分享做法 ' + item.name} onClick={() => select({mode: 'share', item})}><Share2 size={16}/></button>
        <button className="icon-button" title="删除" disabled={busy} aria-label={'删除 ' + item.name} onClick={remove}><Trash2 size={16}/></button>
      </>}
    </div>
  </article>;
}

function Heading({title, back}: {title: string; back: () => void}) {
  return <header className="item-editor-heading"><button type="button" className="icon-button" title="返回专家" onClick={back}><ArrowLeft size={18}/></button><h2>{title}</h2></header>;
}

export default function Experts(props: Props) {
  const {selected: {mode, item}, select, experts} = props;
  const back = () => select(null);
  if (mode==='trial'&&item) {
    const team=readTeam(item.system_prompt);
    if(team)return <><Heading title={item.name+' · 团队试用'} back={back}/><TeamTrial id={item.id} team={team}/></>;
  }
  if (mode === 'share' && item) return <ShareMethod item={item} back={back}/>;
  if (mode === 'import') return <ImportMethod {...props}/>;
  if (item?.builtin) return <>
    <Heading title={item.name} back={back}/>
    <div className="detail-form"><p>{item.description}</p><p className="muted">内置专家可直接在对话中选择。需要调整工作指引时，先复制为自建专家。</p>
      <div className="form-grid"><Field label="工作指引" wide><textarea rows={14} readOnly value={item.system_prompt}/></Field></div>
      <div className="form-actions"><button className="secondary" onClick={back}>返回</button>
        <button className="primary" onClick={() => select({mode: 'edit', item: {
          id: '', name: copyName(item.name, experts), description: item.description,
          system_prompt: item.system_prompt, skill_names: [...item.skill_names], enabled: true,
        }})}>复制为自建专家</button></div>
    </div>
  </>;
  return <ExpertEditor {...props}/>;
}

function ExpertEditor({selected: {mode, item}, select, confirm, onDirty, experts, saved}: Props) {
  const team: Team | null = mode === 'team' ? {goal: '', order: 'parallel', roles: [newRole(), newRole()]} : item ? readTeam(item.system_prompt) : null;
  const form = useFormDraft('experts:' + (item?.id || (team ? 'new-team' : item ? 'copy' : 'new')), {
    name: '', description: '', system_prompt: '', enabled: true, skill_names: team ? [manager] : [], ...item, team,
  }, onDirty);
  const v = form.value as Expert & {team: Team | null};
  const change = (fields: Partial<typeof v>) => form.change({...v, ...fields});
  const [busy, setBusy] = useState(false), [failure, setFailure] = useState('');
  const [skills, setSkills] = useState<Skill[]>([]), [skillError, setSkillError] = useState('');
  const loadSkills = useCallback(async () => {
    try {setSkills(await rpc<Skill[]>('skills.list',{picker:true})); setSkillError('');}
    catch (reason) {setSkillError((reason as Error).message);}
  }, []);
  useEffect(() => { void loadSkills(); }, [loadSkills]);
  const availability = new Map(skills.map(skill => [skill.name, skill.enabled]));
  const missing = v.skill_names.filter(name => !availability.has(name));
  const unavailable = v.team && skills.length > 0 && !availability.get(manager);
  const instructions = v.team ? teamGuidance(v.team) : v.system_prompt;
  async function leave() {
    if (!busy && (!form.dirty || await confirm('保留编辑草稿？', '下次打开可以继续编辑。', ['继续编辑', '保留并返回']) === 1)) select(null);
  }
  async function save() {
    if (busy) return;
    const issue = v.team && teamIssue(v.team);
    if (issue) {setFailure(issue); return;}
    if (!v.name.trim() || !instructions.trim()) {setFailure('请填写名称和工作指引。'); return;}
    if (experts.some(expert => expert.name === v.name.trim() && expert.id !== item?.id && v.name.trim() !== item?.name)) {
      setFailure('这个名称已被使用，请换一个名称。'); return;
    }
    setBusy(true); setFailure('');
    try {
      const {team: _team, ...profile} = v;
      await rpc('experts.save', {value: {...profile, id: item?.id, name: v.name.trim(), system_prompt: instructions}});
      form.done();
      saved(v.name.trim() + (v.enabled ? ' 已保存，可在聊天中选择。' : ' 已保存，当前已停用。'));
    } catch (reason) {setFailure((reason as Error).message);} finally {setBusy(false);}
  }
  const title = v.team ? '专家团队' : '专家';
  return <div className="expert-page">
    <Heading title={item?.id ? '编辑' + title : '新建' + title} back={() => void leave()}/>
    <form className="detail-form" onSubmit={event => {event.preventDefault(); void save();}}>
      <fieldset className="form-grid" disabled={busy}>
        <Field label={v.team ? '团队名称' : '名称'}><input required value={v.name} onChange={event => change({name: event.target.value})}/></Field>
        <Field label="用途"><input value={v.description} placeholder="什么时候用" onChange={event => change({description: event.target.value})}/></Field>
        {v.team ? <TeamBuilder team={v.team} experts={experts} confirm={confirm} change={team => change({team})}/>
          : <Field label="工作指引" wide><textarea rows={9} required value={v.system_prompt} onChange={event => change({system_prompt: event.target.value})}/></Field>}
        {unavailable && <p className="wide error-text" role="alert">当前无法使用协作代理。仍可保存分工，请先在工具页检查协作代理，再使用团队。</p>}
        {skillError && <div className="wide"><ErrorState message={skillError} retry={loadSkills}/></div>}
        <details className="wide"><summary>指定可用工具 · {v.skill_names.length || '按当前对话设置'}{v.skill_names.length > 0 && ' 项'}</summary>
          <p className="muted">未指定工具时沿用当前对话权限。指定后仅使用勾选的工具和对话中另外选择的能力。</p>
          <div className="skill-picker">{[...skills, ...missing.map(name => ({name, display_name: name, enabled: false}))].map(skill => {
            const checked = v.skill_names.includes(skill.name);
            return <label key={skill.name} className={checked ? 'selected' : ''}>
              <input type="checkbox" checked={checked} disabled={Boolean(v.team && skill.name === manager && checked) || !checked && !skill.enabled}
                onChange={event => change({skill_names: event.target.checked ? [...v.skill_names, skill.name] : v.skill_names.filter(name => name !== skill.name)})}/>
              <span>{skill.display_name || skill.name}{!skill.enabled && ' · 不可用'}{v.team && skill.name === manager && ' · 团队必需'}</span>
            </label>;
          })}</div>
        </details>
        {v.team && <details className="wide"><summary>查看完整工作指引</summary><textarea readOnly rows={10} aria-label="完整工作指引" value={instructions}/></details>}
        <label className="check-line wide"><input type="checkbox" checked={v.enabled} onChange={event => change({enabled: event.target.checked})}/>在对话的专家列表中启用</label>
      </fieldset>
      {failure && <ErrorState message={failure}/>}
      <div className="form-actions"><button type="button" className="secondary" disabled={busy} onClick={() => void leave()}>返回</button>
        <button className="primary" disabled={busy}><Check size={16}/>{busy ? '正在保存…' : '保存' + title}</button></div>
    </form>
  </div>;
}

function TeamBuilder({team, experts, change, confirm}: {team: Team; experts: Expert[]; change: (value: Team) => void; confirm: Confirm}) {
  const {roles} = team;
  const candidates = experts.filter(item => item.enabled && !readTeam(item.system_prompt));
  function set(index: number, fields: Partial<Role>) {
    change({...team, roles: roles.map((role, i) => i === index ? {...role, ...fields} : role)});
  }
  function move(from: number, to: number) {
    const next = [...roles];
    next.splice(to, 0, ...next.splice(from, 1));
    change({...team, roles: next});
  }
  async function copy(index: number, id: string) {
    const source = candidates.find(expert => expert.id === id);
    if (!source) return;
    if ((roles[index].name || roles[index].duty) && await confirm('替换当前分工？', '这位成员的名称和分工将替换为所选专家的工作指引。', ['取消', '替换']) !== 1) return;
    set(index, {name: source.name, duty: source.system_prompt});
  }
  async function remove(index: number) {
    if ((roles[index].name || roles[index].duty) && await confirm('移除这位成员？', '只移除这份分工，原专家仍可单独使用。', ['取消', '移除']) !== 1) return;
    change({...team, roles: roles.filter((_, i) => i !== index)});
  }
  return <>
    <div className="wide expert-order"><strong>协作方式</strong><div className="segmented" role="group" aria-label="协作方式">
      {(['parallel', 'sequential'] as const).map(order => <button type="button" key={order} aria-pressed={team.order === order}
        className={team.order === order ? 'selected' : ''} onClick={() => change({...team, order})}>{order === 'parallel' ? '并行协作' : '依次协作'}</button>)}
    </div></div>
    <section className="wide expert-roles" aria-label="成员分工">
      <p className="muted">{team.order === 'parallel' ? '各自处理独立任务，最后汇总结果。' : '上一位的结果交给下一位，按列表顺序推进。'}可复制现有专家的指引，团队工具单独选择。</p>
      {roles.map((role, index) => <div className="expert-role" key={index}>
        <div className="expert-member">
          <span>{index + 1}</span>
          <input aria-label={'成员 ' + (index + 1) + ' 名称'} placeholder="角色名称" required value={role.name} onChange={event => set(index, {name: event.target.value})}/>
          {candidates.length > 0 && <select value="" aria-label={'成员 ' + (index + 1) + ' 复制专家'} onChange={event => void copy(index, event.target.value)}>
            <option value="">复制已有专家</option>{candidates.map(expert => <option key={expert.id} value={expert.id}>{expert.name}</option>)}
          </select>}
          <div className="resource-actions">
            <button type="button" className="icon-button" title="上移" aria-label={'上移成员 ' + (index + 1)} disabled={index === 0} onClick={() => move(index, index - 1)}><ArrowUp size={15}/></button>
            <button type="button" className="icon-button" title="下移" aria-label={'下移成员 ' + (index + 1)} disabled={index === roles.length - 1} onClick={() => move(index, index + 1)}><ArrowDown size={15}/></button>
            <button type="button" className="icon-button" title="移除" aria-label={'移除成员 ' + (index + 1)} disabled={roles.length <= 2} onClick={() => void remove(index)}><Trash2 size={15}/></button>
          </div>
        </div>
        <textarea rows={2} aria-label={'成员 ' + (index + 1) + ' 分工'} required value={role.duty} placeholder="负责什么，要交付什么" onChange={event => set(index, {duty: event.target.value})}/>
      </div>)}
      <button type="button" className="secondary" onClick={() => change({...team, roles: [...roles, newRole()]})}><Plus size={15}/>添加成员</button>
    </section>
    <Field label="团队要求" wide><textarea rows={2} value={team.goal} onChange={event => change({...team, goal: event.target.value})} placeholder="共同遵守的要求和最终交付格式（选填）"/></Field>
  </>;
}

function ShareMethod({item, back}: {item: Expert; back: () => void}) {
  const [method, setMethod] = useState<Method>({name: item.name, instructions: item.system_prompt});
  const [failure, setFailure] = useState(''), [status, setStatus] = useState('');
  function change(fields: Partial<Method>) {
    setMethod({...method, ...fields}); setFailure(''); setStatus('');
  }
  async function share(copy: boolean) {
    setFailure(''); setStatus('');
    try {
      const text = exportMethod(method);
      if (copy) {
        await rpc('clipboard.write', {text});
        setStatus('做法已复制。对方可以在「专家」中点「导入做法」粘贴。');
      } else {
        const anchor = document.createElement('a');
        const url = URL.createObjectURL(new Blob([text], {type: 'application/json'}));
        anchor.href = url; anchor.download = method.name.replace(/[\\/:*?"<>|]/g, '_').slice(0, 80) + '.cowork-expert.json';
        try {anchor.click();} finally {setTimeout(() => URL.revokeObjectURL(url), 30000);}
        setStatus('已发起下载。对方可以在「专家」中导入这份 JSON 文件。');
      }
    } catch (reason) {setFailure((reason as Error).message);}
  }
  return <div className="expert-page">
    <Heading title="分享做法" back={back}/>
    <div className="detail-form">
      <p className="muted">只分享下面两项。请删去工作指引中的私人资料和密钥。这里的改动不会修改原专家或团队。</p>
      <div className="form-grid">
        <Field label="名称" wide><input value={method.name} onChange={event => change({name: event.target.value})}/></Field>
        <Field label="工作指引" wide><textarea rows={12} value={method.instructions} onChange={event => change({instructions: event.target.value})}/></Field>
      </div>
      {failure && <ErrorState message={failure}/>}
      {status && <p role="status">{status}</p>}
      <div className="form-actions"><button className="secondary" onClick={() => void share(true)}><Copy size={15}/>复制做法</button>
        <button className="primary" onClick={() => void share(false)}><Download size={15}/>导出文件</button></div>
    </div>
  </div>;
}

function ImportMethod({select, experts, saved, confirm}: Props) {
  // An unreviewed paste may contain secrets. Keep the source in memory only.
  const [text, setText] = useHostField('experts:import-source', '');
  const [method, setMethod] = useState<Method | null>(null);
  const [busy, setBusy] = useState(false), [failure, setFailure] = useState('');
  const file = useRef<HTMLInputElement>(null);
  const team = method && readTeam(method.instructions);
  const matches = experts.filter(item => !item.builtin && item.name === method?.name && Boolean(team) === Boolean(readTeam(item.system_prompt)));
  const previous = matches.length === 1 ? matches[0] : undefined;
  const priorAccess = previous && ((previous.enabled ? '已启用' : '已停用') + ' · ' +
    (previous.skill_names.length ? '指定了 ' + previous.skill_names.length + ' 项工具' : '按对话设置使用工具'));
  function review(value: string) {
    setFailure('');
    try {setMethod(importMethod(value));}
    catch (reason) {setFailure((reason as Error).message);}
  }
  async function open(source: File) {
    setBusy(true); setFailure('');
    try {
      if (source.size > maxMethodBytes) throw Error('做法文件不能超过 256 KB。');
      const value = await source.text(); setText(value); review(value);
    } catch (reason) {setFailure((reason as Error).message);} finally {setBusy(false);}
  }
  async function save(update?: Expert) {
    if (!method || busy) return;
    if (update && await confirm('更新已有做法？', '仅替换「' + update.name + '」的工作指引，保留你的设置（' + priorAccess + '）。已有对话不会改写。', ['取消', '更新工作指引']) !== 1) return;
    setBusy(true); setFailure('');
    try {
      const current = await rpc<Expert[]>('experts.list');
      if (update && !sameFormValue(update, current.find(item => item.id === update.id))) {
        throw Error('这份做法已在其他地方修改或删除。请返回刷新后再对照，或另存为新副本。');
      }
      const value = update ? {...update, system_prompt: method.instructions} : {
        name: copyName(method.name, current), system_prompt: method.instructions, skill_names: team ? [manager] : [], enabled: false,
      };
      await rpc('experts.save', {value});
      setText('');
      saved(update ? '工作指引已更新。' : '已保存「' + value.name + '」。请在编辑中选择自己的工具并启用。');
    } catch (reason) {setFailure((reason as Error).message);} finally {setBusy(false);}
  }
  return <div className="expert-page">
    <Heading title="导入做法" back={() => select(null)}/>
    <div className="detail-form">
      {!method ? <>
        <p className="muted">导入同事分享的专家或团队做法，先查看工作指引，再决定是否保存。</p>
        <div className="form-grid"><Field label="粘贴做法" wide><textarea rows={8} disabled={busy} value={text} onChange={event => {setText(event.target.value); setFailure('');}}/></Field></div>
        <input ref={file} type="file" accept=".json,application/json" hidden onChange={event => {
          const source = event.target.files?.[0]; event.target.value = ''; if (source) void open(source);
        }}/>
        <div className="form-actions">
          <button className="secondary" disabled={busy} onClick={() => file.current?.click()}><Upload size={15}/>选择 JSON 文件</button>
          <button className="primary" disabled={busy || !text.trim()} onClick={() => review(text)}>查看做法</button>
        </div>
      </> : <>
        <h3>{method.name}</h3>
        <p className="muted">{team ? '专家团队 · ' + team.roles.length + ' 位成员' : '专家'} · 新副本默认停用，请自行配置需要的工具。</p>
        <div className="form-grid">
          <Field label="收到的工作指引" wide><textarea rows={10} readOnly value={method.instructions}/></Field>
          {previous && <details className="wide"><summary>对照我的工作指引 · {priorAccess}</summary>
            <textarea aria-label="我的工作指引" rows={8} readOnly value={previous.system_prompt}/></details>}
        </div>
        <div className="form-actions">
          <button className="secondary" disabled={busy} onClick={() => {setMethod(null); setFailure('');}}>重新选择</button>
          {previous && <button className="secondary" disabled={busy || previous.system_prompt === method.instructions} onClick={() => void save(previous)}>更新我的版本</button>}
          <button className="primary" disabled={busy} onClick={() => void save()}>另存为新副本</button>
        </div>
      </>}
      {failure && <ErrorState message={failure}/>}
    </div>
  </div>;
}
