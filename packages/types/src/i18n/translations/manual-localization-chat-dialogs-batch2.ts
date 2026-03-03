/**
 * Manual locale additions for chat dialogs localization batch 2.
 */

const enChatDialogsBatch2 = {
  translation: {
    chat: {
      deleteDialog: {
        titleWithName: 'Delete "{{name}}"?',
        titleDefault: 'Delete chat?',
        description:
          'This removes the transcript, attachments, recordings, and live-stream assets for',
        thisChat: 'this chat',
        warningCannotUndo: 'This action cannot be undone.',
        deleting: 'Deleting...',
        success: {
          chatDeleted: 'Chat deleted.',
        },
        errors: {
          sessionNotStarted: 'Session has not started yet.',
          failedDeleteChat: 'Failed to delete chat.',
        },
      },
      providerRelogin: {
        title: {
          swapAccountWithProvider: 'Swap {{provider}} account',
          connectProvider: 'Connect {{provider}}',
        },
        authenticationWithProvider: '{{provider}} authentication',
        unableLaunchLoginWithProvider:
          'Unable to launch the {{provider}} login. Try again in a moment.',
        status: {
          connected: 'Connected',
          launchingSignIn: 'Launching sign-in...',
          waitingOAuth: 'Waiting for OAuth completion...',
          signInFailed: 'Sign-in failed',
          readyToAuthenticate: 'Ready to authenticate',
        },
        instructions: {
          reloginWithProvider:
            "We're signing you out and opening {{provider}} OAuth in your browser.",
          connectWithProvider: "We're opening {{provider}} OAuth in your browser.",
        },
        needCli: 'Need the CLI instead?',
        backToSetup: 'Back to setup',
        advancedConfiguration: 'Advanced configuration',
        openCli: 'Open CLI',
      },
    },
  },
} as const;

export const manualLocalizationChatDialogsBatch2 = {
  'en-us': enChatDialogsBatch2,
  'en-gb': enChatDialogsBatch2,
  zh: {
    translation: {
      chat: {
        deleteDialog: {
          titleWithName: '删除“{{name}}”？',
          titleDefault: '删除聊天？',
          description: '这将删除以下内容的聊天记录、附件、录音和实时流资源：',
          thisChat: '此聊天',
          warningCannotUndo: '此操作无法撤销。',
          deleting: '正在删除...',
          success: {
            chatDeleted: '聊天已删除。',
          },
          errors: {
            sessionNotStarted: '会话尚未开始。',
            failedDeleteChat: '删除聊天失败。',
          },
        },
        providerRelogin: {
          title: {
            swapAccountWithProvider: '切换 {{provider}} 账号',
            connectProvider: '连接 {{provider}}',
          },
          authenticationWithProvider: '{{provider}} 身份验证',
          unableLaunchLoginWithProvider: '无法启动 {{provider}} 登录。请稍后重试。',
          status: {
            connected: '已连接',
            launchingSignIn: '正在启动登录...',
            waitingOAuth: '正在等待 OAuth 完成...',
            signInFailed: '登录失败',
            readyToAuthenticate: '准备进行身份验证',
          },
          instructions: {
            reloginWithProvider: '我们将为你退出登录，并在浏览器中打开 {{provider}} OAuth。',
            connectWithProvider: '我们正在浏览器中打开 {{provider}} OAuth。',
          },
          needCli: '要改用 CLI 吗？',
          backToSetup: '返回设置',
          advancedConfiguration: '高级配置',
          openCli: '打开 CLI',
        },
      },
    },
  },
  ja: {
    translation: {
      chat: {
        deleteDialog: {
          titleWithName: '「{{name}}」を削除しますか？',
          titleDefault: 'チャットを削除しますか？',
          description:
            'この操作により、次のチャットの会話履歴、添付ファイル、録音、ライブストリーム資産が削除されます:',
          thisChat: 'このチャット',
          warningCannotUndo: 'この操作は取り消せません。',
          deleting: '削除中...',
          success: {
            chatDeleted: 'チャットを削除しました。',
          },
          errors: {
            sessionNotStarted: 'セッションはまだ開始されていません。',
            failedDeleteChat: 'チャットの削除に失敗しました。',
          },
        },
        providerRelogin: {
          title: {
            swapAccountWithProvider: '{{provider}} アカウントを切り替え',
            connectProvider: '{{provider}} に接続',
          },
          authenticationWithProvider: '{{provider}} 認証',
          unableLaunchLoginWithProvider:
            '{{provider}} ログインを起動できませんでした。しばらくして再試行してください。',
          status: {
            connected: '接続済み',
            launchingSignIn: 'サインインを起動中...',
            waitingOAuth: 'OAuth 完了を待機中...',
            signInFailed: 'サインインに失敗しました',
            readyToAuthenticate: '認証の準備ができました',
          },
          instructions: {
            reloginWithProvider: 'サインアウト後、ブラウザで {{provider}} OAuth を開きます。',
            connectWithProvider: 'ブラウザで {{provider}} OAuth を開いています。',
          },
          needCli: 'CLI を使いますか？',
          backToSetup: '設定に戻る',
          advancedConfiguration: '詳細設定',
          openCli: 'CLI を開く',
        },
      },
    },
  },
  ko: {
    translation: {
      chat: {
        deleteDialog: {
          titleWithName: '"{{name}}" 삭제?',
          titleDefault: '채팅을 삭제할까요?',
          description: '다음 채팅의 대화 기록, 첨부파일, 녹음, 라이브 스트림 자산을 삭제합니다:',
          thisChat: '이 채팅',
          warningCannotUndo: '이 작업은 되돌릴 수 없습니다.',
          deleting: '삭제 중...',
          success: {
            chatDeleted: '채팅이 삭제되었습니다.',
          },
          errors: {
            sessionNotStarted: '세션이 아직 시작되지 않았습니다.',
            failedDeleteChat: '채팅 삭제에 실패했습니다.',
          },
        },
        providerRelogin: {
          title: {
            swapAccountWithProvider: '{{provider}} 계정 전환',
            connectProvider: '{{provider}} 연결',
          },
          authenticationWithProvider: '{{provider}} 인증',
          unableLaunchLoginWithProvider:
            '{{provider}} 로그인 실행에 실패했습니다. 잠시 후 다시 시도하세요.',
          status: {
            connected: '연결됨',
            launchingSignIn: '로그인 시작 중...',
            waitingOAuth: 'OAuth 완료 대기 중...',
            signInFailed: '로그인 실패',
            readyToAuthenticate: '인증 준비 완료',
          },
          instructions: {
            reloginWithProvider: '로그아웃한 뒤 브라우저에서 {{provider}} OAuth를 엽니다.',
            connectWithProvider: '브라우저에서 {{provider}} OAuth를 여는 중입니다.',
          },
          needCli: 'CLI를 대신 사용하시겠어요?',
          backToSetup: '설정으로 돌아가기',
          advancedConfiguration: '고급 구성',
          openCli: 'CLI 열기',
        },
      },
    },
  },
  hi: {
    translation: {
      chat: {
        deleteDialog: {
          titleWithName: '"{{name}}" हटाएं?',
          titleDefault: 'चैट हटाएं?',
          description:
            'इससे इस चैट के ट्रांसक्रिप्ट, अटैचमेंट, रिकॉर्डिंग और लाइव-स्ट्रीम एसेट हट जाएंगे:',
          thisChat: 'यह चैट',
          warningCannotUndo: 'यह कार्रवाई वापस नहीं की जा सकती।',
          deleting: 'हटाया जा रहा है...',
          success: {
            chatDeleted: 'चैट हटा दी गई।',
          },
          errors: {
            sessionNotStarted: 'सेशन अभी शुरू नहीं हुआ है।',
            failedDeleteChat: 'चैट हटाने में विफल।',
          },
        },
        providerRelogin: {
          title: {
            swapAccountWithProvider: '{{provider}} खाता बदलें',
            connectProvider: '{{provider}} से कनेक्ट करें',
          },
          authenticationWithProvider: '{{provider}} प्रमाणीकरण',
          unableLaunchLoginWithProvider:
            '{{provider}} लॉगिन शुरू नहीं हो सका। थोड़ी देर में फिर प्रयास करें।',
          status: {
            connected: 'कनेक्टेड',
            launchingSignIn: 'साइन-इन शुरू हो रहा है...',
            waitingOAuth: 'OAuth पूरा होने की प्रतीक्षा...',
            signInFailed: 'साइन-इन विफल',
            readyToAuthenticate: 'प्रमाणीकरण के लिए तैयार',
          },
          instructions: {
            reloginWithProvider:
              'हम आपको साइन आउट करके ब्राउज़र में {{provider}} OAuth खोल रहे हैं।',
            connectWithProvider: 'हम ब्राउज़र में {{provider}} OAuth खोल रहे हैं।',
          },
          needCli: 'क्या CLI का उपयोग करना है?',
          backToSetup: 'सेटअप पर वापस जाएं',
          advancedConfiguration: 'उन्नत कॉन्फ़िगरेशन',
          openCli: 'CLI खोलें',
        },
      },
    },
  },
  es: {
    translation: {
      chat: {
        deleteDialog: {
          titleWithName: '¿Eliminar "{{name}}"?',
          titleDefault: '¿Eliminar chat?',
          description:
            'Esto elimina la transcripción, los adjuntos, las grabaciones y los recursos de live stream de',
          thisChat: 'este chat',
          warningCannotUndo: 'Esta acción no se puede deshacer.',
          deleting: 'Eliminando...',
          success: {
            chatDeleted: 'Chat eliminado.',
          },
          errors: {
            sessionNotStarted: 'La sesión aún no ha comenzado.',
            failedDeleteChat: 'No se pudo eliminar el chat.',
          },
        },
        providerRelogin: {
          title: {
            swapAccountWithProvider: 'Cambiar cuenta de {{provider}}',
            connectProvider: 'Conectar {{provider}}',
          },
          authenticationWithProvider: 'Autenticación de {{provider}}',
          unableLaunchLoginWithProvider:
            'No se pudo iniciar el acceso de {{provider}}. Inténtalo de nuevo en un momento.',
          status: {
            connected: 'Conectado',
            launchingSignIn: 'Iniciando sesión...',
            waitingOAuth: 'Esperando finalización de OAuth...',
            signInFailed: 'Inicio de sesión fallido',
            readyToAuthenticate: 'Listo para autenticar',
          },
          instructions: {
            reloginWithProvider:
              'Te cerraremos sesión y abriremos OAuth de {{provider}} en el navegador.',
            connectWithProvider: 'Estamos abriendo OAuth de {{provider}} en tu navegador.',
          },
          needCli: '¿Necesitas usar CLI?',
          backToSetup: 'Volver a configuración',
          advancedConfiguration: 'Configuración avanzada',
          openCli: 'Abrir CLI',
        },
      },
    },
  },
  fr: {
    translation: {
      chat: {
        deleteDialog: {
          titleWithName: 'Supprimer "{{name}}" ?',
          titleDefault: 'Supprimer le chat ?',
          description:
            'Cela supprime la transcription, les pièces jointes, les enregistrements et les ressources de live stream de',
          thisChat: 'ce chat',
          warningCannotUndo: 'Cette action est irréversible.',
          deleting: 'Suppression...',
          success: {
            chatDeleted: 'Chat supprimé.',
          },
          errors: {
            sessionNotStarted: 'La session n’a pas encore commencé.',
            failedDeleteChat: 'Échec de la suppression du chat.',
          },
        },
        providerRelogin: {
          title: {
            swapAccountWithProvider: 'Changer de compte {{provider}}',
            connectProvider: 'Connecter {{provider}}',
          },
          authenticationWithProvider: 'Authentification {{provider}}',
          unableLaunchLoginWithProvider:
            'Impossible de lancer la connexion {{provider}}. Réessayez dans un instant.',
          status: {
            connected: 'Connecté',
            launchingSignIn: 'Lancement de la connexion...',
            waitingOAuth: 'En attente de la fin OAuth...',
            signInFailed: 'Échec de connexion',
            readyToAuthenticate: 'Prêt à authentifier',
          },
          instructions: {
            reloginWithProvider:
              'Nous vous déconnectons puis ouvrons OAuth {{provider}} dans votre navigateur.',
            connectWithProvider: 'Nous ouvrons OAuth {{provider}} dans votre navigateur.',
          },
          needCli: 'Besoin du CLI à la place ?',
          backToSetup: 'Retour à la configuration',
          advancedConfiguration: 'Configuration avancée',
          openCli: 'Ouvrir CLI',
        },
      },
    },
  },
  de: {
    translation: {
      chat: {
        deleteDialog: {
          titleWithName: '"{{name}}" löschen?',
          titleDefault: 'Chat löschen?',
          description:
            'Dadurch werden Transkript, Anhänge, Aufnahmen und Live-Stream-Ressourcen gelöscht für',
          thisChat: 'diesen Chat',
          warningCannotUndo: 'Diese Aktion kann nicht rückgängig gemacht werden.',
          deleting: 'Wird gelöscht...',
          success: {
            chatDeleted: 'Chat gelöscht.',
          },
          errors: {
            sessionNotStarted: 'Die Sitzung wurde noch nicht gestartet.',
            failedDeleteChat: 'Chat konnte nicht gelöscht werden.',
          },
        },
        providerRelogin: {
          title: {
            swapAccountWithProvider: '{{provider}}-Konto wechseln',
            connectProvider: '{{provider}} verbinden',
          },
          authenticationWithProvider: '{{provider}}-Authentifizierung',
          unableLaunchLoginWithProvider:
            '{{provider}}-Anmeldung konnte nicht gestartet werden. Bitte gleich erneut versuchen.',
          status: {
            connected: 'Verbunden',
            launchingSignIn: 'Anmeldung wird gestartet...',
            waitingOAuth: 'Warte auf OAuth-Abschluss...',
            signInFailed: 'Anmeldung fehlgeschlagen',
            readyToAuthenticate: 'Bereit zur Authentifizierung',
          },
          instructions: {
            reloginWithProvider: 'Wir melden dich ab und öffnen {{provider}} OAuth im Browser.',
            connectWithProvider: 'Wir öffnen {{provider}} OAuth im Browser.',
          },
          needCli: 'Stattdessen CLI verwenden?',
          backToSetup: 'Zurück zum Setup',
          advancedConfiguration: 'Erweiterte Konfiguration',
          openCli: 'CLI öffnen',
        },
      },
    },
  },
  it: {
    translation: {
      chat: {
        deleteDialog: {
          titleWithName: 'Eliminare "{{name}}"?',
          titleDefault: 'Eliminare chat?',
          description:
            'Questo rimuove trascrizione, allegati, registrazioni e risorse live-stream per',
          thisChat: 'questa chat',
          warningCannotUndo: 'Questa azione non può essere annullata.',
          deleting: 'Eliminazione...',
          success: {
            chatDeleted: 'Chat eliminata.',
          },
          errors: {
            sessionNotStarted: 'La sessione non è ancora iniziata.',
            failedDeleteChat: 'Impossibile eliminare la chat.',
          },
        },
        providerRelogin: {
          title: {
            swapAccountWithProvider: 'Cambia account {{provider}}',
            connectProvider: 'Connetti {{provider}}',
          },
          authenticationWithProvider: 'Autenticazione {{provider}}',
          unableLaunchLoginWithProvider:
            'Impossibile avviare il login {{provider}}. Riprova tra un momento.',
          status: {
            connected: 'Connesso',
            launchingSignIn: 'Avvio accesso...',
            waitingOAuth: 'In attesa completamento OAuth...',
            signInFailed: 'Accesso non riuscito',
            readyToAuthenticate: 'Pronto per autenticare',
          },
          instructions: {
            reloginWithProvider: 'Ti disconnetteremo e apriremo OAuth {{provider}} nel browser.',
            connectWithProvider: 'Stiamo aprendo OAuth {{provider}} nel browser.',
          },
          needCli: 'Hai bisogno della CLI invece?',
          backToSetup: 'Torna alla configurazione',
          advancedConfiguration: 'Configurazione avanzata',
          openCli: 'Apri CLI',
        },
      },
    },
  },
  pt: {
    translation: {
      chat: {
        deleteDialog: {
          titleWithName: 'Excluir "{{name}}"?',
          titleDefault: 'Excluir chat?',
          description: 'Isso remove transcrição, anexos, gravações e recursos de live-stream de',
          thisChat: 'este chat',
          warningCannotUndo: 'Esta ação não pode ser desfeita.',
          deleting: 'Excluindo...',
          success: {
            chatDeleted: 'Chat excluído.',
          },
          errors: {
            sessionNotStarted: 'A sessão ainda não começou.',
            failedDeleteChat: 'Falha ao excluir chat.',
          },
        },
        providerRelogin: {
          title: {
            swapAccountWithProvider: 'Trocar conta {{provider}}',
            connectProvider: 'Conectar {{provider}}',
          },
          authenticationWithProvider: 'Autenticação {{provider}}',
          unableLaunchLoginWithProvider:
            'Não foi possível abrir o login de {{provider}}. Tente novamente em instantes.',
          status: {
            connected: 'Conectado',
            launchingSignIn: 'Iniciando login...',
            waitingOAuth: 'Aguardando conclusão do OAuth...',
            signInFailed: 'Falha no login',
            readyToAuthenticate: 'Pronto para autenticar',
          },
          instructions: {
            reloginWithProvider:
              'Vamos desconectar você e abrir o OAuth de {{provider}} no navegador.',
            connectWithProvider: 'Estamos abrindo o OAuth de {{provider}} no seu navegador.',
          },
          needCli: 'Precisa usar CLI em vez disso?',
          backToSetup: 'Voltar para configuração',
          advancedConfiguration: 'Configuração avançada',
          openCli: 'Abrir CLI',
        },
      },
    },
  },
  ru: {
    translation: {
      chat: {
        deleteDialog: {
          titleWithName: 'Удалить "{{name}}"?',
          titleDefault: 'Удалить чат?',
          description: 'Это удалит стенограмму, вложения, записи и ресурсы live-stream для',
          thisChat: 'этого чата',
          warningCannotUndo: 'Это действие нельзя отменить.',
          deleting: 'Удаление...',
          success: {
            chatDeleted: 'Чат удалён.',
          },
          errors: {
            sessionNotStarted: 'Сессия ещё не началась.',
            failedDeleteChat: 'Не удалось удалить чат.',
          },
        },
        providerRelogin: {
          title: {
            swapAccountWithProvider: 'Сменить аккаунт {{provider}}',
            connectProvider: 'Подключить {{provider}}',
          },
          authenticationWithProvider: 'Аутентификация {{provider}}',
          unableLaunchLoginWithProvider:
            'Не удалось запустить вход {{provider}}. Повторите попытку чуть позже.',
          status: {
            connected: 'Подключено',
            launchingSignIn: 'Запуск входа...',
            waitingOAuth: 'Ожидание завершения OAuth...',
            signInFailed: 'Ошибка входа',
            readyToAuthenticate: 'Готово к аутентификации',
          },
          instructions: {
            reloginWithProvider: 'Мы выйдем из аккаунта и откроем OAuth {{provider}} в браузере.',
            connectWithProvider: 'Мы открываем OAuth {{provider}} в вашем браузере.',
          },
          needCli: 'Нужен CLI вместо этого?',
          backToSetup: 'Назад к настройке',
          advancedConfiguration: 'Расширенная конфигурация',
          openCli: 'Открыть CLI',
        },
      },
    },
  },
  pl: {
    translation: {
      chat: {
        deleteDialog: {
          titleWithName: 'Usunąć "{{name}}"?',
          titleDefault: 'Usunąć czat?',
          description: 'To usunie transkrypt, załączniki, nagrania i zasoby live-stream dla',
          thisChat: 'tego czatu',
          warningCannotUndo: 'Tej operacji nie można cofnąć.',
          deleting: 'Usuwanie...',
          success: {
            chatDeleted: 'Czat usunięty.',
          },
          errors: {
            sessionNotStarted: 'Sesja jeszcze się nie rozpoczęła.',
            failedDeleteChat: 'Nie udało się usunąć czatu.',
          },
        },
        providerRelogin: {
          title: {
            swapAccountWithProvider: 'Przełącz konto {{provider}}',
            connectProvider: 'Połącz {{provider}}',
          },
          authenticationWithProvider: 'Uwierzytelnianie {{provider}}',
          unableLaunchLoginWithProvider:
            'Nie udało się uruchomić logowania {{provider}}. Spróbuj ponownie za chwilę.',
          status: {
            connected: 'Połączono',
            launchingSignIn: 'Uruchamianie logowania...',
            waitingOAuth: 'Oczekiwanie na zakończenie OAuth...',
            signInFailed: 'Logowanie nieudane',
            readyToAuthenticate: 'Gotowe do uwierzytelnienia',
          },
          instructions: {
            reloginWithProvider: 'Wylogujemy Cię i otworzymy OAuth {{provider}} w przeglądarce.',
            connectWithProvider: 'Otwieramy OAuth {{provider}} w przeglądarce.',
          },
          needCli: 'Wolisz użyć CLI?',
          backToSetup: 'Powrót do konfiguracji',
          advancedConfiguration: 'Konfiguracja zaawansowana',
          openCli: 'Otwórz CLI',
        },
      },
    },
  },
  nl: {
    translation: {
      chat: {
        deleteDialog: {
          titleWithName: '"{{name}}" verwijderen?',
          titleDefault: 'Chat verwijderen?',
          description:
            'Dit verwijdert het transcript, bijlagen, opnames en live-streammiddelen voor',
          thisChat: 'deze chat',
          warningCannotUndo: 'Deze actie kan niet ongedaan worden gemaakt.',
          deleting: 'Verwijderen...',
          success: {
            chatDeleted: 'Chat verwijderd.',
          },
          errors: {
            sessionNotStarted: 'Sessie is nog niet gestart.',
            failedDeleteChat: 'Chat kon niet worden verwijderd.',
          },
        },
        providerRelogin: {
          title: {
            swapAccountWithProvider: 'Wissel {{provider}}-account',
            connectProvider: 'Verbind {{provider}}',
          },
          authenticationWithProvider: '{{provider}}-authenticatie',
          unableLaunchLoginWithProvider:
            'Kon {{provider}}-aanmelding niet starten. Probeer het zo opnieuw.',
          status: {
            connected: 'Verbonden',
            launchingSignIn: 'Aanmelding starten...',
            waitingOAuth: 'Wachten op voltooiing van OAuth...',
            signInFailed: 'Aanmelding mislukt',
            readyToAuthenticate: 'Klaar om te authenticeren',
          },
          instructions: {
            reloginWithProvider: 'We melden je af en openen {{provider}} OAuth in je browser.',
            connectWithProvider: 'We openen {{provider}} OAuth in je browser.',
          },
          needCli: 'Liever de CLI gebruiken?',
          backToSetup: 'Terug naar setup',
          advancedConfiguration: 'Geavanceerde configuratie',
          openCli: 'CLI openen',
        },
      },
    },
  },
  yue: {
    translation: {
      chat: {
        deleteDialog: {
          titleWithName: '刪除「{{name}}」？',
          titleDefault: '刪除聊天？',
          description: '呢個操作會刪除以下聊天嘅對話記錄、附件、錄音同 live-stream 資源：',
          thisChat: '此聊天',
          warningCannotUndo: '此操作無法復原。',
          deleting: '刪除中...',
          success: {
            chatDeleted: '聊天已刪除。',
          },
          errors: {
            sessionNotStarted: '工作階段尚未開始。',
            failedDeleteChat: '刪除聊天失敗。',
          },
        },
        providerRelogin: {
          title: {
            swapAccountWithProvider: '切換 {{provider}} 帳戶',
            connectProvider: '連接 {{provider}}',
          },
          authenticationWithProvider: '{{provider}} 驗證',
          unableLaunchLoginWithProvider: '無法啟動 {{provider}} 登入。請稍後再試。',
          status: {
            connected: '已連接',
            launchingSignIn: '正在啟動登入...',
            waitingOAuth: '正在等待 OAuth 完成...',
            signInFailed: '登入失敗',
            readyToAuthenticate: '已準備好驗證',
          },
          instructions: {
            reloginWithProvider: '我哋會先登出你，然後喺瀏覽器開啟 {{provider}} OAuth。',
            connectWithProvider: '我哋正喺你嘅瀏覽器開啟 {{provider}} OAuth。',
          },
          needCli: '想改用 CLI？',
          backToSetup: '返回設定',
          advancedConfiguration: '進階設定',
          openCli: '開啟 CLI',
        },
      },
    },
  },
} as const;
