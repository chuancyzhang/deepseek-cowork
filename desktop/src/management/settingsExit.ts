import { createContext, useContext, useLayoutEffect, useRef } from 'react';
export type ExitCheck = () => Promise<boolean>;
export const SettingsExitContext = createContext<React.MutableRefObject<ExitCheck | null> | null>(null);

export function useSettingsExit(check: ExitCheck) {
  const slot = useContext(SettingsExitContext);
  const current = useRef(check);
  current.current = check;
  useLayoutEffect(() => {
    if (!slot) return;
    slot.current = () => current.current();
    return () => { slot.current = null; };
  }, [slot]);
  return check;
}
