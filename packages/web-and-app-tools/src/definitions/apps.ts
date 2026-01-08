export type AppDefinition = {
  id: string;
  name: string;
  appId?: string;
  category: string;
};

export const APP_DEFINITIONS: AppDefinition[] = [
  {
    id: 'app',
    name: 'App',
    category: 'View',
  },
];
