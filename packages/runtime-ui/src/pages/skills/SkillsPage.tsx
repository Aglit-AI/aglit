import { useTypedTranslation } from '@/i18n';

import { useCallback, useEffect, useMemo, useState } from 'react';

import { BookOpen, RefreshCw, Save, Trash2 } from 'lucide-react';

import { typedApi } from '../../api/desktop-api';
import { ListCard } from '../../components/ListCard';
import { makeScopeBadge } from '../../components/ScopeBadge';
import { DetailView, SearchList, SearchListLayout } from '../../components/layouts';
import type { BaseListItem, FilterPill, FooterAction, TabConfig } from '../../components/layouts';
import { useToast } from '../../hooks/useToast';
import { useAgentStore } from '../../stores/agentStore';
import {
  SkillsActionsTab,
  SkillsDetailsTab,
  SkillsLinkedAgentsTab,
  SkillsNotesTab,
} from './SkillsEditorTab';
import type { SkillActionDraft, SkillDraft, SkillKind } from './SkillsEditorTab';

interface SkillActionRecord {
  id: string;
  name: string;
  displayName?: string;
  description: string;
  content: string;
  tags: string[];
}

interface GlobalSkillRecord {
  id: string;
  name: string;
  description: string;
  kind: SkillKind;
  website?: string;
  appId?: string;
  appDisplayName?: string;
  tags: string[];
  content: string;
  actions: SkillActionRecord[];
  agentIds: string[];
  createdAt: string;
  updatedAt: string;
  readOnly?: boolean;
  managedSource?: {
    companyId?: string;
    organizationId?: string;
    teamId?: string;
    companyName?: string;
    organizationName?: string;
    teamName?: string;
  };
}

interface SkillsListResponse {
  success: boolean;
  skills: GlobalSkillRecord[];
}

type SkillsListItem = BaseListItem & {
  skill: GlobalSkillRecord;
  subheader: string;
  matchedActions: string[];
};

const KIND_LABELS: Record<'all' | SkillKind, string> = {
  all: 'All',
  website: 'Website',
  app: 'App',
  general: 'General',
};

const getSkillSubheader = (skill: GlobalSkillRecord): string => {
  if (skill.kind === 'website') {
    return skill.website?.trim() ? `Website: ${skill.website.trim()}` : 'Website';
  }
  if (skill.kind === 'app') {
    if (skill.appDisplayName?.trim() && skill.appId?.trim()) {
      return `App: ${skill.appDisplayName.trim()} (${skill.appId.trim()})`;
    }
    return skill.appId?.trim() ? `App: ${skill.appId.trim()}` : 'App';
  }
  const tags = Array.isArray(skill.tags) ? skill.tags.map(tag => tag.toLowerCase()) : [];
  if (
    tags.some(
      tag => tag.includes('device') || tag.includes('smart-home') || tag.includes('printer')
    )
  ) {
    return 'Device';
  }
  return 'General';
};

const getManagedSkillBadges = (skill: GlobalSkillRecord): string[] => {
  const source = skill.managedSource;
  if (!source || typeof source !== 'object') {
    return [];
  }
  const badges: string[] = [];
  if (source.companyName || source.companyId) {
    badges.push(makeScopeBadge('company', source.companyName || source.companyId || ''));
  }
  if (source.organizationName || source.organizationId) {
    badges.push(makeScopeBadge('org', source.organizationName || source.organizationId || ''));
  }
  if (source.teamName || source.teamId) {
    badges.push(makeScopeBadge('team', source.teamName || source.teamId || ''));
  }
  return badges.filter(Boolean);
};

const createDraftAction = (seed?: Partial<SkillActionDraft>): SkillActionDraft => ({
  id: seed?.id || `action_draft_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
  name: seed?.name || '',
  description: seed?.description || '',
  content: seed?.content || '',
  tagsInput: seed?.tagsInput || '',
});

const EMPTY_DRAFT: SkillDraft = {
  name: '',
  description: '',
  kind: 'general',
  website: '',
  appId: '',
  tagsInput: '',
  content: '',
  actions: [],
  agentIds: [],
};

const parseTags = (value: string): string[] => {
  const seen = new Set<string>();
  return value
    .split(',')
    .map(entry => entry.trim())
    .filter(Boolean)
    .filter(entry => {
      const key = entry.toLowerCase();
      if (seen.has(key)) {
        return false;
      }
      seen.add(key);
      return true;
    });
};

const toDraft = (skill: GlobalSkillRecord | null): SkillDraft => {
  if (!skill) {
    return { ...EMPTY_DRAFT };
  }

  return {
    name: skill.name,
    description: skill.description || '',
    kind: skill.kind || 'general',
    website: skill.website || '',
    appId: skill.appId || '',
    tagsInput: Array.isArray(skill.tags) ? skill.tags.join(', ') : '',
    content: skill.content || '',
    actions: Array.isArray(skill.actions)
      ? skill.actions.map(action =>
          createDraftAction({
            id: action.id,
            name: action.name,
            description: action.description,
            content: action.content,
            tagsInput: Array.isArray(action.tags) ? action.tags.join(', ') : '',
          })
        )
      : [],
    agentIds: Array.isArray(skill.agentIds) ? skill.agentIds : [],
  };
};

const normalizeDraftForCompare = (draft: SkillDraft) => ({
  name: draft.name.trim(),
  description: draft.description.trim(),
  kind: draft.kind,
  website: draft.website.trim(),
  appId: draft.appId.trim(),
  tags: parseTags(draft.tagsInput).sort(),
  content: draft.content,
  actions: draft.actions
    .map(action => ({
      id: action.id,
      name: action.name.trim(),
      description: action.description.trim(),
      content: action.content,
      tags: parseTags(action.tagsInput).sort(),
    }))
    .filter(action => action.name.length > 0),
  agentIds: [...draft.agentIds].sort(),
});

const normalizeSkillForCompare = (skill: GlobalSkillRecord) =>
  normalizeDraftForCompare(toDraft(skill));

const formatDate = (value?: string): string => {
  if (!value) {
    return 'Never';
  }
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return 'Never';
  }
  return date.toLocaleString();
};

const getActionSearchText = (action: SkillActionRecord): string =>
  [action.name, action.description, action.content, action.tags.join(' ')]
    .filter(Boolean)
    .join(' ');

const getActionLabel = (action: SkillActionRecord): string =>
  (action.displayName || action.name || '').trim();

const getMatchedActions = (skill: GlobalSkillRecord, query: string): string[] => {
  if (!query) {
    return Array.isArray(skill.actions)
      ? skill.actions.map(getActionLabel).filter(Boolean).slice(0, 3)
      : [];
  }

  const normalized = query.trim().toLowerCase();
  if (!normalized || !Array.isArray(skill.actions)) {
    return [];
  }

  return skill.actions
    .filter(action => getActionSearchText(action).toLowerCase().includes(normalized))
    .map(getActionLabel)
    .filter(Boolean)
    .slice(0, 3);
};

const skillMatchesQuery = (skill: GlobalSkillRecord, query: string): boolean => {
  const normalized = query.trim().toLowerCase();
  if (!normalized) {
    return true;
  }

  const skillText = [
    skill.name,
    skill.description,
    skill.website,
    skill.appId,
    skill.content,
    (skill.tags || []).join(' '),
  ]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();

  if (skillText.includes(normalized)) {
    return true;
  }

  return Array.isArray(skill.actions)
    ? skill.actions.some(action => getActionSearchText(action).toLowerCase().includes(normalized))
    : false;
};

export function SkillsPage() {
  const { t } = useTypedTranslation();
  const { success: toastSuccess, error: toastError } = useToast();
  const agents = useAgentStore(state => state.agents);

  const [skills, setSkills] = useState<GlobalSkillRecord[]>([]);
  const [selectedSkillId, setSelectedSkillId] = useState<string | null>(null);
  const [draft, setDraft] = useState<SkillDraft>({ ...EMPTY_DRAFT });
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [kindFilter, setKindFilter] = useState<'all' | SkillKind>('all');

  const selectedSkill = useMemo(
    () => skills.find(skill => skill.id === selectedSkillId) ?? null,
    [skills, selectedSkillId]
  );

  const loadSkills = useCallback(async () => {
    try {
      const response = await typedApi.call<SkillsListResponse>({
        method: 'GET',
        path: '/skills',
      });
      const loadedSkills = Array.isArray(response.skills)
        ? response.skills.map(skill => ({
            ...skill,
            actions: Array.isArray(skill.actions) ? skill.actions : [],
          }))
        : [];
      setSkills(loadedSkills);
      setSelectedSkillId(prev =>
        prev && loadedSkills.some(skill => skill.id === prev) ? prev : null
      );
    } catch (error) {
      console.error('Failed to load skills:', error);
      toastError('Failed to load skills');
      setSkills([]);
      setSelectedSkillId(null);
    }
  }, [toastError]);

  useEffect(() => {
    setLoading(true);
    void loadSkills().finally(() => setLoading(false));
  }, [loadSkills]);

  useEffect(() => {
    setDraft(toDraft(selectedSkill));
  }, [selectedSkill]);

  const filteredSkills = useMemo(() => {
    return skills.filter(skill => {
      if (kindFilter !== 'all' && skill.kind !== kindFilter) {
        return false;
      }
      return skillMatchesQuery(skill, searchQuery);
    });
  }, [skills, kindFilter, searchQuery]);

  const listItems = useMemo<SkillsListItem[]>(() => {
    return filteredSkills.map(skill => {
      const matchedActions = getMatchedActions(skill, searchQuery);
      const summary =
        skill.description || `${Array.isArray(skill.actions) ? skill.actions.length : 0} action(s)`;
      const subheader = getSkillSubheader(skill);

      return {
        id: skill.id,
        name: skill.name,
        description: `${subheader} · ${summary}`,
        createdAt: skill.createdAt,
        skill,
        subheader,
        matchedActions,
      };
    });
  }, [filteredSkills, searchQuery]);

  const selectedItem = useMemo<SkillsListItem | null>(() => {
    if (!selectedSkill) {
      return null;
    }
    return {
      id: selectedSkill.id,
      name: selectedSkill.name,
      description: `${getSkillSubheader(selectedSkill)} · ${selectedSkill.description || `${selectedSkill.actions.length} action(s)`}`,
      createdAt: selectedSkill.createdAt,
      skill: selectedSkill,
      subheader: getSkillSubheader(selectedSkill),
      matchedActions: getMatchedActions(selectedSkill, searchQuery),
    };
  }, [selectedSkill, searchQuery]);

  const filters = useMemo<FilterPill[]>(() => {
    const counts = {
      all: skills.length,
      website: skills.filter(skill => skill.kind === 'website').length,
      app: skills.filter(skill => skill.kind === 'app').length,
      general: skills.filter(skill => skill.kind === 'general').length,
    };

    return (['all', 'website', 'app', 'general'] as const).map(filter => ({
      id: filter,
      label: KIND_LABELS[filter],
      count: counts[filter],
    }));
  }, [skills]);

  const isDirty = useMemo(() => {
    if (!selectedSkill) {
      return false;
    }
    return (
      JSON.stringify(normalizeDraftForCompare(draft)) !==
      JSON.stringify(normalizeSkillForCompare(selectedSkill))
    );
  }, [draft, selectedSkill]);

  const isManagedSelected = useMemo(() => {
    return Boolean(selectedSkill?.managedSource) || selectedSkill?.readOnly === true;
  }, [selectedSkill]);

  const sortedAgents = useMemo(
    () =>
      [...agents]
        .map(agent => ({ id: agent.id, name: agent.name || agent.id }))
        .sort((a, b) => (a.name || '').localeCompare(b.name || '')),
    [agents]
  );

  const handleRefresh = useCallback(async () => {
    setRefreshing(true);
    await loadSkills();
    setRefreshing(false);
  }, [loadSkills]);

  const handleCreateSkill = useCallback(async () => {
    try {
      setSaving(true);
      const response = await typedApi.call<{ success: boolean; skill: GlobalSkillRecord }>({
        method: 'POST',
        path: '/skills',
        body: {
          name: 'New Skill',
          description: '',
          kind: 'general',
          content: '',
          tags: [],
          actions: [
            {
              name: 'primary_action',
              description: '',
              content: '',
              tags: [],
            },
          ],
          agentIds: [],
        },
      });
      const createdSkill = {
        ...response.skill,
        actions: Array.isArray(response.skill.actions) ? response.skill.actions : [],
      };
      setSkills(prev => [...prev, createdSkill].sort((a, b) => a.name.localeCompare(b.name)));
      setSelectedSkillId(createdSkill.id);
      toastSuccess('Skill created');
    } catch (error) {
      console.error('Failed to create skill:', error);
      toastError('Failed to create skill');
    } finally {
      setSaving(false);
    }
  }, [toastError, toastSuccess]);

  const handleSaveSkill = useCallback(async () => {
    if (!selectedSkill) {
      return;
    }
    if (selectedSkill.readOnly || selectedSkill.managedSource) {
      toastError('Managed skills are read-only.');
      return;
    }
    if (!draft.name.trim()) {
      toastError('Skill name is required');
      return;
    }

    try {
      setSaving(true);
      const response = await typedApi.call<{ success: boolean; skill: GlobalSkillRecord }>({
        method: 'PUT',
        path: `/skills/${encodeURIComponent(selectedSkill.id)}`,
        body: {
          name: draft.name.trim(),
          description: draft.description,
          kind: draft.kind,
          website: draft.website || null,
          appId: draft.appId || null,
          tags: parseTags(draft.tagsInput),
          content: draft.content,
          actions: draft.actions
            .map(action => ({
              id: action.id,
              name: action.name.trim(),
              description: action.description,
              content: action.content,
              tags: parseTags(action.tagsInput),
            }))
            .filter(action => action.name.length > 0),
          agentIds: draft.agentIds,
        },
      });
      const updatedSkill = {
        ...response.skill,
        actions: Array.isArray(response.skill.actions) ? response.skill.actions : [],
      };
      setSkills(prev =>
        prev
          .map(skill => (skill.id === updatedSkill.id ? updatedSkill : skill))
          .sort((a, b) => a.name.localeCompare(b.name))
      );
      toastSuccess('Skill saved');
    } catch (error) {
      console.error('Failed to save skill:', error);
      toastError('Failed to save skill');
    } finally {
      setSaving(false);
    }
  }, [draft, selectedSkill, toastError, toastSuccess]);

  const handleDeleteSkill = useCallback(async () => {
    if (!selectedSkill) {
      return;
    }
    if (selectedSkill.readOnly || selectedSkill.managedSource) {
      toastError('Managed skills cannot be deleted locally.');
      return;
    }
    const confirmed = window.confirm(`Delete "${selectedSkill.name}"?`);
    if (!confirmed) {
      return;
    }

    try {
      setDeleting(true);
      await typedApi.call<{ success: boolean }>({
        method: 'DELETE',
        path: `/skills/${encodeURIComponent(selectedSkill.id)}`,
      });
      setSkills(prev => prev.filter(skill => skill.id !== selectedSkill.id));
      setSelectedSkillId(prev => (prev === selectedSkill.id ? null : prev));
      toastSuccess('Skill deleted');
    } catch (error) {
      console.error('Failed to delete skill:', error);
      toastError('Failed to delete skill');
    } finally {
      setDeleting(false);
    }
  }, [selectedSkill, toastError, toastSuccess]);

  const handleDraftChange = useCallback((updates: Partial<SkillDraft>) => {
    setDraft(prev => ({ ...prev, ...updates }));
  }, []);

  const handleActionChange = useCallback((actionId: string, updates: Partial<SkillActionDraft>) => {
    setDraft(prev => ({
      ...prev,
      actions: prev.actions.map(action =>
        action.id === actionId ? { ...action, ...updates } : action
      ),
    }));
  }, []);

  const handleAddAction = useCallback(() => {
    setDraft(prev => ({
      ...prev,
      actions: [...prev.actions, createDraftAction()],
    }));
  }, []);

  const handleRemoveAction = useCallback((actionId: string) => {
    setDraft(prev => ({
      ...prev,
      actions: prev.actions.filter(action => action.id !== actionId),
    }));
  }, []);

  const handleToggleAgentLink = useCallback((agentId: string) => {
    setDraft(prev => {
      if (prev.agentIds.includes(agentId)) {
        return {
          ...prev,
          agentIds: prev.agentIds.filter(id => id !== agentId),
        };
      }
      return {
        ...prev,
        agentIds: [...prev.agentIds, agentId],
      };
    });
  }, []);

  const detailTabs = useMemo<TabConfig[]>(() => {
    if (!selectedItem) {
      return [];
    }
    return [
      {
        id: 'details',
        label: 'Details',
        component: SkillsDetailsTab,
        additionalProps: {
          draft,
          onDraftChange: handleDraftChange,
        },
      },
      {
        id: 'actions',
        label: 'Actions',
        component: SkillsActionsTab,
        additionalProps: {
          draft,
          onActionChange: handleActionChange,
          onAddAction: handleAddAction,
          onRemoveAction: handleRemoveAction,
        },
      },
      {
        id: 'notes',
        label: 'Notes',
        component: SkillsNotesTab,
        additionalProps: {
          draft,
          onDraftChange: handleDraftChange,
        },
      },
      {
        id: 'agents',
        label: 'Agents',
        component: SkillsLinkedAgentsTab,
        additionalProps: {
          draft,
          sortedAgents,
          onToggleAgentLink: handleToggleAgentLink,
        },
      },
    ];
  }, [
    selectedItem,
    draft,
    sortedAgents,
    handleDraftChange,
    handleActionChange,
    handleAddAction,
    handleRemoveAction,
    handleToggleAgentLink,
  ]);

  const footerRightActions = useMemo<FooterAction[]>(
    () => [
      {
        id: 'delete-skill',
        label: 'Delete',
        icon: <Trash2 className="h-4 w-4" />,
        variant: 'danger' as const,
        disabled: deleting || !selectedItem || isManagedSelected,
        loading: deleting,
        onClick: () => {
          void handleDeleteSkill();
        },
      },
      {
        id: 'save-skill',
        label: 'Save',
        icon: <Save className="h-4 w-4" />,
        variant: 'primary' as const,
        disabled: saving || !isDirty || !selectedItem || isManagedSelected,
        loading: saving,
        onClick: () => {
          void handleSaveSkill();
        },
      },
    ],
    [deleting, isDirty, saving, selectedItem, isManagedSelected, handleDeleteSkill, handleSaveSkill]
  );

  const renderSkillItem = useCallback(
    (item: SkillsListItem, _isSelected: boolean, onClick: () => void) => {
      const managedBadges = getManagedSkillBadges(item.skill);
      const actionBadges =
        item.matchedActions.length > 0
          ? item.matchedActions
          : (item.skill.actions || []).map(getActionLabel).filter(Boolean).slice(0, 2);
      const badges = [...managedBadges, ...actionBadges];

      return (
        <ListCard
          key={item.id}
          id={item.id}
          title={item.skill.name}
          description={item.description}
          icon={<BookOpen className="h-4 w-4" />}
          badges={badges.length > 0 ? badges : undefined}
          actionLabel={item.skill.readOnly || item.skill.managedSource ? 'View' : 'Edit'}
          onClick={onClick}
        />
      );
    },
    []
  );

  return (
    <div className="flex h-full flex-col">
      <SearchListLayout selectedId={selectedSkillId} onBack={() => setSelectedSkillId(null)}>
        <SearchList<SkillsListItem>
          items={listItems}
          selectedId={selectedSkillId ?? undefined}
          onSelect={setSelectedSkillId}
          loading={loading}
          error={null}
          searchQuery={searchQuery}
          onSearchChange={setSearchQuery}
          searchPlaceholder="Search skills and actions"
          pageTitle={t('common.nav.skills')}
          pageDescription="Action-based skills for websites, apps, and devices."
          filters={filters}
          activeFilter={kindFilter}
          onFilterChange={filterId => setKindFilter((filterId as 'all' | SkillKind) ?? 'all')}
          onCreateAction={() => void handleCreateSkill()}
          createButtonText="New Skill"
          headerActions={
            <button
              type="button"
              onClick={() => void handleRefresh()}
              disabled={refreshing}
              className="inline-flex items-center gap-1 rounded-md border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-slate-200 hover:border-slate-500 disabled:opacity-60"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} />
              Refresh
            </button>
          }
          emptyStateTitle="No skills yet"
          emptyStateDescription="Create your first action-driven skill to get started."
          noResultsTitle="No matching skills"
          noResultsDescription="Try another skill name or action keyword."
          renderItem={renderSkillItem}
        />

        <DetailView<SkillsListItem>
          item={selectedItem}
          tabs={detailTabs}
          actions={[]}
          title={selectedItem?.name}
          subtitle={
            selectedItem
              ? `${KIND_LABELS[selectedItem.skill.kind]} · ${selectedItem.skill.actions.length} action(s) · Updated ${formatDate(selectedItem.skill.updatedAt)}`
              : undefined
          }
          emptyStateTitle="Select a skill"
          emptyStateDescription="Choose a skill to edit metadata, actions, and linked agents."
          emptyStateIcon={<BookOpen className="mx-auto mb-3 h-8 w-8 text-slate-500" />}
          onBack={() => setSelectedSkillId(null)}
          footerRightActions={footerRightActions}
        />
      </SearchListLayout>
    </div>
  );
}
