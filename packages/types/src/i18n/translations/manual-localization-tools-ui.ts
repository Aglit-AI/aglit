/**
 * Manual locale additions for tools management UI localization pass.
 */

export const manualLocalizationToolsUi = {
  zh: {
    translation: {
      toolManagement: {
        customDocs: { headerTitle: '自定义工具' },
        unsavedChangesPrompt: '你在工具页面有未保存的更改。离开后将丢失这些更改。是否继续？',
        validation: { correctHighlightedFields: '请修正高亮显示的字段。' },
        detailForm: {
          overviewDescription: '为此工具命名、总结并分类，方便团队成员快速识别。',
          fields: {
            toolName: '工具名称',
            shortDescription: '简短描述',
            category: '分类',
            desktopApp: '桌面应用',
          },
          placeholders: {
            toolName: '例如：Yahoo Finance API',
            category: '例如：浏览器自动化、文件操作...',
            desktopApp: '例如：Messages、Mail、Terminal...',
            description: '例如：在 Yahoo 查询最新股价，并返回市场指数与当前价格的 JSON',
          },
          desktopAppHint: '可指定此工具执行时要流式显示的 macOS 桌面应用（可选）',
          descriptionHelp: '说明工具的行为和意图。该内容会提供给 LLM。',
          saveFailedRetry: '保存工具详情失败，请重试。',
        },
        securityTab: {
          unavailableForNonCustom: '非自定义工具不提供安全设置。',
          loadContainerProfilesFailed: '无法加载容器配置。',
          containerProfileDescription: '选择此工具执行时使用的 shell 环境配置。',
          useAgentDefault: '使用 Agent 默认值',
          noContainerProfiles: '当前没有可用的容器配置。',
          noContainerProfilesHint: '请在容器工作区创建一个，以限制二进制、环境变量和密钥。',
          manageContainerProfiles: '管理容器配置',
        },
        mcp: {
          form: {
            providerNamePlaceholder: '提供方名称',
            serverUrlLabel: '服务器 URL',
            serverUrlPlaceholder: 'https://example.com/mcp',
            descriptionLabel: '描述',
            descriptionPlaceholder: '可选描述',
            cliCommandLabel: 'CLI 命令',
            cliCommandPlaceholder: '例如：node ~/.mcp/my-server.js',
            argumentsLabel: '参数',
            argumentsPlaceholder: '可选。JSON 数组或空格分隔列表',
            workingDirectoryLabel: '工作目录',
            workingDirectoryPlaceholder: '可选。启动前切换到的目录',
            environmentVariablesLabel: '环境变量',
            environmentVariablesPlaceholder: 'KEY=value（每行一项）或 JSON 对象',
            cliProviderLabel: 'CLI 提供方',
            cliProvider: {
              codex: 'Codex CLI',
              claude: 'Claude Code CLI',
            },
            stdioHelp:
              '工具运行时会通过 STDIO 启动该命令。请填写启动 MCP 服务所需的参数和环境变量。',
          },
          providerCard: {
            stdioCommandMissing: '未提供 STDIO 命令',
            urlMissing: '未提供 URL',
            toolsCount: '{{count}} 个工具',
            authenticating: '认证中',
            argumentsLabel: '参数',
            workingDirectoryLabel: '工作目录',
            environmentLabel: '环境变量',
            toolsLabel: '工具',
            sourceLabel: '来源',
            errorLabel: '错误',
            lastConnectedLabel: '最后连接时间',
          },
        },
      },
    },
  },
  ja: {
    translation: {
      toolManagement: {
        customDocs: { headerTitle: 'カスタムツール' },
        unsavedChangesPrompt:
          'Tools ページに未保存の変更があります。このまま移動すると破棄されます。続行しますか？',
        validation: { correctHighlightedFields: 'ハイライトされた項目を修正してください。' },
        detailForm: {
          overviewDescription:
            'このツールに名前・要約・カテゴリを設定して、チームがすぐに判別できるようにします。',
          fields: {
            toolName: 'ツール名',
            shortDescription: '短い説明',
            category: 'カテゴリ',
            desktopApp: 'デスクトップアプリ',
          },
          placeholders: {
            toolName: '例: Yahoo Finance API',
            category: '例: Browser Automation, File Operations...',
            desktopApp: '例: Messages, Mail, Terminal...',
            description: '例: Yahoo の最新株価を取得し、市場指数と現在価格を JSON で返す',
          },
          desktopAppHint: 'このツール実行時に配信する macOS アプリを指定できます（任意）',
          descriptionHelp: 'ツールの挙動と意図を説明してください。この内容は LLM に渡されます。',
          saveFailedRetry: 'ツール詳細の保存に失敗しました。もう一度お試しください。',
        },
        securityTab: {
          unavailableForNonCustom: 'カスタム以外のツールではセキュリティ設定は利用できません。',
          loadContainerProfilesFailed: 'コンテナプロファイルを読み込めませんでした。',
          containerProfileDescription: 'このツール実行で使うシェル環境プロファイルを選択します。',
          useAgentDefault: 'エージェントの既定値を使用',
          noContainerProfiles: '利用可能なコンテナプロファイルがありません。',
          noContainerProfilesHint:
            'Container ワークスペースで作成し、実行バイナリ・環境変数・シークレットを制限してください。',
          manageContainerProfiles: 'コンテナプロファイルを管理',
        },
        mcp: {
          form: {
            providerNamePlaceholder: 'プロバイダー名',
            serverUrlLabel: 'サーバー URL',
            serverUrlPlaceholder: 'https://example.com/mcp',
            descriptionLabel: '説明',
            descriptionPlaceholder: '任意の説明',
            cliCommandLabel: 'CLI コマンド',
            cliCommandPlaceholder: '例: node ~/.mcp/my-server.js',
            argumentsLabel: '引数',
            argumentsPlaceholder: '任意。JSON 配列またはスペース区切りリスト',
            workingDirectoryLabel: '作業ディレクトリ',
            workingDirectoryPlaceholder: '任意。起動前に移動するフォルダ',
            environmentVariablesLabel: '環境変数',
            environmentVariablesPlaceholder: 'KEY=value（1 行 1 件）または JSON オブジェクト',
            cliProviderLabel: 'CLI プロバイダー',
            cliProvider: {
              codex: 'Codex CLI',
              claude: 'Claude Code CLI',
            },
            stdioHelp:
              'ツール実行時、このコマンドは STDIO 経由で起動されます。MCP サーバー起動に必要な引数と環境変数を設定してください。',
          },
          providerCard: {
            stdioCommandMissing: 'STDIO コマンドが未設定です',
            urlMissing: 'URL が未設定です',
            toolsCount: '{{count}} 個のツール',
            authenticating: '認証中',
            argumentsLabel: '引数',
            workingDirectoryLabel: '作業ディレクトリ',
            environmentLabel: '環境変数',
            toolsLabel: 'ツール',
            sourceLabel: 'ソース',
            errorLabel: 'エラー',
            lastConnectedLabel: '最終接続',
          },
        },
      },
    },
  },
  ko: {
    translation: {
      toolManagement: {
        customDocs: { headerTitle: '커스텀 도구' },
        unsavedChangesPrompt:
          '도구 페이지에 저장되지 않은 변경 사항이 있습니다. 이동하면 변경 내용이 사라집니다. 계속하시겠습니까?',
        validation: { correctHighlightedFields: '강조 표시된 필드를 수정해 주세요.' },
        detailForm: {
          overviewDescription:
            '팀원이 빠르게 이해할 수 있도록 이 도구의 이름, 요약, 카테고리를 설정하세요.',
          fields: {
            toolName: '도구 이름',
            shortDescription: '짧은 설명',
            category: '카테고리',
            desktopApp: '데스크톱 앱',
          },
          placeholders: {
            toolName: '예: Yahoo Finance API',
            category: '예: Browser Automation, File Operations...',
            desktopApp: '예: Messages, Mail, Terminal...',
            description: '예: Yahoo에서 최신 주가를 조회해 시장 지수와 현재 가격을 JSON으로 반환',
          },
          desktopAppHint: '이 도구 실행 시 스트리밍할 macOS 앱을 지정합니다(선택 사항).',
          descriptionHelp: '도구의 동작과 의도를 설명하세요. 이 내용은 LLM에 전달됩니다.',
          saveFailedRetry: '도구 상세 저장에 실패했습니다. 다시 시도해 주세요.',
        },
        securityTab: {
          unavailableForNonCustom: '커스텀 도구가 아니면 보안 설정을 사용할 수 없습니다.',
          loadContainerProfilesFailed: '컨테이너 프로필을 불러오지 못했습니다.',
          containerProfileDescription: '이 도구 실행에 사용할 셸 환경 프로필을 선택하세요.',
          useAgentDefault: '에이전트 기본값 사용',
          noContainerProfiles: '사용 가능한 컨테이너 프로필이 없습니다.',
          noContainerProfilesHint:
            '컨테이너 워크스페이스에서 생성하여 바이너리, 환경 변수, 시크릿을 제한하세요.',
          manageContainerProfiles: '컨테이너 프로필 관리',
        },
        mcp: {
          form: {
            providerNamePlaceholder: '프로바이더 이름',
            serverUrlLabel: '서버 URL',
            serverUrlPlaceholder: 'https://example.com/mcp',
            descriptionLabel: '설명',
            descriptionPlaceholder: '선택 설명',
            cliCommandLabel: 'CLI 명령',
            cliCommandPlaceholder: '예: node ~/.mcp/my-server.js',
            argumentsLabel: '인수',
            argumentsPlaceholder: '선택 사항. JSON 배열 또는 공백 구분 목록',
            workingDirectoryLabel: '작업 디렉터리',
            workingDirectoryPlaceholder: '선택 사항. 실행 전 이동할 폴더',
            environmentVariablesLabel: '환경 변수',
            environmentVariablesPlaceholder: 'KEY=value(줄당 1개) 또는 JSON 객체',
            cliProviderLabel: 'CLI 제공자',
            cliProvider: {
              codex: 'Codex CLI',
              claude: 'Claude Code CLI',
            },
            stdioHelp:
              '도구 실행 시 이 명령은 STDIO로 시작됩니다. MCP 서버 시작에 필요한 인수와 환경 변수를 입력하세요.',
          },
          providerCard: {
            stdioCommandMissing: 'STDIO 명령이 제공되지 않았습니다',
            urlMissing: 'URL이 제공되지 않았습니다',
            toolsCount: '도구 {{count}}개',
            authenticating: '인증 중',
            argumentsLabel: '인수',
            workingDirectoryLabel: '작업 디렉터리',
            environmentLabel: '환경 변수',
            toolsLabel: '도구',
            sourceLabel: '소스',
            errorLabel: '오류',
            lastConnectedLabel: '마지막 연결',
          },
        },
      },
    },
  },
  hi: {
    translation: {
      toolManagement: {
        customDocs: { headerTitle: 'कस्टम टूल्स' },
        unsavedChangesPrompt:
          'टूल्स पेज पर आपके बदलाव सेव नहीं हुए हैं। बाहर जाने पर ये हट जाएंगे। क्या जारी रखें?',
        validation: { correctHighlightedFields: 'कृपया हाइलाइट किए गए फ़ील्ड ठीक करें।' },
        detailForm: {
          overviewDescription:
            'इस टूल का नाम, सारांश और श्रेणी सेट करें ताकि टीम इसे तुरंत पहचान सके।',
          fields: {
            toolName: 'टूल नाम',
            shortDescription: 'संक्षिप्त विवरण',
            category: 'श्रेणी',
            desktopApp: 'डेस्कटॉप ऐप',
          },
          placeholders: {
            toolName: 'उदा: Yahoo Finance API',
            category: 'उदा: Browser Automation, File Operations...',
            desktopApp: 'उदा: Messages, Mail, Terminal...',
            description: 'उदा: Yahoo से नवीनतम स्टॉक मूल्य लेकर JSON के रूप में परिणाम लौटाता है',
          },
          desktopAppHint: 'इस टूल के चलने पर स्ट्रीम करने के लिए macOS ऐप चुनें (वैकल्पिक)',
          descriptionHelp: 'टूल का व्यवहार और उद्देश्य समझाएँ। यह सामग्री LLM को दी जाती है।',
          saveFailedRetry: 'टूल विवरण सेव नहीं हो सका। कृपया फिर से कोशिश करें।',
        },
        securityTab: {
          unavailableForNonCustom: 'गैर-कस्टम टूल्स के लिए सुरक्षा सेटिंग्स उपलब्ध नहीं हैं।',
          loadContainerProfilesFailed: 'कंटेनर प्रोफाइल लोड नहीं हो सके।',
          containerProfileDescription:
            'इस टूल के लिए उपयोग होने वाला shell environment profile चुनें।',
          useAgentDefault: 'एजेंट डिफ़ॉल्ट उपयोग करें',
          noContainerProfiles: 'अभी कोई कंटेनर प्रोफाइल उपलब्ध नहीं है।',
          noContainerProfilesHint:
            'Container workspace में एक प्रोफाइल बनाएं ताकि binaries, environment variables और secrets सीमित किए जा सकें।',
          manageContainerProfiles: 'कंटेनर प्रोफाइल प्रबंधित करें',
        },
        mcp: {
          form: {
            providerNamePlaceholder: 'प्रोवाइडर नाम',
            serverUrlLabel: 'सर्वर URL',
            serverUrlPlaceholder: 'https://example.com/mcp',
            descriptionLabel: 'विवरण',
            descriptionPlaceholder: 'वैकल्पिक विवरण',
            cliCommandLabel: 'CLI कमांड',
            cliCommandPlaceholder: 'उदा: node ~/.mcp/my-server.js',
            argumentsLabel: 'आर्ग्युमेंट्स',
            argumentsPlaceholder: 'वैकल्पिक। JSON array या space-separated सूची',
            workingDirectoryLabel: 'वर्किंग डायरेक्टरी',
            workingDirectoryPlaceholder: 'वैकल्पिक। लॉन्च से पहले सेट करने वाला फ़ोल्डर',
            environmentVariablesLabel: 'पर्यावरण चर',
            environmentVariablesPlaceholder: 'KEY=value (प्रति पंक्ति एक) या JSON ऑब्जेक्ट',
            cliProviderLabel: 'CLI प्रोवाइडर',
            cliProvider: {
              codex: 'Codex CLI',
              claude: 'Claude Code CLI',
            },
            stdioHelp:
              'टूल चलते समय कमांड STDIO से लॉन्च होगी। MCP सर्वर शुरू करने के लिए आवश्यक arguments और environment variables दें।',
          },
          providerCard: {
            stdioCommandMissing: 'STDIO कमांड उपलब्ध नहीं है',
            urlMissing: 'URL उपलब्ध नहीं है',
            toolsCount: '{{count}} टूल्स',
            authenticating: 'प्रमाणीकरण जारी है',
            argumentsLabel: 'आर्ग्युमेंट्स',
            workingDirectoryLabel: 'वर्किंग डायरेक्टरी',
            environmentLabel: 'पर्यावरण',
            toolsLabel: 'टूल्स',
            sourceLabel: 'स्रोत',
            errorLabel: 'त्रुटि',
            lastConnectedLabel: 'अंतिम कनेक्शन',
          },
        },
      },
    },
  },
  es: {
    translation: {
      toolManagement: {
        customDocs: { headerTitle: 'Herramientas personalizadas' },
        unsavedChangesPrompt:
          'Tienes cambios sin guardar en la página de herramientas. Si sales, se perderán. ¿Deseas continuar?',
        validation: { correctHighlightedFields: 'Corrige los campos resaltados.' },
        detailForm: {
          overviewDescription:
            'Nombra, resume y clasifica esta herramienta para que tu equipo la identifique rápidamente.',
          fields: {
            toolName: 'Nombre de la herramienta',
            shortDescription: 'Descripción breve',
            category: 'Categoría',
            desktopApp: 'Aplicación de escritorio',
          },
          placeholders: {
            toolName: 'p. ej. Yahoo Finance API',
            category: 'p. ej. Browser Automation, File Operations...',
            desktopApp: 'p. ej. Messages, Mail, Terminal...',
            description: 'p. ej. Obtiene el precio más reciente en Yahoo y devuelve un JSON',
          },
          desktopAppHint:
            'Especifica la app de macOS que se transmitirá cuando se ejecute esta herramienta (opcional).',
          descriptionHelp:
            'Explica el comportamiento y el propósito de la herramienta. Este contenido se envía al LLM.',
          saveFailedRetry: 'No se pudo guardar el detalle de la herramienta. Inténtalo de nuevo.',
        },
        securityTab: {
          unavailableForNonCustom:
            'La configuración de seguridad no está disponible para herramientas no personalizadas.',
          loadContainerProfilesFailed: 'No se pudieron cargar los perfiles de contenedor.',
          containerProfileDescription:
            'Selecciona el perfil de entorno shell que usará esta herramienta al ejecutarse.',
          useAgentDefault: 'Usar valor predeterminado del agente',
          noContainerProfiles: 'Aún no hay perfiles de contenedor disponibles.',
          noContainerProfilesHint:
            'Crea uno en el espacio de Contenedores para restringir binarios, variables y secretos.',
          manageContainerProfiles: 'Administrar perfiles de contenedor',
        },
        mcp: {
          form: {
            providerNamePlaceholder: 'Nombre del proveedor',
            serverUrlLabel: 'URL del servidor',
            serverUrlPlaceholder: 'https://example.com/mcp',
            descriptionLabel: 'Descripción',
            descriptionPlaceholder: 'Descripción opcional',
            cliCommandLabel: 'Comando CLI',
            cliCommandPlaceholder: 'p. ej. node ~/.mcp/my-server.js',
            argumentsLabel: 'Argumentos',
            argumentsPlaceholder: 'Opcional. Arreglo JSON o lista separada por espacios',
            workingDirectoryLabel: 'Directorio de trabajo',
            workingDirectoryPlaceholder: 'Opcional. Carpeta a establecer antes de iniciar',
            environmentVariablesLabel: 'Variables de entorno',
            environmentVariablesPlaceholder: 'KEY=value (una por línea) o un objeto JSON',
            cliProviderLabel: 'Proveedor CLI',
            cliProvider: {
              codex: 'Codex CLI',
              claude: 'Claude Code CLI',
            },
            stdioHelp:
              'El comando se iniciará por STDIO al ejecutar herramientas. Proporciona argumentos y variables necesarios para iniciar tu servidor MCP.',
          },
          providerCard: {
            stdioCommandMissing: 'No se proporcionó comando STDIO',
            urlMissing: 'No se proporcionó URL',
            toolsCount: '{{count}} herramientas',
            authenticating: 'Autenticando',
            argumentsLabel: 'Argumentos',
            workingDirectoryLabel: 'Directorio de trabajo',
            environmentLabel: 'Entorno',
            toolsLabel: 'Herramientas',
            sourceLabel: 'Origen',
            errorLabel: 'Error',
            lastConnectedLabel: 'Última conexión',
          },
        },
      },
    },
  },
  fr: {
    translation: {
      toolManagement: {
        customDocs: { headerTitle: 'Outils personnalisés' },
        unsavedChangesPrompt:
          'Vous avez des modifications non enregistrées sur la page Outils. Quitter cette page les supprimera. Continuer ?',
        validation: { correctHighlightedFields: 'Veuillez corriger les champs surlignés.' },
        detailForm: {
          overviewDescription:
            'Nommez, résumez et classez cet outil pour que votre équipe l’identifie rapidement.',
          fields: {
            toolName: 'Nom de l’outil',
            shortDescription: 'Description courte',
            category: 'Catégorie',
            desktopApp: 'Application desktop',
          },
          placeholders: {
            toolName: 'ex. Yahoo Finance API',
            category: 'ex. Browser Automation, File Operations...',
            desktopApp: 'ex. Messages, Mail, Terminal...',
            description:
              'ex. Récupère le dernier prix sur Yahoo et renvoie un JSON des indices et prix',
          },
          desktopAppHint:
            'Spécifiez l’app macOS à diffuser pendant l’exécution de cet outil (optionnel).',
          descriptionHelp:
            'Expliquez le comportement et l’intention de l’outil. Ce contenu est fourni au LLM.',
          saveFailedRetry: 'Échec de l’enregistrement des détails de l’outil. Veuillez réessayer.',
        },
        securityTab: {
          unavailableForNonCustom:
            'Les paramètres de sécurité ne sont pas disponibles pour les outils non personnalisés.',
          loadContainerProfilesFailed: 'Impossible de charger les profils de conteneur.',
          containerProfileDescription:
            'Sélectionnez le profil d’environnement shell utilisé pour exécuter cet outil.',
          useAgentDefault: 'Utiliser la valeur par défaut de l’agent',
          noContainerProfiles: 'Aucun profil de conteneur disponible pour le moment.',
          noContainerProfilesHint:
            'Créez-en un dans l’espace Conteneurs pour limiter binaires, variables et secrets.',
          manageContainerProfiles: 'Gérer les profils de conteneur',
        },
        mcp: {
          form: {
            providerNamePlaceholder: 'Nom du fournisseur',
            serverUrlLabel: 'URL du serveur',
            serverUrlPlaceholder: 'https://example.com/mcp',
            descriptionLabel: 'Description',
            descriptionPlaceholder: 'Description facultative',
            cliCommandLabel: 'Commande CLI',
            cliCommandPlaceholder: 'ex. node ~/.mcp/my-server.js',
            argumentsLabel: 'Arguments',
            argumentsPlaceholder: 'Optionnel. Tableau JSON ou liste séparée par espaces',
            workingDirectoryLabel: 'Répertoire de travail',
            workingDirectoryPlaceholder: 'Optionnel. Dossier à définir avant le lancement',
            environmentVariablesLabel: 'Variables d’environnement',
            environmentVariablesPlaceholder: 'KEY=value (une par ligne) ou objet JSON',
            cliProviderLabel: 'Fournisseur CLI',
            cliProvider: {
              codex: 'Codex CLI',
              claude: 'Claude Code CLI',
            },
            stdioHelp:
              'La commande sera lancée via STDIO lors de l’exécution des outils. Indiquez les arguments et variables nécessaires pour démarrer votre serveur MCP.',
          },
          providerCard: {
            stdioCommandMissing: 'Commande STDIO non fournie',
            urlMissing: 'URL non fournie',
            toolsCount: '{{count}} outils',
            authenticating: 'Authentification en cours',
            argumentsLabel: 'Arguments',
            workingDirectoryLabel: 'Répertoire de travail',
            environmentLabel: 'Environnement',
            toolsLabel: 'Outils',
            sourceLabel: 'Source',
            errorLabel: 'Erreur',
            lastConnectedLabel: 'Dernière connexion',
          },
        },
      },
    },
  },
  de: {
    translation: {
      toolManagement: {
        customDocs: { headerTitle: 'Benutzerdefinierte Tools' },
        unsavedChangesPrompt:
          'Sie haben ungespeicherte Änderungen auf der Tools-Seite. Beim Verlassen gehen sie verloren. Fortfahren?',
        validation: { correctHighlightedFields: 'Bitte korrigieren Sie die markierten Felder.' },
        detailForm: {
          overviewDescription:
            'Benennen, beschreiben und kategorisieren Sie dieses Tool, damit Ihr Team es schnell erkennt.',
          fields: {
            toolName: 'Tool-Name',
            shortDescription: 'Kurzbeschreibung',
            category: 'Kategorie',
            desktopApp: 'Desktop-App',
          },
          placeholders: {
            toolName: 'z. B. Yahoo Finance API',
            category: 'z. B. Browser Automation, File Operations...',
            desktopApp: 'z. B. Messages, Mail, Terminal...',
            description:
              'z. B. Ruft den neuesten Kurs bei Yahoo ab und liefert JSON mit Marktindex und Preis',
          },
          desktopAppHint:
            'Geben Sie die macOS-App an, die bei der Ausführung dieses Tools gestreamt werden soll (optional).',
          descriptionHelp:
            'Beschreiben Sie Verhalten und Zweck des Tools. Dieser Inhalt wird dem LLM bereitgestellt.',
          saveFailedRetry:
            'Tool-Details konnten nicht gespeichert werden. Bitte versuchen Sie es erneut.',
        },
        securityTab: {
          unavailableForNonCustom:
            'Sicherheitseinstellungen sind für nicht-benutzerdefinierte Tools nicht verfügbar.',
          loadContainerProfilesFailed: 'Container-Profile konnten nicht geladen werden.',
          containerProfileDescription:
            'Wählen Sie das Shell-Umgebungsprofil für die Ausführung dieses Tools.',
          useAgentDefault: 'Agent-Standard verwenden',
          noContainerProfiles: 'Derzeit sind keine Container-Profile verfügbar.',
          noContainerProfilesHint:
            'Erstellen Sie eines im Container-Bereich, um Binärdateien, Variablen und Secrets zu begrenzen.',
          manageContainerProfiles: 'Container-Profile verwalten',
        },
        mcp: {
          form: {
            providerNamePlaceholder: 'Anbietername',
            serverUrlLabel: 'Server-URL',
            serverUrlPlaceholder: 'https://example.com/mcp',
            descriptionLabel: 'Beschreibung',
            descriptionPlaceholder: 'Optionale Beschreibung',
            cliCommandLabel: 'CLI-Befehl',
            cliCommandPlaceholder: 'z. B. node ~/.mcp/my-server.js',
            argumentsLabel: 'Argumente',
            argumentsPlaceholder: 'Optional. JSON-Array oder leerzeichengetrennte Liste',
            workingDirectoryLabel: 'Arbeitsverzeichnis',
            workingDirectoryPlaceholder: 'Optional. Ordner vor dem Start setzen',
            environmentVariablesLabel: 'Umgebungsvariablen',
            environmentVariablesPlaceholder: 'KEY=value (eine pro Zeile) oder JSON-Objekt',
            cliProviderLabel: 'CLI-Anbieter',
            cliProvider: {
              codex: 'Codex CLI',
              claude: 'Claude Code CLI',
            },
            stdioHelp:
              'Der Befehl wird bei Tool-Ausführung über STDIO gestartet. Geben Sie die benötigten Argumente und Umgebungsvariablen für Ihren MCP-Server an.',
          },
          providerCard: {
            stdioCommandMissing: 'STDIO-Befehl nicht angegeben',
            urlMissing: 'URL nicht angegeben',
            toolsCount: '{{count}} Tools',
            authenticating: 'Authentifizierung läuft',
            argumentsLabel: 'Argumente',
            workingDirectoryLabel: 'Arbeitsverzeichnis',
            environmentLabel: 'Umgebung',
            toolsLabel: 'Tools',
            sourceLabel: 'Quelle',
            errorLabel: 'Fehler',
            lastConnectedLabel: 'Zuletzt verbunden',
          },
        },
      },
    },
  },
  it: {
    translation: {
      toolManagement: {
        customDocs: { headerTitle: 'Strumenti personalizzati' },
        unsavedChangesPrompt:
          'Hai modifiche non salvate nella pagina Strumenti. Uscendo verranno perse. Continuare?',
        validation: { correctHighlightedFields: 'Correggi i campi evidenziati.' },
        detailForm: {
          overviewDescription:
            'Dai un nome, un riepilogo e una categoria a questo strumento per renderlo riconoscibile al team.',
          fields: {
            toolName: 'Nome strumento',
            shortDescription: 'Descrizione breve',
            category: 'Categoria',
            desktopApp: 'App desktop',
          },
          placeholders: {
            toolName: 'es. Yahoo Finance API',
            category: 'es. Browser Automation, File Operations...',
            desktopApp: 'es. Messages, Mail, Terminal...',
            description:
              'es. Recupera l’ultimo prezzo su Yahoo e restituisce un JSON con indici e prezzi',
          },
          desktopAppHint:
            'Specifica l’app macOS da trasmettere durante l’esecuzione di questo strumento (opzionale).',
          descriptionHelp:
            'Spiega comportamento e obiettivo dello strumento. Questo contenuto viene fornito al LLM.',
          saveFailedRetry: 'Salvataggio dei dettagli dello strumento non riuscito. Riprova.',
        },
        securityTab: {
          unavailableForNonCustom:
            'Le impostazioni di sicurezza non sono disponibili per strumenti non personalizzati.',
          loadContainerProfilesFailed: 'Impossibile caricare i profili container.',
          containerProfileDescription:
            'Seleziona il profilo ambiente shell usato per l’esecuzione di questo strumento.',
          useAgentDefault: 'Usa predefinito agente',
          noContainerProfiles: 'Nessun profilo container disponibile al momento.',
          noContainerProfilesHint:
            'Creane uno nell’area Container per limitare binari, variabili ambiente e segreti.',
          manageContainerProfiles: 'Gestisci profili container',
        },
        mcp: {
          form: {
            providerNamePlaceholder: 'Nome provider',
            serverUrlLabel: 'URL server',
            serverUrlPlaceholder: 'https://example.com/mcp',
            descriptionLabel: 'Descrizione',
            descriptionPlaceholder: 'Descrizione opzionale',
            cliCommandLabel: 'Comando CLI',
            cliCommandPlaceholder: 'es. node ~/.mcp/my-server.js',
            argumentsLabel: 'Argomenti',
            argumentsPlaceholder: 'Opzionale. Array JSON o elenco separato da spazi',
            workingDirectoryLabel: 'Directory di lavoro',
            workingDirectoryPlaceholder: 'Opzionale. Cartella da impostare prima dell’avvio',
            environmentVariablesLabel: 'Variabili d’ambiente',
            environmentVariablesPlaceholder: 'KEY=value (una per riga) o oggetto JSON',
            cliProviderLabel: 'Provider CLI',
            cliProvider: {
              codex: 'Codex CLI',
              claude: 'Claude Code CLI',
            },
            stdioHelp:
              'Il comando verrà avviato via STDIO durante l’esecuzione degli strumenti. Fornisci argomenti e variabili necessari per avviare il server MCP.',
          },
          providerCard: {
            stdioCommandMissing: 'Comando STDIO non fornito',
            urlMissing: 'URL non fornito',
            toolsCount: '{{count}} strumenti',
            authenticating: 'Autenticazione in corso',
            argumentsLabel: 'Argomenti',
            workingDirectoryLabel: 'Directory di lavoro',
            environmentLabel: 'Ambiente',
            toolsLabel: 'Strumenti',
            sourceLabel: 'Sorgente',
            errorLabel: 'Errore',
            lastConnectedLabel: 'Ultima connessione',
          },
        },
      },
    },
  },
  pt: {
    translation: {
      toolManagement: {
        customDocs: { headerTitle: 'Ferramentas personalizadas' },
        unsavedChangesPrompt:
          'Você tem alterações não salvas na página de Ferramentas. Ao sair, elas serão descartadas. Continuar?',
        validation: { correctHighlightedFields: 'Corrija os campos destacados.' },
        detailForm: {
          overviewDescription:
            'Nomeie, resuma e categorize esta ferramenta para que sua equipe a reconheça rapidamente.',
          fields: {
            toolName: 'Nome da ferramenta',
            shortDescription: 'Descrição curta',
            category: 'Categoria',
            desktopApp: 'App desktop',
          },
          placeholders: {
            toolName: 'ex.: Yahoo Finance API',
            category: 'ex.: Browser Automation, File Operations...',
            desktopApp: 'ex.: Messages, Mail, Terminal...',
            description:
              'ex.: Busca o preço mais recente no Yahoo e retorna um JSON com índice e preço',
          },
          desktopAppHint:
            'Especifique o app do macOS para transmitir quando esta ferramenta for executada (opcional).',
          descriptionHelp:
            'Explique o comportamento e a intenção da ferramenta. Este conteúdo é enviado ao LLM.',
          saveFailedRetry: 'Falha ao salvar detalhes da ferramenta. Tente novamente.',
        },
        securityTab: {
          unavailableForNonCustom:
            'As configurações de segurança não estão disponíveis para ferramentas não personalizadas.',
          loadContainerProfilesFailed: 'Não foi possível carregar os perfis de contêiner.',
          containerProfileDescription:
            'Selecione o perfil de ambiente shell usado nas execuções desta ferramenta.',
          useAgentDefault: 'Usar padrão do agente',
          noContainerProfiles: 'Ainda não há perfis de contêiner disponíveis.',
          noContainerProfilesHint:
            'Crie um no workspace de Contêiner para restringir binários, variáveis e segredos.',
          manageContainerProfiles: 'Gerenciar perfis de contêiner',
        },
        mcp: {
          form: {
            providerNamePlaceholder: 'Nome do provedor',
            serverUrlLabel: 'URL do servidor',
            serverUrlPlaceholder: 'https://example.com/mcp',
            descriptionLabel: 'Descrição',
            descriptionPlaceholder: 'Descrição opcional',
            cliCommandLabel: 'Comando CLI',
            cliCommandPlaceholder: 'ex.: node ~/.mcp/my-server.js',
            argumentsLabel: 'Argumentos',
            argumentsPlaceholder: 'Opcional. Array JSON ou lista separada por espaços',
            workingDirectoryLabel: 'Diretório de trabalho',
            workingDirectoryPlaceholder: 'Opcional. Pasta para definir antes de iniciar',
            environmentVariablesLabel: 'Variáveis de ambiente',
            environmentVariablesPlaceholder: 'KEY=value (um por linha) ou objeto JSON',
            cliProviderLabel: 'Provedor CLI',
            cliProvider: {
              codex: 'Codex CLI',
              claude: 'Claude Code CLI',
            },
            stdioHelp:
              'O comando será iniciado via STDIO quando as ferramentas forem executadas. Forneça os argumentos e variáveis necessários para iniciar seu servidor MCP.',
          },
          providerCard: {
            stdioCommandMissing: 'Comando STDIO não fornecido',
            urlMissing: 'URL não fornecida',
            toolsCount: '{{count}} ferramentas',
            authenticating: 'Autenticando',
            argumentsLabel: 'Argumentos',
            workingDirectoryLabel: 'Diretório de trabalho',
            environmentLabel: 'Ambiente',
            toolsLabel: 'Ferramentas',
            sourceLabel: 'Origem',
            errorLabel: 'Erro',
            lastConnectedLabel: 'Última conexão',
          },
        },
      },
    },
  },
  ru: {
    translation: {
      toolManagement: {
        customDocs: { headerTitle: 'Пользовательские инструменты' },
        unsavedChangesPrompt:
          'На странице инструментов есть несохраненные изменения. При переходе они будут потеряны. Продолжить?',
        validation: { correctHighlightedFields: 'Исправьте выделенные поля.' },
        detailForm: {
          overviewDescription:
            'Задайте имя, краткое описание и категорию инструмента, чтобы команда быстро его узнавала.',
          fields: {
            toolName: 'Название инструмента',
            shortDescription: 'Краткое описание',
            category: 'Категория',
            desktopApp: 'Desktop-приложение',
          },
          placeholders: {
            toolName: 'напр. Yahoo Finance API',
            category: 'напр. Browser Automation, File Operations...',
            desktopApp: 'напр. Messages, Mail, Terminal...',
            description:
              'напр. Получает последнюю цену на Yahoo и возвращает JSON с индексом и ценой',
          },
          desktopAppHint:
            'Укажите macOS-приложение для стрима при запуске этого инструмента (необязательно).',
          descriptionHelp:
            'Опишите поведение и назначение инструмента. Этот текст передается в LLM.',
          saveFailedRetry: 'Не удалось сохранить детали инструмента. Попробуйте еще раз.',
        },
        securityTab: {
          unavailableForNonCustom:
            'Настройки безопасности недоступны для непользовательских инструментов.',
          loadContainerProfilesFailed: 'Не удалось загрузить профили контейнеров.',
          containerProfileDescription:
            'Выберите профиль shell-окружения, используемый при запуске этого инструмента.',
          useAgentDefault: 'Использовать значение агента по умолчанию',
          noContainerProfiles: 'Профили контейнеров пока недоступны.',
          noContainerProfilesHint:
            'Создайте профиль в разделе Container, чтобы ограничить бинарники, переменные и секреты.',
          manageContainerProfiles: 'Управлять профилями контейнеров',
        },
        mcp: {
          form: {
            providerNamePlaceholder: 'Имя провайдера',
            serverUrlLabel: 'URL сервера',
            serverUrlPlaceholder: 'https://example.com/mcp',
            descriptionLabel: 'Описание',
            descriptionPlaceholder: 'Необязательное описание',
            cliCommandLabel: 'CLI-команда',
            cliCommandPlaceholder: 'напр. node ~/.mcp/my-server.js',
            argumentsLabel: 'Аргументы',
            argumentsPlaceholder: 'Необязательно. JSON-массив или список через пробел',
            workingDirectoryLabel: 'Рабочая директория',
            workingDirectoryPlaceholder: 'Необязательно. Папка перед запуском',
            environmentVariablesLabel: 'Переменные окружения',
            environmentVariablesPlaceholder: 'KEY=value (по одной в строке) или JSON-объект',
            cliProviderLabel: 'CLI-провайдер',
            cliProvider: {
              codex: 'Codex CLI',
              claude: 'Claude Code CLI',
            },
            stdioHelp:
              'Команда запускается через STDIO во время выполнения инструментов. Укажите аргументы и переменные для запуска MCP-сервера.',
          },
          providerCard: {
            stdioCommandMissing: 'STDIO-команда не указана',
            urlMissing: 'URL не указан',
            toolsCount: '{{count}} инструментов',
            authenticating: 'Идет аутентификация',
            argumentsLabel: 'Аргументы',
            workingDirectoryLabel: 'Рабочая директория',
            environmentLabel: 'Окружение',
            toolsLabel: 'Инструменты',
            sourceLabel: 'Источник',
            errorLabel: 'Ошибка',
            lastConnectedLabel: 'Последнее подключение',
          },
        },
      },
    },
  },
  pl: {
    translation: {
      toolManagement: {
        customDocs: { headerTitle: 'Narzędzia niestandardowe' },
        unsavedChangesPrompt:
          'Masz niezapisane zmiany na stronie narzędzi. Po opuszczeniu strony zostaną utracone. Kontynuować?',
        validation: { correctHighlightedFields: 'Popraw podświetlone pola.' },
        detailForm: {
          overviewDescription:
            'Nazwij, opisz i skategoryzuj to narzędzie, aby zespół szybko je rozpoznawał.',
          fields: {
            toolName: 'Nazwa narzędzia',
            shortDescription: 'Krótki opis',
            category: 'Kategoria',
            desktopApp: 'Aplikacja desktopowa',
          },
          placeholders: {
            toolName: 'np. Yahoo Finance API',
            category: 'np. Browser Automation, File Operations...',
            desktopApp: 'np. Messages, Mail, Terminal...',
            description: 'np. Pobiera najnowszą cenę z Yahoo i zwraca JSON z indeksem i ceną',
          },
          desktopAppHint:
            'Określ aplikację macOS do streamowania podczas wykonania tego narzędzia (opcjonalnie).',
          descriptionHelp: 'Wyjaśnij działanie i cel narzędzia. Ta treść jest przekazywana do LLM.',
          saveFailedRetry: 'Nie udało się zapisać szczegółów narzędzia. Spróbuj ponownie.',
        },
        securityTab: {
          unavailableForNonCustom:
            'Ustawienia bezpieczeństwa nie są dostępne dla narzędzi nieniestandardowych.',
          loadContainerProfilesFailed: 'Nie udało się załadować profili kontenera.',
          containerProfileDescription:
            'Wybierz profil środowiska shell używany podczas uruchamiania tego narzędzia.',
          useAgentDefault: 'Użyj domyślnego ustawienia agenta',
          noContainerProfiles: 'Brak dostępnych profili kontenera.',
          noContainerProfilesHint:
            'Utwórz profil w obszarze Container, aby ograniczyć binaria, zmienne i sekrety.',
          manageContainerProfiles: 'Zarządzaj profilami kontenera',
        },
        mcp: {
          form: {
            providerNamePlaceholder: 'Nazwa dostawcy',
            serverUrlLabel: 'URL serwera',
            serverUrlPlaceholder: 'https://example.com/mcp',
            descriptionLabel: 'Opis',
            descriptionPlaceholder: 'Opis opcjonalny',
            cliCommandLabel: 'Polecenie CLI',
            cliCommandPlaceholder: 'np. node ~/.mcp/my-server.js',
            argumentsLabel: 'Argumenty',
            argumentsPlaceholder: 'Opcjonalnie. Tablica JSON lub lista rozdzielona spacjami',
            workingDirectoryLabel: 'Katalog roboczy',
            workingDirectoryPlaceholder: 'Opcjonalnie. Folder ustawiany przed uruchomieniem',
            environmentVariablesLabel: 'Zmienne środowiskowe',
            environmentVariablesPlaceholder: 'KEY=value (po jednej na linię) lub obiekt JSON',
            cliProviderLabel: 'Dostawca CLI',
            cliProvider: {
              codex: 'Codex CLI',
              claude: 'Claude Code CLI',
            },
            stdioHelp:
              'Polecenie będzie uruchamiane przez STDIO podczas działania narzędzi. Podaj argumenty i zmienne potrzebne do startu serwera MCP.',
          },
          providerCard: {
            stdioCommandMissing: 'Nie podano polecenia STDIO',
            urlMissing: 'Nie podano URL',
            toolsCount: '{{count}} narzędzi',
            authenticating: 'Trwa uwierzytelnianie',
            argumentsLabel: 'Argumenty',
            workingDirectoryLabel: 'Katalog roboczy',
            environmentLabel: 'Środowisko',
            toolsLabel: 'Narzędzia',
            sourceLabel: 'Źródło',
            errorLabel: 'Błąd',
            lastConnectedLabel: 'Ostatnie połączenie',
          },
        },
      },
    },
  },
  nl: {
    translation: {
      toolManagement: {
        customDocs: { headerTitle: 'Aangepaste tools' },
        unsavedChangesPrompt:
          'Je hebt niet-opgeslagen wijzigingen op de Tools-pagina. Als je weggaat, gaan ze verloren. Doorgaan?',
        validation: { correctHighlightedFields: 'Corrigeer de gemarkeerde velden.' },
        detailForm: {
          overviewDescription:
            'Geef deze tool een naam, samenvatting en categorie zodat je team hem snel herkent.',
          fields: {
            toolName: 'Toolnaam',
            shortDescription: 'Korte beschrijving',
            category: 'Categorie',
            desktopApp: 'Desktop-app',
          },
          placeholders: {
            toolName: 'bijv. Yahoo Finance API',
            category: 'bijv. Browser Automation, File Operations...',
            desktopApp: 'bijv. Messages, Mail, Terminal...',
            description:
              'bijv. Haalt de nieuwste koers van Yahoo op en retourneert JSON met index en prijs',
          },
          desktopAppHint:
            'Geef de macOS-app op die gestreamd moet worden bij uitvoering van deze tool (optioneel).',
          descriptionHelp:
            'Leg gedrag en bedoeling van de tool uit. Deze inhoud wordt aan de LLM gegeven.',
          saveFailedRetry: 'Opslaan van tooldetails mislukt. Probeer het opnieuw.',
        },
        securityTab: {
          unavailableForNonCustom:
            'Beveiligingsinstellingen zijn niet beschikbaar voor niet-aangepaste tools.',
          loadContainerProfilesFailed: 'Containerprofielen konden niet worden geladen.',
          containerProfileDescription:
            'Selecteer het shell-omgevingsprofiel dat voor deze tooluitvoering wordt gebruikt.',
          useAgentDefault: 'Standaard van agent gebruiken',
          noContainerProfiles: 'Er zijn nog geen containerprofielen beschikbaar.',
          noContainerProfilesHint:
            'Maak er een in de Container-werkruimte om binaries, variabelen en secrets te beperken.',
          manageContainerProfiles: 'Containerprofielen beheren',
        },
        mcp: {
          form: {
            providerNamePlaceholder: 'Providernaam',
            serverUrlLabel: 'Server-URL',
            serverUrlPlaceholder: 'https://example.com/mcp',
            descriptionLabel: 'Beschrijving',
            descriptionPlaceholder: 'Optionele beschrijving',
            cliCommandLabel: 'CLI-opdracht',
            cliCommandPlaceholder: 'bijv. node ~/.mcp/my-server.js',
            argumentsLabel: 'Argumenten',
            argumentsPlaceholder: 'Optioneel. JSON-array of spatiegescheiden lijst',
            workingDirectoryLabel: 'Werkmap',
            workingDirectoryPlaceholder: 'Optioneel. Map om vooraf in te stellen',
            environmentVariablesLabel: 'Omgevingsvariabelen',
            environmentVariablesPlaceholder: 'KEY=value (één per regel) of JSON-object',
            cliProviderLabel: 'CLI-provider',
            cliProvider: {
              codex: 'Codex CLI',
              claude: 'Claude Code CLI',
            },
            stdioHelp:
              'De opdracht wordt via STDIO gestart wanneer tools draaien. Geef argumenten en variabelen op die nodig zijn om je MCP-server te starten.',
          },
          providerCard: {
            stdioCommandMissing: 'STDIO-opdracht niet opgegeven',
            urlMissing: 'URL niet opgegeven',
            toolsCount: '{{count}} tools',
            authenticating: 'Bezig met authenticeren',
            argumentsLabel: 'Argumenten',
            workingDirectoryLabel: 'Werkmap',
            environmentLabel: 'Omgeving',
            toolsLabel: 'Tools',
            sourceLabel: 'Bron',
            errorLabel: 'Fout',
            lastConnectedLabel: 'Laatst verbonden',
          },
        },
      },
    },
  },
  yue: {
    translation: {
      toolManagement: {
        customDocs: { headerTitle: '自訂工具' },
        unsavedChangesPrompt: '你喺工具頁有未儲存變更。離開之後會被捨棄。要繼續嗎？',
        validation: { correctHighlightedFields: '請修正已高亮嘅欄位。' },
        detailForm: {
          overviewDescription: '幫呢個工具命名、寫摘要同分類，令團隊更易識別。',
          fields: {
            toolName: '工具名稱',
            shortDescription: '簡短描述',
            category: '分類',
            desktopApp: '桌面 App',
          },
          placeholders: {
            toolName: '例如：Yahoo Finance API',
            category: '例如：Browser Automation, File Operations...',
            desktopApp: '例如：Messages, Mail, Terminal...',
            description: '例如：喺 Yahoo 取最新股價，並回傳 JSON 結果',
          },
          desktopAppHint: '可指定此工具執行時要串流嘅 macOS App（可選）',
          descriptionHelp: '解釋工具行為同目的。呢段內容會提供畀 LLM。',
          saveFailedRetry: '儲存工具詳情失敗，請再試。',
        },
        securityTab: {
          unavailableForNonCustom: '非自訂工具唔支援安全設定。',
          loadContainerProfilesFailed: '無法載入容器設定檔。',
          containerProfileDescription: '揀選此工具執行時使用嘅 shell 環境設定檔。',
          useAgentDefault: '使用 Agent 預設值',
          noContainerProfiles: '而家仲未有可用容器設定檔。',
          noContainerProfilesHint: '可去 Container 工作區建立，限制 binaries、環境變數同 secrets。',
          manageContainerProfiles: '管理容器設定檔',
        },
        mcp: {
          form: {
            providerNamePlaceholder: '提供方名稱',
            serverUrlLabel: '伺服器 URL',
            serverUrlPlaceholder: 'https://example.com/mcp',
            descriptionLabel: '描述',
            descriptionPlaceholder: '可選描述',
            cliCommandLabel: 'CLI 指令',
            cliCommandPlaceholder: '例如：node ~/.mcp/my-server.js',
            argumentsLabel: '參數',
            argumentsPlaceholder: '可選。JSON 陣列或空格分隔清單',
            workingDirectoryLabel: '工作目錄',
            workingDirectoryPlaceholder: '可選。啟動前要切換嘅資料夾',
            environmentVariablesLabel: '環境變數',
            environmentVariablesPlaceholder: 'KEY=value（每行一項）或 JSON 物件',
            cliProviderLabel: 'CLI 提供方',
            cliProvider: {
              codex: 'Codex CLI',
              claude: 'Claude Code CLI',
            },
            stdioHelp: '工具執行時會經 STDIO 啟動此指令。請填入啟動 MCP 伺服器所需參數同環境變數。',
          },
          providerCard: {
            stdioCommandMissing: '未提供 STDIO 指令',
            urlMissing: '未提供 URL',
            toolsCount: '{{count}} 個工具',
            authenticating: '認證中',
            argumentsLabel: '參數',
            workingDirectoryLabel: '工作目錄',
            environmentLabel: '環境變數',
            toolsLabel: '工具',
            sourceLabel: '來源',
            errorLabel: '錯誤',
            lastConnectedLabel: '最後連線',
          },
        },
      },
    },
  },
} as const;
