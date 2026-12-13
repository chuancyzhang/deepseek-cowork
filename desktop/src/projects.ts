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

export const chatWorkspace = ({meta}: Conversation) => meta.team_space_required || ['chat', 'team_space'].includes(meta.workspace_source)
  ? '' : pathKey(meta.workspace_dir || meta.workspace_path || '');

export const projectPaths = (project: ProjectRecord) => [project.path, ...(project.previous_paths || [])];

// A project keeps its choice across moves. Existing chats retain the original folder snapshot.
export const appScope = (project?:ProjectRecord) => project ?
  JSON.stringify([project.path,...project.workspace_roots||[]].map(pathKey)) : '';

export const projectLayoutPath = (project: ProjectRecord) => project.previous_paths?.[0] || project.path;
