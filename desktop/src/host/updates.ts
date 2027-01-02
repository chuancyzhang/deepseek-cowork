import type {HostStore} from './store';

export type UpdateState = {
  revision:string; phase:string; message:string; error:string; percent:number; busy:boolean;
  current_version:string; version:string; ready:boolean; can_install:boolean; notice:boolean;
  identity:string; source:string; reinstall:boolean; notes:string; packaged:boolean; local_manifest_verified:boolean;
  install?:{id:string;phase:string;error:string}|null; can_cancel_install?:boolean;
  sidebarError?:boolean;
  enterprise?:boolean; test_id?:string;
  updated_version?:string;
  package_kind?:'full'|'incremental'|''; package_size?:number; offer_full?:boolean;
  recovery_message?:string;
  interrupted_ids?:string[];
  last_install_result?:{phase:string;error?:string}|null;
};

export function receiveUpdate(store:HostStore, value:UpdateState) {
  const previous=store.get<UpdateState|null>('updates',null);
  if(previous && BigInt(previous.revision)>BigInt(value.revision))return;
  const manual = store.get('updates:manualCheck',false);
  const sidebarError = value.phase === 'error' && (previous?.phase === 'error' && previous.sidebarError ||
    previous?.phase === 'downloading' || previous?.phase === 'validating' || manual);
  if (!value.busy) store.set('updates:manualCheck',false);
  store.set('updates',{...value,sidebarError:Boolean(sidebarError)});
}

export function footerUpdate(state:UpdateState|null) {
  if (!state) return null;
  if (state.recovery_message) return 'recovery';
  switch (state.install?.phase) {
    case 'cleanup_failed': return 'cleanupFailed';
    case 'failed': return 'installFailed';
    case 'preparing': case 'ready': return 'preparing';
    case 'cancelling': return 'cancelling';
    case 'committing': return 'committing';
  }
  if (state.busy && state.phase === 'downloading') return 'download';
  if (state.busy && state.phase === 'validating') return 'validate';
  if (state.notice && state.ready && state.can_install) return 'ready';
  return state.sidebarError ? 'failed' : null;
}

export type FooterUpdate = NonNullable<ReturnType<typeof footerUpdate>>;
