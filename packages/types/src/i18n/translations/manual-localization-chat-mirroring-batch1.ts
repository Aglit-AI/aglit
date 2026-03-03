/**
 * Manual locale additions for chat mirroring dialogs localization batch 1.
 */

const enChatMirroringBatch1 = {
  translation: {
    chat: {
      desktopMirroring: {
        toolExecutionFailed: 'Tool execution failed',
        unknownApp: 'Unknown App',
        unableLoadRunningApps: 'Unable to load running applications.',
        noActiveSessionOpenApp: 'No active session to open the app.',
        appAccessUnavailable: 'App access is not available for this session.',
        noWindowAvailable: 'No window available for that application.',
        appStreamDidNotStart: 'App stream did not start. Try again.',
        unableStartAppStream: 'Unable to start that app stream.',
        startingDesktopStream: 'Starting desktop stream...',
        desktopAccessUnavailable: 'Desktop access is not available for this session.',
        noActiveSessionOpenComputer: 'No active session to open the computer.',
        desktopStreamDidNotStart:
          'Desktop stream did not start. Try again or ask the agent to open it.',
        unableStartDesktopStream: 'Unable to start the desktop stream.',
        unableStartDesktopStreamAskAgent:
          'Unable to start the desktop stream. Ask the agent to open it.',
        waitingForDesktopStream: 'Waiting for desktop stream...',
        computer: 'Computer',
        startingDesktopStreamEllipsis: 'Starting desktop stream...',
        hostCaptureHint: 'This can take a moment while the host captures the screen.',
        startingButton: 'Starting...',
        retryStart: 'Retry Start',
      },
      terminalMirroring: {
        terminal: 'Terminal',
        noActiveSessionOpenTerminal: 'No active session to open the terminal.',
        terminalAccessUnavailable: 'Terminal access is not available for this session.',
        unableOpenTerminal: 'Unable to open the terminal.',
        terminalSessionEndedRestart: 'Terminal session ended. Open again to restart.',
      },
      providerQuotaNotice: {
        accountVerificationRequired: 'Account verification required - Open actions',
        quotaReached: 'Quota reached - Switch Account or Swap Providers',
      },
      bodyMimic: {
        cameraErrorWithReason: 'Camera error: {{error}}',
        loadingMotionCapture: 'Loading motion capture...',
      },
    },
  },
} as const;

export const manualLocalizationChatMirroringBatch1 = {
  'en-us': enChatMirroringBatch1,
  'en-gb': enChatMirroringBatch1,
  zh: {
    translation: {
      chat: {
        desktopMirroring: {
          toolExecutionFailed: '工具执行失败',
          unknownApp: '未知应用',
          unableLoadRunningApps: '无法加载正在运行的应用。',
          noActiveSessionOpenApp: '没有可用于打开应用的活动会话。',
          appAccessUnavailable: '此会话无法访问应用。',
          noWindowAvailable: '该应用没有可用窗口。',
          appStreamDidNotStart: '应用流未启动。请重试。',
          unableStartAppStream: '无法启动该应用流。',
          startingDesktopStream: '正在启动桌面流...',
          desktopAccessUnavailable: '此会话无法访问桌面。',
          noActiveSessionOpenComputer: '没有可用于打开电脑的活动会话。',
          desktopStreamDidNotStart: '桌面流未启动。请重试或让代理打开。',
          unableStartDesktopStream: '无法启动桌面流。',
          unableStartDesktopStreamAskAgent: '无法启动桌面流。请让代理打开。',
          waitingForDesktopStream: '正在等待桌面流...',
          computer: '电脑',
          startingDesktopStreamEllipsis: '正在启动桌面流...',
          hostCaptureHint: '主机捕获屏幕时可能需要一点时间。',
          startingButton: '正在启动...',
          retryStart: '重试启动',
        },
        terminalMirroring: {
          terminal: '终端',
          noActiveSessionOpenTerminal: '没有可用于打开终端的活动会话。',
          terminalAccessUnavailable: '此会话无法访问终端。',
          unableOpenTerminal: '无法打开终端。',
          terminalSessionEndedRestart: '终端会话已结束。请重新打开以重启。',
        },
        providerQuotaNotice: {
          accountVerificationRequired: '需要账户验证 - 打开操作',
          quotaReached: '配额已达上限 - 切换账户或更换提供商',
        },
        bodyMimic: {
          cameraErrorWithReason: '摄像头错误：{{error}}',
          loadingMotionCapture: '正在加载动作捕捉...',
        },
      },
    },
  },
  ja: {
    translation: {
      chat: {
        desktopMirroring: {
          toolExecutionFailed: 'ツールの実行に失敗しました',
          unknownApp: '不明なアプリ',
          unableLoadRunningApps: '実行中のアプリを読み込めませんでした。',
          noActiveSessionOpenApp: 'アプリを開くためのアクティブなセッションがありません。',
          appAccessUnavailable: 'このセッションではアプリへのアクセスを利用できません。',
          noWindowAvailable: 'そのアプリには利用可能なウィンドウがありません。',
          appStreamDidNotStart: 'アプリストリームが開始されませんでした。再試行してください。',
          unableStartAppStream: 'そのアプリストリームを開始できませんでした。',
          startingDesktopStream: 'デスクトップストリームを開始中...',
          desktopAccessUnavailable: 'このセッションではデスクトップアクセスを利用できません。',
          noActiveSessionOpenComputer:
            'コンピューターを開くためのアクティブなセッションがありません。',
          desktopStreamDidNotStart:
            'デスクトップストリームが開始されませんでした。再試行するか、エージェントに開始を依頼してください。',
          unableStartDesktopStream: 'デスクトップストリームを開始できませんでした。',
          unableStartDesktopStreamAskAgent:
            'デスクトップストリームを開始できませんでした。エージェントに開始を依頼してください。',
          waitingForDesktopStream: 'デスクトップストリームを待機中...',
          computer: 'コンピューター',
          startingDesktopStreamEllipsis: 'デスクトップストリームを開始中...',
          hostCaptureHint: 'ホストが画面をキャプチャしているため、少し時間がかかる場合があります。',
          startingButton: '開始中...',
          retryStart: '再試行',
        },
        terminalMirroring: {
          terminal: 'ターミナル',
          noActiveSessionOpenTerminal: 'ターミナルを開くためのアクティブなセッションがありません。',
          terminalAccessUnavailable: 'このセッションではターミナルアクセスを利用できません。',
          unableOpenTerminal: 'ターミナルを開けませんでした。',
          terminalSessionEndedRestart:
            'ターミナルセッションが終了しました。再開するにはもう一度開いてください。',
        },
        providerQuotaNotice: {
          accountVerificationRequired: 'アカウント認証が必要です - 操作を開く',
          quotaReached: '上限に達しました - アカウント切替またはプロバイダー変更',
        },
        bodyMimic: {
          cameraErrorWithReason: 'カメラエラー: {{error}}',
          loadingMotionCapture: 'モーションキャプチャを読み込み中...',
        },
      },
    },
  },
  ko: {
    translation: {
      chat: {
        desktopMirroring: {
          toolExecutionFailed: '도구 실행에 실패했습니다',
          unknownApp: '알 수 없는 앱',
          unableLoadRunningApps: '실행 중인 앱을 불러올 수 없습니다.',
          noActiveSessionOpenApp: '앱을 열 수 있는 활성 세션이 없습니다.',
          appAccessUnavailable: '이 세션에서는 앱 액세스를 사용할 수 없습니다.',
          noWindowAvailable: '해당 앱에서 사용할 수 있는 창이 없습니다.',
          appStreamDidNotStart: '앱 스트림이 시작되지 않았습니다. 다시 시도하세요.',
          unableStartAppStream: '해당 앱 스트림을 시작할 수 없습니다.',
          startingDesktopStream: '데스크톱 스트림을 시작하는 중...',
          desktopAccessUnavailable: '이 세션에서는 데스크톱 액세스를 사용할 수 없습니다.',
          noActiveSessionOpenComputer: '컴퓨터를 열 수 있는 활성 세션이 없습니다.',
          desktopStreamDidNotStart:
            '데스크톱 스트림이 시작되지 않았습니다. 다시 시도하거나 에이전트에게 요청하세요.',
          unableStartDesktopStream: '데스크톱 스트림을 시작할 수 없습니다.',
          unableStartDesktopStreamAskAgent:
            '데스크톱 스트림을 시작할 수 없습니다. 에이전트에게 열도록 요청하세요.',
          waitingForDesktopStream: '데스크톱 스트림을 기다리는 중...',
          computer: '컴퓨터',
          startingDesktopStreamEllipsis: '데스크톱 스트림을 시작하는 중...',
          hostCaptureHint: '호스트가 화면을 캡처하는 동안 잠시 시간이 걸릴 수 있습니다.',
          startingButton: '시작 중...',
          retryStart: '다시 시작',
        },
        terminalMirroring: {
          terminal: '터미널',
          noActiveSessionOpenTerminal: '터미널을 열 수 있는 활성 세션이 없습니다.',
          terminalAccessUnavailable: '이 세션에서는 터미널 액세스를 사용할 수 없습니다.',
          unableOpenTerminal: '터미널을 열 수 없습니다.',
          terminalSessionEndedRestart: '터미널 세션이 종료되었습니다. 다시 열어 재시작하세요.',
        },
        providerQuotaNotice: {
          accountVerificationRequired: '계정 확인 필요 - 작업 열기',
          quotaReached: '할당량 도달 - 계정 전환 또는 제공자 변경',
        },
        bodyMimic: {
          cameraErrorWithReason: '카메라 오류: {{error}}',
          loadingMotionCapture: '모션 캡처 불러오는 중...',
        },
      },
    },
  },
  hi: {
    translation: {
      chat: {
        desktopMirroring: {
          toolExecutionFailed: 'टूल चलाने में विफल',
          unknownApp: 'अज्ञात ऐप',
          unableLoadRunningApps: 'चल रहे ऐप लोड नहीं हो सके।',
          noActiveSessionOpenApp: 'ऐप खोलने के लिए कोई सक्रिय सत्र नहीं है।',
          appAccessUnavailable: 'इस सत्र के लिए ऐप एक्सेस उपलब्ध नहीं है।',
          noWindowAvailable: 'उस ऐप के लिए कोई विंडो उपलब्ध नहीं है।',
          appStreamDidNotStart: 'ऐप स्ट्रीम शुरू नहीं हुई। फिर से कोशिश करें।',
          unableStartAppStream: 'उस ऐप स्ट्रीम को शुरू नहीं किया जा सका।',
          startingDesktopStream: 'डेस्कटॉप स्ट्रीम शुरू की जा रही है...',
          desktopAccessUnavailable: 'इस सत्र के लिए डेस्कटॉप एक्सेस उपलब्ध नहीं है।',
          noActiveSessionOpenComputer: 'कंप्यूटर खोलने के लिए कोई सक्रिय सत्र नहीं है।',
          desktopStreamDidNotStart:
            'डेस्कटॉप स्ट्रीम शुरू नहीं हुई। फिर से कोशिश करें या एजेंट से इसे खोलने को कहें।',
          unableStartDesktopStream: 'डेस्कटॉप स्ट्रीम शुरू नहीं की जा सकी।',
          unableStartDesktopStreamAskAgent:
            'डेस्कटॉप स्ट्रीम शुरू नहीं की जा सकी। एजेंट से इसे खोलने के लिए कहें।',
          waitingForDesktopStream: 'डेस्कटॉप स्ट्रीम की प्रतीक्षा की जा रही है...',
          computer: 'कंप्यूटर',
          startingDesktopStreamEllipsis: 'डेस्कटॉप स्ट्रीम शुरू की जा रही है...',
          hostCaptureHint: 'होस्ट स्क्रीन कैप्चर कर रहा है, इसमें थोड़ा समय लग सकता है।',
          startingButton: 'शुरू हो रहा है...',
          retryStart: 'फिर से शुरू करें',
        },
        terminalMirroring: {
          terminal: 'टर्मिनल',
          noActiveSessionOpenTerminal: 'टर्मिनल खोलने के लिए कोई सक्रिय सत्र नहीं है।',
          terminalAccessUnavailable: 'इस सत्र के लिए टर्मिनल एक्सेस उपलब्ध नहीं है।',
          unableOpenTerminal: 'टर्मिनल नहीं खोला जा सका।',
          terminalSessionEndedRestart:
            'टर्मिनल सत्र समाप्त हो गया। दोबारा शुरू करने के लिए फिर खोलें।',
        },
        providerQuotaNotice: {
          accountVerificationRequired: 'खाता सत्यापन आवश्यक - क्रियाएं खोलें',
          quotaReached: 'कोटा पूरा - खाता बदलें या प्रदाता बदलें',
        },
        bodyMimic: {
          cameraErrorWithReason: 'कैमरा त्रुटि: {{error}}',
          loadingMotionCapture: 'मोशन कैप्चर लोड हो रहा है...',
        },
      },
    },
  },
  es: {
    translation: {
      chat: {
        desktopMirroring: {
          toolExecutionFailed: 'La ejecución de la herramienta falló',
          unknownApp: 'Aplicación desconocida',
          unableLoadRunningApps: 'No se pudieron cargar las aplicaciones en ejecución.',
          noActiveSessionOpenApp: 'No hay una sesión activa para abrir la aplicación.',
          appAccessUnavailable: 'El acceso a aplicaciones no está disponible para esta sesión.',
          noWindowAvailable: 'No hay ninguna ventana disponible para esa aplicación.',
          appStreamDidNotStart: 'La transmisión de la aplicación no se inició. Inténtalo de nuevo.',
          unableStartAppStream: 'No se pudo iniciar esa transmisión de aplicación.',
          startingDesktopStream: 'Iniciando transmisión de escritorio...',
          desktopAccessUnavailable: 'El acceso al escritorio no está disponible para esta sesión.',
          noActiveSessionOpenComputer: 'No hay una sesión activa para abrir el equipo.',
          desktopStreamDidNotStart:
            'La transmisión de escritorio no se inició. Inténtalo de nuevo o pide al agente que la abra.',
          unableStartDesktopStream: 'No se pudo iniciar la transmisión de escritorio.',
          unableStartDesktopStreamAskAgent:
            'No se pudo iniciar la transmisión de escritorio. Pide al agente que la abra.',
          waitingForDesktopStream: 'Esperando la transmisión de escritorio...',
          computer: 'Equipo',
          startingDesktopStreamEllipsis: 'Iniciando transmisión de escritorio...',
          hostCaptureHint: 'Esto puede tardar un momento mientras el host captura la pantalla.',
          startingButton: 'Iniciando...',
          retryStart: 'Reintentar inicio',
        },
        terminalMirroring: {
          terminal: 'Terminal',
          noActiveSessionOpenTerminal: 'No hay una sesión activa para abrir el terminal.',
          terminalAccessUnavailable: 'El acceso al terminal no está disponible para esta sesión.',
          unableOpenTerminal: 'No se pudo abrir el terminal.',
          terminalSessionEndedRestart:
            'La sesión de terminal terminó. Ábrela de nuevo para reiniciar.',
        },
        providerQuotaNotice: {
          accountVerificationRequired: 'Se requiere verificación de cuenta - Abrir acciones',
          quotaReached: 'Cuota alcanzada - Cambiar cuenta o proveedor',
        },
        bodyMimic: {
          cameraErrorWithReason: 'Error de cámara: {{error}}',
          loadingMotionCapture: 'Cargando captura de movimiento...',
        },
      },
    },
  },
  fr: {
    translation: {
      chat: {
        desktopMirroring: {
          toolExecutionFailed: "Échec de l'exécution de l'outil",
          unknownApp: 'Application inconnue',
          unableLoadRunningApps: 'Impossible de charger les applications en cours.',
          noActiveSessionOpenApp: "Aucune session active pour ouvrir l'application.",
          appAccessUnavailable: "L'accès aux applications n'est pas disponible pour cette session.",
          noWindowAvailable: 'Aucune fenêtre disponible pour cette application.',
          appStreamDidNotStart: "Le flux d'application n'a pas démarré. Réessayez.",
          unableStartAppStream: "Impossible de démarrer ce flux d'application.",
          startingDesktopStream: 'Démarrage du flux du bureau...',
          desktopAccessUnavailable: "L'accès au bureau n'est pas disponible pour cette session.",
          noActiveSessionOpenComputer: 'Aucune session active pour ouvrir l’ordinateur.',
          desktopStreamDidNotStart:
            "Le flux du bureau n'a pas démarré. Réessayez ou demandez à l'agent de l'ouvrir.",
          unableStartDesktopStream: 'Impossible de démarrer le flux du bureau.',
          unableStartDesktopStreamAskAgent:
            "Impossible de démarrer le flux du bureau. Demandez à l'agent de l'ouvrir.",
          waitingForDesktopStream: 'En attente du flux du bureau...',
          computer: 'Ordinateur',
          startingDesktopStreamEllipsis: 'Démarrage du flux du bureau...',
          hostCaptureHint: "Cela peut prendre un moment pendant que l'hôte capture l'écran.",
          startingButton: 'Démarrage...',
          retryStart: 'Réessayer',
        },
        terminalMirroring: {
          terminal: 'Terminal',
          noActiveSessionOpenTerminal: 'Aucune session active pour ouvrir le terminal.',
          terminalAccessUnavailable: "L'accès au terminal n'est pas disponible pour cette session.",
          unableOpenTerminal: "Impossible d'ouvrir le terminal.",
          terminalSessionEndedRestart:
            'La session terminal est terminée. Ouvrez-la de nouveau pour redémarrer.',
        },
        providerQuotaNotice: {
          accountVerificationRequired: 'Vérification du compte requise - Ouvrir les actions',
          quotaReached: 'Quota atteint - Changer de compte ou de fournisseur',
        },
        bodyMimic: {
          cameraErrorWithReason: 'Erreur caméra : {{error}}',
          loadingMotionCapture: 'Chargement de la capture de mouvement...',
        },
      },
    },
  },
  de: {
    translation: {
      chat: {
        desktopMirroring: {
          toolExecutionFailed: 'Tool-Ausführung fehlgeschlagen',
          unknownApp: 'Unbekannte App',
          unableLoadRunningApps: 'Laufende Anwendungen konnten nicht geladen werden.',
          noActiveSessionOpenApp: 'Keine aktive Sitzung zum Öffnen der App vorhanden.',
          appAccessUnavailable: 'App-Zugriff ist für diese Sitzung nicht verfügbar.',
          noWindowAvailable: 'Für diese Anwendung ist kein Fenster verfügbar.',
          appStreamDidNotStart: 'Der App-Stream wurde nicht gestartet. Bitte erneut versuchen.',
          unableStartAppStream: 'Dieser App-Stream konnte nicht gestartet werden.',
          startingDesktopStream: 'Desktop-Stream wird gestartet...',
          desktopAccessUnavailable: 'Desktop-Zugriff ist für diese Sitzung nicht verfügbar.',
          noActiveSessionOpenComputer: 'Keine aktive Sitzung zum Öffnen des Computers vorhanden.',
          desktopStreamDidNotStart:
            'Desktop-Stream wurde nicht gestartet. Bitte erneut versuchen oder den Agenten starten lassen.',
          unableStartDesktopStream: 'Der Desktop-Stream konnte nicht gestartet werden.',
          unableStartDesktopStreamAskAgent:
            'Desktop-Stream konnte nicht gestartet werden. Bitte den Agenten starten lassen.',
          waitingForDesktopStream: 'Warte auf Desktop-Stream...',
          computer: 'Computer',
          startingDesktopStreamEllipsis: 'Desktop-Stream wird gestartet...',
          hostCaptureHint:
            'Dies kann einen Moment dauern, während der Host den Bildschirm erfasst.',
          startingButton: 'Wird gestartet...',
          retryStart: 'Erneut starten',
        },
        terminalMirroring: {
          terminal: 'Terminal',
          noActiveSessionOpenTerminal: 'Keine aktive Sitzung zum Öffnen des Terminals vorhanden.',
          terminalAccessUnavailable: 'Terminalzugriff ist für diese Sitzung nicht verfügbar.',
          unableOpenTerminal: 'Terminal konnte nicht geöffnet werden.',
          terminalSessionEndedRestart:
            'Die Terminalsitzung ist beendet. Zum Neustart erneut öffnen.',
        },
        providerQuotaNotice: {
          accountVerificationRequired: 'Kontobestätigung erforderlich - Aktionen öffnen',
          quotaReached: 'Kontingent erreicht - Konto oder Anbieter wechseln',
        },
        bodyMimic: {
          cameraErrorWithReason: 'Kamerafehler: {{error}}',
          loadingMotionCapture: 'Bewegungserfassung wird geladen...',
        },
      },
    },
  },
  it: {
    translation: {
      chat: {
        desktopMirroring: {
          toolExecutionFailed: 'Esecuzione dello strumento non riuscita',
          unknownApp: 'App sconosciuta',
          unableLoadRunningApps: 'Impossibile caricare le applicazioni in esecuzione.',
          noActiveSessionOpenApp: "Nessuna sessione attiva per aprire l'app.",
          appAccessUnavailable: "L'accesso alle app non è disponibile per questa sessione.",
          noWindowAvailable: "Nessuna finestra disponibile per quell'applicazione.",
          appStreamDidNotStart: "Il flusso dell'app non si è avviato. Riprova.",
          unableStartAppStream: "Impossibile avviare quel flusso dell'app.",
          startingDesktopStream: 'Avvio del flusso desktop...',
          desktopAccessUnavailable: "L'accesso desktop non è disponibile per questa sessione.",
          noActiveSessionOpenComputer: 'Nessuna sessione attiva per aprire il computer.',
          desktopStreamDidNotStart:
            'Il flusso desktop non si è avviato. Riprova oppure chiedi all’agente di aprirlo.',
          unableStartDesktopStream: 'Impossibile avviare il flusso desktop.',
          unableStartDesktopStreamAskAgent:
            'Impossibile avviare il flusso desktop. Chiedi all’agente di aprirlo.',
          waitingForDesktopStream: 'In attesa del flusso desktop...',
          computer: 'Computer',
          startingDesktopStreamEllipsis: 'Avvio del flusso desktop...',
          hostCaptureHint: 'Potrebbe richiedere un momento mentre l’host cattura lo schermo.',
          startingButton: 'Avvio...',
          retryStart: 'Riprova avvio',
        },
        terminalMirroring: {
          terminal: 'Terminale',
          noActiveSessionOpenTerminal: 'Nessuna sessione attiva per aprire il terminale.',
          terminalAccessUnavailable:
            'L’accesso al terminale non è disponibile per questa sessione.',
          unableOpenTerminal: 'Impossibile aprire il terminale.',
          terminalSessionEndedRestart:
            'La sessione terminale è terminata. Aprila di nuovo per riavviare.',
        },
        providerQuotaNotice: {
          accountVerificationRequired: 'Verifica account richiesta - Apri azioni',
          quotaReached: 'Quota raggiunta - Cambia account o provider',
        },
        bodyMimic: {
          cameraErrorWithReason: 'Errore fotocamera: {{error}}',
          loadingMotionCapture: 'Caricamento acquisizione movimento...',
        },
      },
    },
  },
  pt: {
    translation: {
      chat: {
        desktopMirroring: {
          toolExecutionFailed: 'Falha na execução da ferramenta',
          unknownApp: 'Aplicativo desconhecido',
          unableLoadRunningApps: 'Não foi possível carregar os aplicativos em execução.',
          noActiveSessionOpenApp: 'Não há sessão ativa para abrir o aplicativo.',
          appAccessUnavailable: 'O acesso a aplicativos não está disponível para esta sessão.',
          noWindowAvailable: 'Não há janela disponível para esse aplicativo.',
          appStreamDidNotStart: 'O stream do aplicativo não iniciou. Tente novamente.',
          unableStartAppStream: 'Não foi possível iniciar esse stream de aplicativo.',
          startingDesktopStream: 'Iniciando stream da área de trabalho...',
          desktopAccessUnavailable:
            'O acesso à área de trabalho não está disponível para esta sessão.',
          noActiveSessionOpenComputer: 'Não há sessão ativa para abrir o computador.',
          desktopStreamDidNotStart:
            'O stream da área de trabalho não iniciou. Tente novamente ou peça ao agente para abrir.',
          unableStartDesktopStream: 'Não foi possível iniciar o stream da área de trabalho.',
          unableStartDesktopStreamAskAgent:
            'Não foi possível iniciar o stream da área de trabalho. Peça ao agente para abrir.',
          waitingForDesktopStream: 'Aguardando o stream da área de trabalho...',
          computer: 'Computador',
          startingDesktopStreamEllipsis: 'Iniciando stream da área de trabalho...',
          hostCaptureHint: 'Isso pode levar um momento enquanto o host captura a tela.',
          startingButton: 'Iniciando...',
          retryStart: 'Tentar novamente',
        },
        terminalMirroring: {
          terminal: 'Terminal',
          noActiveSessionOpenTerminal: 'Não há sessão ativa para abrir o terminal.',
          terminalAccessUnavailable: 'O acesso ao terminal não está disponível para esta sessão.',
          unableOpenTerminal: 'Não foi possível abrir o terminal.',
          terminalSessionEndedRestart:
            'A sessão do terminal foi encerrada. Abra novamente para reiniciar.',
        },
        providerQuotaNotice: {
          accountVerificationRequired: 'Verificação de conta necessária - Abrir ações',
          quotaReached: 'Limite atingido - Trocar conta ou provedor',
        },
        bodyMimic: {
          cameraErrorWithReason: 'Erro de câmera: {{error}}',
          loadingMotionCapture: 'Carregando captura de movimento...',
        },
      },
    },
  },
  ru: {
    translation: {
      chat: {
        desktopMirroring: {
          toolExecutionFailed: 'Не удалось выполнить инструмент',
          unknownApp: 'Неизвестное приложение',
          unableLoadRunningApps: 'Не удалось загрузить запущенные приложения.',
          noActiveSessionOpenApp: 'Нет активной сессии для открытия приложения.',
          appAccessUnavailable: 'Доступ к приложениям недоступен для этой сессии.',
          noWindowAvailable: 'Для этого приложения нет доступного окна.',
          appStreamDidNotStart: 'Поток приложения не запустился. Повторите попытку.',
          unableStartAppStream: 'Не удалось запустить поток этого приложения.',
          startingDesktopStream: 'Запуск потока рабочего стола...',
          desktopAccessUnavailable: 'Доступ к рабочему столу недоступен для этой сессии.',
          noActiveSessionOpenComputer: 'Нет активной сессии для открытия компьютера.',
          desktopStreamDidNotStart:
            'Поток рабочего стола не запустился. Повторите попытку или попросите агента открыть его.',
          unableStartDesktopStream: 'Не удалось запустить поток рабочего стола.',
          unableStartDesktopStreamAskAgent:
            'Не удалось запустить поток рабочего стола. Попросите агента открыть его.',
          waitingForDesktopStream: 'Ожидание потока рабочего стола...',
          computer: 'Компьютер',
          startingDesktopStreamEllipsis: 'Запуск потока рабочего стола...',
          hostCaptureHint: 'Это может занять немного времени, пока хост захватывает экран.',
          startingButton: 'Запуск...',
          retryStart: 'Повторить запуск',
        },
        terminalMirroring: {
          terminal: 'Терминал',
          noActiveSessionOpenTerminal: 'Нет активной сессии для открытия терминала.',
          terminalAccessUnavailable: 'Доступ к терминалу недоступен для этой сессии.',
          unableOpenTerminal: 'Не удалось открыть терминал.',
          terminalSessionEndedRestart:
            'Сессия терминала завершена. Откройте снова, чтобы перезапустить.',
        },
        providerQuotaNotice: {
          accountVerificationRequired: 'Требуется проверка аккаунта - Открыть действия',
          quotaReached: 'Лимит исчерпан - Смените аккаунт или провайдера',
        },
        bodyMimic: {
          cameraErrorWithReason: 'Ошибка камеры: {{error}}',
          loadingMotionCapture: 'Загрузка захвата движения...',
        },
      },
    },
  },
  pl: {
    translation: {
      chat: {
        desktopMirroring: {
          toolExecutionFailed: 'Wykonanie narzędzia nie powiodło się',
          unknownApp: 'Nieznana aplikacja',
          unableLoadRunningApps: 'Nie udało się wczytać uruchomionych aplikacji.',
          noActiveSessionOpenApp: 'Brak aktywnej sesji do otwarcia aplikacji.',
          appAccessUnavailable: 'Dostęp do aplikacji jest niedostępny dla tej sesji.',
          noWindowAvailable: 'Brak dostępnego okna dla tej aplikacji.',
          appStreamDidNotStart: 'Strumień aplikacji nie uruchomił się. Spróbuj ponownie.',
          unableStartAppStream: 'Nie udało się uruchomić strumienia tej aplikacji.',
          startingDesktopStream: 'Uruchamianie strumienia pulpitu...',
          desktopAccessUnavailable: 'Dostęp do pulpitu jest niedostępny dla tej sesji.',
          noActiveSessionOpenComputer: 'Brak aktywnej sesji do otwarcia komputera.',
          desktopStreamDidNotStart:
            'Strumień pulpitu nie uruchomił się. Spróbuj ponownie lub poproś agenta o uruchomienie.',
          unableStartDesktopStream: 'Nie udało się uruchomić strumienia pulpitu.',
          unableStartDesktopStreamAskAgent:
            'Nie udało się uruchomić strumienia pulpitu. Poproś agenta o uruchomienie.',
          waitingForDesktopStream: 'Oczekiwanie na strumień pulpitu...',
          computer: 'Komputer',
          startingDesktopStreamEllipsis: 'Uruchamianie strumienia pulpitu...',
          hostCaptureHint: 'To może chwilę potrwać, gdy host przechwytuje ekran.',
          startingButton: 'Uruchamianie...',
          retryStart: 'Spróbuj ponownie',
        },
        terminalMirroring: {
          terminal: 'Terminal',
          noActiveSessionOpenTerminal: 'Brak aktywnej sesji do otwarcia terminala.',
          terminalAccessUnavailable: 'Dostęp do terminala jest niedostępny dla tej sesji.',
          unableOpenTerminal: 'Nie udało się otworzyć terminala.',
          terminalSessionEndedRestart:
            'Sesja terminala zakończona. Otwórz ponownie, aby uruchomić od nowa.',
        },
        providerQuotaNotice: {
          accountVerificationRequired: 'Wymagana weryfikacja konta - Otwórz działania',
          quotaReached: 'Limit osiągnięty - Zmień konto lub dostawcę',
        },
        bodyMimic: {
          cameraErrorWithReason: 'Błąd kamery: {{error}}',
          loadingMotionCapture: 'Wczytywanie przechwytywania ruchu...',
        },
      },
    },
  },
  nl: {
    translation: {
      chat: {
        desktopMirroring: {
          toolExecutionFailed: 'Uitvoeren van de tool is mislukt',
          unknownApp: 'Onbekende app',
          unableLoadRunningApps: 'Lopende apps konden niet worden geladen.',
          noActiveSessionOpenApp: 'Geen actieve sessie om de app te openen.',
          appAccessUnavailable: 'App-toegang is niet beschikbaar voor deze sessie.',
          noWindowAvailable: 'Er is geen venster beschikbaar voor die app.',
          appStreamDidNotStart: 'De app-stream is niet gestart. Probeer het opnieuw.',
          unableStartAppStream: 'Kon die app-stream niet starten.',
          startingDesktopStream: 'Desktopstream starten...',
          desktopAccessUnavailable: 'Desktoptoegang is niet beschikbaar voor deze sessie.',
          noActiveSessionOpenComputer: 'Geen actieve sessie om de computer te openen.',
          desktopStreamDidNotStart:
            'Desktopstream is niet gestart. Probeer opnieuw of vraag de agent om deze te openen.',
          unableStartDesktopStream: 'Kon de desktopstream niet starten.',
          unableStartDesktopStreamAskAgent:
            'Kon de desktopstream niet starten. Vraag de agent om deze te openen.',
          waitingForDesktopStream: 'Wachten op desktopstream...',
          computer: 'Computer',
          startingDesktopStreamEllipsis: 'Desktopstream starten...',
          hostCaptureHint: 'Dit kan even duren terwijl de host het scherm vastlegt.',
          startingButton: 'Bezig met starten...',
          retryStart: 'Opnieuw starten',
        },
        terminalMirroring: {
          terminal: 'Terminal',
          noActiveSessionOpenTerminal: 'Geen actieve sessie om de terminal te openen.',
          terminalAccessUnavailable: 'Terminaltoegang is niet beschikbaar voor deze sessie.',
          unableOpenTerminal: 'Kon de terminal niet openen.',
          terminalSessionEndedRestart:
            'Terminalsessie is beëindigd. Open opnieuw om opnieuw te starten.',
        },
        providerQuotaNotice: {
          accountVerificationRequired: 'Accountverificatie vereist - Acties openen',
          quotaReached: 'Limiet bereikt - Wissel account of provider',
        },
        bodyMimic: {
          cameraErrorWithReason: 'Camerafout: {{error}}',
          loadingMotionCapture: 'Bewegingsregistratie laden...',
        },
      },
    },
  },
  yue: {
    translation: {
      chat: {
        desktopMirroring: {
          toolExecutionFailed: '工具執行失敗',
          unknownApp: '未知應用程式',
          unableLoadRunningApps: '無法載入正在執行的應用程式。',
          noActiveSessionOpenApp: '冇可用嘅進行中工作階段去開啟應用程式。',
          appAccessUnavailable: '此工作階段無法使用應用程式存取。',
          noWindowAvailable: '該應用程式冇可用視窗。',
          appStreamDidNotStart: '應用程式串流未啟動。請再試一次。',
          unableStartAppStream: '無法啟動該應用程式串流。',
          startingDesktopStream: '正在啟動桌面串流...',
          desktopAccessUnavailable: '此工作階段無法使用桌面存取。',
          noActiveSessionOpenComputer: '冇可用嘅進行中工作階段去開啟電腦。',
          desktopStreamDidNotStart: '桌面串流未啟動。請重試或叫代理幫你開啟。',
          unableStartDesktopStream: '無法啟動桌面串流。',
          unableStartDesktopStreamAskAgent: '無法啟動桌面串流。請叫代理幫你開啟。',
          waitingForDesktopStream: '正在等待桌面串流...',
          computer: '電腦',
          startingDesktopStreamEllipsis: '正在啟動桌面串流...',
          hostCaptureHint: '主機擷取畫面時可能要等一陣。',
          startingButton: '啟動中...',
          retryStart: '重試啟動',
        },
        terminalMirroring: {
          terminal: '終端機',
          noActiveSessionOpenTerminal: '冇可用嘅進行中工作階段去開啟終端機。',
          terminalAccessUnavailable: '此工作階段無法使用終端機存取。',
          unableOpenTerminal: '無法開啟終端機。',
          terminalSessionEndedRestart: '終端機工作階段已結束。請重新開啟以再啟動。',
        },
        providerQuotaNotice: {
          accountVerificationRequired: '需要帳戶驗證 - 開啟操作',
          quotaReached: '配額已達上限 - 切換帳戶或提供者',
        },
        bodyMimic: {
          cameraErrorWithReason: '相機錯誤：{{error}}',
          loadingMotionCapture: '正在載入動作擷取...',
        },
      },
    },
  },
} as const;
