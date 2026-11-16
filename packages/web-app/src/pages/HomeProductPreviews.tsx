import desktopChats from '../../../store-screenshots/images/apple/mac/01-multiple-chats.webp';
import desktopControls from '../../../store-screenshots/images/apple/mac/02-desktop-controls.webp';
import recentChats from '../../../store-screenshots/images/apple/mac/03-recent-chats.webp';
import computers from '../../../store-screenshots/images/apple/mac/04-computers.webp';
import files from '../../../store-screenshots/images/apple/mac/05-files.webp';
import terminal from '../../../store-screenshots/images/apple/mac/06-terminal.webp';
import taskBoard from '../../../store-screenshots/images/apple/mac/07-task-board.webp';
import notifications from '../../../store-screenshots/images/apple/mac/08-notifications.webp';
import wideChat from '../../../store-screenshots/images/apple/mac/09-wide-chat.webp';
import mobileTasks from '../../../store-screenshots/images/apple/iphone/07-tasks.webp';
import mobileNotifications from '../../../store-screenshots/images/apple/iphone/08-notifications.webp';
import mobileMarkets from '../../../store-screenshots/images/apple/iphone/01-markets.webp';
import mobileComputers from '../../../store-screenshots/images/apple/iphone/04-computers.webp';

type ProductPreviewImage = {
  src: string;
  alt: string;
  width: number;
  height: number;
  portrait?: boolean;
  mobile?: {src: string; width: number; height: number};
};

export type ProductScene = {
  id: string;
  title: string;
  shortTitle: string;
  caption: string;
  preview?: ProductPreviewImage;
  mode: 'new-chat' | 'tasks' | 'chat';
  visual: 'browser' | 'terminal' | 'updates' | 'board' | 'drive' | 'email' | 'mobile';
};

export const HERO_PREVIEW: ProductPreviewImage = {
  src: desktopChats,
  alt: 'Three separate Aglit mini chats for markets, monthly finances and a website, each with its own preview, conversation, files and composer.',
  width: 1920,
  height: 1200,
};

export const COMPUTER_PREVIEW: ProductPreviewImage = {
  src: computers,
  alt: 'The Aglit employee selector open over the workspace, listing employees and their computers.',
  width: 1920,
  height: 1200,
};

export const PRODUCT_SCENES: ProductScene[] = [
  {
    id: 'new-chat',
    preview: {src: desktopControls, alt: 'An expanded Aglit desktop stream with its typing, collapse, lock and audio controls.', width: 1920, height: 1200},
    title: 'Control your enrolled devices',
    shortTitle: 'Computer work',
    caption: 'Open a live desktop stream and take over when you need to. Control enrolled iPhones and Android phones through the device viewer. Other hardware requires a compatible control interface that you can access and authorize.',
    mode: 'new-chat',
    visual: 'browser',
  },
  {
    id: 'terminal-apps',
    preview: {src: terminal, alt: 'Aglit terminal output from a completed local chess-engine command, including legal-move validation and a successful process exit.', width: 1920, height: 1200},
    title: 'A terminal for useful work',
    shortTitle: 'Commands and results',
    caption: 'Run local commands and inspect their output alongside the conversation.',
    mode: 'new-chat',
    visual: 'terminal',
  },
  {
    id: 'live-updates',
    preview: {src: mobileMarkets, alt: 'Aglit on a phone showing a dated market snapshot, browser preview and saved files.', width: 851, height: 1849, portrait: true},
    title: 'Updates while the work happens',
    shortTitle: 'Live supervision',
    caption: 'Follow progress, open previews, and review the results from your phone.',
    mode: 'chat',
    visual: 'updates',
  },
  {
    id: 'tasks',
    preview: {src: taskBoard, alt: 'Aglit task board with planned, active, waiting, completed and recurring work.', width: 1920, height: 1200,
      mobile: {src: mobileTasks, width: 851, height: 1849}},
    title: 'Keep every task in view',
    shortTitle: 'Task board',
    caption: 'Track planned work, follow progress, review what needs attention and manage recurring tasks.',
    mode: 'tasks',
    visual: 'board',
  },
  {
    id: 'notifications',
    preview: {src: notifications, alt: 'Aglit unread conversations and a new-reply notification in the workspace.', width: 1920, height: 1200,
      mobile: {src: mobileNotifications, width: 851, height: 1849}},
    title: 'Know when work needs you',
    shortTitle: 'New replies',
    caption: 'See unread conversations and new replies, then return to the work that needs your attention.',
    mode: 'chat',
    visual: 'updates',
  },
  {
    id: 'wide-chat',
    preview: {src: wideChat, alt: 'A wide Aglit conversation alongside the desktop stream with collapse, typing, lock and audio controls.', width: 1920, height: 1200},
    title: 'The conversation beside the computer',
    shortTitle: 'Wide desktop workspace',
    caption: 'Keep the desktop, conversation and saved files together while you work.',
    mode: 'chat',
    visual: 'browser',
  },
  {
    id: 'recent-chats',
    preview: {src: recentChats, alt: 'Aglit recent chats showing market updates, chess analysis, a reading list and website work.', width: 1920, height: 1200},
    title: 'Pick up where you left off',
    shortTitle: 'Recent conversations',
    caption: 'Find earlier conversations and return to their previews, files and results.',
    mode: 'chat',
    visual: 'board',
  },
  {
    id: 'drive',
    preview: {src: files, alt: 'Aglit file editor with a saved Markdown market brief and its CSV in the file list.', width: 1920, height: 1200},
    title: 'Files you can open and use',
    shortTitle: 'Documents and data',
    caption: 'Open and edit the documents, code and data your assistant creates.',
    mode: 'new-chat',
    visual: 'drive',
  },
  {
    id: 'mobile',
    preview: {src: mobileComputers, alt: 'Aglit phone computer selector showing this phone alongside remote computers.', width: 851, height: 1849, portrait: true},
    title: 'Your assistant in your pocket',
    shortTitle: 'Mobile access',
    caption: 'Switch computers, follow live work, reply and open results from mobile.',
    mode: 'chat',
    visual: 'mobile',
  },
  {
    id: 'multi-chat',
    preview: HERO_PREVIEW,
    title: 'Multi Chat',
    shortTitle: 'Parallel conversations',
    caption: 'Keep multiple chats open at once, each with its own preview and files.',
    mode: 'chat',
    visual: 'browser',
  },
  {
    id: 'download-sandbox',
    title: 'Give your AI agent a mini computer',
    shortTitle: 'Sandbox',
    caption: 'Download Sandbox to give your agent its own workspace to use a browser, run commands, and work with files.',
    mode: 'new-chat',
    visual: 'terminal',
  },
];

export function ProductPreview({image, priority = false}: {image: ProductPreviewImage; priority?: boolean}) {
  return (
    <figure className={`home-product-preview${image.portrait ? ' home-product-preview-portrait' : ''}`}>
      <picture>
        {image.mobile && <source media="(max-width: 720px)" srcSet={image.mobile.src} width={image.mobile.width} height={image.mobile.height} />}
        <img src={image.src} alt={image.alt} width={image.width} height={image.height}
          loading={priority ? 'eager' : 'lazy'} fetchPriority={priority ? 'high' : 'auto'} decoding="async" />
      </picture>
    </figure>
  );
}
