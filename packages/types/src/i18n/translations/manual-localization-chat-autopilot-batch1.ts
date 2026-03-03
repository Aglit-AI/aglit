/**
 * Manual locale additions for chat autopilot dialog localization batch 1.
 */

const enChatAutopilotBatch1 = {
  translation: {
    chat: {
      autopilotDialog: {
        title: 'Enable autopilot?',
        description: 'Autopilot lets the agent execute tools without asking for approval first.',
        warning:
          'This can modify files, interact with apps, and perform actions on your behalf. Use it only when you trust the agent and the task.',
        bullet1: '• The agent may take actions without additional prompts.',
        bullet2: '• You can disable autopilot anytime from the chat header.',
        bullet3: '• Review outcomes carefully for sensitive workflows.',
        confirmEnable: 'Confirm and Enable',
      },
      overlay: {
        closeWindow: 'Close window',
      },
    },
  },
} as const;

export const manualLocalizationChatAutopilotBatch1 = {
  'en-us': enChatAutopilotBatch1,
  'en-gb': enChatAutopilotBatch1,
  zh: {
    translation: {
      chat: {
        autopilotDialog: {
          title: '启用自动驾驶？',
          description: '自动驾驶允许代理在无需先请求批准的情况下执行工具。',
          warning: '这可能会修改文件、与应用交互并代表你执行操作。仅在你信任代理和任务时使用。',
          bullet1: '• 代理可能会在没有额外提示的情况下执行操作。',
          bullet2: '• 你可以随时在聊天头部关闭自动驾驶。',
          bullet3: '• 对敏感工作流请仔细审查执行结果。',
          confirmEnable: '确认并启用',
        },
        overlay: {
          closeWindow: '关闭窗口',
        },
      },
    },
  },
  ja: {
    translation: {
      chat: {
        autopilotDialog: {
          title: 'オートパイロットを有効にしますか？',
          description:
            'オートパイロットを有効にすると、承認を求めずにエージェントがツールを実行できます。',
          warning:
            'ファイルの変更、アプリ操作、代理実行が行われる可能性があります。エージェントとタスクを信頼できる場合のみ使用してください。',
          bullet1: '• 追加の確認なしでエージェントが操作を実行する場合があります。',
          bullet2: '• チャットヘッダーからいつでもオートパイロットを無効化できます。',
          bullet3: '• 機密性の高い作業では結果を慎重に確認してください。',
          confirmEnable: '確認して有効化',
        },
        overlay: {
          closeWindow: 'ウィンドウを閉じる',
        },
      },
    },
  },
  ko: {
    translation: {
      chat: {
        autopilotDialog: {
          title: '오토파일럿을 켤까요?',
          description: '오토파일럿을 켜면 승인을 먼저 묻지 않고 에이전트가 도구를 실행합니다.',
          warning:
            '파일을 수정하거나 앱과 상호작용하고 사용자를 대신해 작업할 수 있습니다. 에이전트와 작업을 신뢰할 때만 사용하세요.',
          bullet1: '• 추가 확인 없이 에이전트가 작업을 수행할 수 있습니다.',
          bullet2: '• 채팅 헤더에서 언제든지 오토파일럿을 끌 수 있습니다.',
          bullet3: '• 민감한 워크플로에서는 결과를 신중히 검토하세요.',
          confirmEnable: '확인 후 활성화',
        },
        overlay: {
          closeWindow: '창 닫기',
        },
      },
    },
  },
  hi: {
    translation: {
      chat: {
        autopilotDialog: {
          title: 'ऑटोपायलट सक्षम करें?',
          description: 'ऑटोपायलट एजेंट को पहले अनुमति मांगे बिना टूल चलाने देता है।',
          warning:
            'यह फ़ाइलें बदल सकता है, ऐप्स के साथ इंटरैक्ट कर सकता है और आपकी ओर से कार्रवाई कर सकता है। इसे तभी उपयोग करें जब आप एजेंट और कार्य पर भरोसा करते हों।',
          bullet1: '• एजेंट बिना अतिरिक्त प्रॉम्प्ट के कार्रवाई कर सकता है।',
          bullet2: '• आप चैट हेडर से कभी भी ऑटोपायलट बंद कर सकते हैं।',
          bullet3: '• संवेदनशील वर्कफ़्लो के लिए परिणामों की सावधानी से समीक्षा करें।',
          confirmEnable: 'पुष्टि करें और सक्षम करें',
        },
        overlay: {
          closeWindow: 'विंडो बंद करें',
        },
      },
    },
  },
  es: {
    translation: {
      chat: {
        autopilotDialog: {
          title: '¿Activar autopilot?',
          description:
            'Autopilot permite que el agente ejecute herramientas sin pedir aprobación primero.',
          warning:
            'Esto puede modificar archivos, interactuar con apps y realizar acciones en tu nombre. Úsalo solo cuando confíes en el agente y en la tarea.',
          bullet1: '• El agente puede realizar acciones sin avisos adicionales.',
          bullet2:
            '• Puedes desactivar autopilot en cualquier momento desde el encabezado del chat.',
          bullet3: '• Revisa los resultados con cuidado en flujos de trabajo sensibles.',
          confirmEnable: 'Confirmar y activar',
        },
        overlay: {
          closeWindow: 'Cerrar ventana',
        },
      },
    },
  },
  fr: {
    translation: {
      chat: {
        autopilotDialog: {
          title: 'Activer le pilote automatique ?',
          description:
            "Le pilote automatique permet à l'agent d'exécuter des outils sans demander d'abord une approbation.",
          warning:
            "Cela peut modifier des fichiers, interagir avec des apps et effectuer des actions en votre nom. Utilisez-le uniquement si vous faites confiance à l'agent et à la tâche.",
          bullet1: "• L'agent peut effectuer des actions sans invite supplémentaire.",
          bullet2:
            '• Vous pouvez désactiver le pilote automatique à tout moment depuis l’en-tête du chat.',
          bullet3: '• Vérifiez attentivement les résultats pour les workflows sensibles.',
          confirmEnable: 'Confirmer et activer',
        },
        overlay: {
          closeWindow: 'Fermer la fenêtre',
        },
      },
    },
  },
  de: {
    translation: {
      chat: {
        autopilotDialog: {
          title: 'Autopilot aktivieren?',
          description:
            'Autopilot erlaubt dem Agenten, Tools auszuführen, ohne vorher eine Bestätigung einzuholen.',
          warning:
            'Dabei können Dateien geändert, Apps gesteuert und Aktionen in deinem Namen ausgeführt werden. Verwende dies nur, wenn du Agent und Aufgabe vertraust.',
          bullet1: '• Der Agent kann ohne weitere Rückfragen Aktionen ausführen.',
          bullet2: '• Du kannst Autopilot jederzeit über den Chat-Header deaktivieren.',
          bullet3: '• Prüfe Ergebnisse bei sensiblen Workflows besonders sorgfältig.',
          confirmEnable: 'Bestätigen und aktivieren',
        },
        overlay: {
          closeWindow: 'Fenster schließen',
        },
      },
    },
  },
  it: {
    translation: {
      chat: {
        autopilotDialog: {
          title: 'Abilitare autopilot?',
          description:
            "Autopilot consente all'agente di eseguire strumenti senza chiedere prima l'approvazione.",
          warning:
            'Questo può modificare file, interagire con app ed eseguire azioni per tuo conto. Usalo solo quando ti fidi dell’agente e dell’attività.',
          bullet1: "• L'agente può eseguire azioni senza ulteriori richieste.",
          bullet2:
            "• Puoi disattivare autopilot in qualsiasi momento dall'intestazione della chat.",
          bullet3: '• Verifica con attenzione i risultati nei flussi di lavoro sensibili.',
          confirmEnable: 'Conferma e abilita',
        },
        overlay: {
          closeWindow: 'Chiudi finestra',
        },
      },
    },
  },
  pt: {
    translation: {
      chat: {
        autopilotDialog: {
          title: 'Ativar autopilot?',
          description:
            'O autopilot permite que o agente execute ferramentas sem pedir aprovação antes.',
          warning:
            'Isso pode modificar arquivos, interagir com apps e executar ações em seu nome. Use apenas quando confiar no agente e na tarefa.',
          bullet1: '• O agente pode executar ações sem avisos adicionais.',
          bullet2: '• Você pode desativar o autopilot a qualquer momento no cabeçalho do chat.',
          bullet3: '• Revise os resultados com cuidado em fluxos de trabalho sensíveis.',
          confirmEnable: 'Confirmar e ativar',
        },
        overlay: {
          closeWindow: 'Fechar janela',
        },
      },
    },
  },
  ru: {
    translation: {
      chat: {
        autopilotDialog: {
          title: 'Включить автопилот?',
          description:
            'Автопилот позволяет агенту выполнять инструменты без предварительного запроса подтверждения.',
          warning:
            'Это может изменять файлы, взаимодействовать с приложениями и выполнять действия от вашего имени. Используйте только если доверяете агенту и задаче.',
          bullet1: '• Агент может выполнять действия без дополнительных подтверждений.',
          bullet2: '• Вы можете отключить автопилот в любой момент в заголовке чата.',
          bullet3: '• Внимательно проверяйте результаты в чувствительных рабочих процессах.',
          confirmEnable: 'Подтвердить и включить',
        },
        overlay: {
          closeWindow: 'Закрыть окно',
        },
      },
    },
  },
  pl: {
    translation: {
      chat: {
        autopilotDialog: {
          title: 'Włączyć autopilota?',
          description:
            'Autopilot pozwala agentowi uruchamiać narzędzia bez wcześniejszej prośby o zatwierdzenie.',
          warning:
            'Może to modyfikować pliki, wchodzić w interakcję z aplikacjami i wykonywać działania w Twoim imieniu. Używaj tylko wtedy, gdy ufasz agentowi i zadaniu.',
          bullet1: '• Agent może wykonywać działania bez dodatkowych monitów.',
          bullet2: '• Możesz wyłączyć autopilota w dowolnym momencie z nagłówka czatu.',
          bullet3: '• Uważnie sprawdzaj wyniki w wrażliwych przepływach pracy.',
          confirmEnable: 'Potwierdź i włącz',
        },
        overlay: {
          closeWindow: 'Zamknij okno',
        },
      },
    },
  },
  nl: {
    translation: {
      chat: {
        autopilotDialog: {
          title: 'Autopilot inschakelen?',
          description:
            'Met autopilot kan de agent tools uitvoeren zonder eerst om goedkeuring te vragen.',
          warning:
            'Dit kan bestanden wijzigen, met apps werken en acties namens jou uitvoeren. Gebruik dit alleen als je de agent en de taak vertrouwt.',
          bullet1: '• De agent kan acties uitvoeren zonder extra prompts.',
          bullet2: '• Je kunt autopilot op elk moment uitschakelen via de chatheader.',
          bullet3: '• Controleer resultaten zorgvuldig bij gevoelige workflows.',
          confirmEnable: 'Bevestigen en inschakelen',
        },
        overlay: {
          closeWindow: 'Venster sluiten',
        },
      },
    },
  },
  yue: {
    translation: {
      chat: {
        autopilotDialog: {
          title: '啟用自動駕駛？',
          description: '自動駕駛會令代理唔使先請求批准就可執行工具。',
          warning:
            '呢個功能可能會修改檔案、操作應用程式，同代表你執行動作。只應該喺你信任代理同任務時使用。',
          bullet1: '• 代理可能會喺冇額外提示下執行操作。',
          bullet2: '• 你可以隨時喺聊天標題列關閉自動駕駛。',
          bullet3: '• 牽涉敏感流程時要小心檢查結果。',
          confirmEnable: '確認並啟用',
        },
        overlay: {
          closeWindow: '關閉視窗',
        },
      },
    },
  },
} as const;
