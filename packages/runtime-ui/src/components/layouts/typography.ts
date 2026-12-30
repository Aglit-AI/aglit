export const uiText = {
  caption: 'text-xs',
  control: 'text-[0.8125rem] leading-[1.125rem]',
  body: 'text-sm',
  heading: 'text-base',
  title: 'text-lg',
} as const;

// Helper function to combine classes
export function cn(...classes: (string | undefined | false)[]): string {
  return classes.filter(Boolean).join(' ');
}
