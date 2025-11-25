import React from 'react';

import type { AgentExamplePhrase } from '@aglit-ai/types';

// Quick action for detail header
export interface QuickAction {
  id: string;
  icon: React.ReactNode;
  onClick: () => void;
  title?: string;
  disabled?: boolean;
}

// Base interfaces for list items
export interface BaseListItem {
  id: string;
  name: string;
  description?: string;
  createdAt: string;
  lastUsed?: string;
  isActive?: boolean;
  icon?: React.ReactNode;
  tags?: Array<{
    id: string;
    name: string;
    color?: string;
  }>;
}

// Filter configuration
export interface FilterPill {
  id: string;
  label: string;
  count: number;
}

// Tab configuration for detail panels
export interface TabConfig {
  id: string;
  label: string;
  icon?: React.ReactNode;
  component: React.ComponentType<any>;
  badge?: string | number;
  statusIndicator?: React.ReactNode;
  additionalProps?: Record<string, any>;
}

// Action configuration for detail panels
export interface ActionConfig {
  id: string;
  label: string;
  icon?: React.ReactNode;
  variant?: 'primary' | 'secondary';
  size?: 'sm' | 'md' | 'lg';
  disabled?: boolean;
  loading?: boolean;
  onClick: () => void | Promise<void>;
  onPhraseClick?: (phrase: AgentExamplePhrase) => void; // Optional handler when example phrase is clicked
  examplePhrase?: string; // Deprecated: Use examplePhrases instead
  examplePhrases?: AgentExamplePhrase[]; // Optional array of example phrases to display in carousel
  tooltip?: string;
  dropdownActions?: Array<{
    id: string;
    label: string;
    onClick: () => void | Promise<void>;
    variant?: 'primary' | 'secondary' | 'outline';
    size?: 'sm' | 'md' | 'lg';
  }>;
}

// List sidebar props
export interface ListSidebarSection<T extends BaseListItem> {
  id: string;
  label: string;
  description?: string;
  items: T[];
}

export interface ListSidebarProps<T extends BaseListItem> {
  items?: T[];
  sections?: ListSidebarSection<T>[];
  selectedId?: string | null;
  onSelect: (id: string) => void;
  loading?: boolean;
  error?: string | null;

  // Search functionality
  searchQuery: string;
  onSearchChange: (query: string) => void;
  searchPlaceholder?: string;

  // Filter functionality
  filters?: FilterPill[];
  activeFilter?: string;
  onFilterChange?: (filterId: string) => void;

  // Create action
  onCreateAction?: () => void;
  createButtonText?: string;
  headerPrimaryActions?: React.ReactNode;

  // Additional header actions (like settings icon)
  headerActions?: React.ReactNode;

  // Custom list item renderer (optional - defaults to ListCard)
  renderItem?: (item: T, isSelected: boolean, onClick: () => void) => React.ReactNode;

  // Footer actions
  footerActions?: FooterAction[];

  // Empty states
  emptyStateTitle?: string;
  emptyStateDescription?: string;
  noResultsTitle?: string;
  noResultsDescription?: string;
}

// Detail panel props
export interface DetailPanelProps<T> {
  item: T | null;
  tabs: TabConfig[];
  actions: ActionConfig[];
  loading?: boolean;

  // Header customization
  title?: string;
  subtitle?: string;
  subtitleClassName?: string;
  quickActions?: QuickAction[];
  renderHeader?: (item: T) => React.ReactNode;
  headerPaddingClassName?: string;
  tabPaddingClassName?: string;
  contentPaddingClassName?: string;

  // Back navigation
  onBack?: () => void;

  // Empty state
  emptyStateTitle?: string;
  emptyStateDescription?: string;
  emptyStateIcon?: React.ReactNode;
}

// Two pane layout props
export interface TwoPaneLayoutProps {
  children: [React.ReactNode, React.ReactNode]; // [list view, detail panel]
  selectedId?: string | null; // When set, shows detail view instead of list
  onBack?: () => void; // Callback when back button is clicked
  className?: string;
}

// Default list item renderer props
export interface DefaultListItemProps<T extends BaseListItem> {
  item: T;
  isSelected: boolean;
  onClick: () => void;
  icon?: React.ReactNode;
  showTags?: boolean;
}

// Footer action configuration
export interface FooterAction {
  id: string;
  label: string;
  icon?: React.ReactNode;
  variant?: 'primary' | 'secondary' | 'danger';
  disabled?: boolean;
  loading?: boolean;
  onClick: () => void;
  tooltip?: string;
}
