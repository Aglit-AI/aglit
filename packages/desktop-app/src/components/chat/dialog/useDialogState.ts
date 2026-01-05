/**
 * useDialogState - Dialog Visibility State Management
 *
 * Consolidates all dialog open/close states for ChatDialog.
 * Reduces useState clutter and provides a single interface for dialog control.
 */
import { useCallback, useState } from 'react';

import type { components } from '@aglit-ai/types';

import type {
  ChatConfigSection,
  ChatSessionSettingsTab,
} from './ChatSessionSettingsDialog';

type Agent = components['schemas']['Agent'];

export type { ChatConfigSection, ChatSessionSettingsTab };

interface UseDialogStateResult {
  // Publish dialog
  publishDialogOpen: boolean;
  setPublishDialogOpen: React.Dispatch<React.SetStateAction<boolean>>;
  publishApiAgent: Agent | null;
  setPublishApiAgent: React.Dispatch<React.SetStateAction<Agent | null>>;
  publishLoading: boolean;
  setPublishLoading: React.Dispatch<React.SetStateAction<boolean>>;
  openPublishDialog: (agent: Agent) => void;
  closePublishDialog: () => void;

  // Settings dialog
  settingsDialogOpen: boolean;
  setSettingsDialogOpen: React.Dispatch<React.SetStateAction<boolean>>;
  settingsDialogTab: ChatSessionSettingsTab;
  setSettingsDialogTab: React.Dispatch<React.SetStateAction<ChatSessionSettingsTab>>;
  configSection: ChatConfigSection;
  setConfigSection: React.Dispatch<React.SetStateAction<ChatConfigSection>>;
  openSettingsDialog: (tab?: ChatSessionSettingsTab, section?: ChatConfigSection) => void;
  closeSettingsDialog: () => void;

  // Docs dialog
  docsDialogOpen: boolean;
  setDocsDialogOpen: React.Dispatch<React.SetStateAction<boolean>>;
  openDocsDialog: () => void;
  closeDocsDialog: () => void;

  // Rename dialog
  renameDialogOpen: boolean;
  setRenameDialogOpen: React.Dispatch<React.SetStateAction<boolean>>;
  renameValue: string;
  setRenameValue: React.Dispatch<React.SetStateAction<string>>;
  renameSubmitting: boolean;
  setRenameSubmitting: React.Dispatch<React.SetStateAction<boolean>>;
  openRenameDialog: (currentName: string) => void;
  closeRenameDialog: () => void;

  // Delete dialog
  deleteDialogOpen: boolean;
  setDeleteDialogOpen: React.Dispatch<React.SetStateAction<boolean>>;
  deleteSubmitting: boolean;
  setDeleteSubmitting: React.Dispatch<React.SetStateAction<boolean>>;
  openDeleteDialog: () => void;
  closeDeleteDialog: () => void;

  // Reject reason dialog
  showRejectReasonDialog: boolean;
  setShowRejectReasonDialog: React.Dispatch<React.SetStateAction<boolean>>;
  rejectReason: string;
  setRejectReason: React.Dispatch<React.SetStateAction<string>>;
  openRejectReasonDialog: () => void;
  closeRejectReasonDialog: () => void;

  // Close resources loading
  closeResourcesLoading: boolean;
  setCloseResourcesLoading: (loading: boolean) => void;
}

export function useDialogState(): UseDialogStateResult {
  // Publish dialog
  const [publishDialogOpen, setPublishDialogOpen] = useState(false);
  const [publishApiAgent, setPublishApiAgent] = useState<Agent | null>(null);
  const [publishLoading, setPublishLoading] = useState(false);

  // Settings dialog
  const [settingsDialogOpen, setSettingsDialogOpen] = useState(false);
  const [settingsDialogTab, setSettingsDialogTab] = useState<ChatSessionSettingsTab>('details');
  const [configSection, setConfigSection] = useState<ChatConfigSection>('session');

  // Docs dialog
  const [docsDialogOpen, setDocsDialogOpen] = useState(false);

  // Rename dialog
  const [renameDialogOpen, setRenameDialogOpen] = useState(false);
  const [renameValue, setRenameValue] = useState('');
  const [renameSubmitting, setRenameSubmitting] = useState(false);

  // Delete dialog
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);
  const [deleteSubmitting, setDeleteSubmitting] = useState(false);

  // Reject reason dialog
  const [showRejectReasonDialog, setShowRejectReasonDialog] = useState(false);
  const [rejectReason, setRejectReason] = useState('');

  // Close resources loading
  const [closeResourcesLoading, setCloseResourcesLoading] = useState(false);

  // Publish dialog handlers
  const openPublishDialog = useCallback((agent: Agent) => {
    setPublishApiAgent(agent);
    setPublishDialogOpen(true);
  }, []);

  const closePublishDialog = useCallback(() => {
    setPublishDialogOpen(false);
    setPublishApiAgent(null);
    setPublishLoading(false);
  }, []);

  // Settings dialog handlers
  const openSettingsDialog = useCallback(
    (tab: ChatSessionSettingsTab = 'details', section: ChatConfigSection = 'session') => {
      setSettingsDialogTab(tab);
      setConfigSection(section);
      setSettingsDialogOpen(true);
    },
    []
  );

  const closeSettingsDialog = useCallback(() => {
    setSettingsDialogOpen(false);
  }, []);

  // Docs dialog handlers
  const openDocsDialog = useCallback(() => {
    setDocsDialogOpen(true);
  }, []);

  const closeDocsDialog = useCallback(() => {
    setDocsDialogOpen(false);
  }, []);

  // Rename dialog handlers
  const openRenameDialog = useCallback((currentName: string) => {
    setRenameValue(currentName);
    setRenameDialogOpen(true);
  }, []);

  const closeRenameDialog = useCallback(() => {
    setRenameDialogOpen(false);
    setRenameValue('');
    setRenameSubmitting(false);
  }, []);

  // Delete dialog handlers
  const openDeleteDialog = useCallback(() => {
    setDeleteDialogOpen(true);
  }, []);

  const closeDeleteDialog = useCallback(() => {
    setDeleteDialogOpen(false);
    setDeleteSubmitting(false);
  }, []);

  // Reject reason dialog handlers
  const openRejectReasonDialog = useCallback(() => {
    setShowRejectReasonDialog(true);
  }, []);

  const closeRejectReasonDialog = useCallback(() => {
    setShowRejectReasonDialog(false);
    setRejectReason('');
  }, []);

  return {
    // Publish
    publishDialogOpen,
    setPublishDialogOpen,
    publishApiAgent,
    setPublishApiAgent,
    publishLoading,
    setPublishLoading,
    openPublishDialog,
    closePublishDialog,

    // Settings
    settingsDialogOpen,
    setSettingsDialogOpen,
    settingsDialogTab,
    setSettingsDialogTab,
    configSection,
    setConfigSection,
    openSettingsDialog,
    closeSettingsDialog,

    // Docs
    docsDialogOpen,
    setDocsDialogOpen,
    openDocsDialog,
    closeDocsDialog,

    // Rename
    renameDialogOpen,
    setRenameDialogOpen,
    renameValue,
    setRenameValue,
    renameSubmitting,
    setRenameSubmitting,
    openRenameDialog,
    closeRenameDialog,

    // Delete
    deleteDialogOpen,
    setDeleteDialogOpen,
    deleteSubmitting,
    setDeleteSubmitting,
    openDeleteDialog,
    closeDeleteDialog,

    // Reject reason
    showRejectReasonDialog,
    setShowRejectReasonDialog,
    rejectReason,
    setRejectReason,
    openRejectReasonDialog,
    closeRejectReasonDialog,

    // Close resources
    closeResourcesLoading,
    setCloseResourcesLoading,
  };
}
