import { createToolPresentation } from '@aglit-ai/types';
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
      style={{
        position: 'absolute',
        pointerEvents: 'none',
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
        style={{
          position: 'absolute',
          inset: 0,
          border: `3px solid ${colors.border}`,
          borderRadius: '8px',
          boxShadow: `0 0 20px ${colors.glow}, inset 0 0 20px ${colors.glow}`,
          backgroundColor: colors.bg,
          animation: 'aglit-screen-overlay-pulse 1.3s ease-in-out infinite',
        }}
      />

      {/* Corner accents */}
      <div
        style={{
          position: 'absolute',
          top: -4,
          left: -4,
          width: 16,
          height: 16,
          borderTop: `3px solid ${colors.border}`,
          borderLeft: `3px solid ${colors.border}`,
          borderRadius: '4px 0 0 0',
        }}
      />
      <div
        style={{
          position: 'absolute',
          top: -4,
          right: -4,
          width: 16,
          height: 16,
          borderTop: `3px solid ${colors.border}`,
          borderRight: `3px solid ${colors.border}`,
          borderRadius: '0 4px 0 0',
        }}
      />
      <div
        style={{
          position: 'absolute',
          bottom: -4,
          left: -4,
          width: 16,
          height: 16,
          borderBottom: `3px solid ${colors.border}`,
          borderLeft: `3px solid ${colors.border}`,
          borderRadius: '0 0 0 4px',
        }}
      />
      <div
        style={{
          position: 'absolute',
          bottom: -4,
          right: -4,
          width: 16,
          height: 16,
          borderBottom: `3px solid ${colors.border}`,
          borderRight: `3px solid ${colors.border}`,
          borderRadius: '0 0 4px 0',
        }}
      />

      {/* Label */}
      <div
        style={{
          position: 'absolute',
          top: -28,
          left: 0,
          padding: '2px 8px',
          borderRadius: '6px',
          fontSize: '12px',
          fontWeight: 600,
          color: '#fff',
          boxShadow: '0 10px 22px rgba(15, 23, 42, 0.45)',
          backgroundColor: colors.border,
          whiteSpace: 'nowrap',
        }}
      >
        {getActionLabel()}
        {toolName && <span style={{ marginLeft: 4, opacity: 0.8 }}>• {createToolPresentation({ toolName }).displayName}</span>}
      </div>
    </div>
  );
}
