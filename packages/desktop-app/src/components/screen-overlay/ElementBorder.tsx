/**
 * ElementBorder
 *
 * Animated border component that highlights screen elements
 * the AI is interacting with.
 */
import { useEffect, useState } from 'react';

interface ElementBorderProps {
  x: number;
  y: number;
  width: number;
  height: number;
  action?: 'view' | 'click' | 'type';
  toolName?: string;
}

export function ElementBorder({
  x,
  y,
  width,
  height,
  action = 'view',
  toolName,
}: ElementBorderProps) {
  const [isVisible, setIsVisible] = useState(false);

  // Animate in
  useEffect(() => {
    const timer = setTimeout(() => setIsVisible(true), 10);
    return () => clearTimeout(timer);
  }, []);

  // Get color based on action
  const getColor = () => {
    switch (action) {
      case 'click':
        return {
          border: 'rgba(239, 68, 68, 0.8)', // red-500
          bg: 'rgba(239, 68, 68, 0.1)',
          glow: 'rgba(239, 68, 68, 0.4)',
        };
      case 'type':
        return {
          border: 'rgba(234, 179, 8, 0.8)', // yellow-500
          bg: 'rgba(234, 179, 8, 0.1)',
          glow: 'rgba(234, 179, 8, 0.4)',
        };
      case 'view':
      default:
        return {
          border: 'rgba(59, 130, 246, 0.8)', // blue-500
          bg: 'rgba(59, 130, 246, 0.1)',
          glow: 'rgba(59, 130, 246, 0.4)',
        };
    }
  };

  const colors = getColor();

  // Get action icon/label
  const getActionLabel = () => {
    switch (action) {
      case 'click':
        return '🖱️ Click';
      case 'type':
        return '⌨️ Type';
      case 'view':
      default:
        return '👁️ View';
    }
  };

  return (
    <div
      className="absolute pointer-events-none"
      style={{
        left: x,
        top: y,
        width,
        height,
        opacity: isVisible ? 1 : 0,
        transform: isVisible ? 'scale(1)' : 'scale(1.05)',
        transition: 'opacity 0.2s ease-out, transform 0.2s ease-out',
      }}
    >
      {/* Outer glow */}
      <div
        className="absolute inset-0 animate-pulse"
        style={{
          border: `3px solid ${colors.border}`,
          borderRadius: '8px',
          boxShadow: `0 0 20px ${colors.glow}, inset 0 0 20px ${colors.glow}`,
          backgroundColor: colors.bg,
        }}
      />

      {/* Corner accents */}
      <div
        className="absolute -top-1 -left-1 w-4 h-4"
        style={{
          borderTop: `3px solid ${colors.border}`,
          borderLeft: `3px solid ${colors.border}`,
          borderRadius: '4px 0 0 0',
        }}
      />
      <div
        className="absolute -top-1 -right-1 w-4 h-4"
        style={{
          borderTop: `3px solid ${colors.border}`,
          borderRight: `3px solid ${colors.border}`,
          borderRadius: '0 4px 0 0',
        }}
      />
      <div
        className="absolute -bottom-1 -left-1 w-4 h-4"
        style={{
          borderBottom: `3px solid ${colors.border}`,
          borderLeft: `3px solid ${colors.border}`,
          borderRadius: '0 0 0 4px',
        }}
      />
      <div
        className="absolute -bottom-1 -right-1 w-4 h-4"
        style={{
          borderBottom: `3px solid ${colors.border}`,
          borderRight: `3px solid ${colors.border}`,
          borderRadius: '0 0 4px 0',
        }}
      />

      {/* Label */}
      <div
        className="absolute -top-7 left-0 px-2 py-0.5 rounded-md text-xs font-medium text-white shadow-lg"
        style={{
          backgroundColor: colors.border,
          whiteSpace: 'nowrap',
        }}
      >
        {getActionLabel()}
        {toolName && <span className="ml-1 opacity-80">• {toolName}</span>}
      </div>
    </div>
  );
}
