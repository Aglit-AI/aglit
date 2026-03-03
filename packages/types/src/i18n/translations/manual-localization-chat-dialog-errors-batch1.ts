/**
 * Manual locale additions for chat dialog errors localization batch 1.
 */

const enChatDialogErrorsBatch1 = {
  translation: {
    chat: {
      providerSettingsOpening:
        'Opening provider settings... this can take a few seconds. Complete biometrics if prompted.',
      dialogErrors: {
        cameraControlsUnavailable: 'Camera controls are unavailable. Please retry.',
        unableStartCameraCapture: 'Unable to start camera capture. Please try again.',
        unableAccessCamera: 'Unable to access camera.',
        unableApproveTool: 'Unable to approve tool. Please try again.',
        stopSessionBeforeChangingProviders: 'Stop the session before changing providers.',
        failedUpdateProviderSettings: 'Failed to update provider settings.',
        unableLoadAgentDetailsForPublishing: 'Unable to load agent details for publishing.',
        unableOpenPublishDialog: 'Unable to open publish dialog. Please try again.',
        failedPrepareAttachment:
          'Failed to prepare attachment. Please try attaching the file again.',
      },
    },
  },
} as const;

export const manualLocalizationChatDialogErrorsBatch1 = {
  'en-us': enChatDialogErrorsBatch1,
  'en-gb': enChatDialogErrorsBatch1,
  zh: {
    translation: {
      chat: {
        providerSettingsOpening:
          '正在打开提供商设置... 这可能需要几秒。如有提示，请完成生物识别验证。',
        dialogErrors: {
          cameraControlsUnavailable: '摄像头控件不可用。请重试。',
          unableStartCameraCapture: '无法启动摄像头采集。请重试。',
          unableAccessCamera: '无法访问摄像头。',
          unableApproveTool: '无法批准工具。请重试。',
          stopSessionBeforeChangingProviders: '更改提供商前请先停止会话。',
          failedUpdateProviderSettings: '更新提供商设置失败。',
          unableLoadAgentDetailsForPublishing: '无法加载用于发布的代理详情。',
          unableOpenPublishDialog: '无法打开发布对话框。请重试。',
          failedPrepareAttachment: '准备附件失败。请重新附加文件后再试。',
        },
      },
    },
  },
  ja: {
    translation: {
      chat: {
        providerSettingsOpening:
          'プロバイダー設定を開いています... 数秒かかる場合があります。表示されたら生体認証を完了してください。',
        dialogErrors: {
          cameraControlsUnavailable: 'カメラ操作が利用できません。再試行してください。',
          unableStartCameraCapture: 'カメラキャプチャを開始できません。再試行してください。',
          unableAccessCamera: 'カメラにアクセスできません。',
          unableApproveTool: 'ツールを承認できません。再試行してください。',
          stopSessionBeforeChangingProviders:
            'プロバイダーを変更する前にセッションを停止してください。',
          failedUpdateProviderSettings: 'プロバイダー設定の更新に失敗しました。',
          unableLoadAgentDetailsForPublishing: '公開用のエージェント詳細を読み込めません。',
          unableOpenPublishDialog: '公開ダイアログを開けません。再試行してください。',
          failedPrepareAttachment:
            '添付ファイルの準備に失敗しました。ファイルを再度添付して試してください。',
        },
      },
    },
  },
  ko: {
    translation: {
      chat: {
        providerSettingsOpening:
          '공급자 설정을 여는 중입니다... 몇 초 걸릴 수 있습니다. 요청되면 생체 인증을 완료하세요.',
        dialogErrors: {
          cameraControlsUnavailable: '카메라 컨트롤을 사용할 수 없습니다. 다시 시도하세요.',
          unableStartCameraCapture: '카메라 캡처를 시작할 수 없습니다. 다시 시도하세요.',
          unableAccessCamera: '카메라에 접근할 수 없습니다.',
          unableApproveTool: '도구를 승인할 수 없습니다. 다시 시도하세요.',
          stopSessionBeforeChangingProviders: '공급자를 변경하기 전에 세션을 중지하세요.',
          failedUpdateProviderSettings: '공급자 설정 업데이트에 실패했습니다.',
          unableLoadAgentDetailsForPublishing: '게시용 에이전트 세부 정보를 불러올 수 없습니다.',
          unableOpenPublishDialog: '게시 대화상자를 열 수 없습니다. 다시 시도하세요.',
          failedPrepareAttachment: '첨부파일을 준비하지 못했습니다. 파일을 다시 첨부해 주세요.',
        },
      },
    },
  },
  hi: {
    translation: {
      chat: {
        providerSettingsOpening:
          'प्रदाता सेटिंग्स खोली जा रही हैं... इसमें कुछ सेकंड लग सकते हैं। संकेत मिलने पर बायोमेट्रिक सत्यापन पूरा करें।',
        dialogErrors: {
          cameraControlsUnavailable: 'कैमरा नियंत्रण उपलब्ध नहीं हैं। कृपया फिर प्रयास करें।',
          unableStartCameraCapture: 'कैमरा कैप्चर शुरू नहीं हो सका। कृपया फिर प्रयास करें।',
          unableAccessCamera: 'कैमरा एक्सेस नहीं हो सका।',
          unableApproveTool: 'टूल स्वीकृत नहीं हो सका। कृपया फिर प्रयास करें।',
          stopSessionBeforeChangingProviders: 'प्रदाता बदलने से पहले सत्र बंद करें।',
          failedUpdateProviderSettings: 'प्रदाता सेटिंग्स अपडेट नहीं हो सकीं।',
          unableLoadAgentDetailsForPublishing: 'प्रकाशन के लिए एजेंट विवरण लोड नहीं हो सके।',
          unableOpenPublishDialog: 'पब्लिश डायलॉग नहीं खुल सका। कृपया फिर प्रयास करें।',
          failedPrepareAttachment: 'अटैचमेंट तैयार नहीं हो सका। कृपया फ़ाइल दोबारा अटैच करें।',
        },
      },
    },
  },
  es: {
    translation: {
      chat: {
        providerSettingsOpening:
          'Abriendo configuración del proveedor... esto puede tardar unos segundos. Completa biometría si se solicita.',
        dialogErrors: {
          cameraControlsUnavailable:
            'Los controles de cámara no están disponibles. Inténtalo de nuevo.',
          unableStartCameraCapture: 'No se pudo iniciar la captura de cámara. Inténtalo de nuevo.',
          unableAccessCamera: 'No se puede acceder a la cámara.',
          unableApproveTool: 'No se pudo aprobar la herramienta. Inténtalo de nuevo.',
          stopSessionBeforeChangingProviders: 'Detén la sesión antes de cambiar de proveedor.',
          failedUpdateProviderSettings: 'No se pudieron actualizar los ajustes del proveedor.',
          unableLoadAgentDetailsForPublishing:
            'No se pudieron cargar los detalles del agente para publicar.',
          unableOpenPublishDialog:
            'No se pudo abrir el diálogo de publicación. Inténtalo de nuevo.',
          failedPrepareAttachment:
            'No se pudo preparar el archivo adjunto. Vuelve a adjuntar el archivo e inténtalo de nuevo.',
        },
      },
    },
  },
  fr: {
    translation: {
      chat: {
        providerSettingsOpening:
          'Ouverture des paramètres du fournisseur... cela peut prendre quelques secondes. Terminez la biométrie si demandé.',
        dialogErrors: {
          cameraControlsUnavailable: 'Les contrôles caméra ne sont pas disponibles. Réessayez.',
          unableStartCameraCapture: 'Impossible de démarrer la capture caméra. Réessayez.',
          unableAccessCamera: 'Impossible d’accéder à la caméra.',
          unableApproveTool: "Impossible d'approuver l'outil. Réessayez.",
          stopSessionBeforeChangingProviders: 'Arrêtez la session avant de changer de fournisseur.',
          failedUpdateProviderSettings:
            'Impossible de mettre à jour les paramètres du fournisseur.',
          unableLoadAgentDetailsForPublishing:
            "Impossible de charger les détails de l'agent pour la publication.",
          unableOpenPublishDialog:
            'Impossible d’ouvrir la boîte de dialogue de publication. Réessayez.',
          failedPrepareAttachment:
            'Impossible de préparer la pièce jointe. Réattachez le fichier puis réessayez.',
        },
      },
    },
  },
  de: {
    translation: {
      chat: {
        providerSettingsOpening:
          'Anbietereinstellungen werden geöffnet... das kann ein paar Sekunden dauern. Falls angezeigt, Biometrie abschließen.',
        dialogErrors: {
          cameraControlsUnavailable: 'Kamerasteuerung ist nicht verfügbar. Bitte erneut versuchen.',
          unableStartCameraCapture:
            'Kameraaufnahme konnte nicht gestartet werden. Bitte erneut versuchen.',
          unableAccessCamera: 'Kein Zugriff auf die Kamera möglich.',
          unableApproveTool: 'Tool konnte nicht genehmigt werden. Bitte erneut versuchen.',
          stopSessionBeforeChangingProviders: 'Sitzung beenden, bevor Anbieter geändert werden.',
          failedUpdateProviderSettings: 'Anbietereinstellungen konnten nicht aktualisiert werden.',
          unableLoadAgentDetailsForPublishing:
            'Agentendetails für die Veröffentlichung konnten nicht geladen werden.',
          unableOpenPublishDialog:
            'Veröffentlichungsdialog konnte nicht geöffnet werden. Bitte erneut versuchen.',
          failedPrepareAttachment:
            'Anhang konnte nicht vorbereitet werden. Bitte Datei erneut anhängen und versuchen.',
        },
      },
    },
  },
  it: {
    translation: {
      chat: {
        providerSettingsOpening:
          'Apertura impostazioni provider... potrebbero volerci alcuni secondi. Completa la biometria se richiesto.',
        dialogErrors: {
          cameraControlsUnavailable: 'I controlli della fotocamera non sono disponibili. Riprova.',
          unableStartCameraCapture: 'Impossibile avviare la cattura della fotocamera. Riprova.',
          unableAccessCamera: 'Impossibile accedere alla fotocamera.',
          unableApproveTool: 'Impossibile approvare lo strumento. Riprova.',
          stopSessionBeforeChangingProviders: 'Arresta la sessione prima di cambiare provider.',
          failedUpdateProviderSettings: 'Impossibile aggiornare le impostazioni del provider.',
          unableLoadAgentDetailsForPublishing:
            'Impossibile caricare i dettagli dell’agente per la pubblicazione.',
          unableOpenPublishDialog: 'Impossibile aprire la finestra di pubblicazione. Riprova.',
          failedPrepareAttachment: 'Impossibile preparare l’allegato. Ri-allega il file e riprova.',
        },
      },
    },
  },
  pt: {
    translation: {
      chat: {
        providerSettingsOpening:
          'Abrindo configurações do provedor... isso pode levar alguns segundos. Conclua a biometria se solicitado.',
        dialogErrors: {
          cameraControlsUnavailable:
            'Os controles da câmera não estão disponíveis. Tente novamente.',
          unableStartCameraCapture:
            'Não foi possível iniciar a captura da câmera. Tente novamente.',
          unableAccessCamera: 'Não foi possível acessar a câmera.',
          unableApproveTool: 'Não foi possível aprovar a ferramenta. Tente novamente.',
          stopSessionBeforeChangingProviders: 'Pare a sessão antes de alterar o provedor.',
          failedUpdateProviderSettings: 'Não foi possível atualizar as configurações do provedor.',
          unableLoadAgentDetailsForPublishing:
            'Não foi possível carregar os detalhes do agente para publicação.',
          unableOpenPublishDialog:
            'Não foi possível abrir o diálogo de publicação. Tente novamente.',
          failedPrepareAttachment:
            'Não foi possível preparar o anexo. Anexe o arquivo novamente e tente de novo.',
        },
      },
    },
  },
  ru: {
    translation: {
      chat: {
        providerSettingsOpening:
          'Открываем настройки провайдера... это может занять несколько секунд. При запросе завершите биометрию.',
        dialogErrors: {
          cameraControlsUnavailable: 'Управление камерой недоступно. Повторите попытку.',
          unableStartCameraCapture: 'Не удалось запустить захват камеры. Повторите попытку.',
          unableAccessCamera: 'Не удалось получить доступ к камере.',
          unableApproveTool: 'Не удалось одобрить инструмент. Повторите попытку.',
          stopSessionBeforeChangingProviders: 'Остановите сессию перед сменой провайдера.',
          failedUpdateProviderSettings: 'Не удалось обновить настройки провайдера.',
          unableLoadAgentDetailsForPublishing: 'Не удалось загрузить данные агента для публикации.',
          unableOpenPublishDialog: 'Не удалось открыть окно публикации. Повторите попытку.',
          failedPrepareAttachment:
            'Не удалось подготовить вложение. Прикрепите файл заново и повторите попытку.',
        },
      },
    },
  },
  pl: {
    translation: {
      chat: {
        providerSettingsOpening:
          'Otwieranie ustawień dostawcy... może to potrwać kilka sekund. Jeśli pojawi się monit, ukończ biometrię.',
        dialogErrors: {
          cameraControlsUnavailable: 'Sterowanie kamerą jest niedostępne. Spróbuj ponownie.',
          unableStartCameraCapture:
            'Nie udało się uruchomić przechwytywania kamery. Spróbuj ponownie.',
          unableAccessCamera: 'Nie można uzyskać dostępu do kamery.',
          unableApproveTool: 'Nie udało się zatwierdzić narzędzia. Spróbuj ponownie.',
          stopSessionBeforeChangingProviders: 'Zatrzymaj sesję przed zmianą dostawcy.',
          failedUpdateProviderSettings: 'Nie udało się zaktualizować ustawień dostawcy.',
          unableLoadAgentDetailsForPublishing:
            'Nie udało się załadować szczegółów agenta do publikacji.',
          unableOpenPublishDialog: 'Nie udało się otworzyć okna publikacji. Spróbuj ponownie.',
          failedPrepareAttachment:
            'Nie udało się przygotować załącznika. Dołącz plik ponownie i spróbuj jeszcze raz.',
        },
      },
    },
  },
  nl: {
    translation: {
      chat: {
        providerSettingsOpening:
          'Providerinstellingen openen... dit kan enkele seconden duren. Rond biometrie af als daarom wordt gevraagd.',
        dialogErrors: {
          cameraControlsUnavailable: 'Camerabediening is niet beschikbaar. Probeer opnieuw.',
          unableStartCameraCapture: 'Camera-opname kon niet starten. Probeer opnieuw.',
          unableAccessCamera: 'Kan geen toegang krijgen tot de camera.',
          unableApproveTool: 'Tool kon niet worden goedgekeurd. Probeer opnieuw.',
          stopSessionBeforeChangingProviders: 'Stop de sessie voordat je van provider wisselt.',
          failedUpdateProviderSettings: 'Providerinstellingen konden niet worden bijgewerkt.',
          unableLoadAgentDetailsForPublishing: 'Kon agentdetails voor publicatie niet laden.',
          unableOpenPublishDialog: 'Publicatievenster kon niet worden geopend. Probeer opnieuw.',
          failedPrepareAttachment:
            'Bijlage kon niet worden voorbereid. Voeg het bestand opnieuw toe en probeer opnieuw.',
        },
      },
    },
  },
  yue: {
    translation: {
      chat: {
        providerSettingsOpening: '正在開啟供應商設定... 可能要等幾秒。若有提示，請完成生物認證。',
        dialogErrors: {
          cameraControlsUnavailable: '相機控制不可用，請再試一次。',
          unableStartCameraCapture: '無法開始相機擷取，請再試一次。',
          unableAccessCamera: '無法存取相機。',
          unableApproveTool: '無法批准工具，請再試一次。',
          stopSessionBeforeChangingProviders: '更改供應商前請先停止工作階段。',
          failedUpdateProviderSettings: '無法更新供應商設定。',
          unableLoadAgentDetailsForPublishing: '無法載入發布用代理詳情。',
          unableOpenPublishDialog: '無法開啟發布對話框，請再試一次。',
          failedPrepareAttachment: '無法準備附件。請重新附加檔案後再試。',
        },
      },
    },
  },
} as const;
