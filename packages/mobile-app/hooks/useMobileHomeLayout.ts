import type { Dispatch, MutableRefObject, SetStateAction } from 'react';
import { useCallback, useEffect, useMemo, useRef } from 'react';
import type { NativeScrollEvent, NativeSyntheticEvent, ScrollView as ScrollViewType } from 'react-native';

type UseMobileHomeLayoutProps<TAgent> = {
  windowWidth: number;
  agentsPage: number;
  setAgentsPage: Dispatch<SetStateAction<number>>;
  displayedAgents: TAgent[];
};

type UseMobileHomeLayoutResult<TAgent> = {
  agentPages: TAgent[][];
  sectionMaxWidth: number;
  agentCardWidth: number;
  agentPageWidth: number;
  agentsPagerRef: MutableRefObject<ScrollViewType | null>;
  handleAgentsPagerMomentumEnd: (event: NativeSyntheticEvent<NativeScrollEvent>) => void;
  buildCardSize: number;
  taskCardWidth: number;
  widgetCardWidth: number;
};

export function useMobileHomeLayout<TAgent>(
  props: UseMobileHomeLayoutProps<TAgent>
): UseMobileHomeLayoutResult<TAgent> {
  const { windowWidth, agentsPage, setAgentsPage, displayedAgents } = props;

  const agentPages = useMemo<TAgent[][]>(() => {
    if (displayedAgents.length === 0) {
      return [];
    }
    const pages: TAgent[][] = [];
    for (let i = 0; i < displayedAgents.length; i += 1) {
      pages.push(displayedAgents.slice(i, i + 1));
    }
    return pages;
  }, [displayedAgents]);

  const totalAgentPages = agentPages.length;

  const sectionMaxWidth = useMemo(() => {
    if (windowWidth >= 768) {
      return windowWidth - 80;
    } else if (windowWidth >= 600) {
      return windowWidth - 60;
    }
    return 400;
  }, [windowWidth]);

  const agentCardWidth = useMemo(() => {
    if (windowWidth >= 768) {
      return Math.floor((sectionMaxWidth - 32) / 2.5);
    } else if (windowWidth >= 600) {
      return Math.floor((sectionMaxWidth - 24) / 2.2);
    }
    return Math.min(Math.max(windowWidth - 72, 280), 520);
  }, [sectionMaxWidth, windowWidth]);

  const agentPageWidth = useMemo(() => agentCardWidth + 16, [agentCardWidth]);
  const agentsPagerRef = useRef<ScrollViewType | null>(null);
  const agentsShouldAnimateRef = useRef(false);

  const scrollAgentsToPage = useCallback(
    (pageIndex: number, animated = true) => {
      if (!agentsPagerRef.current) {
        return;
      }
      agentsPagerRef.current.scrollTo({
        x: pageIndex * agentPageWidth,
        animated,
      });
    },
    [agentPageWidth]
  );

  const handleAgentsPagerMomentumEnd = useCallback(
    (event: NativeSyntheticEvent<NativeScrollEvent>) => {
      const offsetX = event.nativeEvent.contentOffset.x;
      const pageIndex = Math.round(offsetX / agentPageWidth);
      if (pageIndex !== agentsPage) {
        agentsShouldAnimateRef.current = false;
        setAgentsPage(pageIndex);
      }
    },
    [agentPageWidth, agentsPage, setAgentsPage]
  );

  useEffect(() => {
    const maxIndex = Math.max(0, totalAgentPages - 1);
    const targetIndex = Math.min(agentsPage, maxIndex);
    const animated = agentsShouldAnimateRef.current;

    if (targetIndex !== agentsPage) {
      setAgentsPage(targetIndex);
      scrollAgentsToPage(targetIndex, animated);
      agentsShouldAnimateRef.current = false;
      return;
    }

    scrollAgentsToPage(targetIndex, animated);
    agentsShouldAnimateRef.current = false;
  }, [agentsPage, scrollAgentsToPage, setAgentsPage, totalAgentPages]);

  const buildCardSize = useMemo(() => {
    const gap = 12;
    const columns = 2;
    let maxCardSize = 160;
    if (windowWidth >= 768) {
      maxCardSize = 300;
    } else if (windowWidth >= 600) {
      maxCardSize = 260;
    }
    const availableWidth = Math.max(windowWidth - 48, 280);
    const computed = (availableWidth - gap * (columns - 1)) / columns;
    return Math.max(120, Math.min(computed, maxCardSize));
  }, [windowWidth]);

  const taskCardWidth = useMemo(
    () => Math.max(272, Math.min(Math.round(buildCardSize * 2.02), 420)),
    [buildCardSize]
  );

  const widgetCardWidth = useMemo(
    () => Math.max(200, Math.min(Math.round(buildCardSize * 1.2), 300)),
    [buildCardSize]
  );

  return {
    agentPages,
    sectionMaxWidth,
    agentCardWidth,
    agentPageWidth,
    agentsPagerRef,
    handleAgentsPagerMomentumEnd,
    buildCardSize,
    taskCardWidth,
    widgetCardWidth,
  };
}
