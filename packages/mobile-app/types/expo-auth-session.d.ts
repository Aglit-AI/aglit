import 'expo-auth-session';

declare module 'expo-auth-session' {
  interface AuthRequestPromptOptions {
    useProxy?: boolean;
    projectNameForProxy?: string;
  }
}
