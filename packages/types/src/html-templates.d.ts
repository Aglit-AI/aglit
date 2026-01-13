/**
 * Standardized HTML Templates for Enterprise Desktop
 *
 * Provides consistent branding and styling for success/error pages
 * across OAuth, subscription, and other workflows.
 */
export interface SuccessPageOptions {
  title: string;
  heading: string;
  message: string;
  closeMessage?: string;
  icon?: 'checkmark' | 'star' | 'shield';
  redirectUrl?: string;
  customScript?: string;
}
/**
 * Generate a standardized success page with Enterprise Desktop branding
 */
export declare function generateSuccessPage(options: SuccessPageOptions): string;
/**
 * Pre-configured templates for common use cases
 */
export declare const SuccessTemplates: {
  oauth: (code: string, state: string) => string;
  subscription: (plan: string) => string;
  payment: (amount: string) => string;
};
