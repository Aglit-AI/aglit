/**
 * Manual locale additions for final localization pass.
 * Covers newly added Aglits management and sidebar copy.
 */

export const manualLocalizationAdditions = {
  zh: {
    translation: {
      common: {
        nav: { aglits: 'Aglits' },
        sidebar: {
          aglitsDescription: '管理 Aglits 包资源',
          activeSession: '活动会话',
          tools: {
            title: '工具类型',
            items: {
              builtin: { label: '内置', description: '预构建的浏览器、应用和终端工具' },
              custom: { label: '自定义', description: '你创建的脚本工具' },
              mcp: { label: 'MCP', description: '第三方 MCP 集成' },
            },
          },
          devices: {
            title: '设备分组',
            items: {
              tvs: { label: '电视', description: '已连接电视与设置' },
              smartHome: { label: '智能家居', description: 'Home Assistant 设备' },
              printers: { label: '打印机', description: '打印机与打印队列' },
            },
          },
          security: {
            items: {
              sessions: { label: '会话', description: '活动远程会话与 2FA 审批' },
              apps: { label: '应用', description: '桌面应用访问与权限' },
              browsers: { label: '浏览器', description: '浏览器会话与自动化' },
              containers: { label: '容器', description: '受管终端容器' },
            },
          },
        },
      },
      aglitsPage: {
        pageTitle: 'Aglits',
        pageDescription: '指向本地 aglit 包的跟踪指针引用。',
        search: { placeholder: '搜索已跟踪的 aglits' },
        tabs: { tracked: '已跟踪' },
        updatePreference: { latest: '最新', manual: '手动' },
        actions: {
          track: '跟踪',
          manage: '管理',
          trackPointer: '跟踪指针',
          checkLatest: '检查最新版本',
          applyLatest: '应用最新版本',
          remove: '移除',
          refreshAll: '全部刷新',
        },
        badges: { pointer: '指针' },
        common: { na: '不适用' },
        create: {
          title: '跟踪 Aglit 指针',
          description: '将本地包路径注册为指针，不会创建本地副本。',
          pathPlaceholder: '/Users/allen/Projects/aglit-ai/packages/aglit-aglit',
          updatePreference: '更新偏好',
          tracking: '跟踪中...',
        },
        list: { newItemDescription: '注册本地包路径，无需复制 tasks/agents。' },
        detail: {
          title: '已跟踪指针',
          slug: 'Slug',
          path: '路径',
          defaults: '默认目录',
          version: '版本',
          prefix: '前缀',
          hash: '哈希',
          mode: '模式',
          counts: '数量：agents {{agents}}, tasks {{tasks}}, tools {{tools}}',
          lastChecked: '上次检查',
          lastSynced: '上次同步',
        },
        status: {
          newVersionApplied: '新版本已应用。',
          newVersionAvailable: '有新版本可用（未应用）。',
          alreadyLatest: '已是最新版本。',
        },
        messages: {
          refreshResult: '{{status}} 版本：{{version}} 哈希：{{hash}}...',
          refreshAllSummary: '已刷新 {{total}} 个跟踪 aglits。已更新 {{updated}} 个。',
        },
        empty: {
          noTrackedTitle: '没有已跟踪的 aglits',
          noTrackedDescription: '跟踪本地 aglit 包路径以开始基于指针的同步。',
          noResultsTitle: '没有匹配的跟踪 aglits',
          noResultsDescription: '请尝试其他搜索词或路径。',
          selectTitle: '选择一个已跟踪 aglit',
          selectDescription: '选择一个指针引用以检查最新版本或应用更新。',
        },
        errors: {
          loadReferencesFailed: '加载跟踪 aglits 失败',
          registerPointerFailed: '注册 aglit 指针失败',
          refreshReferenceFailed: '刷新跟踪 aglit 失败',
          removeReferenceFailed: '移除跟踪 aglit 失败',
          refreshAllFailed: '刷新跟踪 aglits 失败',
        },
        toasts: {
          pointerTracked: '已跟踪指针：{{slug}}',
          pointerRemoved: '已移除跟踪 aglit 指针',
        },
      },
    },
  },
  ja: {
    translation: {
      common: {
        nav: { aglits: 'Aglits' },
        sidebar: {
          aglitsDescription: 'Aglits パッケージリソースを管理',
          activeSession: 'アクティブセッション',
          tools: {
            title: 'ツールタイプ',
            items: {
              builtin: {
                label: '組み込み',
                description: '事前構築されたブラウザ・アプリ・ターミナルツール',
              },
              custom: { label: 'カスタム', description: '自分で作成するスクリプトツール' },
              mcp: { label: 'MCP', description: 'サードパーティ MCP 連携' },
            },
          },
          devices: {
            title: 'デバイスグループ',
            items: {
              tvs: { label: 'TV', description: '接続済み TV とセットアップ' },
              smartHome: { label: 'スマートホーム', description: 'Home Assistant デバイス' },
              printers: { label: 'プリンター', description: 'プリンターと印刷キュー' },
            },
          },
          security: {
            items: {
              sessions: {
                label: 'セッション',
                description: 'アクティブなリモートセッションと 2FA 承認',
              },
              apps: { label: 'アプリ', description: 'デスクトップアプリのアクセスと権限' },
              browsers: { label: 'ブラウザー', description: 'ブラウザーセッションと自動化' },
              containers: { label: 'コンテナ', description: '管理されたターミナルコンテナ' },
            },
          },
        },
      },
      aglitsPage: {
        pageTitle: 'Aglits',
        pageDescription: 'ローカル aglit パッケージへの追跡ポインター参照。',
        search: { placeholder: '追跡中の aglits を検索' },
        tabs: { tracked: '追跡中' },
        updatePreference: { latest: '最新', manual: '手動' },
        actions: {
          track: '追跡',
          manage: '管理',
          trackPointer: 'ポインターを追跡',
          checkLatest: '最新を確認',
          applyLatest: '最新を適用',
          remove: '削除',
          refreshAll: 'すべて更新',
        },
        badges: { pointer: 'ポインター' },
        common: { na: '該当なし' },
        create: {
          title: 'Aglit ポインターを追跡',
          description: 'ローカルパスをポインターとして登録します。ローカルコピーは作成しません。',
          pathPlaceholder: '/Users/allen/Projects/aglit-ai/packages/aglit-aglit',
          updatePreference: '更新方針',
          tracking: '追跡中...',
        },
        list: { newItemDescription: 'tasks/agents をコピーせずにローカルパスを登録します。' },
        detail: {
          title: '追跡ポインター',
          slug: 'Slug',
          path: 'パス',
          defaults: 'デフォルト',
          version: 'バージョン',
          prefix: 'プレフィックス',
          hash: 'ハッシュ',
          mode: 'モード',
          counts: '件数: agents {{agents}}, tasks {{tasks}}, tools {{tools}}',
          lastChecked: '最終チェック',
          lastSynced: '最終同期',
        },
        status: {
          newVersionApplied: '新しいバージョンを適用しました。',
          newVersionAvailable: '新しいバージョンがあります（未適用）。',
          alreadyLatest: 'すでに最新です。',
        },
        messages: {
          refreshResult: '{{status}} Version: {{version}} Hash: {{hash}}...',
          refreshAllSummary:
            '追跡中 aglits を {{total}} 件更新チェックし、{{updated}} 件更新しました。',
        },
        empty: {
          noTrackedTitle: '追跡中の aglits はありません',
          noTrackedDescription: 'ローカル aglit パスを追跡してポインターベース同期を開始します。',
          noResultsTitle: '一致する追跡 aglits がありません',
          noResultsDescription: '別の検索語やパスを試してください。',
          selectTitle: '追跡 aglit を選択',
          selectDescription: 'ポインター参照を選び、最新確認または適用を行います。',
        },
        errors: {
          loadReferencesFailed: '追跡 aglits の読み込みに失敗しました',
          registerPointerFailed: 'aglit ポインターの登録に失敗しました',
          refreshReferenceFailed: '追跡 aglit の更新確認に失敗しました',
          removeReferenceFailed: '追跡 aglit の削除に失敗しました',
          refreshAllFailed: '追跡 aglits の一括更新に失敗しました',
        },
        toasts: {
          pointerTracked: 'ポインターを追跡中: {{slug}}',
          pointerRemoved: '追跡 aglit ポインターを削除しました',
        },
      },
    },
  },
  ko: {
    translation: {
      common: {
        nav: { aglits: 'Aglits' },
        sidebar: {
          aglitsDescription: 'Aglits 패키지 리소스 관리',
          activeSession: '활성 세션',
          tools: {
            title: '도구 유형',
            items: {
              builtin: { label: '기본 제공', description: '미리 준비된 브라우저, 앱, 터미널 도구' },
              custom: { label: '커스텀', description: '직접 만드는 스크립트 기반 도구' },
              mcp: { label: 'MCP', description: '서드파티 MCP 통합' },
            },
          },
          devices: {
            title: '디바이스 그룹',
            items: {
              tvs: { label: 'TV', description: '연결된 TV 및 설정' },
              smartHome: { label: '스마트 홈', description: 'Home Assistant 디바이스' },
              printers: { label: '프린터', description: '프린터 및 인쇄 대기열' },
            },
          },
          security: {
            items: {
              sessions: { label: '세션', description: '활성 원격 세션 및 2FA 승인' },
              apps: { label: '앱', description: '데스크톱 앱 접근 및 권한' },
              browsers: { label: '브라우저', description: '브라우저 세션 및 자동화' },
              containers: { label: '컨테이너', description: '관리형 터미널 컨테이너' },
            },
          },
        },
      },
      aglitsPage: {
        pageTitle: 'Aglits',
        pageDescription: '로컬 aglit 패키지에 대한 추적 포인터 참조입니다.',
        search: { placeholder: '추적된 aglits 검색' },
        tabs: { tracked: '추적됨' },
        updatePreference: { latest: '최신', manual: '수동' },
        actions: {
          track: '추적',
          manage: '관리',
          trackPointer: '포인터 추적',
          checkLatest: '최신 확인',
          applyLatest: '최신 적용',
          remove: '제거',
          refreshAll: '전체 새로고침',
        },
        badges: { pointer: '포인터' },
        common: { na: '해당 없음' },
        create: {
          title: 'Aglit 포인터 추적',
          description: '로컬 패키지 경로를 포인터로 등록합니다. 로컬 복사본은 만들지 않습니다.',
          pathPlaceholder: '/Users/allen/Projects/aglit-ai/packages/aglit-aglit',
          updatePreference: '업데이트 선호도',
          tracking: '추적 중...',
        },
        list: { newItemDescription: 'tasks/agents를 복사하지 않고 로컬 패키지 경로를 등록합니다.' },
        detail: {
          title: '추적 포인터',
          slug: 'Slug',
          path: '경로',
          defaults: '기본 경로',
          version: '버전',
          prefix: '접두사',
          hash: '해시',
          mode: '모드',
          counts: '개수: agents {{agents}}, tasks {{tasks}}, tools {{tools}}',
          lastChecked: '마지막 확인',
          lastSynced: '마지막 동기화',
        },
        status: {
          newVersionApplied: '새 버전을 적용했습니다.',
          newVersionAvailable: '새 버전이 있습니다(아직 적용 안 됨).',
          alreadyLatest: '이미 최신 버전입니다.',
        },
        messages: {
          refreshResult: '{{status}} Version: {{version}} Hash: {{hash}}...',
          refreshAllSummary:
            '추적된 aglits {{total}}개를 새로고침했고 {{updated}}개를 업데이트했습니다.',
        },
        empty: {
          noTrackedTitle: '추적된 aglits가 없습니다',
          noTrackedDescription:
            '포인터 기반 동기화를 시작하려면 로컬 aglit 패키지 경로를 추적하세요.',
          noResultsTitle: '일치하는 추적 aglits가 없습니다',
          noResultsDescription: '다른 검색어 또는 경로를 시도하세요.',
          selectTitle: '추적된 aglit 선택',
          selectDescription: '최신 확인 또는 적용할 포인터 참조를 선택하세요.',
        },
        errors: {
          loadReferencesFailed: '추적 aglits를 불러오지 못했습니다',
          registerPointerFailed: 'aglit 포인터 등록에 실패했습니다',
          refreshReferenceFailed: '추적 aglit 새로고침에 실패했습니다',
          removeReferenceFailed: '추적 aglit 제거에 실패했습니다',
          refreshAllFailed: '추적 aglits 전체 새로고침에 실패했습니다',
        },
        toasts: {
          pointerTracked: '포인터 추적됨: {{slug}}',
          pointerRemoved: '추적 aglit 포인터를 제거했습니다',
        },
      },
    },
  },
  hi: {
    translation: {
      common: {
        nav: { aglits: 'Aglits' },
        sidebar: {
          aglitsDescription: 'Aglits पैकेज संसाधनों का प्रबंधन करें',
          activeSession: 'सक्रिय सेशन',
          tools: {
            title: 'टूल प्रकार',
            items: {
              builtin: {
                label: 'बिल्ट-इन',
                description: 'पहले से बने ब्राउज़र, ऐप और टर्मिनल टूल',
              },
              custom: { label: 'कस्टम', description: 'आपके द्वारा बनाए गए स्क्रिप्ट टूल' },
              mcp: { label: 'MCP', description: 'तृतीय-पक्ष MCP इंटीग्रेशन' },
            },
          },
          devices: {
            title: 'डिवाइस समूह',
            items: {
              tvs: { label: 'टीवी', description: 'कनेक्टेड टीवी और सेटअप' },
              smartHome: { label: 'स्मार्ट होम', description: 'Home Assistant डिवाइस' },
              printers: { label: 'प्रिंटर', description: 'प्रिंटर और प्रिंट कतार' },
            },
          },
          security: {
            items: {
              sessions: { label: 'सेशन्स', description: 'सक्रिय रिमोट सेशन और 2FA अनुमोदन' },
              apps: { label: 'ऐप्स', description: 'डेस्कटॉप ऐप एक्सेस और अनुमतियाँ' },
              browsers: { label: 'ब्राउज़र', description: 'ब्राउज़र सेशन्स और ऑटोमेशन' },
              containers: { label: 'कंटेनर्स', description: 'प्रबंधित टर्मिनल कंटेनर्स' },
            },
          },
        },
      },
      aglitsPage: {
        pageTitle: 'Aglits',
        pageDescription: 'लोकल aglit पैकेज के लिए ट्रैक किए गए पॉइंटर रेफरेंस।',
        search: { placeholder: 'ट्रैक किए गए aglits खोजें' },
        tabs: { tracked: 'ट्रैक्ड' },
        updatePreference: { latest: 'नवीनतम', manual: 'मैनुअल' },
        actions: {
          track: 'ट्रैक',
          manage: 'प्रबंधित करें',
          trackPointer: 'पॉइंटर ट्रैक करें',
          checkLatest: 'नवीनतम जाँचें',
          applyLatest: 'नवीनतम लागू करें',
          remove: 'हटाएँ',
          refreshAll: 'सभी रिफ्रेश करें',
        },
        badges: { pointer: 'पॉइंटर' },
        common: { na: 'लागू नहीं' },
        create: {
          title: 'Aglit पॉइंटर ट्रैक करें',
          description:
            'लोकल पैकेज पाथ को पॉइंटर के रूप में रजिस्टर करें। इससे लोकल कॉपी नहीं बनती।',
          pathPlaceholder: '/Users/allen/Projects/aglit-ai/packages/aglit-aglit',
          updatePreference: 'अपडेट प्राथमिकता',
          tracking: 'ट्रैक किया जा रहा है...',
        },
        list: { newItemDescription: 'tasks/agents कॉपी किए बिना लोकल पैकेज पाथ रजिस्टर करें।' },
        detail: {
          title: 'ट्रैक किया गया पॉइंटर',
          slug: 'Slug',
          path: 'पाथ',
          defaults: 'डिफ़ॉल्ट्स',
          version: 'वर्ज़न',
          prefix: 'प्रिफिक्स',
          hash: 'हैश',
          mode: 'मोड',
          counts: 'काउंट्स: agents {{agents}}, tasks {{tasks}}, tools {{tools}}',
          lastChecked: 'अंतिम जाँच',
          lastSynced: 'अंतिम सिंक',
        },
        status: {
          newVersionApplied: 'नया वर्ज़न लागू किया गया।',
          newVersionAvailable: 'नया वर्ज़न उपलब्ध है (अभी लागू नहीं)।',
          alreadyLatest: 'पहले से नवीनतम वर्ज़न है।',
        },
        messages: {
          refreshResult: '{{status}} Version: {{version}} Hash: {{hash}}...',
          refreshAllSummary: '{{total}} ट्रैक्ड aglits रिफ्रेश किए गए। {{updated}} अपडेट हुए।',
        },
        empty: {
          noTrackedTitle: 'कोई ट्रैक्ड aglits नहीं',
          noTrackedDescription:
            'पॉइंटर-आधारित सिंक शुरू करने के लिए लोकल aglit पैकेज पाथ ट्रैक करें।',
          noResultsTitle: 'मेल खाते ट्रैक्ड aglits नहीं मिले',
          noResultsDescription: 'कोई दूसरा खोज शब्द या पाथ आज़माएँ।',
          selectTitle: 'एक ट्रैक्ड aglit चुनें',
          selectDescription: 'नवीनतम जाँचने या लागू करने के लिए पॉइंटर रेफरेंस चुनें।',
        },
        errors: {
          loadReferencesFailed: 'ट्रैक्ड aglits लोड नहीं हो सके',
          registerPointerFailed: 'aglit पॉइंटर रजिस्टर नहीं हो सका',
          refreshReferenceFailed: 'ट्रैक्ड aglit रिफ्रेश नहीं हो सका',
          removeReferenceFailed: 'ट्रैक्ड aglit हटाया नहीं जा सका',
          refreshAllFailed: 'ट्रैक्ड aglits रिफ्रेश नहीं हो सके',
        },
        toasts: {
          pointerTracked: 'पॉइंटर ट्रैक किया गया: {{slug}}',
          pointerRemoved: 'ट्रैक्ड aglit पॉइंटर हटाया गया',
        },
      },
    },
  },
  es: {
    translation: {
      common: {
        nav: { aglits: 'Aglits' },
        sidebar: {
          aglitsDescription: 'Gestionar recursos de paquetes Aglits',
          activeSession: 'Sesión activa',
          tools: {
            title: 'Tipos de herramientas',
            items: {
              builtin: {
                label: 'Integradas',
                description: 'Herramientas preconfiguradas para navegador, apps y terminal',
              },
              custom: {
                label: 'Personalizadas',
                description: 'Herramientas basadas en scripts que tú creas',
              },
              mcp: { label: 'MCP', description: 'Integraciones MCP de terceros' },
            },
          },
          devices: {
            title: 'Grupos de dispositivos',
            items: {
              tvs: { label: 'TV', description: 'TV conectadas y configuración' },
              smartHome: {
                label: 'Hogar inteligente',
                description: 'Dispositivos de Home Assistant',
              },
              printers: { label: 'Impresoras', description: 'Impresoras y cola de impresión' },
            },
          },
          security: {
            items: {
              sessions: {
                label: 'Sesiones',
                description: 'Sesiones remotas activas y aprobaciones 2FA',
              },
              apps: {
                label: 'Apps',
                description: 'Acceso y permisos de aplicaciones de escritorio',
              },
              browsers: {
                label: 'Navegadores',
                description: 'Sesiones de navegador y automatización',
              },
              containers: {
                label: 'Contenedores',
                description: 'Contenedores de terminal administrados',
              },
            },
          },
        },
      },
      aglitsPage: {
        pageTitle: 'Aglits',
        pageDescription: 'Referencias de puntero rastreadas a paquetes aglit locales.',
        search: { placeholder: 'Buscar aglits rastreados' },
        tabs: { tracked: 'Rastreado' },
        updatePreference: { latest: 'última', manual: 'manual' },
        actions: {
          track: 'Rastrear',
          manage: 'Gestionar',
          trackPointer: 'Rastrear puntero',
          checkLatest: 'Buscar última versión',
          applyLatest: 'Aplicar última versión',
          remove: 'Eliminar',
          refreshAll: 'Actualizar todo',
        },
        badges: { pointer: 'puntero' },
        common: { na: 'N/D' },
        create: {
          title: 'Rastrear puntero Aglit',
          description: 'Registra una ruta de paquete local como puntero. No crea copias locales.',
          pathPlaceholder: '/Users/allen/Projects/aglit-ai/packages/aglit-aglit',
          updatePreference: 'Preferencia de actualización',
          tracking: 'Rastreando...',
        },
        list: { newItemDescription: 'Registra una ruta local sin copiar tasks/agents.' },
        detail: {
          title: 'Puntero rastreado',
          slug: 'Slug',
          path: 'Ruta',
          defaults: 'Defaults',
          version: 'Versión',
          prefix: 'Prefijo',
          hash: 'Hash',
          mode: 'Modo',
          counts: 'Conteos: agents {{agents}}, tasks {{tasks}}, tools {{tools}}',
          lastChecked: 'Última comprobación',
          lastSynced: 'Última sincronización',
        },
        status: {
          newVersionApplied: 'Se aplicó una nueva versión.',
          newVersionAvailable: 'Hay una nueva versión disponible (no aplicada).',
          alreadyLatest: 'Ya estás en la versión más reciente.',
        },
        messages: {
          refreshResult: '{{status}} Versión: {{version}} Hash: {{hash}}...',
          refreshAllSummary:
            'Se actualizaron {{total}} aglits rastreados. Se aplicaron {{updated}}.',
        },
        empty: {
          noTrackedTitle: 'No hay aglits rastreados',
          noTrackedDescription:
            'Rastrea una ruta de paquete aglit local para iniciar la sincronización por puntero.',
          noResultsTitle: 'No hay aglits rastreados que coincidan',
          noResultsDescription: 'Prueba otro término de búsqueda o ruta.',
          selectTitle: 'Selecciona un aglit rastreado',
          selectDescription:
            'Elige una referencia de puntero para revisar o aplicar actualizaciones.',
        },
        errors: {
          loadReferencesFailed: 'No se pudieron cargar los aglits rastreados',
          registerPointerFailed: 'No se pudo registrar el puntero aglit',
          refreshReferenceFailed: 'No se pudo actualizar el aglit rastreado',
          removeReferenceFailed: 'No se pudo eliminar el aglit rastreado',
          refreshAllFailed: 'No se pudieron actualizar los aglits rastreados',
        },
        toasts: {
          pointerTracked: 'Puntero rastreado: {{slug}}',
          pointerRemoved: 'Se eliminó el puntero aglit rastreado',
        },
      },
    },
  },
  fr: {
    translation: {
      common: {
        nav: { aglits: 'Aglits' },
        sidebar: {
          aglitsDescription: 'Gérer les ressources de paquets Aglits',
          activeSession: 'Session active',
          tools: {
            title: 'Types d’outils',
            items: {
              builtin: {
                label: 'Intégrés',
                description: 'Outils préconfigurés pour navigateur, apps et terminal',
              },
              custom: {
                label: 'Personnalisés',
                description: 'Outils basés sur des scripts que vous créez',
              },
              mcp: { label: 'MCP', description: 'Intégrations MCP tierces' },
            },
          },
          devices: {
            title: 'Groupes d’appareils',
            items: {
              tvs: { label: 'TV', description: 'TV connectées et configuration' },
              smartHome: { label: 'Maison connectée', description: 'Appareils Home Assistant' },
              printers: { label: 'Imprimantes', description: 'Imprimantes et file d’attente' },
            },
          },
          security: {
            items: {
              sessions: {
                label: 'Sessions',
                description: 'Sessions distantes actives et approbations 2FA',
              },
              apps: { label: 'Apps', description: 'Accès et permissions des applications desktop' },
              browsers: {
                label: 'Navigateurs',
                description: 'Sessions navigateur et automatisation',
              },
              containers: { label: 'Conteneurs', description: 'Conteneurs terminal gérés' },
            },
          },
        },
      },
      aglitsPage: {
        pageTitle: 'Aglits',
        pageDescription: 'Références de pointeurs suivies vers des paquets aglit locaux.',
        search: { placeholder: 'Rechercher des aglits suivis' },
        tabs: { tracked: 'Suivi' },
        updatePreference: { latest: 'dernier', manual: 'manuel' },
        actions: {
          track: 'Suivre',
          manage: 'Gérer',
          trackPointer: 'Suivre le pointeur',
          checkLatest: 'Vérifier la dernière version',
          applyLatest: 'Appliquer la dernière version',
          remove: 'Supprimer',
          refreshAll: 'Tout actualiser',
        },
        badges: { pointer: 'pointeur' },
        common: { na: 'N/A' },
        create: {
          title: 'Suivre un pointeur Aglit',
          description:
            'Enregistrez un chemin local comme pointeur. Aucune copie locale n’est créée.',
          pathPlaceholder: '/Users/allen/Projects/aglit-ai/packages/aglit-aglit',
          updatePreference: 'Préférence de mise à jour',
          tracking: 'Suivi en cours...',
        },
        list: { newItemDescription: 'Enregistrez un chemin local sans copier tasks/agents.' },
        detail: {
          title: 'Pointeur suivi',
          slug: 'Slug',
          path: 'Chemin',
          defaults: 'Defaults',
          version: 'Version',
          prefix: 'Préfixe',
          hash: 'Hash',
          mode: 'Mode',
          counts: 'Comptes : agents {{agents}}, tasks {{tasks}}, tools {{tools}}',
          lastChecked: 'Dernière vérification',
          lastSynced: 'Dernière synchronisation',
        },
        status: {
          newVersionApplied: 'Nouvelle version appliquée.',
          newVersionAvailable: 'Nouvelle version disponible (non appliquée).',
          alreadyLatest: 'Déjà sur la dernière version.',
        },
        messages: {
          refreshResult: '{{status}} Version : {{version}} Hash : {{hash}}...',
          refreshAllSummary: '{{total}} aglits suivis actualisés. {{updated}} mis à jour.',
        },
        empty: {
          noTrackedTitle: 'Aucun aglit suivi',
          noTrackedDescription:
            'Suivez un chemin de paquet aglit local pour démarrer la synchronisation par pointeur.',
          noResultsTitle: 'Aucun aglit suivi correspondant',
          noResultsDescription: 'Essayez un autre terme de recherche ou chemin.',
          selectTitle: 'Sélectionnez un aglit suivi',
          selectDescription:
            'Choisissez une référence de pointeur pour vérifier ou appliquer les mises à jour.',
        },
        errors: {
          loadReferencesFailed: 'Impossible de charger les aglits suivis',
          registerPointerFailed: 'Impossible d’enregistrer le pointeur aglit',
          refreshReferenceFailed: 'Impossible d’actualiser l’aglit suivi',
          removeReferenceFailed: 'Impossible de supprimer l’aglit suivi',
          refreshAllFailed: 'Impossible d’actualiser les aglits suivis',
        },
        toasts: {
          pointerTracked: 'Pointeur suivi : {{slug}}',
          pointerRemoved: 'Pointeur aglit suivi supprimé',
        },
      },
    },
  },
  de: {
    translation: {
      common: {
        nav: { aglits: 'Aglits' },
        sidebar: {
          aglitsDescription: 'Aglits-Paketressourcen verwalten',
          activeSession: 'Aktive Sitzung',
          tools: {
            title: 'Tool-Typen',
            items: {
              builtin: {
                label: 'Integriert',
                description: 'Vorgefertigte Browser-, App- und Terminal-Tools',
              },
              custom: {
                label: 'Benutzerdefiniert',
                description: 'Skriptbasierte Tools, die Sie erstellen',
              },
              mcp: { label: 'MCP', description: 'MCP-Integrationen von Drittanbietern' },
            },
          },
          devices: {
            title: 'Gerätegruppen',
            items: {
              tvs: { label: 'TVs', description: 'Verbundene TVs und Einrichtung' },
              smartHome: { label: 'Smart Home', description: 'Home-Assistant-Geräte' },
              printers: { label: 'Drucker', description: 'Drucker und Warteschlange' },
            },
          },
          security: {
            items: {
              sessions: {
                label: 'Sitzungen',
                description: 'Aktive Remote-Sitzungen und 2FA-Freigaben',
              },
              apps: { label: 'Apps', description: 'Desktop-App-Zugriff und Berechtigungen' },
              browsers: { label: 'Browser', description: 'Browser-Sitzungen und Automatisierung' },
              containers: { label: 'Container', description: 'Verwaltete Terminal-Container' },
            },
          },
        },
      },
      aglitsPage: {
        pageTitle: 'Aglits',
        pageDescription: 'Verfolgte Pointer-Referenzen auf lokale aglit-Pakete.',
        search: { placeholder: 'Verfolgte aglits durchsuchen' },
        tabs: { tracked: 'Verfolgt' },
        updatePreference: { latest: 'neueste', manual: 'manuell' },
        actions: {
          track: 'Verfolgen',
          manage: 'Verwalten',
          trackPointer: 'Pointer verfolgen',
          checkLatest: 'Neueste prüfen',
          applyLatest: 'Neueste anwenden',
          remove: 'Entfernen',
          refreshAll: 'Alle aktualisieren',
        },
        badges: { pointer: 'pointer' },
        common: { na: 'k. A.' },
        create: {
          title: 'Aglit-Pointer verfolgen',
          description:
            'Lokalen Paketpfad als Pointer registrieren. Es werden keine lokalen Kopien erstellt.',
          pathPlaceholder: '/Users/allen/Projects/aglit-ai/packages/aglit-aglit',
          updatePreference: 'Update-Präferenz',
          tracking: 'Wird verfolgt...',
        },
        list: {
          newItemDescription: 'Lokalen Paketpfad registrieren, ohne tasks/agents zu kopieren.',
        },
        detail: {
          title: 'Verfolgter Pointer',
          slug: 'Slug',
          path: 'Pfad',
          defaults: 'Defaults',
          version: 'Version',
          prefix: 'Präfix',
          hash: 'Hash',
          mode: 'Modus',
          counts: 'Anzahlen: agents {{agents}}, tasks {{tasks}}, tools {{tools}}',
          lastChecked: 'Zuletzt geprüft',
          lastSynced: 'Zuletzt synchronisiert',
        },
        status: {
          newVersionApplied: 'Neue Version angewendet.',
          newVersionAvailable: 'Neue Version verfügbar (nicht angewendet).',
          alreadyLatest: 'Bereits auf neuester Version.',
        },
        messages: {
          refreshResult: '{{status}} Version: {{version}} Hash: {{hash}}...',
          refreshAllSummary: '{{total}} verfolgte aglits aktualisiert. {{updated}} aktualisiert.',
        },
        empty: {
          noTrackedTitle: 'Keine verfolgten aglits',
          noTrackedDescription:
            'Verfolgen Sie einen lokalen aglit-Paketpfad, um pointerbasiertes Sync zu starten.',
          noResultsTitle: 'Keine passenden verfolgten aglits',
          noResultsDescription: 'Versuchen Sie einen anderen Suchbegriff oder Pfad.',
          selectTitle: 'Verfolgtes aglit auswählen',
          selectDescription:
            'Wählen Sie eine Pointer-Referenz, um Updates zu prüfen oder anzuwenden.',
        },
        errors: {
          loadReferencesFailed: 'Verfolgte aglits konnten nicht geladen werden',
          registerPointerFailed: 'aglit-Pointer konnte nicht registriert werden',
          refreshReferenceFailed: 'Verfolgtes aglit konnte nicht aktualisiert werden',
          removeReferenceFailed: 'Verfolgtes aglit konnte nicht entfernt werden',
          refreshAllFailed: 'Verfolgte aglits konnten nicht aktualisiert werden',
        },
        toasts: {
          pointerTracked: 'Pointer verfolgt: {{slug}}',
          pointerRemoved: 'Verfolgter aglit-Pointer entfernt',
        },
      },
    },
  },
  it: {
    translation: {
      common: {
        nav: { aglits: 'Aglits' },
        sidebar: {
          aglitsDescription: 'Gestisci le risorse dei pacchetti Aglits',
          activeSession: 'Sessione attiva',
          tools: {
            title: 'Tipi di strumenti',
            items: {
              builtin: {
                label: 'Integrati',
                description: 'Strumenti predefiniti per browser, app e terminale',
              },
              custom: { label: 'Personalizzati', description: 'Strumenti script che crei tu' },
              mcp: { label: 'MCP', description: 'Integrazioni MCP di terze parti' },
            },
          },
          devices: {
            title: 'Gruppi dispositivi',
            items: {
              tvs: { label: 'TV', description: 'TV connesse e configurazione' },
              smartHome: { label: 'Casa smart', description: 'Dispositivi Home Assistant' },
              printers: { label: 'Stampanti', description: 'Stampanti e coda di stampa' },
            },
          },
          security: {
            items: {
              sessions: {
                label: 'Sessioni',
                description: 'Sessioni remote attive e approvazioni 2FA',
              },
              apps: { label: 'App', description: 'Accessi e permessi delle app desktop' },
              browsers: { label: 'Browser', description: 'Sessioni browser e automazione' },
              containers: { label: 'Container', description: 'Container terminale gestiti' },
            },
          },
        },
      },
      aglitsPage: {
        pageTitle: 'Aglits',
        pageDescription: 'Riferimenti pointer tracciati verso pacchetti aglit locali.',
        search: { placeholder: 'Cerca aglits tracciati' },
        tabs: { tracked: 'Tracciato' },
        updatePreference: { latest: 'ultima', manual: 'manuale' },
        actions: {
          track: 'Traccia',
          manage: 'Gestisci',
          trackPointer: 'Traccia pointer',
          checkLatest: 'Controlla ultima versione',
          applyLatest: 'Applica ultima versione',
          remove: 'Rimuovi',
          refreshAll: 'Aggiorna tutto',
        },
        badges: { pointer: 'pointer' },
        common: { na: 'N/D' },
        create: {
          title: 'Traccia pointer Aglit',
          description: 'Registra un percorso locale come pointer. Non crea copie locali.',
          pathPlaceholder: '/Users/allen/Projects/aglit-ai/packages/aglit-aglit',
          updatePreference: 'Preferenza aggiornamento',
          tracking: 'Tracciamento...',
        },
        list: { newItemDescription: 'Registra un percorso locale senza copiare tasks/agents.' },
        detail: {
          title: 'Pointer tracciato',
          slug: 'Slug',
          path: 'Percorso',
          defaults: 'Defaults',
          version: 'Versione',
          prefix: 'Prefisso',
          hash: 'Hash',
          mode: 'Modalità',
          counts: 'Conteggi: agents {{agents}}, tasks {{tasks}}, tools {{tools}}',
          lastChecked: 'Ultimo controllo',
          lastSynced: 'Ultima sincronizzazione',
        },
        status: {
          newVersionApplied: 'Nuova versione applicata.',
          newVersionAvailable: 'Nuova versione disponibile (non applicata).',
          alreadyLatest: 'Già all’ultima versione.',
        },
        messages: {
          refreshResult: '{{status}} Versione: {{version}} Hash: {{hash}}...',
          refreshAllSummary: 'Aggiornati {{total}} aglits tracciati. Aggiornati: {{updated}}.',
        },
        empty: {
          noTrackedTitle: 'Nessun aglit tracciato',
          noTrackedDescription:
            'Traccia un percorso aglit locale per avviare la sincronizzazione a pointer.',
          noResultsTitle: 'Nessun aglit tracciato corrispondente',
          noResultsDescription: 'Prova un termine di ricerca o percorso diverso.',
          selectTitle: 'Seleziona un aglit tracciato',
          selectDescription:
            'Scegli un riferimento pointer per verificare o applicare aggiornamenti.',
        },
        errors: {
          loadReferencesFailed: 'Impossibile caricare gli aglits tracciati',
          registerPointerFailed: 'Impossibile registrare il pointer aglit',
          refreshReferenceFailed: 'Impossibile aggiornare l’aglit tracciato',
          removeReferenceFailed: 'Impossibile rimuovere l’aglit tracciato',
          refreshAllFailed: 'Impossibile aggiornare gli aglits tracciati',
        },
        toasts: {
          pointerTracked: 'Pointer tracciato: {{slug}}',
          pointerRemoved: 'Pointer aglit tracciato rimosso',
        },
      },
    },
  },
  pt: {
    translation: {
      common: {
        nav: { aglits: 'Aglits' },
        sidebar: {
          aglitsDescription: 'Gerenciar recursos de pacotes Aglits',
          activeSession: 'Sessão ativa',
          tools: {
            title: 'Tipos de ferramenta',
            items: {
              builtin: {
                label: 'Nativas',
                description: 'Ferramentas prontas para navegador, apps e terminal',
              },
              custom: {
                label: 'Personalizadas',
                description: 'Ferramentas em script criadas por você',
              },
              mcp: { label: 'MCP', description: 'Integrações MCP de terceiros' },
            },
          },
          devices: {
            title: 'Grupos de dispositivos',
            items: {
              tvs: { label: 'TVs', description: 'TVs conectadas e configuração' },
              smartHome: { label: 'Casa inteligente', description: 'Dispositivos Home Assistant' },
              printers: { label: 'Impressoras', description: 'Impressoras e fila de impressão' },
            },
          },
          security: {
            items: {
              sessions: {
                label: 'Sessões',
                description: 'Sessões remotas ativas e aprovações 2FA',
              },
              apps: { label: 'Apps', description: 'Acesso e permissões de app desktop' },
              browsers: { label: 'Navegadores', description: 'Sessões de navegador e automação' },
              containers: {
                label: 'Contêineres',
                description: 'Contêineres de terminal gerenciados',
              },
            },
          },
        },
      },
      aglitsPage: {
        pageTitle: 'Aglits',
        pageDescription: 'Referências de ponteiro rastreadas para pacotes aglit locais.',
        search: { placeholder: 'Buscar aglits rastreados' },
        tabs: { tracked: 'Rastreado' },
        updatePreference: { latest: 'mais recente', manual: 'manual' },
        actions: {
          track: 'Rastrear',
          manage: 'Gerenciar',
          trackPointer: 'Rastrear ponteiro',
          checkLatest: 'Verificar mais recente',
          applyLatest: 'Aplicar mais recente',
          remove: 'Remover',
          refreshAll: 'Atualizar tudo',
        },
        badges: { pointer: 'ponteiro' },
        common: { na: 'N/D' },
        create: {
          title: 'Rastrear ponteiro Aglit',
          description: 'Registre um caminho local como ponteiro. Isso não cria cópias locais.',
          pathPlaceholder: '/Users/allen/Projects/aglit-ai/packages/aglit-aglit',
          updatePreference: 'Preferência de atualização',
          tracking: 'Rastreando...',
        },
        list: { newItemDescription: 'Registre um caminho local sem copiar tasks/agents.' },
        detail: {
          title: 'Ponteiro rastreado',
          slug: 'Slug',
          path: 'Caminho',
          defaults: 'Defaults',
          version: 'Versão',
          prefix: 'Prefixo',
          hash: 'Hash',
          mode: 'Modo',
          counts: 'Contagens: agents {{agents}}, tasks {{tasks}}, tools {{tools}}',
          lastChecked: 'Última verificação',
          lastSynced: 'Última sincronização',
        },
        status: {
          newVersionApplied: 'Nova versão aplicada.',
          newVersionAvailable: 'Nova versão disponível (não aplicada).',
          alreadyLatest: 'Já está na versão mais recente.',
        },
        messages: {
          refreshResult: '{{status}} Versão: {{version}} Hash: {{hash}}...',
          refreshAllSummary: '{{total}} aglits rastreados atualizados. {{updated}} atualizados.',
        },
        empty: {
          noTrackedTitle: 'Nenhum aglit rastreado',
          noTrackedDescription:
            'Rastreie um caminho local de pacote aglit para iniciar sincronização por ponteiro.',
          noResultsTitle: 'Nenhum aglit rastreado correspondente',
          noResultsDescription: 'Tente outro termo de busca ou caminho.',
          selectTitle: 'Selecione um aglit rastreado',
          selectDescription:
            'Escolha uma referência de ponteiro para verificar ou aplicar atualizações.',
        },
        errors: {
          loadReferencesFailed: 'Falha ao carregar aglits rastreados',
          registerPointerFailed: 'Falha ao registrar ponteiro aglit',
          refreshReferenceFailed: 'Falha ao atualizar aglit rastreado',
          removeReferenceFailed: 'Falha ao remover aglit rastreado',
          refreshAllFailed: 'Falha ao atualizar aglits rastreados',
        },
        toasts: {
          pointerTracked: 'Ponteiro rastreado: {{slug}}',
          pointerRemoved: 'Ponteiro aglit rastreado removido',
        },
      },
    },
  },
  ru: {
    translation: {
      common: {
        nav: { aglits: 'Aglits' },
        sidebar: {
          aglitsDescription: 'Управление ресурсами пакетов Aglits',
          activeSession: 'Активная сессия',
          tools: {
            title: 'Типы инструментов',
            items: {
              builtin: {
                label: 'Встроенные',
                description: 'Готовые инструменты для браузера, приложений и терминала',
              },
              custom: {
                label: 'Пользовательские',
                description: 'Скриптовые инструменты, которые вы создаёте',
              },
              mcp: { label: 'MCP', description: 'Сторонние MCP-интеграции' },
            },
          },
          devices: {
            title: 'Группы устройств',
            items: {
              tvs: { label: 'ТВ', description: 'Подключённые ТВ и настройка' },
              smartHome: { label: 'Умный дом', description: 'Устройства Home Assistant' },
              printers: { label: 'Принтеры', description: 'Принтеры и очередь печати' },
            },
          },
          security: {
            items: {
              sessions: {
                label: 'Сессии',
                description: 'Активные удалённые сессии и подтверждения 2FA',
              },
              apps: { label: 'Приложения', description: 'Доступ и разрешения desktop-приложений' },
              browsers: { label: 'Браузеры', description: 'Сессии браузера и автоматизация' },
              containers: {
                label: 'Контейнеры',
                description: 'Управляемые терминальные контейнеры',
              },
            },
          },
        },
      },
      aglitsPage: {
        pageTitle: 'Aglits',
        pageDescription: 'Отслеживаемые pointer-ссылки на локальные aglit-пакеты.',
        search: { placeholder: 'Поиск отслеживаемых aglits' },
        tabs: { tracked: 'Отслеживается' },
        updatePreference: { latest: 'последняя', manual: 'вручную' },
        actions: {
          track: 'Отслеживать',
          manage: 'Управлять',
          trackPointer: 'Отслеживать pointer',
          checkLatest: 'Проверить последнюю',
          applyLatest: 'Применить последнюю',
          remove: 'Удалить',
          refreshAll: 'Обновить всё',
        },
        badges: { pointer: 'pointer' },
        common: { na: 'Н/Д' },
        create: {
          title: 'Отслеживать pointer Aglit',
          description: 'Зарегистрируйте локальный путь как pointer. Локальные копии не создаются.',
          pathPlaceholder: '/Users/allen/Projects/aglit-ai/packages/aglit-aglit',
          updatePreference: 'Предпочтение обновления',
          tracking: 'Отслеживание...',
        },
        list: { newItemDescription: 'Регистрируйте локальный путь без копирования tasks/agents.' },
        detail: {
          title: 'Отслеживаемый pointer',
          slug: 'Slug',
          path: 'Путь',
          defaults: 'Defaults',
          version: 'Версия',
          prefix: 'Префикс',
          hash: 'Hash',
          mode: 'Режим',
          counts: 'Количество: agents {{agents}}, tasks {{tasks}}, tools {{tools}}',
          lastChecked: 'Последняя проверка',
          lastSynced: 'Последняя синхронизация',
        },
        status: {
          newVersionApplied: 'Новая версия применена.',
          newVersionAvailable: 'Доступна новая версия (не применена).',
          alreadyLatest: 'Уже последняя версия.',
        },
        messages: {
          refreshResult: '{{status}} Версия: {{version}} Hash: {{hash}}...',
          refreshAllSummary: 'Обновлено {{total}} отслеживаемых aglits. Изменено {{updated}}.',
        },
        empty: {
          noTrackedTitle: 'Нет отслеживаемых aglits',
          noTrackedDescription:
            'Отслеживайте локальный aglit-путь, чтобы запустить pointer-синхронизацию.',
          noResultsTitle: 'Нет совпадающих отслеживаемых aglits',
          noResultsDescription: 'Попробуйте другой поисковый запрос или путь.',
          selectTitle: 'Выберите отслеживаемый aglit',
          selectDescription: 'Выберите pointer-ссылку, чтобы проверить или применить обновления.',
        },
        errors: {
          loadReferencesFailed: 'Не удалось загрузить отслеживаемые aglits',
          registerPointerFailed: 'Не удалось зарегистрировать aglit pointer',
          refreshReferenceFailed: 'Не удалось обновить отслеживаемый aglit',
          removeReferenceFailed: 'Не удалось удалить отслеживаемый aglit',
          refreshAllFailed: 'Не удалось обновить отслеживаемые aglits',
        },
        toasts: {
          pointerTracked: 'Pointer отслеживается: {{slug}}',
          pointerRemoved: 'Отслеживаемый aglit pointer удалён',
        },
      },
    },
  },
  pl: {
    translation: {
      common: {
        nav: { aglits: 'Aglits' },
        sidebar: {
          aglitsDescription: 'Zarządzaj zasobami pakietów Aglits',
          activeSession: 'Aktywna sesja',
          tools: {
            title: 'Typy narzędzi',
            items: {
              builtin: {
                label: 'Wbudowane',
                description: 'Gotowe narzędzia przeglądarki, aplikacji i terminala',
              },
              custom: { label: 'Własne', description: 'Narzędzia skryptowe tworzone przez Ciebie' },
              mcp: { label: 'MCP', description: 'Integracje MCP firm trzecich' },
            },
          },
          devices: {
            title: 'Grupy urządzeń',
            items: {
              tvs: { label: 'TV', description: 'Podłączone TV i konfiguracja' },
              smartHome: { label: 'Smart Home', description: 'Urządzenia Home Assistant' },
              printers: { label: 'Drukarki', description: 'Drukarki i kolejka wydruku' },
            },
          },
          security: {
            items: {
              sessions: { label: 'Sesje', description: 'Aktywne sesje zdalne i zatwierdzenia 2FA' },
              apps: {
                label: 'Aplikacje',
                description: 'Dostęp i uprawnienia aplikacji desktopowych',
              },
              browsers: {
                label: 'Przeglądarki',
                description: 'Sesje przeglądarki i automatyzacja',
              },
              containers: { label: 'Kontenery', description: 'Zarządzane kontenery terminala' },
            },
          },
        },
      },
      aglitsPage: {
        pageTitle: 'Aglits',
        pageDescription: 'Śledzone referencje pointer do lokalnych pakietów aglit.',
        search: { placeholder: 'Szukaj śledzonych aglits' },
        tabs: { tracked: 'Śledzone' },
        updatePreference: { latest: 'najnowsza', manual: 'ręczna' },
        actions: {
          track: 'Śledź',
          manage: 'Zarządzaj',
          trackPointer: 'Śledź pointer',
          checkLatest: 'Sprawdź najnowszą',
          applyLatest: 'Zastosuj najnowszą',
          remove: 'Usuń',
          refreshAll: 'Odśwież wszystko',
        },
        badges: { pointer: 'pointer' },
        common: { na: 'brak danych' },
        create: {
          title: 'Śledź pointer Aglit',
          description:
            'Zarejestruj lokalną ścieżkę pakietu jako pointer. Nie tworzy lokalnych kopii.',
          pathPlaceholder: '/Users/allen/Projects/aglit-ai/packages/aglit-aglit',
          updatePreference: 'Preferencja aktualizacji',
          tracking: 'Śledzenie...',
        },
        list: { newItemDescription: 'Zarejestruj lokalną ścieżkę bez kopiowania tasks/agents.' },
        detail: {
          title: 'Śledzony pointer',
          slug: 'Slug',
          path: 'Ścieżka',
          defaults: 'Defaults',
          version: 'Wersja',
          prefix: 'Prefiks',
          hash: 'Hash',
          mode: 'Tryb',
          counts: 'Liczniki: agents {{agents}}, tasks {{tasks}}, tools {{tools}}',
          lastChecked: 'Ostatnio sprawdzono',
          lastSynced: 'Ostatnio zsynchronizowano',
        },
        status: {
          newVersionApplied: 'Zastosowano nową wersję.',
          newVersionAvailable: 'Dostępna nowa wersja (niezastosowana).',
          alreadyLatest: 'Już najnowsza wersja.',
        },
        messages: {
          refreshResult: '{{status}} Wersja: {{version}} Hash: {{hash}}...',
          refreshAllSummary: 'Odświeżono {{total}} śledzonych aglits. Zaktualizowano {{updated}}.',
        },
        empty: {
          noTrackedTitle: 'Brak śledzonych aglits',
          noTrackedDescription:
            'Śledź lokalną ścieżkę pakietu aglit, aby uruchomić synchronizację pointer.',
          noResultsTitle: 'Brak pasujących śledzonych aglits',
          noResultsDescription: 'Spróbuj innego zapytania lub ścieżki.',
          selectTitle: 'Wybierz śledzony aglit',
          selectDescription:
            'Wybierz referencję pointer, aby sprawdzić lub zastosować aktualizacje.',
        },
        errors: {
          loadReferencesFailed: 'Nie udało się załadować śledzonych aglits',
          registerPointerFailed: 'Nie udało się zarejestrować pointer aglit',
          refreshReferenceFailed: 'Nie udało się odświeżyć śledzonego aglit',
          removeReferenceFailed: 'Nie udało się usunąć śledzonego aglit',
          refreshAllFailed: 'Nie udało się odświeżyć śledzonych aglits',
        },
        toasts: {
          pointerTracked: 'Śledzony pointer: {{slug}}',
          pointerRemoved: 'Usunięto śledzony pointer aglit',
        },
      },
    },
  },
  nl: {
    translation: {
      common: {
        nav: { aglits: 'Aglits' },
        sidebar: {
          aglitsDescription: 'Beheer Aglits-pakketbronnen',
          activeSession: 'Actieve sessie',
          tools: {
            title: 'Tooltypen',
            items: {
              builtin: {
                label: 'Ingebouwd',
                description: 'Voorgebouwde browser-, app- en terminaltools',
              },
              custom: {
                label: 'Aangepast',
                description: 'Scriptgebaseerde tools die je zelf maakt',
              },
              mcp: { label: 'MCP', description: 'MCP-integraties van derden' },
            },
          },
          devices: {
            title: 'Apparaatgroepen',
            items: {
              tvs: { label: 'TVs', description: 'Verbonden tvs en setup' },
              smartHome: { label: 'Slim huis', description: 'Home Assistant-apparaten' },
              printers: { label: 'Printers', description: 'Printers en afdrukwachtrij' },
            },
          },
          security: {
            items: {
              sessions: {
                label: 'Sessies',
                description: 'Actieve externe sessies en 2FA-goedkeuringen',
              },
              apps: { label: 'Apps', description: 'Desktop-apptoegang en rechten' },
              browsers: { label: 'Browsers', description: 'Browsersessies en automatisering' },
              containers: { label: 'Containers', description: 'Beheerde terminalcontainers' },
            },
          },
        },
      },
      aglitsPage: {
        pageTitle: 'Aglits',
        pageDescription: 'Bijgehouden pointerverwijzingen naar lokale aglit-pakketten.',
        search: { placeholder: 'Zoek bijgehouden aglits' },
        tabs: { tracked: 'Bijgehouden' },
        updatePreference: { latest: 'nieuwste', manual: 'handmatig' },
        actions: {
          track: 'Volgen',
          manage: 'Beheren',
          trackPointer: 'Pointer volgen',
          checkLatest: 'Nieuwste controleren',
          applyLatest: 'Nieuwste toepassen',
          remove: 'Verwijderen',
          refreshAll: 'Alles verversen',
        },
        badges: { pointer: 'pointer' },
        common: { na: 'n.v.t.' },
        create: {
          title: 'Aglit-pointer volgen',
          description:
            'Registreer een lokaal pakketpad als pointer. Dit maakt geen lokale kopieën.',
          pathPlaceholder: '/Users/allen/Projects/aglit-ai/packages/aglit-aglit',
          updatePreference: 'Updatevoorkeur',
          tracking: 'Bezig met volgen...',
        },
        list: { newItemDescription: 'Registreer een lokaal pad zonder tasks/agents te kopiëren.' },
        detail: {
          title: 'Bijgehouden pointer',
          slug: 'Slug',
          path: 'Pad',
          defaults: 'Defaults',
          version: 'Versie',
          prefix: 'Prefix',
          hash: 'Hash',
          mode: 'Modus',
          counts: 'Aantallen: agents {{agents}}, tasks {{tasks}}, tools {{tools}}',
          lastChecked: 'Laatst gecontroleerd',
          lastSynced: 'Laatst gesynchroniseerd',
        },
        status: {
          newVersionApplied: 'Nieuwe versie toegepast.',
          newVersionAvailable: 'Nieuwe versie beschikbaar (niet toegepast).',
          alreadyLatest: 'Al op de nieuwste versie.',
        },
        messages: {
          refreshResult: '{{status}} Versie: {{version}} Hash: {{hash}}...',
          refreshAllSummary: '{{total}} bijgehouden aglits ververst. {{updated}} bijgewerkt.',
        },
        empty: {
          noTrackedTitle: 'Geen bijgehouden aglits',
          noTrackedDescription:
            'Volg een lokaal aglit-pakketpad om pointer-gebaseerde sync te starten.',
          noResultsTitle: 'Geen overeenkomende bijgehouden aglits',
          noResultsDescription: 'Probeer een andere zoekterm of pad.',
          selectTitle: 'Selecteer een bijgehouden aglit',
          selectDescription:
            'Kies een pointerverwijzing om updates te controleren of toe te passen.',
        },
        errors: {
          loadReferencesFailed: 'Bijgehouden aglits konden niet worden geladen',
          registerPointerFailed: 'Aglit-pointer registreren is mislukt',
          refreshReferenceFailed: 'Bijgehouden aglit verversen is mislukt',
          removeReferenceFailed: 'Bijgehouden aglit verwijderen is mislukt',
          refreshAllFailed: 'Bijgehouden aglits verversen is mislukt',
        },
        toasts: {
          pointerTracked: 'Pointer gevolgd: {{slug}}',
          pointerRemoved: 'Bijgehouden aglit-pointer verwijderd',
        },
      },
    },
  },
  yue: {
    translation: {
      common: {
        nav: { aglits: 'Aglits' },
        sidebar: {
          aglitsDescription: '管理 Aglits 套件資源',
          activeSession: '進行中會話',
          tools: {
            title: '工具類型',
            items: {
              builtin: { label: '內置', description: '預先建立嘅瀏覽器、App 同終端工具' },
              custom: { label: '自訂', description: '你自己建立嘅腳本工具' },
              mcp: { label: 'MCP', description: '第三方 MCP 整合' },
            },
          },
          devices: {
            title: '裝置群組',
            items: {
              tvs: { label: '電視', description: '已連接電視同設定' },
              smartHome: { label: '智能家居', description: 'Home Assistant 裝置' },
              printers: { label: '打印機', description: '打印機同列印佇列' },
            },
          },
          security: {
            items: {
              sessions: { label: '會話', description: '進行中遠端會話同 2FA 批准' },
              apps: { label: 'Apps', description: '桌面 App 存取同權限' },
              browsers: { label: '瀏覽器', description: '瀏覽器會話同自動化' },
              containers: { label: '容器', description: '受管理終端容器' },
            },
          },
        },
      },
      aglitsPage: {
        pageTitle: 'Aglits',
        pageDescription: '追蹤本地 aglit 套件嘅 pointer 參照。',
        search: { placeholder: '搜尋已追蹤 aglits' },
        tabs: { tracked: '已追蹤' },
        updatePreference: { latest: '最新', manual: '手動' },
        actions: {
          track: '追蹤',
          manage: '管理',
          trackPointer: '追蹤 pointer',
          checkLatest: '檢查最新',
          applyLatest: '套用最新',
          remove: '移除',
          refreshAll: '全部重新整理',
        },
        badges: { pointer: 'pointer' },
        common: { na: '不適用' },
        create: {
          title: '追蹤 Aglit pointer',
          description: '將本地套件路徑註冊成 pointer。唔會建立本地副本。',
          pathPlaceholder: '/Users/allen/Projects/aglit-ai/packages/aglit-aglit',
          updatePreference: '更新偏好',
          tracking: '追蹤中...',
        },
        list: { newItemDescription: '註冊本地路徑，唔使複製 tasks/agents。' },
        detail: {
          title: '已追蹤 pointer',
          slug: 'Slug',
          path: '路徑',
          defaults: 'Defaults',
          version: '版本',
          prefix: '前綴',
          hash: 'Hash',
          mode: '模式',
          counts: '數量: agents {{agents}}, tasks {{tasks}}, tools {{tools}}',
          lastChecked: '最後檢查',
          lastSynced: '最後同步',
        },
        status: {
          newVersionApplied: '已套用新版本。',
          newVersionAvailable: '有新版本可用（未套用）。',
          alreadyLatest: '已經係最新版本。',
        },
        messages: {
          refreshResult: '{{status}} Version: {{version}} Hash: {{hash}}...',
          refreshAllSummary: '已重新整理 {{total}} 個追蹤 aglits。已更新 {{updated}} 個。',
        },
        empty: {
          noTrackedTitle: '未有追蹤 aglits',
          noTrackedDescription: '追蹤本地 aglit 套件路徑以開始 pointer 同步。',
          noResultsTitle: '搵唔到相符嘅追蹤 aglits',
          noResultsDescription: '試下另一個搜尋詞或路徑。',
          selectTitle: '揀一個已追蹤 aglit',
          selectDescription: '揀一個 pointer 參照去檢查最新或套用更新。',
        },
        errors: {
          loadReferencesFailed: '載入追蹤 aglits 失敗',
          registerPointerFailed: '註冊 aglit pointer 失敗',
          refreshReferenceFailed: '重新整理追蹤 aglit 失敗',
          removeReferenceFailed: '移除追蹤 aglit 失敗',
          refreshAllFailed: '重新整理追蹤 aglits 失敗',
        },
        toasts: {
          pointerTracked: '已追蹤 pointer: {{slug}}',
          pointerRemoved: '已移除追蹤 aglit pointer',
        },
      },
    },
  },
} as const;
