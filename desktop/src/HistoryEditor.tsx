import { useEffect, useRef, useState } from 'react';
import { Plus, Puzzle } from 'lucide-react';
import type { Attachment } from './types';
import { isLongPaste, receiveAttachments, receivePastedText } from './attachments';
import DraftAttachmentChip from './DraftAttachmentChip';

export default function HistoryEditor({ conversationId, prepared, onClose, onSaved, onError, openFile, submit }: {
  conversationId: string; prepared: any; onClose: () => void; onSaved: (result: any) => void; onError: (message: string) => void;
  openFile: (path: string) => void;
  submit: (value: {text: string; attachments: Attachment[]}) => Promise<any>;
}) {
  const key = `cowork-history-edit:${conversationId}:${prepared.message.id}`;
  const skills: string[] = prepared.message.meta?.ui_context?.skills || [];
  const [draft, setDraft] = useState<{text: string; attachments: Attachment[]}>(() => {
    const fallback = {text: prepared.message.meta?.display_content ?? prepared.message.content ?? '', attachments: prepared.message.meta?.desktop_attachments || (prepared.message.meta?.user_added_files || []).map((path: string) => ({path, name: path.split(/[\\/]/).pop(), size: 0}))};
    const saved = localStorage.getItem(key); if (!saved) return fallback;
    try { const value = JSON.parse(saved); return typeof value?.text === 'string' && Array.isArray(value.attachments) ? value : {...fallback, text: saved}; } catch { return {...fallback, text: saved}; }
  });
  const input = useRef<HTMLTextAreaElement>(null);
  const latest = useRef(draft); latest.current = draft;
  const [busy, setBusy] = useState(false), [failure, setFailure] = useState('');
  useEffect(() => { try {localStorage.setItem(key, JSON.stringify(draft));} catch {setFailure('编辑内容尚未写入本机缓存，请保存或复制当前内容。');} }, [key, draft]);
  function add(files: Attachment[]) { setDraft(previous => ({...previous, attachments: [...previous.attachments, ...files.filter(file => !previous.attachments.some(old => old.path === file.path))]})); }
  async function save() {
    setBusy(true); setFailure('');
    try { const result = await submit(draft); localStorage.removeItem(key); onSaved(result); }
    catch (failure) {setFailure((failure as Error).message);} finally {setBusy(false);}
  }
  return <section className="inline-history-editor" aria-label="编辑已发送消息" onDragOver={event => event.preventDefault()} onDrop={event => {event.preventDefault(); void receiveAttachments(conversationId, [...event.dataTransfer.files]).then(add).catch(failure => onError(failure.message));}}>
    {(skills.length > 0 || draft.attachments.length > 0) && <div className="message-contexts">{skills.map(name => <span className="context-chip" key={'skill:' + name}><Puzzle size={13}/><span title={name}>{name}</span></span>)}{draft.attachments.map(file => <DraftAttachmentChip key={file.path} file={file} cid={conversationId} draft={draft} input={input}
      change={setDraft} open={openFile} disabled={busy} error={onError} remove={() => setDraft({...draft, attachments: draft.attachments.filter(item => item.path !== file.path)})}/>)}</div>}
    <textarea ref={input} onFocus={event => {event.currentTarget.dataset.cursorOwner = conversationId;}} aria-label="编辑消息内容" autoFocus rows={1} value={draft.text} onChange={event => setDraft({...draft, text: event.target.value})} disabled={busy} onKeyDown={event => {if (event.key === 'Escape' && !busy) onClose();}} onPaste={event => {
      const files = [...event.clipboardData.files], value = event.clipboardData.getData('text/plain');
      if (files.length) {event.preventDefault(); void receiveAttachments(conversationId, files).then(add).catch(failure => onError(failure.message));}
      else if (isLongPaste(value)) {event.preventDefault(); void receivePastedText(conversationId, value).then(add).catch(failure => {setDraft({...latest.current, text: latest.current.text + value}); onError('文字附件未保存，原文已保留在编辑区。' + failure.message);});}
    }}/>
    {failure && <p role="alert" className="error-text">{failure}</p>}
    <footer className="history-editor-footer">
      <button className="icon-button" type="button" title="添加附件" aria-label="添加附件" disabled={busy} onClick={() => void window.cowork.call<Attachment[]>('dialog.attach', {conversation_id: conversationId}).then(add).catch(failure => onError(failure.message))}><Plus size={17}/></button>
      <div className="button-row history-editor-actions">
        <button className="toolbar-button" type="button" disabled={busy} onClick={onClose}>取消</button>
        <button className="primary" type="button" disabled={busy || !draft.text.trim() && !draft.attachments.length} onClick={() => void save()}>{busy ? '正在提交…' : '保存并重新回答'}</button>
      </div>
    </footer>
  </section>;
}
