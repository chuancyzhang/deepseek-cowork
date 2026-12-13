import type {HostStore} from './host/store';
import {pathKey, projectPaths} from './projects';
import type {ProjectRecord} from './types';

export type ReusableTask = {
  id: string; revision: number; name: string; prompt: string; description?: string;
  model_id?: string; reusable?: boolean; requires_files?: boolean; skill_names?: string[]; updated_at?: number;
  execution_mode?: 'workspace' | 'chat'; workspace_dir?: string;
  schedule?: {model_id?: string; enabled: boolean; prompt_mode?: string} | null;
  configuration_issues?: {reason: string}[];
};
export type TaskTemplate = Pick<ReusableTask, 'name' | 'prompt' | 'requires_files'>;
export type TaskDialogRequest =
  | {kind: 'answer'; conversation_id: string; message_id: string}
  | {kind: 'save'; template: TaskTemplate; project?: ProjectRecord | null}
  | {kind: 'run'; task: ReusableTask; project?: ProjectRecord | null};

export function taskInProject(task: Pick<ReusableTask, 'workspace_dir'>, project?: ProjectRecord | null) {
  return !task.workspace_dir || Boolean(project && projectPaths(project).some(path => pathKey(path) === pathKey(task.workspace_dir!)));
}

export function openReusableTask(host: HostStore, input: ReusableTask | TaskTemplate, project?: ProjectRecord | null) {
  host.set<TaskDialogRequest>('reusableTask:dialog', 'id' in input
    ? {kind: 'run', task: input, project}
    : {kind: 'save', template: input, project});
}

export function saveAnswerTask(host: HostStore, conversation_id: string, message_id: string) {
  host.set<TaskDialogRequest>('reusableTask:dialog', {kind: 'answer', conversation_id, message_id});
}
