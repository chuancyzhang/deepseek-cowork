import {chatWorkspace, pathKey, projectLayoutPath, projectPaths} from './projects.ts';
import type {Conversation, ProjectRecord} from './types';

export const homeModules = {
  tasks: '常用任务', recent: '最近聊天', pinned: '置顶聊天',
  actions: '快捷能力', shortcuts: '常用入口', projects: '项目',
};
export type ModuleId = keyof typeof homeModules;
export const tones = {neutral: '灰白', forest: '松石绿', ocean: '靛蓝', sunset: '杏桃'};
export const arrangements = {cards: '卡片', compact: '紧凑', list: '单列'};
export type HomeLayout = {
  title: string; tone: keyof typeof tones; layout: keyof typeof arrangements; modules: ModuleId[];
};
export type LayoutHistory = {revision: number; value: {at: number; layout: HomeLayout}[]};
export const original: HomeLayout = {title: '', tone: 'neutral', layout: 'cards', modules: []};
export const presets: Record<string, HomeLayout> = {
  对话优先: original,
  处理任务: {title: '今天，先做哪件事？', tone: 'forest', layout: 'cards', modules: ['tasks','recent','shortcuts']},
  项目跟进: {title: '继续手头的项目', tone: 'ocean', layout: 'compact', modules: ['pinned','projects','recent']},
  创作空间: {title: '今天想创造什么？', tone: 'sunset', layout: 'cards', modules: ['actions','tasks','shortcuts']},
};

export function homeScope(current: Conversation | null, projects: ProjectRecord[]) {
  const path = current ? chatWorkspace(current) : '';
  const project = path ? projects.find(p => projectPaths(p).some(candidate => pathKey(candidate) === path)) : undefined;
  return {
    project,
    scope: path ? 'project:' + (project ? pathKey(projectLayoutPath(project)) : path) : 'personal',
    name: project?.name || (path ? path.split('/').at(-1) : '') || '独立聊天',
  };
}

export function homeChats(chats: Conversation[], projects: ProjectRecord[], scope: string, currentId?: string) {
  return Array.from(new Map(chats.map(chat => [chat.id, chat])).values())
    .filter(chat => {
      if (chat.id === currentId || chat.has_content === false || chat.meta.archived ||
        chat.meta.team_space_required || chat.meta.sidebar_visibility === 'schedule_only' ||
        chat.meta.workspace_source === 'team_space' || chat.meta.creation_source_id || chat.meta.creation_session) return false;
      const binding = homeScope(chat, projects);
      return binding.scope === scope && !binding.project?.archived && !binding.project?.hidden;
    })
    .sort((a,b) => b.updated_at - a.updated_at);
}

export function moveModule(list: ModuleId[], id: ModuleId, delta: -1 | 1): ModuleId[] {
  const index = list.indexOf(id), target = index + delta;
  if (index < 0 || target < 0 || target >= list.length) return list;
  const next = list.slice();
  [next[target], next[index]] = [next[index], next[target]];
  return next;
}
