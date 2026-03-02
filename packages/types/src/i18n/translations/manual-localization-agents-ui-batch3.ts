/**
 * Manual locale additions for agents localization batch 3.
 */

export const manualLocalizationAgentsUiBatch3 = {
  'en-us': {
    translation: {
      agents: {
        deleteConfirm: 'Are you sure you want to delete this agent? This action cannot be undone.',
        deleteBlockedByTasks:
          '"{{name}}" is referenced by {{count}} task(s): {{preview}}{{suffix}}.',
        deleteBlockedByTasksSuffix: ' and {{count}} more',
        deleteBlockedByTasksAction: 'Delete or update those tasks before deleting the agent.',
        security: {
          loadingProfiles: 'Loading security profiles...',
          errorLoadingProfiles: 'Error loading profiles',
          browserProfileTitle: 'Browser Profile',
          browserProfileDescription:
            'Select which browser profile to use for web automation tasks.',
          noBrowserProfiles: 'No browser profiles available. Create one in the Browser page.',
          terminalProfileTitle: 'Terminal Profile',
          terminalProfileDescription: 'Select which terminal profile to use for command execution.',
          noTerminalProfiles: 'No terminal profiles available. Create one in the Terminal page.',
          desktopAppsTitle: 'Desktop & Apps',
          desktopAppsDescription:
            'Choose which desktop/app profile this agent uses. Profiles control the bundle IDs the computer agent can automate.',
          desktopRawSurfaceHintPrefix: 'Include',
          desktopRawSurfaceHintSuffix:
            'in a profile to allow clicks on the raw desktop surface (outside of app windows).',
          noDesktopProfiles:
            'No desktop/app profiles available yet. Agents will fall back to the default "All Apps & Desktop Access" profile.',
        },
        backupRestore: {
          providers: {
            claudeDesktop: 'Claude Desktop',
            claudeCli: 'Claude CLI',
            openaiCode: 'OpenAI Code',
          },
          confirmMessage:
            'Restore configuration from "{{filename}}"?\n\nThis will:\n• Backup your current {{providerLabel}} config\n• Replace it with the selected backup\n\nAre you sure you want to continue?',
          restoreFailed: 'Failed to restore backup: {{error}}',
          invalidBackupFile: 'Invalid backup file: not a valid JSON file.',
          restoreFailedGeneric: 'Failed to restore backup',
          unknownError: 'Unknown error',
          buttonTitle: 'Restore configuration from backup file',
          buttonRestoring: 'Restoring...',
          buttonRestore: 'Restore Backup',
        },
      },
    },
  },
  'en-gb': {
    translation: {
      agents: {
        deleteConfirm: 'Are you sure you want to delete this agent? This action cannot be undone.',
        deleteBlockedByTasks:
          '"{{name}}" is referenced by {{count}} task(s): {{preview}}{{suffix}}.',
        deleteBlockedByTasksSuffix: ' and {{count}} more',
        deleteBlockedByTasksAction: 'Delete or update those tasks before deleting the agent.',
        security: {
          loadingProfiles: 'Loading security profiles...',
          errorLoadingProfiles: 'Error loading profiles',
          browserProfileTitle: 'Browser Profile',
          browserProfileDescription:
            'Select which browser profile to use for web automation tasks.',
          noBrowserProfiles: 'No browser profiles available. Create one in the Browser page.',
          terminalProfileTitle: 'Terminal Profile',
          terminalProfileDescription: 'Select which terminal profile to use for command execution.',
          noTerminalProfiles: 'No terminal profiles available. Create one in the Terminal page.',
          desktopAppsTitle: 'Desktop & Apps',
          desktopAppsDescription:
            'Choose which desktop/app profile this agent uses. Profiles control the bundle IDs the computer agent can automate.',
          desktopRawSurfaceHintPrefix: 'Include',
          desktopRawSurfaceHintSuffix:
            'in a profile to allow clicks on the raw desktop surface (outside of app windows).',
          noDesktopProfiles:
            'No desktop/app profiles available yet. Agents will fall back to the default "All Apps & Desktop Access" profile.',
        },
        backupRestore: {
          providers: {
            claudeDesktop: 'Claude Desktop',
            claudeCli: 'Claude CLI',
            openaiCode: 'OpenAI Code',
          },
          confirmMessage:
            'Restore configuration from "{{filename}}"?\n\nThis will:\n• Backup your current {{providerLabel}} config\n• Replace it with the selected backup\n\nAre you sure you want to continue?',
          restoreFailed: 'Failed to restore backup: {{error}}',
          invalidBackupFile: 'Invalid backup file: not a valid JSON file.',
          restoreFailedGeneric: 'Failed to restore backup',
          unknownError: 'Unknown error',
          buttonTitle: 'Restore configuration from backup file',
          buttonRestoring: 'Restoring...',
          buttonRestore: 'Restore Backup',
        },
      },
    },
  },
  zh: {
    translation: {
      agents: {
        deleteConfirm: '确定要删除此 Agent 吗？此操作无法撤销。',
        deleteBlockedByTasks: '"{{name}}" 被 {{count}} 个任务引用：{{preview}}{{suffix}}。',
        deleteBlockedByTasksSuffix: ' 以及另外 {{count}} 个',
        deleteBlockedByTasksAction: '请先删除或更新这些任务，然后再删除该 Agent。',
        security: {
          loadingProfiles: '正在加载安全配置...',
          errorLoadingProfiles: '加载配置失败',
          browserProfileTitle: '浏览器配置',
          browserProfileDescription: '选择用于网页自动化任务的浏览器配置。',
          noBrowserProfiles: '暂无可用浏览器配置。请先在 Browser 页面创建。',
          terminalProfileTitle: '终端配置',
          terminalProfileDescription: '选择用于命令执行的终端配置。',
          noTerminalProfiles: '暂无可用终端配置。请先在 Terminal 页面创建。',
          desktopAppsTitle: '桌面与应用',
          desktopAppsDescription:
            '选择此 Agent 使用的桌面/应用配置。配置会控制计算机 Agent 可自动化的 Bundle ID。',
          desktopRawSurfaceHintPrefix: '在配置中包含',
          desktopRawSurfaceHintSuffix: '可允许点击原始桌面区域（应用窗口外）。',
          noDesktopProfiles:
            '暂无可用桌面/应用配置。Agent 将回退到默认的“所有应用与桌面访问”配置。',
        },
        backupRestore: {
          providers: {
            claudeDesktop: 'Claude Desktop',
            claudeCli: 'Claude CLI',
            openaiCode: 'OpenAI Code',
          },
          confirmMessage:
            '要从“{{filename}}”恢复配置吗？\n\n这将会：\n• 备份当前的 {{providerLabel}} 配置\n• 用所选备份替换当前配置\n\n确定要继续吗？',
          restoreFailed: '恢复备份失败：{{error}}',
          invalidBackupFile: '备份文件无效：不是有效的 JSON 文件。',
          restoreFailedGeneric: '恢复备份失败',
          unknownError: '未知错误',
          buttonTitle: '从备份文件恢复配置',
          buttonRestoring: '正在恢复...',
          buttonRestore: '恢复备份',
        },
      },
    },
  },
  ja: {
    translation: {
      agents: {
        deleteConfirm: 'このエージェントを削除してもよろしいですか？この操作は元に戻せません。',
        deleteBlockedByTasks:
          '"{{name}}" は {{count}} 件のタスクで参照されています: {{preview}}{{suffix}}。',
        deleteBlockedByTasksSuffix: ' ほか {{count}} 件',
        deleteBlockedByTasksAction:
          'エージェントを削除する前に、これらのタスクを削除または更新してください。',
        security: {
          loadingProfiles: 'セキュリティプロファイルを読み込み中...',
          errorLoadingProfiles: 'プロファイルの読み込みエラー',
          browserProfileTitle: 'ブラウザプロファイル',
          browserProfileDescription: 'Web 自動化タスクで使用するブラウザプロファイルを選択します。',
          noBrowserProfiles:
            '利用可能なブラウザプロファイルがありません。Browser ページで作成してください。',
          terminalProfileTitle: 'ターミナルプロファイル',
          terminalProfileDescription: 'コマンド実行で使用するターミナルプロファイルを選択します。',
          noTerminalProfiles:
            '利用可能なターミナルプロファイルがありません。Terminal ページで作成してください。',
          desktopAppsTitle: 'デスクトップとアプリ',
          desktopAppsDescription:
            'このエージェントで使用するデスクトップ/アプリプロファイルを選択します。プロファイルは、コンピューターエージェントが自動操作できる Bundle ID を制御します。',
          desktopRawSurfaceHintPrefix: 'プロファイルに',
          desktopRawSurfaceHintSuffix:
            'を含めると、アプリウィンドウ外のデスクトップ面をクリックできます。',
          noDesktopProfiles:
            '利用可能なデスクトップ/アプリプロファイルがまだありません。エージェントは既定の「All Apps & Desktop Access」プロファイルを使用します。',
        },
        backupRestore: {
          providers: {
            claudeDesktop: 'Claude Desktop',
            claudeCli: 'Claude CLI',
            openaiCode: 'OpenAI Code',
          },
          confirmMessage:
            '「{{filename}}」から設定を復元しますか？\n\n次の操作が実行されます:\n• 現在の {{providerLabel}} 設定をバックアップ\n• 選択したバックアップで置き換え\n\n続行してよろしいですか？',
          restoreFailed: 'バックアップの復元に失敗しました: {{error}}',
          invalidBackupFile: '無効なバックアップファイルです: 有効な JSON ではありません。',
          restoreFailedGeneric: 'バックアップの復元に失敗しました',
          unknownError: '不明なエラー',
          buttonTitle: 'バックアップファイルから設定を復元',
          buttonRestoring: '復元中...',
          buttonRestore: 'バックアップを復元',
        },
      },
    },
  },
  ko: {
    translation: {
      agents: {
        deleteConfirm: '이 에이전트를 삭제하시겠습니까? 이 작업은 되돌릴 수 없습니다.',
        deleteBlockedByTasks:
          '"{{name}}" 에이전트는 {{count}}개 작업에서 참조 중입니다: {{preview}}{{suffix}}.',
        deleteBlockedByTasksSuffix: ' 외 {{count}}개',
        deleteBlockedByTasksAction:
          '에이전트를 삭제하기 전에 해당 작업들을 삭제하거나 업데이트하세요.',
        security: {
          loadingProfiles: '보안 프로필을 불러오는 중...',
          errorLoadingProfiles: '프로필 로드 오류',
          browserProfileTitle: '브라우저 프로필',
          browserProfileDescription: '웹 자동화 작업에 사용할 브라우저 프로필을 선택하세요.',
          noBrowserProfiles:
            '사용 가능한 브라우저 프로필이 없습니다. Browser 페이지에서 생성하세요.',
          terminalProfileTitle: '터미널 프로필',
          terminalProfileDescription: '명령 실행에 사용할 터미널 프로필을 선택하세요.',
          noTerminalProfiles:
            '사용 가능한 터미널 프로필이 없습니다. Terminal 페이지에서 생성하세요.',
          desktopAppsTitle: '데스크톱 및 앱',
          desktopAppsDescription:
            '이 에이전트가 사용할 데스크톱/앱 프로필을 선택하세요. 프로필은 컴퓨터 에이전트가 자동화할 수 있는 번들 ID를 제어합니다.',
          desktopRawSurfaceHintPrefix: '프로필에',
          desktopRawSurfaceHintSuffix:
            '를 포함하면 앱 창 밖의 원시 데스크톱 화면을 클릭할 수 있습니다.',
          noDesktopProfiles:
            '사용 가능한 데스크톱/앱 프로필이 아직 없습니다. 에이전트는 기본 "All Apps & Desktop Access" 프로필로 대체됩니다.',
        },
        backupRestore: {
          providers: {
            claudeDesktop: 'Claude Desktop',
            claudeCli: 'Claude CLI',
            openaiCode: 'OpenAI Code',
          },
          confirmMessage:
            '"{{filename}}"에서 구성을 복원하시겠습니까?\n\n다음이 수행됩니다:\n• 현재 {{providerLabel}} 구성을 백업\n• 선택한 백업으로 교체\n\n계속하시겠습니까?',
          restoreFailed: '백업 복원에 실패했습니다: {{error}}',
          invalidBackupFile: '유효하지 않은 백업 파일입니다: 올바른 JSON 파일이 아닙니다.',
          restoreFailedGeneric: '백업 복원에 실패했습니다',
          unknownError: '알 수 없는 오류',
          buttonTitle: '백업 파일에서 구성 복원',
          buttonRestoring: '복원 중...',
          buttonRestore: '백업 복원',
        },
      },
    },
  },
  hi: {
    translation: {
      agents: {
        deleteConfirm:
          'क्या आप वाकई इस एजेंट को हटाना चाहते हैं? यह कार्रवाई वापस नहीं ली जा सकती।',
        deleteBlockedByTasks:
          '"{{name}}" को {{count}} टास्क संदर्भित कर रहे हैं: {{preview}}{{suffix}}।',
        deleteBlockedByTasksSuffix: ' और {{count}} और',
        deleteBlockedByTasksAction: 'एजेंट हटाने से पहले उन टास्क्स को हटाएँ या अपडेट करें।',
        security: {
          loadingProfiles: 'सुरक्षा प्रोफ़ाइल लोड हो रही हैं...',
          errorLoadingProfiles: 'प्रोफ़ाइल लोड करने में त्रुटि',
          browserProfileTitle: 'ब्राउज़र प्रोफ़ाइल',
          browserProfileDescription:
            'वेब ऑटोमेशन कार्यों के लिए कौन-सी ब्राउज़र प्रोफ़ाइल उपयोग करनी है, चुनें।',
          noBrowserProfiles: 'कोई ब्राउज़र प्रोफ़ाइल उपलब्ध नहीं है। Browser पेज में एक बनाएँ।',
          terminalProfileTitle: 'टर्मिनल प्रोफ़ाइल',
          terminalProfileDescription:
            'कमांड चलाने के लिए कौन-सी टर्मिनल प्रोफ़ाइल उपयोग करनी है, चुनें।',
          noTerminalProfiles: 'कोई टर्मिनल प्रोफ़ाइल उपलब्ध नहीं है। Terminal पेज में एक बनाएँ।',
          desktopAppsTitle: 'डेस्कटॉप और ऐप्स',
          desktopAppsDescription:
            'इस एजेंट के लिए उपयोग होने वाली डेस्कटॉप/ऐप प्रोफ़ाइल चुनें। प्रोफ़ाइल तय करती है कि कंप्यूटर एजेंट किन bundle IDs को ऑटोमेट कर सकता है।',
          desktopRawSurfaceHintPrefix: 'प्रोफ़ाइल में',
          desktopRawSurfaceHintSuffix:
            'शामिल करें ताकि ऐप विंडो के बाहर कच्चे डेस्कटॉप पर क्लिक की अनुमति मिले।',
          noDesktopProfiles:
            'अभी कोई डेस्कटॉप/ऐप प्रोफ़ाइल उपलब्ध नहीं है। एजेंट डिफ़ॉल्ट "All Apps & Desktop Access" प्रोफ़ाइल पर वापस जाएगा।',
        },
        backupRestore: {
          providers: {
            claudeDesktop: 'Claude Desktop',
            claudeCli: 'Claude CLI',
            openaiCode: 'OpenAI Code',
          },
          confirmMessage:
            '"{{filename}}" से कॉन्फ़िगरेशन बहाल करें?\n\nइससे:\n• आपका वर्तमान {{providerLabel}} कॉन्फ़िग बैकअप होगा\n• चयनित बैकअप से उसे बदला जाएगा\n\nक्या आप जारी रखना चाहते हैं?',
          restoreFailed: 'बैकअप बहाल नहीं हो सका: {{error}}',
          invalidBackupFile: 'अमान्य बैकअप फ़ाइल: यह वैध JSON फ़ाइल नहीं है।',
          restoreFailedGeneric: 'बैकअप बहाल नहीं हो सका',
          unknownError: 'अज्ञात त्रुटि',
          buttonTitle: 'बैकअप फ़ाइल से कॉन्फ़िगरेशन बहाल करें',
          buttonRestoring: 'बहाल किया जा रहा है...',
          buttonRestore: 'बैकअप बहाल करें',
        },
      },
    },
  },
  es: {
    translation: {
      agents: {
        deleteConfirm:
          '¿Seguro que quieres eliminar este agente? Esta acción no se puede deshacer.',
        deleteBlockedByTasks:
          '"{{name}}" está referenciado por {{count}} tarea(s): {{preview}}{{suffix}}.',
        deleteBlockedByTasksSuffix: ' y {{count}} más',
        deleteBlockedByTasksAction: 'Elimina o actualiza esas tareas antes de eliminar el agente.',
        security: {
          loadingProfiles: 'Cargando perfiles de seguridad...',
          errorLoadingProfiles: 'Error al cargar perfiles',
          browserProfileTitle: 'Perfil de navegador',
          browserProfileDescription:
            'Selecciona qué perfil de navegador usar para tareas de automatización web.',
          noBrowserProfiles:
            'No hay perfiles de navegador disponibles. Crea uno en la página Browser.',
          terminalProfileTitle: 'Perfil de terminal',
          terminalProfileDescription:
            'Selecciona qué perfil de terminal usar para ejecutar comandos.',
          noTerminalProfiles:
            'No hay perfiles de terminal disponibles. Crea uno en la página Terminal.',
          desktopAppsTitle: 'Escritorio y apps',
          desktopAppsDescription:
            'Elige qué perfil de escritorio/app usa este agente. Los perfiles controlan los IDs de paquete que el agente de ordenador puede automatizar.',
          desktopRawSurfaceHintPrefix: 'Incluye',
          desktopRawSurfaceHintSuffix:
            'en un perfil para permitir clics en la superficie del escritorio (fuera de ventanas de apps).',
          noDesktopProfiles:
            'Todavía no hay perfiles de escritorio/app. El agente usará el perfil predeterminado "All Apps & Desktop Access".',
        },
        backupRestore: {
          providers: {
            claudeDesktop: 'Claude Desktop',
            claudeCli: 'Claude CLI',
            openaiCode: 'OpenAI Code',
          },
          confirmMessage:
            '¿Restaurar configuración desde "{{filename}}"?\n\nEsto hará lo siguiente:\n• Hará una copia de seguridad de tu configuración actual de {{providerLabel}}\n• La reemplazará con la copia seleccionada\n\n¿Quieres continuar?',
          restoreFailed: 'No se pudo restaurar la copia de seguridad: {{error}}',
          invalidBackupFile: 'Archivo de copia no válido: no es un JSON válido.',
          restoreFailedGeneric: 'No se pudo restaurar la copia de seguridad',
          unknownError: 'Error desconocido',
          buttonTitle: 'Restaurar configuración desde archivo de copia',
          buttonRestoring: 'Restaurando...',
          buttonRestore: 'Restaurar copia',
        },
      },
    },
  },
  fr: {
    translation: {
      agents: {
        deleteConfirm: 'Voulez-vous vraiment supprimer cet agent ? Cette action est irréversible.',
        deleteBlockedByTasks:
          '"{{name}}" est référencé par {{count}} tâche(s) : {{preview}}{{suffix}}.',
        deleteBlockedByTasksSuffix: ' et {{count}} autres',
        deleteBlockedByTasksAction:
          "Supprimez ou mettez à jour ces tâches avant de supprimer l'agent.",
        security: {
          loadingProfiles: 'Chargement des profils de sécurité...',
          errorLoadingProfiles: 'Erreur lors du chargement des profils',
          browserProfileTitle: 'Profil navigateur',
          browserProfileDescription:
            "Sélectionnez le profil navigateur à utiliser pour l'automatisation web.",
          noBrowserProfiles: 'Aucun profil navigateur disponible. Créez-en un sur la page Browser.',
          terminalProfileTitle: 'Profil terminal',
          terminalProfileDescription:
            "Sélectionnez le profil terminal à utiliser pour l'exécution de commandes.",
          noTerminalProfiles: 'Aucun profil terminal disponible. Créez-en un sur la page Terminal.',
          desktopAppsTitle: 'Bureau et applications',
          desktopAppsDescription:
            "Choisissez le profil bureau/application utilisé par cet agent. Les profils contrôlent les bundle IDs que l'agent informatique peut automatiser.",
          desktopRawSurfaceHintPrefix: 'Incluez',
          desktopRawSurfaceHintSuffix:
            "dans un profil pour autoriser les clics sur la surface brute du bureau (en dehors des fenêtres d'application).",
          noDesktopProfiles:
            'Aucun profil bureau/application disponible pour le moment. L’agent utilisera le profil par défaut "All Apps & Desktop Access".',
        },
        backupRestore: {
          providers: {
            claudeDesktop: 'Claude Desktop',
            claudeCli: 'Claude CLI',
            openaiCode: 'OpenAI Code',
          },
          confirmMessage:
            'Restaurer la configuration depuis "{{filename}}" ?\n\nCela va :\n• Sauvegarder votre configuration actuelle {{providerLabel}}\n• La remplacer par la sauvegarde sélectionnée\n\nVoulez-vous continuer ?',
          restoreFailed: 'Échec de la restauration de la sauvegarde : {{error}}',
          invalidBackupFile: 'Fichier de sauvegarde invalide : JSON non valide.',
          restoreFailedGeneric: 'Échec de la restauration de la sauvegarde',
          unknownError: 'Erreur inconnue',
          buttonTitle: 'Restaurer la configuration depuis un fichier de sauvegarde',
          buttonRestoring: 'Restauration...',
          buttonRestore: 'Restaurer la sauvegarde',
        },
      },
    },
  },
  de: {
    translation: {
      agents: {
        deleteConfirm:
          'Möchtest du diesen Agenten wirklich löschen? Diese Aktion kann nicht rückgängig gemacht werden.',
        deleteBlockedByTasks:
          '"{{name}}" wird von {{count}} Aufgabe(n) referenziert: {{preview}}{{suffix}}.',
        deleteBlockedByTasksSuffix: ' und {{count}} weitere',
        deleteBlockedByTasksAction:
          'Lösche oder aktualisiere diese Aufgaben, bevor du den Agenten löschst.',
        security: {
          loadingProfiles: 'Sicherheitsprofile werden geladen...',
          errorLoadingProfiles: 'Fehler beim Laden der Profile',
          browserProfileTitle: 'Browser-Profil',
          browserProfileDescription:
            'Wähle aus, welches Browser-Profil für Web-Automatisierungsaufgaben verwendet wird.',
          noBrowserProfiles:
            'Keine Browser-Profile verfügbar. Erstelle eines auf der Browser-Seite.',
          terminalProfileTitle: 'Terminal-Profil',
          terminalProfileDescription:
            'Wähle aus, welches Terminal-Profil für die Befehlsausführung verwendet wird.',
          noTerminalProfiles:
            'Keine Terminal-Profile verfügbar. Erstelle eines auf der Terminal-Seite.',
          desktopAppsTitle: 'Desktop und Apps',
          desktopAppsDescription:
            'Wähle aus, welches Desktop-/App-Profil dieser Agent nutzt. Profile steuern die Bundle-IDs, die der Computer-Agent automatisieren darf.',
          desktopRawSurfaceHintPrefix: 'Füge',
          desktopRawSurfaceHintSuffix:
            'zu einem Profil hinzu, um Klicks auf der reinen Desktop-Oberfläche (außerhalb von App-Fenstern) zu erlauben.',
          noDesktopProfiles:
            'Noch keine Desktop-/App-Profile verfügbar. Der Agent nutzt das Standardprofil "All Apps & Desktop Access".',
        },
        backupRestore: {
          providers: {
            claudeDesktop: 'Claude Desktop',
            claudeCli: 'Claude CLI',
            openaiCode: 'OpenAI Code',
          },
          confirmMessage:
            'Konfiguration aus "{{filename}}" wiederherstellen?\n\nDabei wird:\n• Deine aktuelle {{providerLabel}}-Konfiguration gesichert\n• Durch das ausgewählte Backup ersetzt\n\nMöchtest du fortfahren?',
          restoreFailed: 'Wiederherstellung des Backups fehlgeschlagen: {{error}}',
          invalidBackupFile: 'Ungültige Backup-Datei: keine gültige JSON-Datei.',
          restoreFailedGeneric: 'Wiederherstellung des Backups fehlgeschlagen',
          unknownError: 'Unbekannter Fehler',
          buttonTitle: 'Konfiguration aus Backup-Datei wiederherstellen',
          buttonRestoring: 'Wird wiederhergestellt...',
          buttonRestore: 'Backup wiederherstellen',
        },
      },
    },
  },
  it: {
    translation: {
      agents: {
        deleteConfirm:
          'Vuoi davvero eliminare questo agente? Questa azione non può essere annullata.',
        deleteBlockedByTasks:
          '"{{name}}" è referenziato da {{count}} attività: {{preview}}{{suffix}}.',
        deleteBlockedByTasksSuffix: ' e altre {{count}}',
        deleteBlockedByTasksAction:
          "Elimina o aggiorna queste attività prima di eliminare l'agente.",
        security: {
          loadingProfiles: 'Caricamento dei profili di sicurezza...',
          errorLoadingProfiles: 'Errore nel caricamento dei profili',
          browserProfileTitle: 'Profilo browser',
          browserProfileDescription:
            'Seleziona quale profilo browser usare per le attività di automazione web.',
          noBrowserProfiles: 'Nessun profilo browser disponibile. Creane uno nella pagina Browser.',
          terminalProfileTitle: 'Profilo terminale',
          terminalProfileDescription:
            "Seleziona quale profilo terminale usare per l'esecuzione dei comandi.",
          noTerminalProfiles:
            'Nessun profilo terminale disponibile. Creane uno nella pagina Terminal.',
          desktopAppsTitle: 'Desktop e app',
          desktopAppsDescription:
            'Scegli quale profilo desktop/app usa questo agente. I profili controllano i bundle ID che l’agente computer può automatizzare.',
          desktopRawSurfaceHintPrefix: 'Includi',
          desktopRawSurfaceHintSuffix:
            "in un profilo per consentire clic sulla superficie desktop grezza (fuori dalle finestre dell'app).",
          noDesktopProfiles:
            'Nessun profilo desktop/app disponibile al momento. L’agente userà il profilo predefinito "All Apps & Desktop Access".',
        },
        backupRestore: {
          providers: {
            claudeDesktop: 'Claude Desktop',
            claudeCli: 'Claude CLI',
            openaiCode: 'OpenAI Code',
          },
          confirmMessage:
            'Ripristinare la configurazione da "{{filename}}"?\n\nQuesto farà:\n• Un backup della configurazione {{providerLabel}} attuale\n• La sostituirà con il backup selezionato\n\nVuoi continuare?',
          restoreFailed: 'Impossibile ripristinare il backup: {{error}}',
          invalidBackupFile: 'File di backup non valido: non è un file JSON valido.',
          restoreFailedGeneric: 'Impossibile ripristinare il backup',
          unknownError: 'Errore sconosciuto',
          buttonTitle: 'Ripristina configurazione da file di backup',
          buttonRestoring: 'Ripristino in corso...',
          buttonRestore: 'Ripristina backup',
        },
      },
    },
  },
  pt: {
    translation: {
      agents: {
        deleteConfirm:
          'Tem certeza de que deseja excluir este agente? Esta ação não pode ser desfeita.',
        deleteBlockedByTasks:
          '"{{name}}" é referenciado por {{count}} tarefa(s): {{preview}}{{suffix}}.',
        deleteBlockedByTasksSuffix: ' e mais {{count}}',
        deleteBlockedByTasksAction: 'Exclua ou atualize essas tarefas antes de excluir o agente.',
        security: {
          loadingProfiles: 'Carregando perfis de segurança...',
          errorLoadingProfiles: 'Erro ao carregar perfis',
          browserProfileTitle: 'Perfil do navegador',
          browserProfileDescription:
            'Selecione qual perfil de navegador usar para tarefas de automação web.',
          noBrowserProfiles: 'Nenhum perfil de navegador disponível. Crie um na página Browser.',
          terminalProfileTitle: 'Perfil de terminal',
          terminalProfileDescription:
            'Selecione qual perfil de terminal usar para execução de comandos.',
          noTerminalProfiles: 'Nenhum perfil de terminal disponível. Crie um na página Terminal.',
          desktopAppsTitle: 'Desktop e apps',
          desktopAppsDescription:
            'Escolha qual perfil de desktop/app este agente usa. Os perfis controlam os IDs de pacote que o agente de computador pode automatizar.',
          desktopRawSurfaceHintPrefix: 'Inclua',
          desktopRawSurfaceHintSuffix:
            'em um perfil para permitir cliques na área de trabalho bruta (fora das janelas de apps).',
          noDesktopProfiles:
            'Ainda não há perfis de desktop/app disponíveis. O agente usará o perfil padrão "All Apps & Desktop Access".',
        },
        backupRestore: {
          providers: {
            claudeDesktop: 'Claude Desktop',
            claudeCli: 'Claude CLI',
            openaiCode: 'OpenAI Code',
          },
          confirmMessage:
            'Restaurar a configuração de "{{filename}}"?\n\nIsso irá:\n• Fazer backup da configuração atual de {{providerLabel}}\n• Substituí-la pelo backup selecionado\n\nDeseja continuar?',
          restoreFailed: 'Falha ao restaurar backup: {{error}}',
          invalidBackupFile: 'Arquivo de backup inválido: não é um JSON válido.',
          restoreFailedGeneric: 'Falha ao restaurar backup',
          unknownError: 'Erro desconhecido',
          buttonTitle: 'Restaurar configuração de arquivo de backup',
          buttonRestoring: 'Restaurando...',
          buttonRestore: 'Restaurar backup',
        },
      },
    },
  },
  ru: {
    translation: {
      agents: {
        deleteConfirm: 'Вы уверены, что хотите удалить этого агента? Это действие нельзя отменить.',
        deleteBlockedByTasks:
          '"{{name}}" используется в {{count}} задаче(ах): {{preview}}{{suffix}}.',
        deleteBlockedByTasksSuffix: ' и ещё {{count}}',
        deleteBlockedByTasksAction: 'Удалите или обновите эти задачи перед удалением агента.',
        security: {
          loadingProfiles: 'Загрузка профилей безопасности...',
          errorLoadingProfiles: 'Ошибка загрузки профилей',
          browserProfileTitle: 'Профиль браузера',
          browserProfileDescription: 'Выберите профиль браузера для задач веб-автоматизации.',
          noBrowserProfiles: 'Нет доступных профилей браузера. Создайте его на странице Browser.',
          terminalProfileTitle: 'Профиль терминала',
          terminalProfileDescription: 'Выберите профиль терминала для выполнения команд.',
          noTerminalProfiles:
            'Нет доступных профилей терминала. Создайте его на странице Terminal.',
          desktopAppsTitle: 'Рабочий стол и приложения',
          desktopAppsDescription:
            'Выберите профиль рабочего стола/приложений для этого агента. Профили управляют bundle ID, которые компьютерный агент может автоматизировать.',
          desktopRawSurfaceHintPrefix: 'Добавьте',
          desktopRawSurfaceHintSuffix:
            'в профиль, чтобы разрешить клики по поверхности рабочего стола (вне окон приложений).',
          noDesktopProfiles:
            'Профили рабочего стола/приложений пока недоступны. Агент будет использовать профиль по умолчанию "All Apps & Desktop Access".',
        },
        backupRestore: {
          providers: {
            claudeDesktop: 'Claude Desktop',
            claudeCli: 'Claude CLI',
            openaiCode: 'OpenAI Code',
          },
          confirmMessage:
            'Восстановить конфигурацию из "{{filename}}"?\n\nЭто действие:\n• Создаст резервную копию текущей конфигурации {{providerLabel}}\n• Заменит её выбранной резервной копией\n\nПродолжить?',
          restoreFailed: 'Не удалось восстановить резервную копию: {{error}}',
          invalidBackupFile: 'Недопустимый файл резервной копии: это невалидный JSON.',
          restoreFailedGeneric: 'Не удалось восстановить резервную копию',
          unknownError: 'Неизвестная ошибка',
          buttonTitle: 'Восстановить конфигурацию из файла резервной копии',
          buttonRestoring: 'Восстановление...',
          buttonRestore: 'Восстановить резервную копию',
        },
      },
    },
  },
  pl: {
    translation: {
      agents: {
        deleteConfirm: 'Czy na pewno chcesz usunąć tego agenta? Tej operacji nie można cofnąć.',
        deleteBlockedByTasks:
          '"{{name}}" jest używany przez {{count}} zadanie(a): {{preview}}{{suffix}}.',
        deleteBlockedByTasksSuffix: ' i jeszcze {{count}}',
        deleteBlockedByTasksAction: 'Usuń lub zaktualizuj te zadania przed usunięciem agenta.',
        security: {
          loadingProfiles: 'Ładowanie profili zabezpieczeń...',
          errorLoadingProfiles: 'Błąd ładowania profili',
          browserProfileTitle: 'Profil przeglądarki',
          browserProfileDescription: 'Wybierz profil przeglądarki do zadań automatyzacji webowej.',
          noBrowserProfiles:
            'Brak dostępnych profili przeglądarki. Utwórz jeden na stronie Browser.',
          terminalProfileTitle: 'Profil terminala',
          terminalProfileDescription: 'Wybierz profil terminala do wykonywania poleceń.',
          noTerminalProfiles:
            'Brak dostępnych profili terminala. Utwórz jeden na stronie Terminal.',
          desktopAppsTitle: 'Pulpit i aplikacje',
          desktopAppsDescription:
            'Wybierz profil pulpitu/aplikacji używany przez tego agenta. Profile kontrolują identyfikatory pakietów, które agent komputerowy może automatyzować.',
          desktopRawSurfaceHintPrefix: 'Dodaj',
          desktopRawSurfaceHintSuffix:
            'do profilu, aby zezwolić na kliknięcia na surowej powierzchni pulpitu (poza oknami aplikacji).',
          noDesktopProfiles:
            'Brak dostępnych profili pulpitu/aplikacji. Agent użyje domyślnego profilu "All Apps & Desktop Access".',
        },
        backupRestore: {
          providers: {
            claudeDesktop: 'Claude Desktop',
            claudeCli: 'Claude CLI',
            openaiCode: 'OpenAI Code',
          },
          confirmMessage:
            'Przywrócić konfigurację z "{{filename}}"?\n\nTo spowoduje:\n• Utworzenie kopii zapasowej bieżącej konfiguracji {{providerLabel}}\n• Zastąpienie jej wybraną kopią\n\nCzy chcesz kontynuować?',
          restoreFailed: 'Nie udało się przywrócić kopii zapasowej: {{error}}',
          invalidBackupFile: 'Nieprawidłowy plik kopii zapasowej: to niepoprawny plik JSON.',
          restoreFailedGeneric: 'Nie udało się przywrócić kopii zapasowej',
          unknownError: 'Nieznany błąd',
          buttonTitle: 'Przywróć konfigurację z pliku kopii zapasowej',
          buttonRestoring: 'Przywracanie...',
          buttonRestore: 'Przywróć kopię',
        },
      },
    },
  },
  nl: {
    translation: {
      agents: {
        deleteConfirm:
          'Weet je zeker dat je deze agent wilt verwijderen? Deze actie kan niet ongedaan worden gemaakt.',
        deleteBlockedByTasks:
          '"{{name}}" wordt gebruikt door {{count}} taak/taken: {{preview}}{{suffix}}.',
        deleteBlockedByTasksSuffix: ' en nog {{count}}',
        deleteBlockedByTasksAction: 'Verwijder of update die taken voordat je de agent verwijdert.',
        security: {
          loadingProfiles: 'Beveiligingsprofielen laden...',
          errorLoadingProfiles: 'Fout bij laden van profielen',
          browserProfileTitle: 'Browserprofiel',
          browserProfileDescription:
            'Selecteer welk browserprofiel je wilt gebruiken voor webautomatisering.',
          noBrowserProfiles:
            'Geen browserprofielen beschikbaar. Maak er een aan op de Browser-pagina.',
          terminalProfileTitle: 'Terminalprofiel',
          terminalProfileDescription:
            'Selecteer welk terminalprofiel je wilt gebruiken voor command-uitvoering.',
          noTerminalProfiles:
            'Geen terminalprofielen beschikbaar. Maak er een aan op de Terminal-pagina.',
          desktopAppsTitle: 'Desktop en apps',
          desktopAppsDescription:
            'Kies welk desktop/app-profiel deze agent gebruikt. Profielen bepalen welke bundle IDs de computeragent mag automatiseren.',
          desktopRawSurfaceHintPrefix: 'Neem',
          desktopRawSurfaceHintSuffix:
            'op in een profiel om klikken op het ruwe desktopoppervlak toe te staan (buiten appvensters).',
          noDesktopProfiles:
            'Nog geen desktop/app-profielen beschikbaar. De agent valt terug op het standaardprofiel "All Apps & Desktop Access".',
        },
        backupRestore: {
          providers: {
            claudeDesktop: 'Claude Desktop',
            claudeCli: 'Claude CLI',
            openaiCode: 'OpenAI Code',
          },
          confirmMessage:
            'Configuratie herstellen vanuit "{{filename}}"?\n\nDit zal:\n• Een back-up maken van je huidige {{providerLabel}}-configuratie\n• Deze vervangen door de geselecteerde back-up\n\nWeet je zeker dat je wilt doorgaan?',
          restoreFailed: 'Back-up herstellen mislukt: {{error}}',
          invalidBackupFile: 'Ongeldig back-upbestand: geen geldig JSON-bestand.',
          restoreFailedGeneric: 'Back-up herstellen mislukt',
          unknownError: 'Onbekende fout',
          buttonTitle: 'Configuratie herstellen uit back-upbestand',
          buttonRestoring: 'Bezig met herstellen...',
          buttonRestore: 'Back-up herstellen',
        },
      },
    },
  },
  yue: {
    translation: {
      agents: {
        deleteConfirm: '你確定要刪除此 Agent 嗎？此操作無法復原。',
        deleteBlockedByTasks: '"{{name}}" 目前被 {{count}} 個任務引用：{{preview}}{{suffix}}。',
        deleteBlockedByTasksSuffix: ' 以及另外 {{count}} 個',
        deleteBlockedByTasksAction: '刪除此 Agent 前，請先刪除或更新這些任務。',
        security: {
          loadingProfiles: '載入安全設定中...',
          errorLoadingProfiles: '載入設定失敗',
          browserProfileTitle: '瀏覽器設定',
          browserProfileDescription: '選擇用於網頁自動化任務的瀏覽器設定。',
          noBrowserProfiles: '目前沒有可用瀏覽器設定。請先到 Browser 頁建立。',
          terminalProfileTitle: '終端設定',
          terminalProfileDescription: '選擇用於命令執行的終端設定。',
          noTerminalProfiles: '目前沒有可用終端設定。請先到 Terminal 頁建立。',
          desktopAppsTitle: '桌面與應用程式',
          desktopAppsDescription:
            '選擇此 Agent 使用的桌面/應用程式設定。設定會控制電腦 Agent 可自動化的 Bundle ID。',
          desktopRawSurfaceHintPrefix: '在設定中加入',
          desktopRawSurfaceHintSuffix: '可允許點擊原始桌面區域（應用視窗外）。',
          noDesktopProfiles:
            '目前沒有可用桌面/應用程式設定。Agent 會回退至預設的「All Apps & Desktop Access」設定。',
        },
        backupRestore: {
          providers: {
            claudeDesktop: 'Claude Desktop',
            claudeCli: 'Claude CLI',
            openaiCode: 'OpenAI Code',
          },
          confirmMessage:
            '要由「{{filename}}」還原設定嗎？\n\n這會：\n• 備份你目前的 {{providerLabel}} 設定\n• 以所選備份取代現有設定\n\n你確定要繼續嗎？',
          restoreFailed: '還原備份失敗：{{error}}',
          invalidBackupFile: '備份檔無效：不是有效的 JSON 檔案。',
          restoreFailedGeneric: '還原備份失敗',
          unknownError: '未知錯誤',
          buttonTitle: '由備份檔還原設定',
          buttonRestoring: '還原中...',
          buttonRestore: '還原備份',
        },
      },
    },
  },
} as const;
