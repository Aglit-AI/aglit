import type { AccessibilityTreeNode, SemanticDesktopTarget } from '../types';

const ACTION_BY_ROLE: Record<string, SemanticDesktopTarget['action']> = {
  button: 'click',
  link: 'click',
  menuitem: 'click',
  tab: 'click',
  disclosuretriangle: 'click',
  checkbox: 'toggle',
  radiobutton: 'toggle',
  switch: 'toggle',
  textfield: 'type',
  textarea: 'type',
  combobox: 'select',
  popupbutton: 'select',
  slider: 'adjust',
};

const normalizeRole = (role: string | null | undefined): string =>
  String(role ?? '')
    .trim()
    .toLowerCase()
    .replace(/^ax/, '')
    .replace(/[^a-z0-9]/g, '');

const firstLabel = (node: AccessibilityTreeNode): string =>
  [node.title, node.description, node.help, node.identifier, node.value]
    .find(value => typeof value === 'string' && value.trim().length > 0)
    ?.trim() ?? '';

const overlaps = (
  frame: NonNullable<AccessibilityTreeNode['frame']>,
  viewport: { x: number; y: number; width: number; height: number }
): boolean =>
  frame.x + frame.width > viewport.x &&
  frame.y + frame.height > viewport.y &&
  frame.x < viewport.x + viewport.width &&
  frame.y < viewport.y + viewport.height;

export const extractVisibleDesktopTargets = (
  tree: AccessibilityTreeNode | null | undefined,
  viewport: { x: number; y: number; width: number; height: number },
  limit = 50
): SemanticDesktopTarget[] => {
  if (!tree || viewport.width <= 0 || viewport.height <= 0 || limit <= 0) {
    return [];
  }

  const targets: SemanticDesktopTarget[] = [];
  const visit = (node: AccessibilityTreeNode): void => {
    if (targets.length >= limit) return;
    const normalizedRole = normalizeRole(node.role);
    const action = ACTION_BY_ROLE[normalizedRole];
    const frame = node.frame;
    const label = firstLabel(node);
    if (
      action &&
      frame &&
      frame.width > 0 &&
      frame.height > 0 &&
      overlaps(frame, viewport) &&
      label.length > 0
    ) {
      targets.push({
        role: node.role?.trim() || normalizedRole,
        label,
        action,
        enabled: node.enabled !== false,
        bounds: { ...frame },
        center: {
          x: Math.round(frame.x + frame.width / 2),
          y: Math.round(frame.y + frame.height / 2),
        },
        ...(node.identifier?.trim() ? { identifier: node.identifier.trim() } : {}),
        ...(node.value?.trim() ? { value: node.value.trim() } : {}),
      });
    }
    for (const child of node.children ?? []) visit(child);
  };

  visit(tree);
  return targets;
};