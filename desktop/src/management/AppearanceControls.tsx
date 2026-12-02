import { useCallback, useEffect, useRef, useState } from 'react';
import { ErrorState } from '../Management';
import { rpc } from '../managementApi';

export type AppearanceInventory = {
  active: string;
  themes: { id: string; name: string; builtin?: boolean; description?: string; overrides?: {density?:string; font_scale?:number} }[];
  appearance: { mode: string; reading: Record<string, string | number> };
};
type Patch = { mode?: string; reading?: Record<string, string | number | null> };

export function useAppearanceInventory() {
  const [value, setValue] = useState<AppearanceInventory | null>(null);
  const [failure, setFailure] = useState('');
  const generation = useRef(0);
  const mounted = useRef(false);
  const queue = useRef(Promise.resolve());
  const load = useCallback(async () => {
    if (!mounted.current) return;
    const request = ++generation.current;
    try {
      await queue.current;
      if (request !== generation.current) return;
      const data = await rpc<AppearanceInventory>('themes.list');
      if (request === generation.current) { setValue(data); setFailure(''); }
    } catch (error) { if (request === generation.current) setFailure((error as Error).message); }
  }, []);
  useEffect(() => {
    mounted.current = true;
    void load();
    const off = window.cowork.onEvents(events => {
      if (events.some(e => e.event === 'appearance_changed')) void load();
    });
    return () => { mounted.current = false; generation.current++; off(); };
  }, [load]);
  function write(patch: Patch) {
    const task = queue.current.then(() => rpc('themes.appearance', {patch}));
    queue.current = task.then(() => {}, () => {});
    return task;
  }
  return {value, failure, load, write};
}

const modes = [['system','跟随系统'], ['light','浅色'], ['dark','深色']];
const densities = [['comfortable','舒适'], ['standard','标准'], ['compact','紧凑']];
export function AppearanceControls({value, write}: {
  value: AppearanceInventory; write: (patch: Patch) => Promise<unknown>;
}) {
  const [fonts, setFonts] = useState<string[] | null>(null);
  const [fontError, setFontError] = useState('');
  const [loadingFonts, setLoadingFonts] = useState(false);
  const [errors, setErrors] = useState<Record<string, {message: string; patch: Patch}>>({});
  const reading = value.appearance.reading;
  const defaults = value.themes.find(theme => theme.id === value.active)?.overrides;
  const scale = Number(reading.font_scale ?? defaults?.font_scale ?? 1);
  const scales = Array.from(new Set([.9,1,1.1,1.2,1.3,1.5,scale])).sort((a,b)=>a-b);
  async function loadFonts() {
    if (loadingFonts) return;
    setLoadingFonts(true);
    setFontError('');
    try { setFonts(await rpc('themes.fonts')); }
    catch (error) { setFontError((error as Error).message); }
    finally { setLoadingFonts(false); }
  }
  async function change(key: string, patch: Patch) {
    try {
      await write(patch);
      setErrors(previous => { const next = {...previous}; delete next[key]; return next; });
    } catch (error) {
      setErrors(previous => ({...previous, [key]: {message: (error as Error).message, patch}}));
    }
  }
  function row(key: string, label: string, control: React.ReactNode) {
    return <div key={key} data-setting-anchor={key} className="appearance-setting">
      <div className="appearance-setting-line"><span>{label}</span>{control}</div>
      {errors[key] && <ErrorState message={errors[key].message} retry={() => void change(key, errors[key].patch)}/>}
    </div>;
  }
  function segments(key: string, label: string, items: string[][], current: string) {
    return row(key, label, <div className="segmented" role="group" aria-label={label}>{items.map(([id,name]) =>
      <button key={id} aria-pressed={id===current} className={id===current?'selected':''}
        onClick={() => void change(key, key==='mode'?{mode:id}:{reading:{[key]:id}})}>{name}</button>
    )}</div>);
  }
  return <div className="appearance-controls">
    {segments('mode','明暗模式',modes,value.appearance.mode)}
    {row('font_scale','字号缩放', <select aria-label="字号缩放" value={scale}
      onChange={e => void change('font_scale',{reading:{font_scale:Number(e.target.value)}})}>
      {scales.map(scale => <option key={scale} value={scale}>{Math.round(scale*100)}%</option>)}</select>)}
    {segments('density','界面密度',densities,String(reading.density || defaults?.density || 'standard'))}
    <details onToggle={e => { if (e.currentTarget.open && !fonts && !fontError) void loadFonts(); }}>
      <summary>字体设置</summary>
      {loadingFonts && <p className="muted" role="status">正在读取字体…</p>}
      {fontError && <ErrorState message={fontError} retry={() => void loadFonts()}/>}
      {[['font_family','界面字体'],['mono_font_family','代码字体']].map(([key,label]) => row(key,label,
        <select aria-label={label} aria-busy={loadingFonts} value={reading[key] || ''} onChange={e => void change(key,{reading:{[key]:e.target.value || null}})}>
          <option value="">使用主题字体</option>
          {Array.from(new Set([String(reading[key] || ''),...(fonts || [])])).filter(Boolean).map(font => <option key={font}>{font}</option>)}
        </select>))}
    </details>
  </div>;
}
