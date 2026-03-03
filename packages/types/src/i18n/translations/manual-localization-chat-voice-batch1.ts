/**
 * Manual locale additions for chat voice controls and rename dialog (batch 1).
 */

const enChatVoiceBatch1 = {
  translation: {
    chat: {
      voiceControls: {
        output: {
          communications: 'Communications',
          systemDefault: 'System Default',
          speakerWithId: 'Speaker {{shortId}}',
          tooltipWithDevice: '{{percent}}% - {{device}}',
          selectSpeakers: 'Select Speakers',
          volume: 'Volume',
          noOutputDevicesFound: 'No output devices found',
        },
        mic: {
          microphoneWithId: 'Microphone {{shortId}}',
          voiceModeOff: 'Voice mode off',
          unmuteMicrophone: 'Unmute microphone',
          muteMicrophone: 'Mute microphone',
          connecting: 'Connecting...',
          tooltipWithDevice: '{{status}}\nMic: {{device}}',
          selectMicrophone: 'Select Microphone',
          noDevicesFound: 'No devices found',
          virtual: 'virtual',
        },
      },
      renameDialog: {
        title: 'Rename Chat',
        description: 'This updates the session title shown in chat history.',
      },
    },
  },
} as const;

export const manualLocalizationChatVoiceBatch1 = {
  'en-us': enChatVoiceBatch1,
  'en-gb': enChatVoiceBatch1,
  zh: {
    translation: {
      chat: {
        voiceControls: {
          output: {
            communications: '通信',
            systemDefault: '系统默认',
            speakerWithId: '扬声器 {{shortId}}',
            tooltipWithDevice: '{{percent}}% - {{device}}',
            selectSpeakers: '选择扬声器',
            volume: '音量',
            noOutputDevicesFound: '未找到输出设备',
          },
          mic: {
            microphoneWithId: '麦克风 {{shortId}}',
            voiceModeOff: '语音模式已关闭',
            unmuteMicrophone: '取消静音麦克风',
            muteMicrophone: '麦克风静音',
            connecting: '正在连接...',
            tooltipWithDevice: '{{status}}\n麦克风：{{device}}',
            selectMicrophone: '选择麦克风',
            noDevicesFound: '未找到设备',
            virtual: '虚拟',
          },
        },
        renameDialog: {
          title: '重命名聊天',
          description: '这会更新聊天历史中显示的会话标题。',
        },
      },
    },
  },
  ja: {
    translation: {
      chat: {
        voiceControls: {
          output: {
            communications: '通信',
            systemDefault: 'システム既定',
            speakerWithId: 'スピーカー {{shortId}}',
            tooltipWithDevice: '{{percent}}% - {{device}}',
            selectSpeakers: 'スピーカーを選択',
            volume: '音量',
            noOutputDevicesFound: '出力デバイスが見つかりません',
          },
          mic: {
            microphoneWithId: 'マイク {{shortId}}',
            voiceModeOff: '音声モードはオフです',
            unmuteMicrophone: 'マイクのミュートを解除',
            muteMicrophone: 'マイクをミュート',
            connecting: '接続中...',
            tooltipWithDevice: '{{status}}\nマイク: {{device}}',
            selectMicrophone: 'マイクを選択',
            noDevicesFound: 'デバイスが見つかりません',
            virtual: '仮想',
          },
        },
        renameDialog: {
          title: 'チャット名を変更',
          description: 'これにより、チャット履歴に表示されるセッション名が更新されます。',
        },
      },
    },
  },
  ko: {
    translation: {
      chat: {
        voiceControls: {
          output: {
            communications: '통신',
            systemDefault: '시스템 기본값',
            speakerWithId: '스피커 {{shortId}}',
            tooltipWithDevice: '{{percent}}% - {{device}}',
            selectSpeakers: '스피커 선택',
            volume: '볼륨',
            noOutputDevicesFound: '출력 장치를 찾을 수 없습니다',
          },
          mic: {
            microphoneWithId: '마이크 {{shortId}}',
            voiceModeOff: '음성 모드 꺼짐',
            unmuteMicrophone: '마이크 음소거 해제',
            muteMicrophone: '마이크 음소거',
            connecting: '연결 중...',
            tooltipWithDevice: '{{status}}\n마이크: {{device}}',
            selectMicrophone: '마이크 선택',
            noDevicesFound: '장치를 찾을 수 없습니다',
            virtual: '가상',
          },
        },
        renameDialog: {
          title: '채팅 이름 변경',
          description: '채팅 기록에 표시되는 세션 제목을 업데이트합니다.',
        },
      },
    },
  },
  hi: {
    translation: {
      chat: {
        voiceControls: {
          output: {
            communications: 'संचार',
            systemDefault: 'सिस्टम डिफॉल्ट',
            speakerWithId: 'स्पीकर {{shortId}}',
            tooltipWithDevice: '{{percent}}% - {{device}}',
            selectSpeakers: 'स्पीकर चुनें',
            volume: 'वॉल्यूम',
            noOutputDevicesFound: 'कोई आउटपुट डिवाइस नहीं मिला',
          },
          mic: {
            microphoneWithId: 'माइक्रोफोन {{shortId}}',
            voiceModeOff: 'वॉइस मोड बंद है',
            unmuteMicrophone: 'माइक्रोफोन अनम्यूट करें',
            muteMicrophone: 'माइक्रोफोन म्यूट करें',
            connecting: 'कनेक्ट हो रहा है...',
            tooltipWithDevice: '{{status}}\nमाइक्रोफोन: {{device}}',
            selectMicrophone: 'माइक्रोफोन चुनें',
            noDevicesFound: 'कोई डिवाइस नहीं मिला',
            virtual: 'वर्चुअल',
          },
        },
        renameDialog: {
          title: 'चैट का नाम बदलें',
          description: 'यह चैट इतिहास में दिखाया जाने वाला सेशन शीर्षक अपडेट करता है।',
        },
      },
    },
  },
  es: {
    translation: {
      chat: {
        voiceControls: {
          output: {
            communications: 'Comunicaciones',
            systemDefault: 'Predeterminado del sistema',
            speakerWithId: 'Altavoz {{shortId}}',
            tooltipWithDevice: '{{percent}}% - {{device}}',
            selectSpeakers: 'Seleccionar altavoces',
            volume: 'Volumen',
            noOutputDevicesFound: 'No se encontraron dispositivos de salida',
          },
          mic: {
            microphoneWithId: 'Micrófono {{shortId}}',
            voiceModeOff: 'Modo de voz desactivado',
            unmuteMicrophone: 'Activar micrófono',
            muteMicrophone: 'Silenciar micrófono',
            connecting: 'Conectando...',
            tooltipWithDevice: '{{status}}\nMicrófono: {{device}}',
            selectMicrophone: 'Seleccionar micrófono',
            noDevicesFound: 'No se encontraron dispositivos',
            virtual: 'virtual',
          },
        },
        renameDialog: {
          title: 'Renombrar chat',
          description: 'Esto actualiza el título de la sesión que se muestra en el historial.',
        },
      },
    },
  },
  fr: {
    translation: {
      chat: {
        voiceControls: {
          output: {
            communications: 'Communications',
            systemDefault: 'Parametre systeme',
            speakerWithId: 'Haut-parleur {{shortId}}',
            tooltipWithDevice: '{{percent}}% - {{device}}',
            selectSpeakers: 'Selectionner les haut-parleurs',
            volume: 'Volume',
            noOutputDevicesFound: 'Aucun peripherique de sortie trouve',
          },
          mic: {
            microphoneWithId: 'Microphone {{shortId}}',
            voiceModeOff: 'Mode vocal desactive',
            unmuteMicrophone: 'Retablir le microphone',
            muteMicrophone: 'Couper le microphone',
            connecting: 'Connexion...',
            tooltipWithDevice: '{{status}}\nMicrophone : {{device}}',
            selectMicrophone: 'Selectionner le microphone',
            noDevicesFound: 'Aucun peripherique trouve',
            virtual: 'virtuel',
          },
        },
        renameDialog: {
          title: 'Renommer le chat',
          description: 'Met a jour le titre de session affiche dans l historique du chat.',
        },
      },
    },
  },
  de: {
    translation: {
      chat: {
        voiceControls: {
          output: {
            communications: 'Kommunikation',
            systemDefault: 'Systemstandard',
            speakerWithId: 'Lautsprecher {{shortId}}',
            tooltipWithDevice: '{{percent}}% - {{device}}',
            selectSpeakers: 'Lautsprecher waehlen',
            volume: 'Lautstaerke',
            noOutputDevicesFound: 'Keine Ausgabegeraete gefunden',
          },
          mic: {
            microphoneWithId: 'Mikrofon {{shortId}}',
            voiceModeOff: 'Sprachmodus aus',
            unmuteMicrophone: 'Mikrofon aktivieren',
            muteMicrophone: 'Mikrofon stummschalten',
            connecting: 'Verbinden...',
            tooltipWithDevice: '{{status}}\nMikrofon: {{device}}',
            selectMicrophone: 'Mikrofon waehlen',
            noDevicesFound: 'Keine Geraete gefunden',
            virtual: 'virtuell',
          },
        },
        renameDialog: {
          title: 'Chat umbenennen',
          description: 'Aktualisiert den Sitzungstitel im Chatverlauf.',
        },
      },
    },
  },
  it: {
    translation: {
      chat: {
        voiceControls: {
          output: {
            communications: 'Comunicazioni',
            systemDefault: 'Predefinito di sistema',
            speakerWithId: 'Altoparlante {{shortId}}',
            tooltipWithDevice: '{{percent}}% - {{device}}',
            selectSpeakers: 'Seleziona altoparlanti',
            volume: 'Volume',
            noOutputDevicesFound: 'Nessun dispositivo di uscita trovato',
          },
          mic: {
            microphoneWithId: 'Microfono {{shortId}}',
            voiceModeOff: 'Modalita voce disattivata',
            unmuteMicrophone: 'Attiva microfono',
            muteMicrophone: 'Disattiva microfono',
            connecting: 'Connessione...',
            tooltipWithDevice: '{{status}}\nMicrofono: {{device}}',
            selectMicrophone: 'Seleziona microfono',
            noDevicesFound: 'Nessun dispositivo trovato',
            virtual: 'virtuale',
          },
        },
        renameDialog: {
          title: 'Rinomina chat',
          description: 'Aggiorna il titolo della sessione mostrato nella cronologia chat.',
        },
      },
    },
  },
  pt: {
    translation: {
      chat: {
        voiceControls: {
          output: {
            communications: 'Comunicacoes',
            systemDefault: 'Padrao do sistema',
            speakerWithId: 'Alto-falante {{shortId}}',
            tooltipWithDevice: '{{percent}}% - {{device}}',
            selectSpeakers: 'Selecionar alto-falantes',
            volume: 'Volume',
            noOutputDevicesFound: 'Nenhum dispositivo de saida encontrado',
          },
          mic: {
            microphoneWithId: 'Microfone {{shortId}}',
            voiceModeOff: 'Modo de voz desativado',
            unmuteMicrophone: 'Ativar microfone',
            muteMicrophone: 'Silenciar microfone',
            connecting: 'Conectando...',
            tooltipWithDevice: '{{status}}\nMicrofone: {{device}}',
            selectMicrophone: 'Selecionar microfone',
            noDevicesFound: 'Nenhum dispositivo encontrado',
            virtual: 'virtual',
          },
        },
        renameDialog: {
          title: 'Renomear chat',
          description: 'Atualiza o titulo da sessao mostrado no historico do chat.',
        },
      },
    },
  },
  ru: {
    translation: {
      chat: {
        voiceControls: {
          output: {
            communications: 'Связь',
            systemDefault: 'Системное по умолчанию',
            speakerWithId: 'Динамик {{shortId}}',
            tooltipWithDevice: '{{percent}}% - {{device}}',
            selectSpeakers: 'Выбрать динамики',
            volume: 'Громкость',
            noOutputDevicesFound: 'Устройства вывода не найдены',
          },
          mic: {
            microphoneWithId: 'Микрофон {{shortId}}',
            voiceModeOff: 'Голосовой режим выключен',
            unmuteMicrophone: 'Включить микрофон',
            muteMicrophone: 'Выключить микрофон',
            connecting: 'Подключение...',
            tooltipWithDevice: '{{status}}\nМикрофон: {{device}}',
            selectMicrophone: 'Выбрать микрофон',
            noDevicesFound: 'Устройства не найдены',
            virtual: 'виртуальный',
          },
        },
        renameDialog: {
          title: 'Переименовать чат',
          description: 'Обновляет заголовок сессии, отображаемый в истории чата.',
        },
      },
    },
  },
  pl: {
    translation: {
      chat: {
        voiceControls: {
          output: {
            communications: 'Komunikacja',
            systemDefault: 'Domyslne systemowe',
            speakerWithId: 'Glosnik {{shortId}}',
            tooltipWithDevice: '{{percent}}% - {{device}}',
            selectSpeakers: 'Wybierz glosniki',
            volume: 'Glosnosc',
            noOutputDevicesFound: 'Nie znaleziono urzadzen wyjsciowych',
          },
          mic: {
            microphoneWithId: 'Mikrofon {{shortId}}',
            voiceModeOff: 'Tryb glosowy wylaczony',
            unmuteMicrophone: 'Wlacz mikrofon',
            muteMicrophone: 'Wycisz mikrofon',
            connecting: 'Laczenie...',
            tooltipWithDevice: '{{status}}\nMikrofon: {{device}}',
            selectMicrophone: 'Wybierz mikrofon',
            noDevicesFound: 'Nie znaleziono urzadzen',
            virtual: 'wirtualny',
          },
        },
        renameDialog: {
          title: 'Zmien nazwe czatu',
          description: 'Aktualizuje tytul sesji wyswietlany w historii czatu.',
        },
      },
    },
  },
  nl: {
    translation: {
      chat: {
        voiceControls: {
          output: {
            communications: 'Communicatie',
            systemDefault: 'Systeemstandaard',
            speakerWithId: 'Luidspreker {{shortId}}',
            tooltipWithDevice: '{{percent}}% - {{device}}',
            selectSpeakers: 'Luidsprekers selecteren',
            volume: 'Volume',
            noOutputDevicesFound: 'Geen uitvoerapparaten gevonden',
          },
          mic: {
            microphoneWithId: 'Microfoon {{shortId}}',
            voiceModeOff: 'Spraakmodus uit',
            unmuteMicrophone: 'Microfoon inschakelen',
            muteMicrophone: 'Microfoon dempen',
            connecting: 'Verbinden...',
            tooltipWithDevice: '{{status}}\nMicrofoon: {{device}}',
            selectMicrophone: 'Microfoon selecteren',
            noDevicesFound: 'Geen apparaten gevonden',
            virtual: 'virtueel',
          },
        },
        renameDialog: {
          title: 'Chat hernoemen',
          description: 'Werkt de sessietitel bij die in de chatgeschiedenis wordt getoond.',
        },
      },
    },
  },
  yue: {
    translation: {
      chat: {
        voiceControls: {
          output: {
            communications: '通訊',
            systemDefault: '系統預設',
            speakerWithId: '喇叭 {{shortId}}',
            tooltipWithDevice: '{{percent}}% - {{device}}',
            selectSpeakers: '選擇喇叭',
            volume: '音量',
            noOutputDevicesFound: '搵唔到輸出裝置',
          },
          mic: {
            microphoneWithId: '咪高峰 {{shortId}}',
            voiceModeOff: '語音模式已關閉',
            unmuteMicrophone: '取消咪高峰靜音',
            muteMicrophone: '咪高峰靜音',
            connecting: '連線中...',
            tooltipWithDevice: '{{status}}\n咪高峰: {{device}}',
            selectMicrophone: '選擇咪高峰',
            noDevicesFound: '搵唔到裝置',
            virtual: '虛擬',
          },
        },
        renameDialog: {
          title: '重新命名對話',
          description: '會更新喺對話記錄顯示嘅工作階段標題。',
        },
      },
    },
  },
} as const;
