// Only fixed section names may reach GA. Tab titles, nested paths and query
// parameters can contain task titles, project paths or other workspace data.
const sections = new Map([
  ['/tasks', 'Tasks'],
  ['/projects', 'Projects'],
  ['/code', 'Code'],
  ['/chats', 'Chats'],
  ['/chat', 'Chats'],
  ['/remote-chat', 'Chats'],
  ['/desktop', 'Desktop'],
  ['/files', 'Files'],
  ['/settings', 'Settings'],
  ['/agents', 'Agents'],
  ['/apps', 'Apps'],
  ['/tools', 'Tools'],
  ['/browser', 'Browser'],
  ['/containers', 'Containers'],
  ['/terminal', 'Terminal'],
  ['/download', 'Download'],
  ['/security', 'Security'],
  ['/blog', 'Blog'],
  ['/docs', 'Docs'],
  ['/privacy', 'Privacy'],
  ['/terms', 'Terms'],
  ['/oauth', 'Sign in'],
  ['/auth', 'Sign in'],
  ['/mobile', 'Mobile'],
  ['/subscription-success', 'Subscription success'],
  ['/subscription-cancelled', 'Subscription cancelled'],
]);

export function analyticsPage(route: string, root: 'Console' | 'Home' = 'Console') {
  const path = route.match(/^\/[^/?#]+/)?.[0] ?? '/';
  const title = sections.get(path);
  return title
    ? { page_title: title, page_path: path }
    : { page_title: root, page_path: '/' };
}
