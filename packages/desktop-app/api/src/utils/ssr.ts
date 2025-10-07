import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

/**
 * Server-side rendering utility for React components
 */
export class SSRRenderer {
  /**
   * Renders a React component to static HTML string with DOCTYPE
   * @param component - React component to render
   * @returns Complete HTML document string
   */
  static renderToHtml(component: React.ReactElement): string {
    try {
      const htmlContent = renderToStaticMarkup(component);

      // Ensure the HTML starts with DOCTYPE if not already present
      if (!htmlContent.trim().toLowerCase().startsWith('<!doctype')) {
        return `<!DOCTYPE html>\n${htmlContent}`;
      }

      return htmlContent;
    } catch (error) {
      console.error('❌ [SSR] Failed to render React component:', error);
      throw new Error(`Server-side rendering failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  /**
   * Renders a React component to static HTML fragment (without DOCTYPE)
   * @param component - React component to render
   * @returns HTML fragment string
   */
  static renderToFragment(component: React.ReactElement): string {
    try {
      return renderToStaticMarkup(component);
    } catch (error) {
      console.error('❌ [SSR] Failed to render React fragment:', error);
      throw new Error(`Server-side rendering failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
}

/**
 * Convenience function for rendering React components to HTML
 * @param component - React component to render
 * @returns Complete HTML document string
 */
export function renderToHtml(component: React.ReactElement): string {
  return SSRRenderer.renderToHtml(component);
}

/**
 * Convenience function for rendering React components to HTML fragments
 * @param component - React component to render
 * @returns HTML fragment string
 */
export function renderToFragment(component: React.ReactElement): string {
  return SSRRenderer.renderToFragment(component);
}