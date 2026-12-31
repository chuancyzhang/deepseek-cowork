import {useEffect, useState} from 'react';
import {ChevronDown, ChevronRight, FileText, Folder} from 'lucide-react';

type Entry = {name: string; path: string; directory: boolean};
type Props = {cid: string; path: string; name: string; primary?: boolean; unavailable?: boolean;
  expandedFolders: Record<string, boolean>; toggleFolder: (path: string, expanded: boolean) => void;
  query: string; revision: unknown; openFile: (path: string) => Promise<void>};

export default function WorkspaceFolder({cid, path, name, primary, unavailable, expandedFolders, toggleFolder, query, revision, openFile}: Props) {
  const expanded = expandedFolders[path] ?? Boolean(primary);
  const [retry, setRetry] = useState(0);
  const [entries, setEntries] = useState<Entry[] | null>(null), [error, setError] = useState('');
  useEffect(() => {
    if (!expanded || unavailable) return;
    let current = true;
    setError('');
    window.cowork.call<{files: Entry[]}>('workspace.list', {conversation_id: cid, path})
      .then(value => {if (current) setEntries(value.files);})
      .catch(failure => {if (current) {setEntries(null); setError(failure.message);}});
    return () => {current = false;};
  }, [cid, path, expanded, unavailable, retry, revision]);
  return <div className="workspace-folder">
    <button className="file-row" title={path} aria-expanded={expanded} disabled={unavailable} onClick={() => toggleFolder(path, !expanded)}>
      {expanded ? <ChevronDown size={13}/> : <ChevronRight size={13}/>}<Folder size={15}/>
      <span>{name}</span>{primary && <small>主文件夹</small>}{unavailable && <small>不可用</small>}
    </button>
    {expanded && !unavailable && <div className="workspace-folder-children">
      {error ? <div className="inline-error" role="alert">{error}<button onClick={() => setRetry(retry + 1)}>重试</button></div> :
        entries === null ? <small>正在读取…</small> : !entries.length ? <small>空文件夹</small> :
        entries.filter(entry => entry.directory || entry.name.toLocaleLowerCase().includes(query.toLocaleLowerCase())).map(entry => entry.directory
          ? <WorkspaceFolder key={entry.path} cid={cid} path={entry.path} name={entry.name} expandedFolders={expandedFolders} toggleFolder={toggleFolder} query={query} revision={revision} openFile={openFile}/>
          : <button className="file-row" key={entry.path} title={entry.path} onClick={() => void openFile(entry.path)}><FileText size={15}/><span>{entry.name}</span></button>)}
    </div>}
  </div>;
}
