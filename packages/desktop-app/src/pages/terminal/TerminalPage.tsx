import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { SessionConversation, TerminalSecuritySettings } from '@aglit-ai/types';
import { HelpCircle, History, Info, RotateCcw, Shield, Sparkles, Terminal, Trash2 } from 'lucide-react';

import { AgentSessionDialog } from '../../components/AgentSessionDialog';
import {
  ActionConfig,
  BaseListItem,
  DetailView,
  FilterPill,
  type FooterAction,
  ListSidebar,
  TabConfig,
  TwoPaneLayout,
} from '../../components/layouts';
import api from '../../hooks/api';
import { useToast } from '../../hooks/useToast';
import { ProfileInfoTab } from './components/tabs/ProfileInfoTab';
import { SecuritySettingsTab } from './components/tabs/SecuritySettingsTab';
import { SessionHistoryTab } from './components/tabs/SessionHistoryTab';

// Terminal Profile interface extending BaseListItem
interface TerminalProfile extends BaseListItem {
  categories?: string[];
  settings?: {
    securitySettings?: TerminalSecuritySettings;
    sandbox?: TerminalSecuritySettings; // legacy fallback
    metadata?: {
      managed?: boolean;
      slug?: string;
      categories?: string[];
    };
  };
}

interface TerminalProfileInfoTabProps {
  item: TerminalProfile;
  onUpdateProfile?: (
    profileId: string,
    details: { name: string; description: string; categories: string[] }
  ) => Promise<void>;
  onDirtyChange?: (dirty: boolean) => void;
  resetSignal?: number;
  onSavingChange?: (saving: boolean) => void;
  saveSignal?: number;
  disabled?: boolean;
}

interface TerminalSecurityTabProps {
  item: TerminalProfile;
  onUpdateSecurity?: (profileId: string, config: TerminalSecuritySettings) => Promise<void>;
  onDirtyChange?: (dirty: boolean) => void;
  resetSignal?: number;
  onSavingChange?: (saving: boolean) => void;
  saveSignal?: number;
  disabled?: boolean;
}

const TerminalProfileInfoTabContent = ({
  item,
  onUpdateProfile,
  onDirtyChange,
  onSavingChange,
  resetSignal,
  saveSignal,
  disabled,
}: TerminalProfileInfoTabProps) => (
  <ProfileInfoTab
    item={item}
    onUpdateProfile={onUpdateProfile}
    onDirtyChange={onDirtyChange}
    onSavingChange={onSavingChange}
    resetSignal={resetSignal}
    saveSignal={saveSignal}
    disabled={disabled}
  />
);

const TerminalSecuritySettingsTabContent = ({
  item,
  onUpdateSecurity,
  onDirtyChange,
  onSavingChange,
  resetSignal,
  saveSignal,
  disabled,
}: TerminalSecurityTabProps) => (
  <SecuritySettingsTab
    item={item}
    onUpdateSecurity={onUpdateSecurity}
    onDirtyChange={onDirtyChange}
    onSavingChange={onSavingChange}
    resetSignal={resetSignal}
    saveSignal={saveSignal}
    disabled={disabled}
  />
);

const TerminalSessionHistoryTabContent = ({ item }: { item: TerminalProfile }) => (
  <SessionHistoryTab item={item as any} />
);

const DEFAULT_ALLOWED_COMMANDS = [
  'ls',
  'cat',
  'grep',
  'find',
  'mkdir',
  'cp',
  'mv',
  'echo',
  'pwd',
  'head',
  'tail',
  'wc',
  'sort',
  'uniq',
  'touch',
  'file',
  'du',
  'df',
  'claude',
  'codex',
  'aglit',
];

const DEFAULT_SECURITY_CONFIG: TerminalSecuritySettings = {
  allowedReadDirectories: ['${workspace}', '${session}', '/tmp'],
  allowedWriteDirectories: ['${workspace}', '${session}', '/tmp'],
  allowedCommands: [...DEFAULT_ALLOWED_COMMANDS],
  containerRuntime: 'podman',
};

type SessionProvider = 'claude' | 'codex';

const TERMINAL_PROFILE_BUILDER_AGENT_ID = 'terminal-profile-builder';

const getProfileRuntime = (profile: TerminalProfile | null | undefined): 'podman' | 'docker' => {
  const security = profile?.settings?.securitySettings || profile?.settings?.sandbox;
  return security?.containerRuntime === 'docker' ? 'docker' : 'podman';
};

const profileRequiresContainer = (profile: TerminalProfile | null | undefined): boolean => {
  if (!profile) return false;
  const security = profile.settings?.securitySettings || profile.settings?.sandbox;
  if (!security) return false;

  const commands = Array.isArray(security.allowedCommands) ? security.allowedCommands : [];
  const readDirs = Array.isArray(security.allowedReadDirectories)
    ? security.allowedReadDirectories
    : [];
  const writeDirs = Array.isArray(security.allowedWriteDirectories)
    ? security.allowedWriteDirectories
    : [];

  const hasCommandRestrictions = commands.length > 0 && !commands.includes('*');
  const hasReadRestrictions = readDirs.length > 0 && !readDirs.includes('*');
  const hasWriteRestrictions = writeDirs.length > 0 && !writeDirs.includes('*');

  return hasCommandRestrictions || hasReadRestrictions || hasWriteRestrictions;
};

const deriveTerminalCategories = (profile: TerminalProfile): string[] => {
  const explicitCategories = Array.isArray(profile.categories)
    ? profile.categories.filter(Boolean)
    : [];
  if (explicitCategories.length) {
    return explicitCategories;
  }

  const metadataCategories = Array.isArray(profile.settings?.metadata?.categories)
    ? profile.settings!.metadata!.categories.filter(Boolean)
    : [];
  if (metadataCategories.length) {
    return metadataCategories;
  }

  const tagCategories = Array.isArray(profile.tags)
    ? profile.tags.map(tag => tag.name).filter(Boolean)
    : [];

  return tagCategories;
};

const normalizeTerminalProfile = (profile: TerminalProfile): TerminalProfile => ({
  ...profile,
  categories: deriveTerminalCategories(profile),
});

const primaryTerminalCategory = (profile: TerminalProfile): string =>
  profile.categories?.[0] || 'Uncategorized';

export function TerminalPage() {
  const [profiles, setProfiles] = useState<TerminalProfile[]>([]);
  const [loading, setLoading] = useState(true);
  const [selectedProfileId, setSelectedProfileId] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [newProfileName, setNewProfileName] = useState('');
  const [newProfileDescription, setNewProfileDescription] = useState('');
  const [newProfileWorkingDir, setNewProfileWorkingDir] = useState('');
  const [newProfileCategory, setNewProfileCategory] = useState('');
  const [securityConfig, setSecurityConfig] = useState<TerminalSecuritySettings>(() => ({
    allowedReadDirectories: [...(DEFAULT_SECURITY_CONFIG.allowedReadDirectories || [])],
    allowedWriteDirectories: [...(DEFAULT_SECURITY_CONFIG.allowedWriteDirectories || [])],
    allowedCommands: [...(DEFAULT_SECURITY_CONFIG.allowedCommands || [])],
    containerRuntime: DEFAULT_SECURITY_CONFIG.containerRuntime,
  }));
  const [launchingProfiles, setLaunchingProfiles] = useState<Set<string>>(new Set());
  const [executionMode, setExecutionMode] = useState<'container' | 'unrestricted'>('unrestricted');
  const [profileInfoDirty, setProfileInfoDirty] = useState(false);
  const [securityDirty, setSecurityDirty] = useState(false);
  const [profileInfoSaving, setProfileInfoSaving] = useState(false);
  const [securitySaving, setSecuritySaving] = useState(false);
  const [profileSaveSignal, setProfileSaveSignal] = useState(0);
  const [securitySaveSignal, setSecuritySaveSignal] = useState(0);
  const [resetSignal, setResetSignal] = useState(0);
  const [showEnhanceSessionDialog, setShowEnhanceSessionDialog] = useState(false);
  const [enhanceSessionProvider, setEnhanceSessionProvider] = useState<SessionProvider>('claude');
  const [enhanceSessionInitialMessage, setEnhanceSessionInitialMessage] = useState('');
  const [enhanceSessionInitialSession, setEnhanceSessionInitialSession] =
    useState<SessionConversation | null>(null);
  const preferredProviderRef = useRef<SessionProvider>('claude');
  const toast = useToast();

  const loadProfiles = useCallback(async () => {
    try {
      setLoading(true);
      const response = await api.call({ method: 'GET', path: '/terminals/profiles' });
      const profileList = (response.profiles || []).map(normalizeTerminalProfile);
      setProfiles(profileList);

      // Set initial selection
      setSelectedProfileId(prev => {
        if (prev && profileList.some((profile: TerminalProfile) => profile.id === prev)) {
          return prev;
        }
        return profileList.length > 0 ? profileList[0].id : null;
      });
    } catch (error) {
      console.error('Failed to load terminal profiles:', error);
    } finally {
      setLoading(false);
    }
  }, [setLoading, setProfiles, setSelectedProfileId]);

  // Load profiles on component mount and create default containerized profile
  useEffect(() => {
    loadProfiles();
  }, [loadProfiles]);

  const handleCreateProfile = async () => {
    if (!newProfileName.trim()) {
      return;
    }

    try {
      const sanitizedReadDirectories = Array.from(
        new Set(
          (securityConfig.allowedReadDirectories || []).map(dir => dir.trim()).filter(Boolean)
        )
      );

      const sanitizedWriteDirectories = Array.from(
        new Set(
          (securityConfig.allowedWriteDirectories || []).map(dir => dir.trim()).filter(Boolean)
        )
      );

      if (sanitizedReadDirectories.length === 0) {
        sanitizedReadDirectories.push(...(DEFAULT_SECURITY_CONFIG.allowedReadDirectories || []));
      }

      if (sanitizedWriteDirectories.length === 0) {
        sanitizedWriteDirectories.push(...(DEFAULT_SECURITY_CONFIG.allowedWriteDirectories || []));
      }

      const mergedReadDirectories = Array.from(
        new Set([...sanitizedReadDirectories, ...sanitizedWriteDirectories])
      );

      const sanitizedCommands = securityConfig.allowedCommands
        ? Array.from(new Set(securityConfig.allowedCommands.map(cmd => cmd.trim()).filter(Boolean)))
        : undefined;

      const workingDirectory = newProfileWorkingDir.trim() || undefined;

      const effectiveCommands = (() => {
        if (!sanitizedCommands || sanitizedCommands.length === 0) {
          return [...DEFAULT_ALLOWED_COMMANDS];
        }

        if (sanitizedCommands.includes('*')) {
          return ['*'];
        }

        return sanitizedCommands;
      })();

      const categories = Array.from(
        new Set(
          newProfileCategory
            .split(',')
            .map(token => token.trim())
            .filter(Boolean)
        )
      );

      const profileData = {
        name: newProfileName.trim(),
        description: newProfileDescription.trim() || undefined,
        categories,
        settings: {
          metadata: { categories },
          securitySettings: {
            ...(workingDirectory ? { workingDirectory } : {}),
            allowedReadDirectories: mergedReadDirectories,
            allowedWriteDirectories: sanitizedWriteDirectories,
            allowedCommands: effectiveCommands,
          },
        },
      };

      await api.call({
        method: 'POST',
        path: '/terminals/profiles',
        body: profileData,
      });

      await loadProfiles();

      setNewProfileName('');
      setNewProfileDescription('');
      setNewProfileWorkingDir('');
      setNewProfileCategory('');
      setSecurityConfig({
        allowedReadDirectories: [...(DEFAULT_SECURITY_CONFIG.allowedReadDirectories || [])],
        allowedWriteDirectories: [...(DEFAULT_SECURITY_CONFIG.allowedWriteDirectories || [])],
        allowedCommands: [...(DEFAULT_SECURITY_CONFIG.allowedCommands || [])],
      });
      setShowCreateModal(false);
    } catch (error) {
      console.error('Failed to create terminal profile:', error);
      toast.error('Failed to create terminal profile. Please try again.');
    }
  };

  const handleLaunchProfile = async (profileId: string) => {
    try {
      console.log('Launching terminal profile:', profileId);
      const profileForLaunch = profiles.find(profile => profile.id === profileId) || null;
      const requiresContainerForLaunch = profileRequiresContainer(profileForLaunch);
      const runtimeForLaunch = getProfileRuntime(profileForLaunch);

      // Set loading state for this profile
      setLaunchingProfiles(prev => new Set(prev).add(profileId));

      // Use the dedicated terminal profile launch API
      const response = await api.call({
        method: 'POST',
        path: '/terminals/profiles/:profileId/launch',
        params: { profileId },
        body: {
          executionMode: executionMode,
          containerRuntime: runtimeForLaunch,
          agentId: 'terminal-profile',
        },
      });

      if (response.success) {
        console.log('✅ Terminal profile launched successfully');
        console.log('Session ID:', response.session?.sessionId);
        // Refresh profiles to get updated lastUsed time
        await loadProfiles();
        toast.success(
          requiresContainerForLaunch
            ? `Terminal launched inside ${runtimeForLaunch === 'docker' ? 'Docker' : 'Podman'} container.`
            : 'Terminal launched successfully.'
        );
      } else {
        console.error('❌ Failed to launch terminal profile:', response.error || 'Unknown error');
        toast.error(response.message || 'Failed to launch terminal profile.');
      }
    } catch (error) {
      console.error('Failed to launch terminal profile:', error);
      const message = error instanceof Error ? error.message : String(error);
      const normalized = message.toLowerCase();
      if (normalized.includes('podman') || normalized.includes('docker') || normalized.includes('container')) {
        toast.error(
          runtimeForLaunch === 'docker'
            ? 'Docker is required for this terminal profile. Please ensure Docker Desktop is running and try again.'
            : 'Podman is required for this terminal profile. Please ensure Podman is running (for example, `podman machine start`) and try again.'
        );
      } else {
        toast.error('Failed to launch terminal profile. Please try again.');
      }
    } finally {
      // Remove loading state for this profile
      setLaunchingProfiles(prev => {
        const newSet = new Set(prev);
        newSet.delete(profileId);
        return newSet;
      });
    }
  };

  const handleDeleteProfile = async (profileId: string) => {
    if (window.confirm('Are you sure you want to delete this terminal profile?')) {
      try {
        await api.call({ method: 'DELETE', path: `/terminals/profiles/${profileId}` });
        setProfiles(prev => prev.filter(p => p.id !== profileId));
        if (selectedProfileId === profileId) {
          setSelectedProfileId(null);
        }
      } catch (error) {
        console.error('Failed to delete terminal profile:', error);
        toast.error('Failed to delete terminal profile.');
      }
    }
  };

  const handleSecurityUpdate = useCallback(
    async (profileId: string, config: TerminalSecuritySettings) => {
      const sanitizedReadDirectories = Array.from(
        new Set((config.allowedReadDirectories || []).map(dir => dir.trim()).filter(Boolean))
      );

      const sanitizedWriteDirectories = Array.from(
        new Set((config.allowedWriteDirectories || []).map(dir => dir.trim()).filter(Boolean))
      );

      if (sanitizedReadDirectories.length === 0) {
        sanitizedReadDirectories.push(...(DEFAULT_SECURITY_CONFIG.allowedReadDirectories || []));
      }

      if (sanitizedWriteDirectories.length === 0) {
        sanitizedWriteDirectories.push(...(DEFAULT_SECURITY_CONFIG.allowedWriteDirectories || []));
      }

      const mergedReadDirectories = Array.from(
        new Set([...sanitizedReadDirectories, ...sanitizedWriteDirectories])
      );

      const sanitizedCommands = config.allowedCommands
        ? Array.from(new Set(config.allowedCommands.map(cmd => cmd.trim()).filter(Boolean)))
        : [];

      const effectiveCommands = (() => {
        if (!sanitizedCommands.length) {
          return [...DEFAULT_ALLOWED_COMMANDS];
        }

        if (sanitizedCommands.includes('*')) {
          return ['*'];
        }

        return sanitizedCommands;
      })();

      const workingDirectory = config.workingDirectory?.trim() || undefined;
      const containerRuntimeValue = config.containerRuntime === 'docker' ? 'docker' : 'podman';

      const securityPayload: TerminalSecuritySettings = {
        ...(workingDirectory ? { workingDirectory } : {}),
        allowedReadDirectories: mergedReadDirectories,
        allowedWriteDirectories: sanitizedWriteDirectories,
        allowedCommands: effectiveCommands,
        containerRuntime: containerRuntimeValue,
      };

      try {
        const response = await api.call({
          method: 'PUT',
          path: `/terminals/profiles/${profileId}`,
          body: {
            settings: {
              securitySettings: securityPayload,
            },
          },
        });

        const updatedProfile = response.profile
          ? normalizeTerminalProfile(response.profile)
          : null;

        setProfiles(prev =>
          prev
            .map(profile => {
              if (profile.id !== profileId) {
                return profile;
              }

              if (updatedProfile) {
                return updatedProfile;
              }

              return {
                ...profile,
                settings: {
                  ...profile.settings,
                  securitySettings: securityPayload,
                },
              };
            })
            .sort((a, b) => a.name.localeCompare(b.name))
        );
      } catch (error) {
        console.error('Failed to update terminal security settings:', error);
        throw error;
      }
    },
    []
  );

  const handleProfileDetailsUpdate = useCallback(
    async (
      profileId: string,
      details: { name: string; description: string; categories: string[] }
    ) => {
      const trimmedName = details.name.trim();
      if (!trimmedName) {
        return;
      }

      const trimmedDescription = details.description.trim();
      const existingProfile = profiles.find(profile => profile.id === profileId);
      const existingMetadata = existingProfile?.settings?.metadata ?? {};
      const metadata = { ...existingMetadata, categories: details.categories };

      try {
        const response = await api.call({
          method: 'PUT',
          path: `/terminals/profiles/${profileId}`,
          body: {
            name: trimmedName,
            description: trimmedDescription,
            categories: details.categories,
            settings: {
              metadata,
            },
          },
        });

        if (response.profile) {
          setProfiles(prev =>
            prev
              .map(profile =>
                profile.id === profileId ? normalizeTerminalProfile(response.profile) : profile
              )
              .sort((a, b) => a.name.localeCompare(b.name))
          );
        }
      } catch (error) {
        console.error('Failed to update terminal profile details:', error);
        throw error;
      }
    },
    [profiles, setProfiles]
  );

  // Get selected profile
  const selectedProfile = profiles.find(profile => profile.id === selectedProfileId) || null;
  const requiresContainer = profileRequiresContainer(selectedProfile);
  const selectedRuntime = getProfileRuntime(selectedProfile);

  useEffect(() => {
    if (requiresContainer) {
      setExecutionMode('container');
    }
  }, [requiresContainer]);

  const isSelectedProfileManaged = Boolean(selectedProfile?.settings?.metadata?.managed);

  const filteredProfiles = useMemo(() => {
    const query = searchQuery.trim().toLowerCase();
    if (!query) {
      return profiles;
    }

    return profiles.filter(profile => {
      const searchableText = [
        profile.name,
        profile.description,
        profile.settings?.securitySettings?.workingDirectory ||
          profile.settings?.sandbox?.workingDirectory,
        ...(profile.categories || []),
      ]
        .join(' ')
        .toLowerCase();

      return searchableText.includes(query);
    });
  }, [profiles, searchQuery]);

  const filters: FilterPill[] = [{ id: 'all', label: 'All', count: filteredProfiles.length }];

  const profileSections = useMemo(
    () =>
      Array.from(
        filteredProfiles.reduce((map, profile) => {
          const label = primaryTerminalCategory(profile);
          const key = label.toLowerCase();
          if (!map.has(key)) {
            map.set(key, { id: key, label, items: [] as TerminalProfile[] });
          }
          map.get(key)!.items.push(profile);
          return map;
        }, new Map<string, { id: string; label: string; items: TerminalProfile[] }>())
      )
        .map(([, section]) => ({
          ...section,
          items: section.items.sort((a, b) => a.name.localeCompare(b.name)),
        }))
        .sort((a, b) => a.label.localeCompare(b.label)),
    [filteredProfiles]
  );

  const handleProfileInfoDirtyChange = useCallback((dirty: boolean) => {
    setProfileInfoDirty(dirty);
  }, []);

  const handleSecurityDirtyChange = useCallback((dirty: boolean) => {
    setSecurityDirty(dirty);
  }, []);

  const handleProfileInfoSavingChange = useCallback((saving: boolean) => {
    setProfileInfoSaving(saving);
  }, []);

  const handleSecuritySavingChange = useCallback((saving: boolean) => {
    setSecuritySaving(saving);
  }, []);

  const tabs: TabConfig[] = useMemo(
    () => [
      {
        id: 'info',
        label: 'Details',
        icon: <Info size={16} />,
        component: TerminalProfileInfoTabContent,
        additionalProps: {
          onUpdateProfile: handleProfileDetailsUpdate,
          onDirtyChange: handleProfileInfoDirtyChange,
          onSavingChange: handleProfileInfoSavingChange,
          resetSignal,
          saveSignal: profileSaveSignal,
          disabled: isSelectedProfileManaged,
        },
      },
      {
        id: 'security',
        label: 'Security',
        icon: <Shield size={16} />,
        component: TerminalSecuritySettingsTabContent,
        additionalProps: {
          onUpdateSecurity: handleSecurityUpdate,
          onDirtyChange: handleSecurityDirtyChange,
          onSavingChange: handleSecuritySavingChange,
          resetSignal,
          saveSignal: securitySaveSignal,
          disabled: isSelectedProfileManaged,
        },
      },
      {
        id: 'sessions',
        label: 'Sessions',
        icon: <History size={16} />,
        component: TerminalSessionHistoryTabContent,
      },
    ],
    [
      handleProfileDetailsUpdate,
      handleProfileInfoDirtyChange,
      handleProfileInfoSavingChange,
      handleSecurityDirtyChange,
      handleSecuritySavingChange,
      handleSecurityUpdate,
      resetSignal,
      profileSaveSignal,
      securitySaveSignal,
      isSelectedProfileManaged,
    ]
  );

  const buildTerminalProfileEnhancementPrompt = useCallback(
    (profile: TerminalProfile, userPrompt?: string): string => {
      const security = profile.settings?.securitySettings || profile.settings?.sandbox;
      const snapshot = {
        id: profile.id,
        name: profile.name,
        description: profile.description,
        allowedCommands: security?.allowedCommands ?? [],
        allowedReadDirectories: security?.allowedReadDirectories ?? [],
        allowedWriteDirectories: security?.allowedWriteDirectories ?? [],
        environmentVariables: security?.environmentVariables ?? {},
        executionMode: security?.executionMode,
        isManaged: profile.settings?.metadata?.managed ?? false,
      };

      const goal = userPrompt?.trim()
        ? userPrompt.trim()
        : 'Propose sandbox improvements that reinforce security while keeping necessary workflows available.';

      return [
        'You are the Terminal Profile Builder agent. Review the current profile configuration and propose actionable updates.',
        'Highlight security implications, provide recommended allowlist changes, and suggest validation steps.',
        '',
        '## Current Profile Snapshot',
        JSON.stringify(snapshot, null, 2),
        '',
        `## Requested Focus\n${goal}`,
      ].join('\n');
    },
    []
  );

  const fetchPreferredProvider = useCallback(async (): Promise<SessionProvider> => {
    try {
      const response = await api.call<{
        success: boolean;
        settings: { llmProvider?: 'anthropic' | 'openai' };
      }>({
        method: 'GET',
        path: '/system/user-settings',
      });

      if (response.success && response.settings.llmProvider) {
        const resolved = response.settings.llmProvider === 'anthropic' ? 'claude' : 'codex';
        if (preferredProviderRef.current !== resolved) {
          preferredProviderRef.current = resolved;
          setEnhanceSessionProvider(resolved);
        }
        return resolved;
      }

      return preferredProviderRef.current;
    } catch (error) {
      console.error('❌ [TerminalPage] Failed to resolve preferred provider:', error);
      return preferredProviderRef.current;
    }
  }, []);

  useEffect(() => {
    void fetchPreferredProvider();
  }, [fetchPreferredProvider]);

  const handleEnhanceProfile = useCallback(
    async (userInstruction?: string) => {
      if (!selectedProfile) {
        toast.error('Select a terminal profile to enhance first.');
        return;
      }

      try {
        const prompt = buildTerminalProfileEnhancementPrompt(selectedProfile, userInstruction);
        const provider = await fetchPreferredProvider();

        setEnhanceSessionInitialSession(null);
        setEnhanceSessionInitialMessage(prompt);
        setEnhanceSessionProvider(provider);
        setShowEnhanceSessionDialog(true);
      } catch (error) {
        console.error('Failed to prepare terminal profile enhancement session:', error);
        toast.error('Unable to start enhancement session. Please try again.');
      }
    },
    [buildTerminalProfileEnhancementPrompt, fetchPreferredProvider, selectedProfile, toast]
  );

  // Actions for detail panel
  const actions: ActionConfig[] = selectedProfile
    ? [
        {
          id: 'launch',
          label: launchingProfiles.has(selectedProfile.id)
            ? 'Launching...'
            : 'Launch',
          variant: 'primary',
          icon: <Terminal size={16} />,
          loading: launchingProfiles.has(selectedProfile.id),
          onClick: () => handleLaunchProfile(selectedProfile.id),
        },
        {
          id: 'enhance',
          label: 'Enhance',
          variant: 'secondary',
          icon: <Sparkles size={16} />,
          onClick: () => {
            void handleEnhanceProfile();
          },
          onPhraseClick: phrase => {
            void handleEnhanceProfile(phrase.phrase);
          },
          examplePhrases: [
            { phrase: 'Restrict this profile to read-only access except ${session} and ${session_tools}.', safeForAutoLaunch: true },
            { phrase: 'Allow git, npm, and vitest while keeping destructive commands blocked.' },
            { phrase: 'Document usage notes and validation steps for this sandbox.' },
          ],
        },
      ]
    : [];

  const hasUnsavedChanges = profileInfoDirty || securityDirty;

  useEffect(() => {
    setProfileInfoDirty(false);
    setSecurityDirty(false);
    setResetSignal(prev => prev + 1);
  }, [selectedProfile?.id]);

  const handleFooterReset = useCallback(() => {
    setResetSignal(prev => prev + 1);
    setProfileInfoDirty(false);
    setSecurityDirty(false);
  }, []);

  const handleFooterSave = useCallback(() => {
    if (!hasUnsavedChanges || isSelectedProfileManaged || profileInfoSaving || securitySaving) {
      return;
    }
    setProfileSaveSignal(prev => prev + 1);
    setSecuritySaveSignal(prev => prev + 1);
  }, [hasUnsavedChanges, isSelectedProfileManaged, profileInfoSaving, securitySaving]);

  const leftFooterActions: FooterAction[] = selectedProfile
    ? [
        {
          id: 'reset',
          label: 'Reset Changes',
          variant: 'secondary',
          icon: <RotateCcw size={16} />,
          onClick: handleFooterReset,
          disabled:
            !hasUnsavedChanges || profileInfoSaving || securitySaving || isSelectedProfileManaged,
        },
        {
          id: 'delete',
          label: 'Delete Profile',
          variant: 'danger',
          icon: <Trash2 size={16} />,
          onClick: () => {
            void handleDeleteProfile(selectedProfile.id);
          },
          disabled: isSelectedProfileManaged || profileInfoSaving || securitySaving,
          tooltip: isSelectedProfileManaged ? 'Managed profiles cannot be deleted' : undefined,
        },
      ]
    : [];

  const rightFooterActions: FooterAction[] = selectedProfile
    ? [
        {
          id: 'save',
          label: 'Save Changes',
          variant: 'primary',
          onClick: handleFooterSave,
          disabled: !hasUnsavedChanges || isSelectedProfileManaged,
          loading: profileInfoSaving || securitySaving,
        },
      ]
    : [];

  // Custom list item renderer to include terminal-specific icon
  const renderListItem = (item: TerminalProfile, isSelected: boolean, onClick: () => void) => (
    <div
      key={item.id}
      className={`px-4 py-3 rounded-xl text-sm transition-all duration-300 cursor-pointer ${
        isSelected
          ? 'sidebar-selected text-white shadow-lg'
          : 'glass-light border border-primary-200/30 hover:bg-primary-50/80 dark:hover:bg-primary-900/20 text-neutral-700 dark:text-neutral-300'
      }`}
      onClick={onClick}
    >
      <div className="flex items-start gap-3">
        <div
          className={`p-2 rounded-lg ${
            isSelected
              ? 'bg-white/15 text-white'
              : 'bg-neutral-100 dark:bg-neutral-800 text-neutral-600 dark:text-neutral-300'
          }`}
        >
          <Terminal className="w-5 h-5" />
        </div>
        <div className="flex-1 min-w-0">
          <div
            className={`flex items-center gap-2 font-medium truncate ${isSelected ? 'text-white' : ''}`}
          >
            <span className="truncate">{item.name}</span>
          </div>
          <div
            className={`text-xs leading-relaxed line-clamp-2 ${
              isSelected ? 'text-white/80' : 'text-neutral-500 dark:text-neutral-400'
            }`}
          >
            {item.description || 'No description available'}
          </div>
          {item.categories && item.categories.length > 0 && (
            <div className="mt-2 flex flex-wrap gap-1">
              {item.categories.map(category => (
                <span
                  key={`${item.id}-${category}`}
                  className={`inline-flex items-center rounded-full px-2 py-0.5 text-[11px] font-medium ${
                    isSelected
                      ? 'bg-white/15 text-white'
                      : 'bg-neutral-100 dark:bg-neutral-700 text-neutral-600 dark:text-neutral-200'
                  }`}
                >
                  {category}
                </span>
              ))}
            </div>
          )}
          {(item.settings?.securitySettings?.workingDirectory ||
            item.settings?.sandbox?.workingDirectory) && (
            <div className={`text-xs mt-1 ${isSelected ? 'text-blue-300' : 'text-blue-600'}`}>
              {item.settings?.securitySettings?.workingDirectory ||
                item.settings?.sandbox?.workingDirectory}
            </div>
          )}
        </div>
      </div>
    </div>
  );

  return (
    <div className="h-full">
      <TwoPaneLayout>
        <ListSidebar
          title="Terminals"
          description="Create, secure, and launch predefined terminal environments for your agents."
          sections={profileSections}
          selectedId={selectedProfileId}
          onSelect={setSelectedProfileId}
          loading={loading}
          searchQuery={searchQuery}
          onSearchChange={setSearchQuery}
          searchPlaceholder="Search profiles..."
          filters={filters}
          activeFilter="all"
          onFilterChange={() => {}}
          onCreateAction={() => setShowCreateModal(true)}
          createButtonText="Create"
          renderItem={renderListItem}
          emptyStateTitle="No terminal profiles yet"
          emptyStateDescription="Create your first terminal profile"
        />

        <DetailView
          item={selectedProfile}
          tabs={tabs}
          actions={actions}
          title={selectedProfile?.name || 'Details'}
          subtitle={
            selectedProfile
              ? selectedProfile.description || 'Document how to use this terminal profile.'
              : undefined
          }
          emptyStateTitle="Select a terminal profile to view details"
          emptyStateDescription="Create a new profile or choose one from the list"
          footerLeftActions={leftFooterActions}
          footerRightActions={rightFooterActions}
        />
      </TwoPaneLayout>

      {/* Create Profile Modal */}
      <AgentSessionDialog
        isOpen={showEnhanceSessionDialog}
        onClose={() => {
          setShowEnhanceSessionDialog(false);
          setEnhanceSessionInitialSession(null);
        }}
        agentId={TERMINAL_PROFILE_BUILDER_AGENT_ID}
        provider={enhanceSessionProvider}
        initialMessage={enhanceSessionInitialMessage}
        shouldPrefillInitialMessage={false}
        messagePlaceholder="Describe the command or filesystem policy changes you want for this terminal profile."
        initialSession={enhanceSessionInitialSession}
      />

      {showCreateModal && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50">
          <div className="bg-white dark:bg-neutral-800 rounded-lg p-6 w-full max-w-2xl mx-4 max-h-[90vh] overflow-y-auto">
            <h2 className="text-lg font-medium text-neutral-900 dark:text-neutral-100 mb-4">
              Create New Terminal Profile
            </h2>

            <div className="space-y-4">
              <div>
                <label className="block text-sm font-medium text-neutral-700 dark:text-neutral-300 mb-2">
                  Profile Name
                </label>
                <input
                  type="text"
                  value={newProfileName}
                  onChange={e => setNewProfileName(e.target.value)}
                  placeholder="e.g., Development Terminal"
                  className="w-full px-3 py-2 border border-neutral-300 dark:border-neutral-600 rounded-lg bg-neutral-50 dark:bg-neutral-700 text-neutral-900 dark:text-neutral-100 focus:ring-2 focus:ring-primary-500 focus:border-transparent"
                />
              </div>

              <div>
                <label className="block text-sm font-medium text-neutral-700 dark:text-neutral-300 mb-2">
                  Description (Optional)
                </label>
                <textarea
                  value={newProfileDescription}
                  onChange={e => setNewProfileDescription(e.target.value)}
                  placeholder="Describe what this terminal profile will be used for"
                  rows={3}
                  className="w-full px-3 py-2 border border-neutral-300 dark:border-neutral-600 rounded-lg bg-neutral-50 dark:bg-neutral-700 text-neutral-900 dark:text-neutral-100 focus:ring-2 focus:ring-primary-500 focus:border-transparent"
                />
              </div>

              <div>
                <label className="block text-sm font-medium text-neutral-700 dark:text-neutral-300 mb-2">
                  Categories (Optional)
                </label>
                <input
                  type="text"
                  value={newProfileCategory}
                  onChange={e => setNewProfileCategory(e.target.value)}
                  placeholder="Managed, Production"
                  className="w-full px-3 py-2 border border-neutral-300 dark:border-neutral-600 rounded-lg bg-neutral-50 dark:bg-neutral-700 text-neutral-900 dark:text-neutral-100 focus:ring-2 focus:ring-primary-500 focus:border-transparent"
                />
                <p className="mt-1 text-xs text-neutral-500 dark:text-neutral-400">
                  Separate multiple categories with commas.
                </p>
              </div>

              <div>
                <label className="block text-sm font-medium text-neutral-700 dark:text-neutral-300 mb-2">
                  Working Directory (Optional)
                </label>
                <input
                  type="text"
                  value={newProfileWorkingDir}
                  onChange={e => setNewProfileWorkingDir(e.target.value)}
                  placeholder="e.g., ~ (home) or ~/Projects or ~/Documents"
                  className="w-full px-3 py-2 border border-neutral-300 dark:border-neutral-600 rounded-lg bg-neutral-50 dark:bg-neutral-700 text-neutral-900 dark:text-neutral-100 focus:ring-2 focus:ring-primary-500 focus:border-transparent"
                />
              </div>

              <div className="border-t border-neutral-200 dark:border-neutral-700 pt-4">
                <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 mb-4">
                  <div className="flex items-center gap-2">
                    <Shield size={16} className="text-blue-500" />
                    <span className="text-sm font-medium text-neutral-700 dark:text-neutral-300">
                      Security Configuration
                    </span>
                  </div>
                  <p className="text-xs text-neutral-500 dark:text-neutral-400">
                    Customize the sandbox for this profile. Leave commands empty to keep the default
                    safe command allowlist.
                  </p>
                </div>

                <div className="space-y-4 bg-neutral-50 dark:bg-neutral-700/50 p-4 rounded-lg">
                  <div>
                    <label className="block text-xs font-medium text-neutral-600 dark:text-neutral-400 mb-1">
                      Allowed Commands (one per line)
                    </label>
                    <textarea
                      value={securityConfig.allowedCommands?.join('\n') || ''}
                      onChange={e =>
                        setSecurityConfig(prev => ({
                          ...prev,
                          allowedCommands: e.target.value
                            .split('\n')
                            .map(cmd => cmd.trim())
                            .filter(Boolean),
                        }))
                      }
                      placeholder="ls\nnpm\ngit"
                      rows={3}
                      className="w-full px-2 py-1 text-xs border border-neutral-300 dark:border-neutral-600 rounded bg-white dark:bg-neutral-800 text-neutral-900 dark:text-neutral-100"
                    />
                    <p className="text-[11px] text-neutral-500 dark:text-neutral-400 mt-1">
                      Leave blank to keep the default safe commands and list additional binaries to
                      expand the allowlist.
                    </p>
                  </div>

                  <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                    <div>
                      <label className="block text-xs font-medium text-neutral-600 dark:text-neutral-400 mb-1">
                        Allowed Read Directories (one per line)
                      </label>
                      <textarea
                        value={(securityConfig.allowedReadDirectories || []).join('\n')}
                        onChange={e =>
                          setSecurityConfig(prev => ({
                            ...prev,
                            allowedReadDirectories: e.target.value
                              .split('\n')
                              .map(dir => dir.trim())
                              .filter(Boolean),
                          }))
                        }
                        placeholder={'${workspace}\n${session}\n~\n/tmp'}
                        rows={3}
                        className="w-full px-2 py-1 text-xs border border-neutral-300 dark:border-neutral-600 rounded bg-white dark:bg-neutral-800 text-neutral-900 dark:text-neutral-100"
                      />
                      <p className="text-[11px] text-neutral-500 dark:text-neutral-400 mt-1 flex flex-wrap items-center gap-2">
                        <span className="flex items-center gap-1">
                          Use <code className="font-mono">{'${workspace}'}</code>
                          <span className="group relative inline-flex items-center">
                            <HelpCircle
                              className="h-3.5 w-3.5 text-neutral-400 dark:text-neutral-500 cursor-help"
                              aria-label="Workspace placeholder information"
                            />
                            <span className="pointer-events-none absolute left-full top-1/2 ml-2 -translate-y-1/2 whitespace-nowrap rounded-md bg-neutral-900 text-white dark:bg-neutral-100 dark:text-neutral-900 px-2 py-1 text-[10px] opacity-0 group-hover:opacity-100 transition-opacity duration-150 shadow-lg z-10">
                              Expands to the root of your current project workspace.
                            </span>
                          </span>
                        </span>
                        <span>and</span>
                        <span className="flex items-center gap-1">
                          <code className="font-mono">{'${session}'}</code>
                          <span className="group relative inline-flex items-center">
                            <HelpCircle
                              className="h-3.5 w-3.5 text-neutral-400 dark:text-neutral-500 cursor-help"
                              aria-label="Session placeholder information"
                            />
                            <span className="pointer-events-none absolute left-full top-1/2 ml-2 -translate-y-1/2 whitespace-nowrap rounded-md bg-neutral-900 text-white dark:bg-neutral-100 dark:text-neutral-900 px-2 py-1 text-[10px] opacity-0 group-hover:opacity-100 transition-opacity duration-150 shadow-lg z-10">
                              Resolves to the isolated storage directory for this agent session.
                            </span>
                          </span>
                        </span>
                        <span>placeholders to scope what the agent may inspect.</span>
                      </p>
                    </div>

                    <div>
                      <label className="block text-xs font-medium text-neutral-600 dark:text-neutral-400 mb-1">
                        Allowed Write Directories (one per line)
                      </label>
                      <textarea
                        value={(securityConfig.allowedWriteDirectories || []).join('\n')}
                        onChange={e =>
                          setSecurityConfig(prev => ({
                            ...prev,
                            allowedWriteDirectories: e.target.value
                              .split('\n')
                              .map(dir => dir.trim())
                              .filter(Boolean),
                          }))
                        }
                        placeholder={'${session}\n${session_tools}\n/tmp'}
                        rows={3}
                        className="w-full px-2 py-1 text-xs border border-neutral-300 dark:border-neutral-600 rounded bg-white dark:bg-neutral-800 text-neutral-900 dark:text-neutral-100"
                      />
                      <p className="text-[11px] text-neutral-500 dark:text-neutral-400 mt-1 flex flex-wrap items-center gap-2">
                        <span className="flex items-center gap-1">
                          <code className="font-mono">{'${session}'}</code>
                          <span className="group relative inline-flex items-center">
                            <HelpCircle
                              className="h-3.5 w-3.5 text-neutral-400 dark:text-neutral-500 cursor-help"
                              aria-label="Session placeholder information"
                            />
                            <span className="pointer-events-none absolute left-full top-1/2 ml-2 -translate-y-1/2 whitespace-nowrap rounded-md bg-neutral-900 text-white dark:bg-neutral-100 dark:text-neutral-900 px-2 py-1 text-[10px] opacity-0 group-hover:opacity-100 transition-opacity duration-150 shadow-lg z-10">
                              Resolves to the isolated storage directory for this agent session.
                            </span>
                          </span>
                        </span>
                        <span className="flex items-center gap-1">
                          <code className="font-mono">{'${session_tools}'}</code>
                          <span className="group relative inline-flex items-center">
                            <HelpCircle
                              className="h-3.5 w-3.5 text-neutral-400 dark:text-neutral-500 cursor-help"
                              aria-label="Tool directory placeholder information"
                            />
                            <span className="pointer-events-none absolute left-full top-1/2 ml-2 -translate-y-1/2 whitespace-nowrap rounded-md bg-neutral-900 text-white dark:bg-neutral-100 dark:text-neutral-900 px-2 py-1 text-[10px] opacity-0 group-hover:opacity-100 transition-opacity duration-150 shadow-lg z-10">
                              Points to ~/.aglit-ai/tools/&lt;session-id&gt; for the active session.
                            </span>
                          </span>
                        </span>
                        <span>so Only trusted output locations gain write access.</span>
                      </p>
                    </div>
                  </div>
                </div>
              </div>
            </div>

            <div className="flex gap-3 mt-6">
              <button
                onClick={() => setShowCreateModal(false)}
                className="flex-1 px-4 py-2 border border-neutral-300 dark:border-neutral-600 text-neutral-700 dark:text-neutral-300 rounded-lg hover:bg-neutral-50 dark:hover:bg-neutral-700 transition-colors"
              >
                Cancel
              </button>
              <button
                onClick={handleCreateProfile}
                disabled={!newProfileName.trim()}
                className="flex-1 px-4 py-2 bg-primary-600 hover:bg-primary-700 disabled:bg-neutral-300 disabled:text-neutral-500 text-white rounded-lg transition-colors"
              >
                Create Profile
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
