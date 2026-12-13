import {useEffect, useRef, useState} from 'react';
import {Check, Folder, FolderPlus, X} from 'lucide-react';
import Dialog from './Dialog';
import type {ProjectRecord} from './types';
import {folderLabel, pathKey} from './projects';

export default function ProjectDialog({root, project, onClose, onSave, confirm, children, submitLabel}: {
  children?:React.ReactNode;submitLabel?:string;root?: string; project?: ProjectRecord; onClose: () => void; onSave: (name: string, path: string, roots: string[]) => Promise<void>;
  confirm: (title: string, detail: string, choices: string[]) => Promise<number>;
}) {
  const original = project?.workspace_roots || (project ? [project.path] : []);
  const [name, setName] = useState(project?.name || '');
  const [folders, setFolders] = useState(original);
  const [primary, setPrimary] = useState(project?.path || '');
  const [busy, setBusy] = useState<'folder' | 'save' | null>(null);
  const [error, setError] = useState('');
  const nameInput = useRef<HTMLInputElement>(null);
  useEffect(() => {nameInput.current?.focus();}, []);
  const dirty = project && (name !== project.name || primary !== project.path || JSON.stringify(folders) !== JSON.stringify(original));
  const rowError = folders.find(path => error.endsWith('不可用：' + path));
  async function close() {
    if (busy) return;
    if (dirty && await confirm('放弃项目修改？', '项目名称或工作目录的修改尚未保存。', ['继续编辑', '放弃修改']) !== 1) return;
    onClose();
  }
  async function choose(replace?: string) {
    setBusy('folder');
    try {
      const args = {default_path: replace || primary || undefined};
      const selected = replace
        ? [await window.cowork.call<string | null>('dialog.workspace', args)].filter((p): p is string => !!p)
        : await window.cowork.call<string[]>('dialog.workspace', {...args, multiple:true});
      if (!selected.length) return;
      const values = replace ? folders.map(path => path === replace ? selected[0] : path) : [...folders, ...selected];
      const seen = new Set<string>();
      const next = values.filter(path => {const key = pathKey(path); if (seen.has(key)) return false; seen.add(key); return true;});
      const main = replace === primary ? selected[0] : primary;
      setPrimary(next.find(p => pathKey(p) === pathKey(main)) || next[0]);
      setFolders(next);
      if (!project && !name.trim()) setName(folderLabel(selected[0], []));
      setError('');
    } catch (failure) {setError((failure as Error).message);}
    finally {setBusy(null);}
  }
  function remove(path: string) {
    const next = folders.filter(folder => folder !== path);
    setFolders(next);
    if (path === primary) setPrimary(next[0] || '');
    setError('');
  }
  async function save() {
    if (!name.trim() || busy) return;
    setBusy('save'); setError('');
    try {await onSave(name.trim(), primary, folders);}
    catch (failure) {setError((failure as Error).message); setBusy(null);}
  }
  return <Dialog title={project ? '编辑项目' : '新建项目'} className="project-dialog" onClose={() => void close()}>
    <form onSubmit={event => {event.preventDefault(); void save();}}>
      <label>项目名称<input ref={nameInput} required maxLength={60} value={name} readOnly={!!busy} placeholder="输入项目名称"
        onChange={event => {
          setName(event.target.value);
          if (!rowError && (error.includes('项目名称') || error.startsWith('默认位置已有同名文件夹'))) setError('');
        }}/></label>
      <div className="project-directory">
        <div className="project-folder-heading"><strong>工作区文件夹</strong>{folders.length > 0 && <small>{folders.length} 个</small>}</div>
        <div className="project-folder-list">
          {folders.map(path => <div key={path} className="project-directory-row">
            <Folder size={16}/><div><strong>{folderLabel(path, folders)}</strong><small>{path}</small>
              {rowError === path && <span className="error-text" role="alert">无法访问此文件夹</span>}</div>
            <div className="project-row-actions">
              {path === primary ? <span><Check size={13}/> 主文件夹</span> : <button type="button" disabled={!!busy} onClick={() => setPrimary(path)}>设为主文件夹</button>}
              {(rowError === path || project && folders.length === 1) && <button type="button" disabled={!!busy} onClick={() => void choose(path)}>{rowError === path ? '重选' : '更换…'}</button>}
              {(!project || folders.length > 1) && <button type="button" aria-label={'移除 ' + path} disabled={!!busy} onClick={() => remove(path)}><X size={14}/></button>}
            </div></div>)}
          {!folders.length && <div className="project-empty">创建时自动生成项目专属文件夹。{root && <small>{root}{root.includes('\\') ? '\\' : '/'}{name.trim() || '项目名称'}</small>}</div>}
          <button className="project-folder-add" type="button" disabled={!!busy} onClick={() => void choose()}><FolderPlus size={15}/>添加文件夹…</button>
        </div>
        {primary && <small>新聊天和终端从 {folderLabel(primary, folders)} 开始。{project && '修改仅影响新聊天。'}</small>}
      </div>
      {children}
      {error && !rowError && <p className="error-text" role="alert">{error}</p>}
      <div className="button-row project-dialog-actions"><button className="secondary" type="button" disabled={!!busy} onClick={() => void close()}>取消</button>
        <button className="primary" type="submit" disabled={!!busy || !name.trim()}>{busy === 'save' ? '正在保存…' : submitLabel || (project ? '保存' : '创建项目')}</button></div>
    </form>
  </Dialog>;
}
