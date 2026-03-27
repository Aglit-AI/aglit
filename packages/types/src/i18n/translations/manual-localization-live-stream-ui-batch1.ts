/**
 * Manual locale additions for live stream UI localization batch 1.
 */

const enLiveStreamUiBatch1 = {
  translation: {
    liveStream: {
      preview: {
        defaultTitle: 'Live Stream Preview',
        imageAlt: 'Live stream preview',
        noFrameYet: 'No frame available yet',
        loadingFrame: 'Loading frame...',
        loadingTerminalContent: 'Loading terminal content...',
        terminalTitle: 'Terminal',
        updating: 'Updating...',
        terminalConnected: 'Terminal stream connected. Content will appear shortly.',
      },
      windowHeader: {
        focusWindow: 'Focus window',
        openInEditor: 'Open in editor',
        settings: 'Settings',
        close: 'Close',
        showFrames: 'Show audit frames',
        hideFrames: 'Hide audit frames',
      },
    },
  },
} as const;

export const manualLocalizationLiveStreamUiBatch1 = {
  'en-us': enLiveStreamUiBatch1,
  'en-gb': enLiveStreamUiBatch1,
  zh: {
    translation: {
      liveStream: {
        preview: {
          defaultTitle: '实时流预览',
          imageAlt: '实时流预览',
          noFrameYet: '暂无可用画面',
          loadingFrame: '正在加载画面...',
          loadingTerminalContent: '正在加载终端内容...',
          terminalTitle: '终端',
          updating: '正在更新...',
          terminalConnected: '终端流已连接，内容即将显示。',
        },
        windowHeader: {
          focusWindow: '聚焦窗口',
          openInEditor: '在编辑器中打开',
          settings: '设置',
          close: '关闭',
          showFrames: '显示审计帧',
          hideFrames: '隐藏审计帧',
        },
      },
    },
  },
  ja: {
    translation: {
      liveStream: {
        preview: {
          defaultTitle: 'ライブストリームプレビュー',
          imageAlt: 'ライブストリームプレビュー',
          noFrameYet: 'まだ利用可能なフレームはありません',
          loadingFrame: 'フレームを読み込み中...',
          loadingTerminalContent: 'ターミナル内容を読み込み中...',
          terminalTitle: 'ターミナル',
          updating: '更新中...',
          terminalConnected: 'ターミナルストリームに接続しました。まもなく内容が表示されます。',
        },
        windowHeader: {
          focusWindow: 'ウィンドウをフォーカス',
          openInEditor: 'エディターで開く',
          settings: '設定',
          close: '閉じる',
          showFrames: '監査フレームを表示',
          hideFrames: '監査フレームを非表示',
        },
      },
    },
  },
  ko: {
    translation: {
      liveStream: {
        preview: {
          defaultTitle: '라이브 스트림 미리보기',
          imageAlt: '라이브 스트림 미리보기',
          noFrameYet: '아직 사용 가능한 프레임이 없습니다',
          loadingFrame: '프레임 로딩 중...',
          loadingTerminalContent: '터미널 콘텐츠 로딩 중...',
          terminalTitle: '터미널',
          updating: '업데이트 중...',
          terminalConnected: '터미널 스트림이 연결되었습니다. 곧 내용이 표시됩니다.',
        },
        windowHeader: {
          focusWindow: '창 포커스',
          openInEditor: '편집기에서 열기',
          settings: '설정',
          close: '닫기',
          showFrames: '감사 프레임 표시',
          hideFrames: '감사 프레임 숨기기',
        },
      },
    },
  },
  hi: {
    translation: {
      liveStream: {
        preview: {
          defaultTitle: 'लाइव स्ट्रीम पूर्वावलोकन',
          imageAlt: 'लाइव स्ट्रीम पूर्वावलोकन',
          noFrameYet: 'अभी कोई फ्रेम उपलब्ध नहीं है',
          loadingFrame: 'फ्रेम लोड हो रहा है...',
          loadingTerminalContent: 'टर्मिनल सामग्री लोड हो रही है...',
          terminalTitle: 'टर्मिनल',
          updating: 'अपडेट हो रहा है...',
          terminalConnected: 'टर्मिनल स्ट्रीम कनेक्ट हो गई है। सामग्री जल्द दिखाई देगी।',
        },
        windowHeader: {
          focusWindow: 'विंडो पर फोकस करें',
          openInEditor: 'एडिटर में खोलें',
          settings: 'सेटिंग्स',
          close: 'बंद करें',
          showFrames: 'ऑडिट फ्रेम दिखाएं',
          hideFrames: 'ऑडिट फ्रेम छिपाएं',
        },
      },
    },
  },
  es: {
    translation: {
      liveStream: {
        preview: {
          defaultTitle: 'Vista previa de transmisión en vivo',
          imageAlt: 'Vista previa de transmisión en vivo',
          noFrameYet: 'Aún no hay fotogramas disponibles',
          loadingFrame: 'Cargando fotograma...',
          loadingTerminalContent: 'Cargando contenido del terminal...',
          terminalTitle: 'Terminal',
          updating: 'Actualizando...',
          terminalConnected: 'Transmisión de terminal conectada. El contenido aparecerá pronto.',
        },
        windowHeader: {
          focusWindow: 'Enfocar ventana',
          openInEditor: 'Abrir en el editor',
          settings: 'Configuración',
          close: 'Cerrar',
          showFrames: 'Mostrar fotogramas de auditoría',
          hideFrames: 'Ocultar fotogramas de auditoría',
        },
      },
    },
  },
  fr: {
    translation: {
      liveStream: {
        preview: {
          defaultTitle: 'Apercu du flux en direct',
          imageAlt: 'Apercu du flux en direct',
          noFrameYet: 'Aucune image disponible pour le moment',
          loadingFrame: 'Chargement de l image...',
          loadingTerminalContent: 'Chargement du contenu du terminal...',
          terminalTitle: 'Terminal',
          updating: 'Mise a jour...',
          terminalConnected: 'Flux terminal connecte. Le contenu s affichera bientot.',
        },
        windowHeader: {
          focusWindow: 'Mettre la fenetre au premier plan',
          openInEditor: 'Ouvrir dans l editeur',
          settings: 'Parametres',
          close: 'Fermer',
          showFrames: 'Afficher les frames d audit',
          hideFrames: 'Masquer les frames d audit',
        },
      },
    },
  },
  de: {
    translation: {
      liveStream: {
        preview: {
          defaultTitle: 'Live-Stream-Vorschau',
          imageAlt: 'Live-Stream-Vorschau',
          noFrameYet: 'Noch kein Frame verfuegbar',
          loadingFrame: 'Frame wird geladen...',
          loadingTerminalContent: 'Terminalinhalt wird geladen...',
          terminalTitle: 'Terminal',
          updating: 'Aktualisierung...',
          terminalConnected: 'Terminal-Stream verbunden. Inhalte werden in Kuerze angezeigt.',
        },
        windowHeader: {
          focusWindow: 'Fenster fokussieren',
          openInEditor: 'Im Editor oeffnen',
          settings: 'Einstellungen',
          close: 'Schliessen',
          showFrames: 'Audit-Frames anzeigen',
          hideFrames: 'Audit-Frames ausblenden',
        },
      },
    },
  },
  it: {
    translation: {
      liveStream: {
        preview: {
          defaultTitle: 'Anteprima live stream',
          imageAlt: 'Anteprima live stream',
          noFrameYet: 'Nessun frame disponibile al momento',
          loadingFrame: 'Caricamento frame...',
          loadingTerminalContent: 'Caricamento contenuto terminale...',
          terminalTitle: 'Terminale',
          updating: 'Aggiornamento...',
          terminalConnected: 'Stream terminale connesso. Il contenuto apparira a breve.',
        },
        windowHeader: {
          focusWindow: 'Metti a fuoco finestra',
          openInEditor: 'Apri nell editor',
          settings: 'Impostazioni',
          close: 'Chiudi',
          showFrames: 'Mostra frame di audit',
          hideFrames: 'Nascondi frame di audit',
        },
      },
    },
  },
  pt: {
    translation: {
      liveStream: {
        preview: {
          defaultTitle: 'Pre-visualizacao de transmissao ao vivo',
          imageAlt: 'Pre-visualizacao de transmissao ao vivo',
          noFrameYet: 'Ainda nao ha quadro disponivel',
          loadingFrame: 'Carregando quadro...',
          loadingTerminalContent: 'Carregando conteudo do terminal...',
          terminalTitle: 'Terminal',
          updating: 'Atualizando...',
          terminalConnected: 'Transmissao do terminal conectada. O conteudo aparecera em breve.',
        },
        windowHeader: {
          focusWindow: 'Focar janela',
          openInEditor: 'Abrir no editor',
          settings: 'Configuracoes',
          close: 'Fechar',
          showFrames: 'Mostrar quadros de auditoria',
          hideFrames: 'Ocultar quadros de auditoria',
        },
      },
    },
  },
  ru: {
    translation: {
      liveStream: {
        preview: {
          defaultTitle: 'Предпросмотр прямой трансляции',
          imageAlt: 'Предпросмотр прямой трансляции',
          noFrameYet: 'Пока нет доступных кадров',
          loadingFrame: 'Загрузка кадра...',
          loadingTerminalContent: 'Загрузка содержимого терминала...',
          terminalTitle: 'Терминал',
          updating: 'Обновление...',
          terminalConnected: 'Поток терминала подключен. Содержимое скоро появится.',
        },
        windowHeader: {
          focusWindow: 'Сфокусировать окно',
          openInEditor: 'Открыть в редакторе',
          settings: 'Настройки',
          close: 'Закрыть',
          showFrames: 'Показать кадры аудита',
          hideFrames: 'Скрыть кадры аудита',
        },
      },
    },
  },
  pl: {
    translation: {
      liveStream: {
        preview: {
          defaultTitle: 'Podglad transmisji na zywo',
          imageAlt: 'Podglad transmisji na zywo',
          noFrameYet: 'Brak dostepnych klatek',
          loadingFrame: 'Ladowanie klatki...',
          loadingTerminalContent: 'Ladowanie zawartosci terminala...',
          terminalTitle: 'Terminal',
          updating: 'Aktualizowanie...',
          terminalConnected: 'Strumien terminala polaczony. Tresc pojawi sie wkrotce.',
        },
        windowHeader: {
          focusWindow: 'Skup okno',
          openInEditor: 'Otworz w edytorze',
          settings: 'Ustawienia',
          close: 'Zamknij',
          showFrames: 'Pokaz klatki audytu',
          hideFrames: 'Ukryj klatki audytu',
        },
      },
    },
  },
  nl: {
    translation: {
      liveStream: {
        preview: {
          defaultTitle: 'Live stream voorbeeld',
          imageAlt: 'Live stream voorbeeld',
          noFrameYet: 'Nog geen frame beschikbaar',
          loadingFrame: 'Frame laden...',
          loadingTerminalContent: 'Terminalinhoud laden...',
          terminalTitle: 'Terminal',
          updating: 'Bijwerken...',
          terminalConnected: 'Terminalstream verbonden. Inhoud verschijnt binnenkort.',
        },
        windowHeader: {
          focusWindow: 'Venster focussen',
          openInEditor: 'Openen in editor',
          settings: 'Instellingen',
          close: 'Sluiten',
          showFrames: 'Auditframes tonen',
          hideFrames: 'Auditframes verbergen',
        },
      },
    },
  },
  yue: {
    translation: {
      liveStream: {
        preview: {
          defaultTitle: '即時串流預覽',
          imageAlt: '即時串流預覽',
          noFrameYet: '暫時未有可用畫面',
          loadingFrame: '正在載入畫面...',
          loadingTerminalContent: '正在載入終端內容...',
          terminalTitle: '終端',
          updating: '更新中...',
          terminalConnected: '終端串流已連線，內容將會稍後顯示。',
        },
        windowHeader: {
          focusWindow: '聚焦視窗',
          openInEditor: '喺編輯器開啟',
          settings: '設定',
          close: '關閉',
          showFrames: '顯示審計畫面',
          hideFrames: '隱藏審計畫面',
        },
      },
    },
  },
} as const;
