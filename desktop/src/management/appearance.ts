import {useCallback, useEffect, useRef, useState} from 'react';
import {rpc} from '../managementApi';

type Swatch = {bg_main:string; bg_sidebar:string; primary:string};
export type AppearanceTheme = {
  id:string; name:string; builtin?:boolean; description?:string;
  swatches?: {light:Swatch; dark:Swatch};
  overrides?: {density?:string; font_scale?:number; tokens?:Partial<Swatch>};
};
export type AppearanceInventory = {
  active: string;
  themes: AppearanceTheme[];
  appearance: { mode: string; reading: Record<string, string | number> };
};
export type AppearancePatch = {mode?: string; reading?: Record<string, string | number | null>};

export function readingScales(value: AppearanceInventory) {
  const defaults = value.themes.find(theme => theme.id === value.active)?.overrides;
  const scale = Number(value.appearance.reading.font_scale ?? defaults?.font_scale ?? 1);
  const scales = Array.from(new Set([.9,1,1.1,1.2,1.3,1.5,scale])).sort((a,b)=>a-b);
  return {scale, scales};
}

export function useAppearanceInventory(enabled = true) {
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
    if (!enabled) { setValue(null); setFailure(''); return; }
    mounted.current = true;
    void load();
    const off = window.cowork.onEvents(events => {
      if (events.some(e => e.event === 'appearance_changed')) void load();
    });
    return () => { mounted.current = false; generation.current++; off(); };
  }, [enabled, load]);
  function save(method: 'themes.appearance' | 'themes.activate', params: {patch: AppearancePatch} | {id:string}) {
    // A read started before this write must not overwrite its receipt. Later
    // appearance_changed events still get their own read after the queue drains.
    const request = ++generation.current;
    const task = queue.current.then(() => rpc<AppearanceInventory>(method, params));
    queue.current = task.then(() => {}, () => {});
    return task.then(data => {
      if (request === generation.current) { setValue(data); setFailure(''); }
    });
  }
  return {value, failure, load, write: (patch: AppearancePatch) => save('themes.appearance', {patch}),
    activate: (id:string) => save('themes.activate', {id})};
}
