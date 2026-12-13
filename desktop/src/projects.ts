import type {Conversation, ProjectRecord} from './types';

export const pathKey = (path: string) => /^[a-z]:|\\/i.test(path)
  ? path.replace(/\\/g, '/').toLowerCase().replace(/\/+$/, '') : path.replace(/\/+$/, '');

/** Use just enough of the path to distinguish names in the same view. */
export function folderLabel(path: string, paths: string[]) {
  const parts = (value: string) => value.split(/[\\/]/).filter(Boolean);
  const names = parts(path);
  for (let length = 1; length <= names.length; length++) {
    const suffix = parts(pathKey(path)).slice(-length).join('/');
    if (!paths.some(other => pathKey(other) !== pathKey(path) && parts(pathKey(other)).slice(-length).join('/') === suffix)) {
      return names.slice(-length).join('/');
    }
  }
  return path;
}

export const chatWorkspace = ({meta}: Conversation) => meta.team_space_required || meta.workspace_source === 'team_space'
  ? '' : pathKey(meta.workbench_project_path || (meta.workspace_source === 'chat' ? '' : meta.workspace_dir || meta.workspace_path || ''));

export function appChatMatches(row:Conversation,project?:ProjectRecord,appId?:string,legacyId?:string) {
  const meta=row.meta;
  return !!meta&&!meta.creation_session&&!meta.archived&&!meta.team_space_required&&meta.workspace_source!=='team_space'
    &&!['schedule_only','workspace_only'].includes(meta.sidebar_visibility)
    &&(project?chatWorkspace(row)===pathKey(project.path):meta.workspace_source==='chat'&&!chatWorkspace(row)
      &&(meta.workbench_app_id?meta.workbench_app_id===appId:row.id===legacyId));
}

export const projectPaths = (project: ProjectRecord) => [project.path, ...(project.previous_paths || [])];

// A project keeps its choice across moves. Existing chats retain the original folder snapshot.
export const appScope = (project?:ProjectRecord) => project ?
  JSON.stringify([project.path,...project.workspace_roots||[]].map(pathKey)) : '';

export const projectLayoutPath = (project: ProjectRecord) => project.previous_paths?.[0] || project.path;
