/**
 * Manual locale additions for agents localization batch 9.
 * Covers tools tab, skills tab, publish configurator, and version history panel.
 */

const enBatch9 = {
  translation: {
    agents: {
      toolsTab: {
        settingsAriaLabel: 'Tool access settings',
        title: 'Tool Access',
        description:
          'Select the capabilities this agent can call and configure any required context.',
        loadingTools: 'Loading available tools…',
        loadError: 'We couldn’t load the tool catalog. Please try again in a moment.',
        savedSuccess: 'Saved successfully.',
        controls: {
          title: 'Tool Access Controls',
          description: 'Choose how this agent requests approval before running tools.',
          riskyApproval: {
            title: 'Approval for Risky Tools',
            description:
              'Pause execution and ask for a human decision before running tools that could modify files, exfiltrate data, or trigger new agents.',
          },
          askReason: {
            title: 'Ask for a reason',
            description: 'Show the agent’s explanation alongside approval requests.',
          },
          timeout: {
            title: 'Tool timeout',
            description:
              'Abort tools that run longer than this limit to keep sessions responsive. Leave blank for no timeout.',
            unit: 'sec',
          },
        },
      },
      skillsTab: {
        title: 'Skills',
        description: 'Attach global skills this agent should receive as recommended guidance.',
        searchPlaceholder: 'Search skills',
        loading: 'Loading skills...',
        empty: 'No skills found.',
        actionsSummary: 'Actions: {{actions}}',
        skillSubtitle: {
          website: 'Website: {{website}}',
          appWithName: 'App: {{appName}} ({{appId}})',
          app: 'App: {{appId}}',
          none: 'No description',
        },
      },
      publishConfigurator: {
        toggleAriaLabel: 'Toggle {{title}}',
        freePlan: {
          noticeTitle: 'Free plan notice',
          noticeDescription:
            'Free links rotate occasionally. Upgrade to lock a custom domain and faster provisioning.',
          upgradeAction: 'Upgrade plan',
        },
        visibility: {
          title: 'Visibility settings',
          description: 'Decide what visitors can see in the remote chat experience.',
          publishFirstHint: 'Publish first to unlock these switches. Updates save instantly.',
        },
        preferences: {
          showToolActivity: {
            title: 'Show Tool Activity',
            description: 'Include tool executions within the timeline.',
          },
        },
        requireApiKey: {
          title: 'Require API key',
          description: 'Gate the remote chat behind a key you control.',
          toggleAriaLabel: 'Toggle API key requirement',
        },
        apiKey: {
          title: 'Generate an API key',
          description: 'Create a scoped key for integrations or quick sharing.',
          generating: 'Generating…',
          generate: 'Generate',
          copied: 'Copied!',
          savedAsHint: 'Saved as {{name}}. Store it now—we only show it once.',
          keysIncludeTimestamp: 'Keys include a timestamp so you can rotate or revoke them later.',
        },
        warning: {
          title: 'Warning:',
          description:
            'This is a 3rd party chat. Avoid entering sensitive information unless you know the creator.',
        },
      },
      versionHistoryPanel: {
        systemActor: 'system',
        loadingHistory: 'Loading version history…',
        compareLabel: 'Compare',
        toLabel: 'to',
        selectFrom: 'Select from…',
        selectTo: 'Select to…',
        selectTwoVersions: 'Select two versions to compare.',
        loadingDelta: 'Loading delta…',
        sameVersionNoDifferences: 'Comparing the same version - no differences.',
        noDifferences: 'No differences between these versions.',
        summary: 'Changes — Added {{added}}, Removed {{removed}}, Modified {{modified}}',
        oldLabel: 'Old',
        newLabel: 'New',
        empty: {
          currentVersionPrefix: 'This agent is currently on version',
          currentVersionValue: 'v1.0',
          nextVersionHint: 'Making changes to tools or description will create version v1.1',
        },
        changeDescription: {
          added: 'Added {{field}}',
          removed: 'Removed {{field}}',
          modified: 'Modified {{field}}',
        },
      },
    },
  },
} as const;

export const manualLocalizationAgentsUiBatch9 = {
  'en-us': enBatch9,
  'en-gb': enBatch9,
  zh: {
    translation: {
      agents: {
        toolsTab: {
          settingsAriaLabel: '工具访问设置',
          title: '工具访问',
          description: '选择该智能体可调用的能力，并配置所需上下文。',
          loadingTools: '正在加载可用工具…',
          loadError: '无法加载工具目录，请稍后再试。',
          savedSuccess: '保存成功。',
          controls: {
            title: '工具访问控制',
            description: '设置该智能体在运行工具前如何请求审批。',
            riskyApproval: {
              title: '高风险工具审批',
              description: '在可能修改文件、泄露数据或触发新智能体的工具运行前暂停并请求人工决策。',
            },
            askReason: {
              title: '要求说明理由',
              description: '在审批请求中同时显示智能体给出的说明。',
            },
            timeout: {
              title: '工具超时',
              description: '中止超出该时限的工具执行以保持会话响应。留空表示不设超时。',
              unit: '秒',
            },
          },
        },
        skillsTab: {
          title: '技能',
          description: '为该智能体附加建议性全局技能。',
          searchPlaceholder: '搜索技能',
          loading: '正在加载技能...',
          empty: '未找到技能。',
          actionsSummary: '动作：{{actions}}',
          skillSubtitle: {
            website: '网站：{{website}}',
            appWithName: '应用：{{appName}}（{{appId}}）',
            app: '应用：{{appId}}',
            none: '无描述',
          },
        },
        publishConfigurator: {
          toggleAriaLabel: '切换 {{title}}',
          freePlan: {
            noticeTitle: '免费方案提示',
            noticeDescription: '免费链接会不定期轮换。升级后可锁定自定义域名并获得更快开通。',
            upgradeAction: '升级方案',
          },
          visibility: {
            title: '可见性设置',
            description: '决定访客在远程聊天中可看到的内容。',
            publishFirstHint: '请先发布以解锁这些开关。更新会即时保存。',
          },
          preferences: {
            showToolActivity: {
              title: '显示工具活动',
              description: '在时间线中显示工具执行记录。',
            },
          },
          requireApiKey: {
            title: '要求 API Key',
            description: '用你控制的密钥来保护远程聊天访问。',
            toggleAriaLabel: '切换 API Key 要求',
          },
          apiKey: {
            title: '生成 API Key',
            description: '为集成或快速分享创建一个作用域密钥。',
            generating: '生成中…',
            generate: '生成',
            copied: '已复制！',
            savedAsHint: '已保存为 {{name}}。请立即妥善保存，我们只显示一次。',
            keysIncludeTimestamp: '密钥包含时间戳，方便你后续轮换或撤销。',
          },
          warning: {
            title: '警告：',
            description: '这是第三方聊天。除非你信任创建者，否则不要输入敏感信息。',
          },
        },
        versionHistoryPanel: {
          systemActor: '系统',
          loadingHistory: '正在加载版本历史…',
          compareLabel: '比较',
          toLabel: '到',
          selectFrom: '选择起始版本…',
          selectTo: '选择目标版本…',
          selectTwoVersions: '请选择两个版本进行比较。',
          loadingDelta: '正在加载差异…',
          sameVersionNoDifferences: '正在比较同一版本 - 无差异。',
          noDifferences: '这两个版本之间没有差异。',
          summary: '变更 — 新增 {{added}}，移除 {{removed}}，修改 {{modified}}',
          oldLabel: '旧值',
          newLabel: '新值',
          empty: {
            currentVersionPrefix: '该智能体当前版本为',
            currentVersionValue: 'v1.0',
            nextVersionHint: '修改工具或描述后将创建 v1.1 版本',
          },
          changeDescription: {
            added: '新增 {{field}}',
            removed: '移除 {{field}}',
            modified: '修改 {{field}}',
          },
        },
      },
    },
  },
  ja: {
    translation: {
      agents: {
        toolsTab: {
          settingsAriaLabel: 'ツールアクセス設定',
          title: 'ツールアクセス',
          description: 'このエージェントが呼び出せる機能を選択し、必要なコンテキストを設定します。',
          loadingTools: '利用可能なツールを読み込み中…',
          loadError: 'ツールカタログを読み込めませんでした。しばらくしてから再試行してください。',
          savedSuccess: '保存しました。',
          controls: {
            title: 'ツールアクセス制御',
            description: 'ツール実行前の承認リクエスト方法を設定します。',
            riskyApproval: {
              title: '高リスクツールの承認',
              description:
                'ファイル変更・データ流出・新規エージェント起動の可能性があるツールは実行前に停止し、人の判断を求めます。',
            },
            askReason: {
              title: '理由の提示を求める',
              description: '承認リクエスト時にエージェントの説明を表示します。',
            },
            timeout: {
              title: 'ツールタイムアウト',
              description:
                'この制限を超えて実行するツールを中止して、セッション応答性を保ちます。空欄で無制限です。',
              unit: '秒',
            },
          },
        },
        skillsTab: {
          title: 'スキル',
          description:
            'このエージェントに推奨ガイダンスとして付与するグローバルスキルを設定します。',
          searchPlaceholder: 'スキルを検索',
          loading: 'スキルを読み込み中...',
          empty: 'スキルが見つかりません。',
          actionsSummary: 'アクション: {{actions}}',
          skillSubtitle: {
            website: 'Webサイト: {{website}}',
            appWithName: 'アプリ: {{appName}} ({{appId}})',
            app: 'アプリ: {{appId}}',
            none: '説明なし',
          },
        },
        publishConfigurator: {
          toggleAriaLabel: '{{title}} を切り替え',
          freePlan: {
            noticeTitle: '無料プランのお知らせ',
            noticeDescription:
              '無料リンクは定期的に更新されます。アップグレードすると独自ドメイン固定と高速プロビジョニングが利用できます。',
            upgradeAction: 'プランをアップグレード',
          },
          visibility: {
            title: '公開設定',
            description: 'リモートチャットで訪問者に見せる内容を決めます。',
            publishFirstHint:
              '先に公開するとこれらのスイッチが有効になります。変更は即時保存されます。',
          },
          preferences: {
            showToolActivity: {
              title: 'ツールアクティビティを表示',
              description: 'タイムラインにツール実行を表示します。',
            },
          },
          requireApiKey: {
            title: 'API キーを必須にする',
            description: 'あなたが管理するキーでリモートチャットを保護します。',
            toggleAriaLabel: 'API キー必須を切り替え',
          },
          apiKey: {
            title: 'API キーを生成',
            description: '連携や簡易共有用のスコープ付きキーを作成します。',
            generating: '生成中…',
            generate: '生成',
            copied: 'コピーしました！',
            savedAsHint:
              '{{name}} として保存しました。今すぐ保管してください。表示は一度のみです。',
            keysIncludeTimestamp:
              'キーにはタイムスタンプが含まれるため、後でローテーションや無効化ができます。',
          },
          warning: {
            title: '警告:',
            description:
              'これはサードパーティのチャットです。作成者を信頼できない場合は機密情報を入力しないでください。',
          },
        },
        versionHistoryPanel: {
          systemActor: 'システム',
          loadingHistory: 'バージョン履歴を読み込み中…',
          compareLabel: '比較',
          toLabel: '→',
          selectFrom: '比較元を選択…',
          selectTo: '比較先を選択…',
          selectTwoVersions: '比較する 2 つのバージョンを選択してください。',
          loadingDelta: '差分を読み込み中…',
          sameVersionNoDifferences: '同じバージョンを比較中 - 差分はありません。',
          noDifferences: 'このバージョン間に差分はありません。',
          summary: '変更 — 追加 {{added}}、削除 {{removed}}、変更 {{modified}}',
          oldLabel: '旧',
          newLabel: '新',
          empty: {
            currentVersionPrefix: 'このエージェントの現在のバージョンは',
            currentVersionValue: 'v1.0',
            nextVersionHint: 'ツールや説明を変更すると v1.1 が作成されます',
          },
          changeDescription: {
            added: '{{field}} を追加',
            removed: '{{field}} を削除',
            modified: '{{field}} を変更',
          },
        },
      },
    },
  },
  ko: {
    translation: {
      agents: {
        toolsTab: {
          settingsAriaLabel: '도구 접근 설정',
          title: '도구 접근',
          description: '이 에이전트가 호출할 수 있는 기능을 선택하고 필요한 컨텍스트를 설정하세요.',
          loadingTools: '사용 가능한 도구를 불러오는 중…',
          loadError: '도구 카탈로그를 불러오지 못했습니다. 잠시 후 다시 시도해 주세요.',
          savedSuccess: '저장되었습니다.',
          controls: {
            title: '도구 접근 제어',
            description: '도구 실행 전 승인 요청 방식을 선택하세요.',
            riskyApproval: {
              title: '위험 도구 승인',
              description:
                '파일 수정, 데이터 유출, 새 에이전트 실행 가능성이 있는 도구는 실행 전에 일시 중지하고 사람의 결정을 요청합니다.',
            },
            askReason: {
              title: '사유 요청',
              description: '승인 요청과 함께 에이전트의 설명을 표시합니다.',
            },
            timeout: {
              title: '도구 타임아웃',
              description:
                '이 제한 시간을 넘기는 도구는 중단하여 세션 응답성을 유지합니다. 비워 두면 제한이 없습니다.',
              unit: '초',
            },
          },
        },
        skillsTab: {
          title: '스킬',
          description: '이 에이전트에 권장 가이드로 제공할 전역 스킬을 연결합니다.',
          searchPlaceholder: '스킬 검색',
          loading: '스킬을 불러오는 중...',
          empty: '스킬을 찾을 수 없습니다.',
          actionsSummary: '작업: {{actions}}',
          skillSubtitle: {
            website: '웹사이트: {{website}}',
            appWithName: '앱: {{appName}} ({{appId}})',
            app: '앱: {{appId}}',
            none: '설명 없음',
          },
        },
        publishConfigurator: {
          toggleAriaLabel: '{{title}} 전환',
          freePlan: {
            noticeTitle: '무료 플랜 안내',
            noticeDescription:
              '무료 링크는 주기적으로 변경됩니다. 업그레이드하면 고정 도메인과 더 빠른 프로비저닝을 사용할 수 있습니다.',
            upgradeAction: '플랜 업그레이드',
          },
          visibility: {
            title: '가시성 설정',
            description: '원격 채팅에서 방문자에게 표시할 내용을 설정합니다.',
            publishFirstHint:
              '먼저 게시하면 이 스위치를 사용할 수 있습니다. 변경 사항은 즉시 저장됩니다.',
          },
          preferences: {
            showToolActivity: {
              title: '도구 활동 표시',
              description: '타임라인에 도구 실행 내역을 포함합니다.',
            },
          },
          requireApiKey: {
            title: 'API 키 필수',
            description: '직접 관리하는 키로 원격 채팅 접근을 보호합니다.',
            toggleAriaLabel: 'API 키 요구사항 전환',
          },
          apiKey: {
            title: 'API 키 생성',
            description: '통합 또는 빠른 공유용 범위 키를 만듭니다.',
            generating: '생성 중…',
            generate: '생성',
            copied: '복사됨!',
            savedAsHint: '{{name}} 이름으로 저장되었습니다. 한 번만 표시되므로 지금 보관하세요.',
            keysIncludeTimestamp: '키에는 타임스탬프가 포함되어 이후 회전 또는 폐기가 쉽습니다.',
          },
          warning: {
            title: '경고:',
            description:
              '이 채팅은 제3자 채팅입니다. 생성자를 신뢰하지 않는다면 민감한 정보를 입력하지 마세요.',
          },
        },
        versionHistoryPanel: {
          systemActor: '시스템',
          loadingHistory: '버전 기록을 불러오는 중…',
          compareLabel: '비교',
          toLabel: '대상',
          selectFrom: '기준 버전 선택…',
          selectTo: '대상 버전 선택…',
          selectTwoVersions: '비교할 두 버전을 선택하세요.',
          loadingDelta: '변경사항 불러오는 중…',
          sameVersionNoDifferences: '같은 버전을 비교 중입니다 - 차이가 없습니다.',
          noDifferences: '선택한 버전 간 차이가 없습니다.',
          summary: '변경 — 추가 {{added}}, 삭제 {{removed}}, 수정 {{modified}}',
          oldLabel: '이전',
          newLabel: '새 값',
          empty: {
            currentVersionPrefix: '현재 이 에이전트의 버전은',
            currentVersionValue: 'v1.0',
            nextVersionHint: '도구나 설명을 변경하면 v1.1 버전이 생성됩니다',
          },
          changeDescription: {
            added: '{{field}} 추가',
            removed: '{{field}} 제거',
            modified: '{{field}} 수정',
          },
        },
      },
    },
  },
  hi: {
    translation: {
      agents: {
        toolsTab: {
          settingsAriaLabel: 'टूल एक्सेस सेटिंग्स',
          title: 'टूल एक्सेस',
          description:
            'चुनें कि यह एजेंट कौन-सी क्षमताएँ कॉल कर सकता है और आवश्यक कॉन्टेक्स्ट कॉन्फ़िगर करें।',
          loadingTools: 'उपलब्ध टूल लोड हो रहे हैं…',
          loadError: 'टूल कैटलॉग लोड नहीं हो सका। कृपया थोड़ी देर बाद फिर प्रयास करें।',
          savedSuccess: 'सफलतापूर्वक सेव किया गया।',
          controls: {
            title: 'टूल एक्सेस नियंत्रण',
            description: 'चुनें कि यह एजेंट टूल चलाने से पहले अनुमोदन कैसे मांगे।',
            riskyApproval: {
              title: 'जोखिमपूर्ण टूल के लिए अनुमोदन',
              description:
                'फ़ाइल बदलने, डेटा बाहर भेजने या नए एजेंट चलाने वाले टूल से पहले निष्पादन रोककर मानव निर्णय मांगा जाएगा।',
            },
            askReason: {
              title: 'कारण पूछें',
              description: 'अनुमोदन अनुरोध के साथ एजेंट का स्पष्टीकरण दिखाएँ।',
            },
            timeout: {
              title: 'टूल टाइमआउट',
              description:
                'इस सीमा से अधिक समय लेने वाले टूल को रोकें ताकि सेशन तेज़ बना रहे। खाली छोड़ने पर कोई टाइमआउट नहीं होगा।',
              unit: 'सेकंड',
            },
          },
        },
        skillsTab: {
          title: 'स्किल्स',
          description:
            'इस एजेंट को अनुशंसित मार्गदर्शन के रूप में मिलने वाली ग्लोबल स्किल्स जोड़ें।',
          searchPlaceholder: 'स्किल्स खोजें',
          loading: 'स्किल्स लोड हो रही हैं...',
          empty: 'कोई स्किल नहीं मिली।',
          actionsSummary: 'एक्शन्स: {{actions}}',
          skillSubtitle: {
            website: 'वेबसाइट: {{website}}',
            appWithName: 'ऐप: {{appName}} ({{appId}})',
            app: 'ऐप: {{appId}}',
            none: 'कोई विवरण नहीं',
          },
        },
        publishConfigurator: {
          toggleAriaLabel: '{{title}} टॉगल करें',
          freePlan: {
            noticeTitle: 'फ्री प्लान नोटिस',
            noticeDescription:
              'फ्री लिंक समय-समय पर बदलते रहते हैं। अपग्रेड करके कस्टम डोमेन लॉक करें और तेज़ प्रोविज़निंग पाएँ।',
            upgradeAction: 'प्लान अपग्रेड करें',
          },
          visibility: {
            title: 'विज़िबिलिटी सेटिंग्स',
            description: 'तय करें कि रिमोट चैट अनुभव में विज़िटर क्या देख सकें।',
            publishFirstHint:
              'इन स्विच को अनलॉक करने के लिए पहले पब्लिश करें। अपडेट तुरंत सेव होते हैं।',
          },
          preferences: {
            showToolActivity: {
              title: 'टूल गतिविधि दिखाएँ',
              description: 'टाइमलाइन में टूल निष्पादन शामिल करें।',
            },
          },
          requireApiKey: {
            title: 'API कुंजी आवश्यक',
            description: 'रिमोट चैट को आपकी नियंत्रित कुंजी के पीछे सुरक्षित रखें।',
            toggleAriaLabel: 'API कुंजी आवश्यकता टॉगल करें',
          },
          apiKey: {
            title: 'API कुंजी जनरेट करें',
            description: 'इंटीग्रेशन या तेज़ शेयरिंग के लिए स्कोप्ड कुंजी बनाएँ।',
            generating: 'जनरेट हो रहा है…',
            generate: 'जनरेट करें',
            copied: 'कॉपी हो गया!',
            savedAsHint:
              '{{name}} नाम से सेव किया गया। अभी सुरक्षित रखें—इसे केवल एक बार दिखाया जाता है।',
            keysIncludeTimestamp:
              'कुंजियों में टाइमस्टैम्प होता है ताकि आप बाद में रोटेट या रिवोक कर सकें।',
          },
          warning: {
            title: 'चेतावनी:',
            description:
              'यह एक थर्ड-पार्टी चैट है। जब तक आप निर्माता को न जानते हों, संवेदनशील जानकारी न डालें।',
          },
        },
        versionHistoryPanel: {
          systemActor: 'सिस्टम',
          loadingHistory: 'वर्शन इतिहास लोड हो रहा है…',
          compareLabel: 'तुलना',
          toLabel: 'से',
          selectFrom: 'From चुनें…',
          selectTo: 'To चुनें…',
          selectTwoVersions: 'तुलना के लिए दो वर्शन चुनें।',
          loadingDelta: 'डेल्टा लोड हो रहा है…',
          sameVersionNoDifferences: 'एक ही वर्शन की तुलना हो रही है - कोई अंतर नहीं।',
          noDifferences: 'इन वर्शनों में कोई अंतर नहीं है।',
          summary: 'परिवर्तन — जोड़े गए {{added}}, हटाए गए {{removed}}, संशोधित {{modified}}',
          oldLabel: 'पुराना',
          newLabel: 'नया',
          empty: {
            currentVersionPrefix: 'यह एजेंट वर्तमान में वर्शन पर है',
            currentVersionValue: 'v1.0',
            nextVersionHint: 'टूल या विवरण बदलने पर v1.1 वर्शन बनेगा',
          },
          changeDescription: {
            added: '{{field}} जोड़ा गया',
            removed: '{{field}} हटाया गया',
            modified: '{{field}} संशोधित किया गया',
          },
        },
      },
    },
  },
  es: {
    translation: {
      agents: {
        toolsTab: {
          settingsAriaLabel: 'Configuración de acceso a herramientas',
          title: 'Acceso a herramientas',
          description:
            'Selecciona qué capacidades puede usar este agente y configura el contexto necesario.',
          loadingTools: 'Cargando herramientas disponibles…',
          loadError:
            'No se pudo cargar el catálogo de herramientas. Inténtalo de nuevo en un momento.',
          savedSuccess: 'Guardado correctamente.',
          controls: {
            title: 'Controles de acceso a herramientas',
            description:
              'Elige cómo este agente solicita aprobación antes de ejecutar herramientas.',
            riskyApproval: {
              title: 'Aprobación para herramientas de riesgo',
              description:
                'Pausa la ejecución y solicita una decisión humana antes de ejecutar herramientas que puedan modificar archivos, exfiltrar datos o activar nuevos agentes.',
            },
            askReason: {
              title: 'Pedir una razón',
              description:
                'Muestra la explicación del agente junto a las solicitudes de aprobación.',
            },
            timeout: {
              title: 'Tiempo límite de herramienta',
              description:
                'Cancela las herramientas que se ejecuten más allá de este límite para mantener la sesión ágil. Déjalo vacío para no aplicar límite.',
              unit: 's',
            },
          },
        },
        skillsTab: {
          title: 'Skills',
          description:
            'Adjunta skills globales que este agente debería recibir como guía recomendada.',
          searchPlaceholder: 'Buscar skills',
          loading: 'Cargando skills...',
          empty: 'No se encontraron skills.',
          actionsSummary: 'Acciones: {{actions}}',
          skillSubtitle: {
            website: 'Sitio web: {{website}}',
            appWithName: 'App: {{appName}} ({{appId}})',
            app: 'App: {{appId}}',
            none: 'Sin descripción',
          },
        },
        publishConfigurator: {
          toggleAriaLabel: 'Activar/desactivar {{title}}',
          freePlan: {
            noticeTitle: 'Aviso del plan gratuito',
            noticeDescription:
              'Los enlaces gratuitos rotan ocasionalmente. Mejora tu plan para fijar un dominio personalizado y aprovisionamiento más rápido.',
            upgradeAction: 'Mejorar plan',
          },
          visibility: {
            title: 'Configuración de visibilidad',
            description: 'Decide qué pueden ver los visitantes en la experiencia de chat remoto.',
            publishFirstHint:
              'Publica primero para desbloquear estos interruptores. Los cambios se guardan al instante.',
          },
          preferences: {
            showToolActivity: {
              title: 'Mostrar actividad de herramientas',
              description: 'Incluye ejecuciones de herramientas en la cronología.',
            },
          },
          requireApiKey: {
            title: 'Requerir API key',
            description: 'Protege el chat remoto con una clave que tú controlas.',
            toggleAriaLabel: 'Activar requisito de API key',
          },
          apiKey: {
            title: 'Generar una API key',
            description: 'Crea una clave con alcance para integraciones o compartición rápida.',
            generating: 'Generando…',
            generate: 'Generar',
            copied: '¡Copiado!',
            savedAsHint: 'Guardada como {{name}}. Guárdala ahora: solo la mostramos una vez.',
            keysIncludeTimestamp:
              'Las claves incluyen marca de tiempo para poder rotarlas o revocarlas más tarde.',
          },
          warning: {
            title: 'Advertencia:',
            description:
              'Este es un chat de terceros. Evita introducir información sensible salvo que conozcas al creador.',
          },
        },
        versionHistoryPanel: {
          systemActor: 'sistema',
          loadingHistory: 'Cargando historial de versiones…',
          compareLabel: 'Comparar',
          toLabel: 'con',
          selectFrom: 'Seleccionar desde…',
          selectTo: 'Seleccionar hasta…',
          selectTwoVersions: 'Selecciona dos versiones para comparar.',
          loadingDelta: 'Cargando diferencias…',
          sameVersionNoDifferences: 'Comparando la misma versión - sin diferencias.',
          noDifferences: 'No hay diferencias entre estas versiones.',
          summary: 'Cambios — Añadido {{added}}, Eliminado {{removed}}, Modificado {{modified}}',
          oldLabel: 'Anterior',
          newLabel: 'Nuevo',
          empty: {
            currentVersionPrefix: 'Este agente está actualmente en la versión',
            currentVersionValue: 'v1.0',
            nextVersionHint: 'Al cambiar herramientas o descripción se creará la versión v1.1',
          },
          changeDescription: {
            added: 'Añadido {{field}}',
            removed: 'Eliminado {{field}}',
            modified: 'Modificado {{field}}',
          },
        },
      },
    },
  },
  fr: {
    translation: {
      agents: {
        toolsTab: {
          settingsAriaLabel: 'Paramètres d’accès aux outils',
          title: 'Accès aux outils',
          description:
            'Sélectionnez les capacités que cet agent peut appeler et configurez le contexte requis.',
          loadingTools: 'Chargement des outils disponibles…',
          loadError: 'Impossible de charger le catalogue des outils. Réessayez dans un instant.',
          savedSuccess: 'Enregistré avec succès.',
          controls: {
            title: 'Contrôles d’accès aux outils',
            description:
              'Choisissez comment cet agent demande une approbation avant d’exécuter des outils.',
            riskyApproval: {
              title: 'Approbation pour les outils à risque',
              description:
                'Suspendez l’exécution et demandez une décision humaine avant d’exécuter des outils qui peuvent modifier des fichiers, exfiltrer des données ou déclencher de nouveaux agents.',
            },
            askReason: {
              title: 'Demander une justification',
              description: "Afficher l'explication de l'agent avec les demandes d'approbation.",
            },
            timeout: {
              title: 'Délai d’expiration des outils',
              description:
                'Arrêtez les outils qui dépassent cette limite pour garder une session réactive. Laissez vide pour aucun délai.',
              unit: 's',
            },
          },
        },
        skillsTab: {
          title: 'Skills',
          description:
            'Attachez des skills globaux que cet agent doit recevoir comme guidance recommandée.',
          searchPlaceholder: 'Rechercher des skills',
          loading: 'Chargement des skills...',
          empty: 'Aucune skill trouvée.',
          actionsSummary: 'Actions : {{actions}}',
          skillSubtitle: {
            website: 'Site web : {{website}}',
            appWithName: 'App : {{appName}} ({{appId}})',
            app: 'App : {{appId}}',
            none: 'Aucune description',
          },
        },
        publishConfigurator: {
          toggleAriaLabel: 'Basculer {{title}}',
          freePlan: {
            noticeTitle: 'Avis plan gratuit',
            noticeDescription:
              'Les liens gratuits changent de temps en temps. Passez au plan supérieur pour verrouiller un domaine personnalisé et un provisioning plus rapide.',
            upgradeAction: 'Passer au plan supérieur',
          },
          visibility: {
            title: 'Paramètres de visibilité',
            description: 'Décidez de ce que les visiteurs peuvent voir dans le chat distant.',
            publishFirstHint:
              'Publiez d’abord pour déverrouiller ces options. Les modifications sont enregistrées instantanément.',
          },
          preferences: {
            showToolActivity: {
              title: 'Afficher l’activité des outils',
              description: 'Inclure les exécutions d’outils dans la chronologie.',
            },
          },
          requireApiKey: {
            title: 'Exiger une clé API',
            description: 'Protégez le chat distant avec une clé que vous contrôlez.',
            toggleAriaLabel: 'Basculer l’exigence de clé API',
          },
          apiKey: {
            title: 'Générer une clé API',
            description:
              'Créez une clé à portée limitée pour les intégrations ou le partage rapide.',
            generating: 'Génération…',
            generate: 'Générer',
            copied: 'Copié !',
            savedAsHint:
              'Enregistrée sous {{name}}. Conservez-la maintenant : elle n’est affichée qu’une seule fois.',
            keysIncludeTimestamp:
              'Les clés incluent un horodatage pour faciliter la rotation ou la révocation.',
          },
          warning: {
            title: 'Avertissement :',
            description:
              'Il s’agit d’un chat tiers. Évitez de saisir des informations sensibles sauf si vous connaissez le créateur.',
          },
        },
        versionHistoryPanel: {
          systemActor: 'système',
          loadingHistory: 'Chargement de l’historique des versions…',
          compareLabel: 'Comparer',
          toLabel: 'à',
          selectFrom: 'Sélectionner depuis…',
          selectTo: 'Sélectionner vers…',
          selectTwoVersions: 'Sélectionnez deux versions à comparer.',
          loadingDelta: 'Chargement des écarts…',
          sameVersionNoDifferences: 'Comparaison de la même version - aucune différence.',
          noDifferences: 'Aucune différence entre ces versions.',
          summary: 'Changements — Ajouté {{added}}, Supprimé {{removed}}, Modifié {{modified}}',
          oldLabel: 'Ancien',
          newLabel: 'Nouveau',
          empty: {
            currentVersionPrefix: 'Cet agent est actuellement en version',
            currentVersionValue: 'v1.0',
            nextVersionHint: 'Modifier les outils ou la description créera la version v1.1',
          },
          changeDescription: {
            added: 'Ajouté {{field}}',
            removed: 'Supprimé {{field}}',
            modified: 'Modifié {{field}}',
          },
        },
      },
    },
  },
  de: {
    translation: {
      agents: {
        toolsTab: {
          settingsAriaLabel: 'Tool-Zugriffseinstellungen',
          title: 'Tool-Zugriff',
          description:
            'Wähle die Fähigkeiten aus, die dieser Agent aufrufen darf, und konfiguriere den nötigen Kontext.',
          loadingTools: 'Verfügbare Tools werden geladen…',
          loadError:
            'Der Tool-Katalog konnte nicht geladen werden. Bitte versuche es gleich noch einmal.',
          savedSuccess: 'Erfolgreich gespeichert.',
          controls: {
            title: 'Tool-Zugriffskontrollen',
            description: 'Lege fest, wie dieser Agent vor Tool-Ausführung um Freigabe bittet.',
            riskyApproval: {
              title: 'Freigabe für riskante Tools',
              description:
                'Pausiere die Ausführung und fordere eine menschliche Entscheidung an, bevor Tools laufen, die Dateien ändern, Daten exfiltrieren oder neue Agenten starten könnten.',
            },
            askReason: {
              title: 'Begründung anfordern',
              description: 'Zeige die Erklärung des Agenten zusammen mit Freigabeanfragen an.',
            },
            timeout: {
              title: 'Tool-Timeout',
              description:
                'Beende Tools, die länger als dieses Limit laufen, damit Sessions reaktionsfähig bleiben. Leer lassen für kein Timeout.',
              unit: 'Sek.',
            },
          },
        },
        skillsTab: {
          title: 'Skills',
          description:
            'Hänge globale Skills an, die dieser Agent als empfohlene Guidance erhalten soll.',
          searchPlaceholder: 'Skills suchen',
          loading: 'Skills werden geladen...',
          empty: 'Keine Skills gefunden.',
          actionsSummary: 'Aktionen: {{actions}}',
          skillSubtitle: {
            website: 'Website: {{website}}',
            appWithName: 'App: {{appName}} ({{appId}})',
            app: 'App: {{appId}}',
            none: 'Keine Beschreibung',
          },
        },
        publishConfigurator: {
          toggleAriaLabel: '{{title}} umschalten',
          freePlan: {
            noticeTitle: 'Hinweis zum Free-Plan',
            noticeDescription:
              'Kostenlose Links rotieren gelegentlich. Mit Upgrade erhältst du eine feste Custom-Domain und schnellere Bereitstellung.',
            upgradeAction: 'Plan upgraden',
          },
          visibility: {
            title: 'Sichtbarkeitseinstellungen',
            description: 'Lege fest, was Besucher im Remote-Chat sehen können.',
            publishFirstHint:
              'Veröffentliche zuerst, um diese Schalter zu aktivieren. Änderungen werden sofort gespeichert.',
          },
          preferences: {
            showToolActivity: {
              title: 'Tool-Aktivität anzeigen',
              description: 'Tool-Ausführungen in der Timeline anzeigen.',
            },
          },
          requireApiKey: {
            title: 'API-Key erforderlich',
            description: 'Schütze den Remote-Chat mit einem Schlüssel, den du kontrollierst.',
            toggleAriaLabel: 'API-Key-Pflicht umschalten',
          },
          apiKey: {
            title: 'API-Key generieren',
            description: 'Erstelle einen scoped Key für Integrationen oder schnelles Teilen.',
            generating: 'Wird generiert…',
            generate: 'Generieren',
            copied: 'Kopiert!',
            savedAsHint:
              'Als {{name}} gespeichert. Jetzt sicher ablegen – wird nur einmal angezeigt.',
            keysIncludeTimestamp:
              'Keys enthalten einen Zeitstempel, damit du sie später rotieren oder widerrufen kannst.',
          },
          warning: {
            title: 'Warnung:',
            description:
              'Dies ist ein Drittanbieter-Chat. Gib keine sensiblen Informationen ein, wenn du den Ersteller nicht kennst.',
          },
        },
        versionHistoryPanel: {
          systemActor: 'system',
          loadingHistory: 'Versionsverlauf wird geladen…',
          compareLabel: 'Vergleichen',
          toLabel: 'mit',
          selectFrom: 'Von auswählen…',
          selectTo: 'Bis auswählen…',
          selectTwoVersions: 'Wähle zwei Versionen zum Vergleichen aus.',
          loadingDelta: 'Delta wird geladen…',
          sameVersionNoDifferences: 'Gleiche Version im Vergleich - keine Unterschiede.',
          noDifferences: 'Keine Unterschiede zwischen diesen Versionen.',
          summary:
            'Änderungen — Hinzugefügt {{added}}, Entfernt {{removed}}, Geändert {{modified}}',
          oldLabel: 'Alt',
          newLabel: 'Neu',
          empty: {
            currentVersionPrefix: 'Dieser Agent ist aktuell auf Version',
            currentVersionValue: 'v1.0',
            nextVersionHint: 'Änderungen an Tools oder Beschreibung erzeugen Version v1.1',
          },
          changeDescription: {
            added: '{{field}} hinzugefügt',
            removed: '{{field}} entfernt',
            modified: '{{field}} geändert',
          },
        },
      },
    },
  },
  it: {
    translation: {
      agents: {
        toolsTab: {
          settingsAriaLabel: 'Impostazioni accesso strumenti',
          title: 'Accesso strumenti',
          description:
            'Seleziona le capacità che questo agente può chiamare e configura il contesto richiesto.',
          loadingTools: 'Caricamento strumenti disponibili…',
          loadError: 'Impossibile caricare il catalogo strumenti. Riprova tra poco.',
          savedSuccess: 'Salvato con successo.',
          controls: {
            title: 'Controlli accesso strumenti',
            description:
              'Scegli come questo agente richiede approvazione prima di eseguire strumenti.',
            riskyApproval: {
              title: 'Approvazione per strumenti rischiosi',
              description:
                'Metti in pausa l’esecuzione e richiedi una decisione umana prima di strumenti che possono modificare file, esfiltrare dati o avviare nuovi agenti.',
            },
            askReason: {
              title: 'Richiedi una motivazione',
              description:
                "Mostra la spiegazione dell'agente insieme alle richieste di approvazione.",
            },
            timeout: {
              title: 'Timeout strumento',
              description:
                'Interrompi gli strumenti che superano questo limite per mantenere la sessione reattiva. Lascia vuoto per nessun timeout.',
              unit: 'sec',
            },
          },
        },
        skillsTab: {
          title: 'Skills',
          description:
            'Collega skill globali che questo agente dovrebbe ricevere come guida consigliata.',
          searchPlaceholder: 'Cerca skills',
          loading: 'Caricamento skills...',
          empty: 'Nessuna skill trovata.',
          actionsSummary: 'Azioni: {{actions}}',
          skillSubtitle: {
            website: 'Sito web: {{website}}',
            appWithName: 'App: {{appName}} ({{appId}})',
            app: 'App: {{appId}}',
            none: 'Nessuna descrizione',
          },
        },
        publishConfigurator: {
          toggleAriaLabel: 'Attiva/disattiva {{title}}',
          freePlan: {
            noticeTitle: 'Avviso piano gratuito',
            noticeDescription:
              'I link gratuiti ruotano periodicamente. Fai upgrade per bloccare un dominio personalizzato e ottenere provisioning più rapido.',
            upgradeAction: 'Aggiorna piano',
          },
          visibility: {
            title: 'Impostazioni visibilità',
            description: 'Decidi cosa possono vedere i visitatori nella chat remota.',
            publishFirstHint:
              'Pubblica prima per sbloccare questi interruttori. Gli aggiornamenti vengono salvati subito.',
          },
          preferences: {
            showToolActivity: {
              title: 'Mostra attività strumenti',
              description: 'Includi le esecuzioni degli strumenti nella timeline.',
            },
          },
          requireApiKey: {
            title: 'Richiedi API key',
            description: 'Proteggi la chat remota con una chiave sotto il tuo controllo.',
            toggleAriaLabel: 'Attiva requisito API key',
          },
          apiKey: {
            title: 'Genera una API key',
            description: 'Crea una chiave con scope per integrazioni o condivisione rapida.',
            generating: 'Generazione…',
            generate: 'Genera',
            copied: 'Copiata!',
            savedAsHint:
              'Salvata come {{name}}. Conserva ora la chiave: viene mostrata una sola volta.',
            keysIncludeTimestamp:
              'Le chiavi includono un timestamp così puoi ruotarle o revocarle in seguito.',
          },
          warning: {
            title: 'Attenzione:',
            description:
              'Questa è una chat di terze parti. Evita di inserire informazioni sensibili se non conosci il creatore.',
          },
        },
        versionHistoryPanel: {
          systemActor: 'sistema',
          loadingHistory: 'Caricamento cronologia versioni…',
          compareLabel: 'Confronta',
          toLabel: 'con',
          selectFrom: 'Seleziona da…',
          selectTo: 'Seleziona a…',
          selectTwoVersions: 'Seleziona due versioni da confrontare.',
          loadingDelta: 'Caricamento delta…',
          sameVersionNoDifferences: 'Stai confrontando la stessa versione - nessuna differenza.',
          noDifferences: 'Nessuna differenza tra queste versioni.',
          summary: 'Modifiche — Aggiunte {{added}}, Rimosse {{removed}}, Modificate {{modified}}',
          oldLabel: 'Vecchio',
          newLabel: 'Nuovo',
          empty: {
            currentVersionPrefix: 'Questo agente è attualmente alla versione',
            currentVersionValue: 'v1.0',
            nextVersionHint: 'Modificando strumenti o descrizione verrà creata la versione v1.1',
          },
          changeDescription: {
            added: '{{field}} aggiunto',
            removed: '{{field}} rimosso',
            modified: '{{field}} modificato',
          },
        },
      },
    },
  },
  pt: {
    translation: {
      agents: {
        toolsTab: {
          settingsAriaLabel: 'Configurações de acesso a ferramentas',
          title: 'Acesso a ferramentas',
          description:
            'Selecione quais recursos este agente pode chamar e configure o contexto necessário.',
          loadingTools: 'Carregando ferramentas disponíveis…',
          loadError:
            'Não foi possível carregar o catálogo de ferramentas. Tente novamente em instantes.',
          savedSuccess: 'Salvo com sucesso.',
          controls: {
            title: 'Controles de acesso a ferramentas',
            description: 'Escolha como este agente pede aprovação antes de executar ferramentas.',
            riskyApproval: {
              title: 'Aprovação para ferramentas de risco',
              description:
                'Pause a execução e peça decisão humana antes de ferramentas que possam modificar arquivos, exfiltrar dados ou acionar novos agentes.',
            },
            askReason: {
              title: 'Pedir justificativa',
              description: 'Mostre a explicação do agente junto com os pedidos de aprovação.',
            },
            timeout: {
              title: 'Tempo limite da ferramenta',
              description:
                'Interrompa ferramentas que excedam este limite para manter a sessão responsiva. Deixe em branco para sem limite.',
              unit: 's',
            },
          },
        },
        skillsTab: {
          title: 'Skills',
          description:
            'Anexe skills globais que este agente deve receber como orientação recomendada.',
          searchPlaceholder: 'Buscar skills',
          loading: 'Carregando skills...',
          empty: 'Nenhuma skill encontrada.',
          actionsSummary: 'Ações: {{actions}}',
          skillSubtitle: {
            website: 'Site: {{website}}',
            appWithName: 'App: {{appName}} ({{appId}})',
            app: 'App: {{appId}}',
            none: 'Sem descrição',
          },
        },
        publishConfigurator: {
          toggleAriaLabel: 'Alternar {{title}}',
          freePlan: {
            noticeTitle: 'Aviso do plano gratuito',
            noticeDescription:
              'Links gratuitos mudam ocasionalmente. Faça upgrade para fixar domínio personalizado e provisioning mais rápido.',
            upgradeAction: 'Fazer upgrade do plano',
          },
          visibility: {
            title: 'Configurações de visibilidade',
            description: 'Decida o que os visitantes podem ver na experiência de chat remoto.',
            publishFirstHint:
              'Publique primeiro para desbloquear estes controles. As atualizações salvam na hora.',
          },
          preferences: {
            showToolActivity: {
              title: 'Mostrar atividade de ferramentas',
              description: 'Inclua execuções de ferramentas na linha do tempo.',
            },
          },
          requireApiKey: {
            title: 'Exigir API key',
            description: 'Proteja o chat remoto com uma chave sob seu controle.',
            toggleAriaLabel: 'Alternar exigência de API key',
          },
          apiKey: {
            title: 'Gerar uma API key',
            description: 'Crie uma chave com escopo para integrações ou compartilhamento rápido.',
            generating: 'Gerando…',
            generate: 'Gerar',
            copied: 'Copiado!',
            savedAsHint: 'Salva como {{name}}. Guarde agora — mostramos apenas uma vez.',
            keysIncludeTimestamp:
              'As chaves incluem timestamp para facilitar rotação ou revogação futura.',
          },
          warning: {
            title: 'Aviso:',
            description:
              'Este é um chat de terceiros. Evite inserir informações sensíveis, a menos que conheça o criador.',
          },
        },
        versionHistoryPanel: {
          systemActor: 'sistema',
          loadingHistory: 'Carregando histórico de versões…',
          compareLabel: 'Comparar',
          toLabel: 'com',
          selectFrom: 'Selecionar de…',
          selectTo: 'Selecionar para…',
          selectTwoVersions: 'Selecione duas versões para comparar.',
          loadingDelta: 'Carregando diferenças…',
          sameVersionNoDifferences: 'Comparando a mesma versão - sem diferenças.',
          noDifferences: 'Não há diferenças entre essas versões.',
          summary:
            'Alterações — Adicionadas {{added}}, Removidas {{removed}}, Modificadas {{modified}}',
          oldLabel: 'Antigo',
          newLabel: 'Novo',
          empty: {
            currentVersionPrefix: 'Este agente está atualmente na versão',
            currentVersionValue: 'v1.0',
            nextVersionHint: 'Alterar ferramentas ou descrição criará a versão v1.1',
          },
          changeDescription: {
            added: '{{field}} adicionado',
            removed: '{{field}} removido',
            modified: '{{field}} modificado',
          },
        },
      },
    },
  },
  ru: {
    translation: {
      agents: {
        toolsTab: {
          settingsAriaLabel: 'Настройки доступа к инструментам',
          title: 'Доступ к инструментам',
          description:
            'Выберите возможности, которые этот агент может вызывать, и настройте необходимый контекст.',
          loadingTools: 'Загрузка доступных инструментов…',
          loadError: 'Не удалось загрузить каталог инструментов. Повторите попытку чуть позже.',
          savedSuccess: 'Успешно сохранено.',
          controls: {
            title: 'Контроль доступа к инструментам',
            description:
              'Выберите, как агент должен запрашивать одобрение перед запуском инструментов.',
            riskyApproval: {
              title: 'Одобрение для рискованных инструментов',
              description:
                'Приостановите выполнение и запросите решение человека перед запуском инструментов, которые могут изменять файлы, выводить данные или запускать новых агентов.',
            },
            askReason: {
              title: 'Запрашивать обоснование',
              description: 'Показывать объяснение агента вместе с запросом на одобрение.',
            },
            timeout: {
              title: 'Таймаут инструмента',
              description:
                'Останавливайте инструменты, работающие дольше этого лимита, чтобы сессия оставалась отзывчивой. Оставьте пустым, чтобы отключить таймаут.',
              unit: 'с',
            },
          },
        },
        skillsTab: {
          title: 'Навыки',
          description:
            'Подключите глобальные навыки, которые агент должен получать как рекомендуемые инструкции.',
          searchPlaceholder: 'Поиск навыков',
          loading: 'Загрузка навыков...',
          empty: 'Навыки не найдены.',
          actionsSummary: 'Действия: {{actions}}',
          skillSubtitle: {
            website: 'Сайт: {{website}}',
            appWithName: 'Приложение: {{appName}} ({{appId}})',
            app: 'Приложение: {{appId}}',
            none: 'Без описания',
          },
        },
        publishConfigurator: {
          toggleAriaLabel: 'Переключить {{title}}',
          freePlan: {
            noticeTitle: 'Уведомление о бесплатном плане',
            noticeDescription:
              'Бесплатные ссылки периодически меняются. Обновите план, чтобы закрепить собственный домен и ускорить публикацию.',
            upgradeAction: 'Обновить план',
          },
          visibility: {
            title: 'Настройки видимости',
            description: 'Определите, что посетители увидят в удалённом чате.',
            publishFirstHint:
              'Сначала опубликуйте, чтобы разблокировать эти переключатели. Изменения сохраняются сразу.',
          },
          preferences: {
            showToolActivity: {
              title: 'Показывать активность инструментов',
              description: 'Показывать выполнение инструментов в ленте.',
            },
          },
          requireApiKey: {
            title: 'Требовать API-ключ',
            description: 'Ограничьте удалённый чат ключом под вашим контролем.',
            toggleAriaLabel: 'Переключить требование API-ключа',
          },
          apiKey: {
            title: 'Сгенерировать API-ключ',
            description: 'Создайте ограниченный ключ для интеграций или быстрого обмена.',
            generating: 'Генерация…',
            generate: 'Сгенерировать',
            copied: 'Скопировано!',
            savedAsHint:
              'Сохранено как {{name}}. Сохраните сейчас — полный ключ показывается только один раз.',
            keysIncludeTimestamp:
              'Ключи содержат отметку времени, чтобы их было проще ротировать или отзывать.',
          },
          warning: {
            title: 'Предупреждение:',
            description:
              'Это чат стороннего сервиса. Не вводите чувствительные данные, если не знаете автора.',
          },
        },
        versionHistoryPanel: {
          systemActor: 'система',
          loadingHistory: 'Загрузка истории версий…',
          compareLabel: 'Сравнить',
          toLabel: 'с',
          selectFrom: 'Выбрать от…',
          selectTo: 'Выбрать до…',
          selectTwoVersions: 'Выберите две версии для сравнения.',
          loadingDelta: 'Загрузка различий…',
          sameVersionNoDifferences: 'Сравнивается одна и та же версия - различий нет.',
          noDifferences: 'Между этими версиями нет различий.',
          summary: 'Изменения — Добавлено {{added}}, Удалено {{removed}}, Изменено {{modified}}',
          oldLabel: 'Старое',
          newLabel: 'Новое',
          empty: {
            currentVersionPrefix: 'Сейчас этот агент находится на версии',
            currentVersionValue: 'v1.0',
            nextVersionHint: 'Изменения инструментов или описания создадут версию v1.1',
          },
          changeDescription: {
            added: 'Добавлено {{field}}',
            removed: 'Удалено {{field}}',
            modified: 'Изменено {{field}}',
          },
        },
      },
    },
  },
  pl: {
    translation: {
      agents: {
        toolsTab: {
          settingsAriaLabel: 'Ustawienia dostępu do narzędzi',
          title: 'Dostęp do narzędzi',
          description:
            'Wybierz możliwości, które ten agent może wywoływać, i skonfiguruj wymagany kontekst.',
          loadingTools: 'Ładowanie dostępnych narzędzi…',
          loadError: 'Nie udało się załadować katalogu narzędzi. Spróbuj ponownie za chwilę.',
          savedSuccess: 'Zapisano pomyślnie.',
          controls: {
            title: 'Kontrola dostępu do narzędzi',
            description: 'Wybierz, jak agent ma prosić o akceptację przed uruchomieniem narzędzi.',
            riskyApproval: {
              title: 'Akceptacja dla ryzykownych narzędzi',
              description:
                'Wstrzymaj wykonanie i poproś o decyzję człowieka przed uruchomieniem narzędzi, które mogą modyfikować pliki, wynosić dane lub uruchamiać nowych agentów.',
            },
            askReason: {
              title: 'Wymagaj uzasadnienia',
              description: 'Pokazuj wyjaśnienie agenta razem z prośbą o akceptację.',
            },
            timeout: {
              title: 'Limit czasu narzędzia',
              description:
                'Przerywaj narzędzia działające dłużej niż ten limit, aby sesja była responsywna. Pozostaw puste, aby wyłączyć limit.',
              unit: 's',
            },
          },
        },
        skillsTab: {
          title: 'Umiejętności',
          description:
            'Dołącz globalne umiejętności, które agent ma otrzymywać jako zalecaną wskazówkę.',
          searchPlaceholder: 'Szukaj umiejętności',
          loading: 'Ładowanie umiejętności...',
          empty: 'Nie znaleziono umiejętności.',
          actionsSummary: 'Akcje: {{actions}}',
          skillSubtitle: {
            website: 'Strona: {{website}}',
            appWithName: 'Aplikacja: {{appName}} ({{appId}})',
            app: 'Aplikacja: {{appId}}',
            none: 'Brak opisu',
          },
        },
        publishConfigurator: {
          toggleAriaLabel: 'Przełącz {{title}}',
          freePlan: {
            noticeTitle: 'Informacja o planie darmowym',
            noticeDescription:
              'Darmowe linki rotują okresowo. Ulepsz plan, aby zablokować własną domenę i przyspieszyć udostępnianie.',
            upgradeAction: 'Ulepsz plan',
          },
          visibility: {
            title: 'Ustawienia widoczności',
            description: 'Zdecyduj, co odwiedzający widzą w zdalnym czacie.',
            publishFirstHint:
              'Najpierw opublikuj, aby odblokować te przełączniki. Zmiany zapisują się od razu.',
          },
          preferences: {
            showToolActivity: {
              title: 'Pokaż aktywność narzędzi',
              description: 'Uwzględnij wykonania narzędzi na osi czasu.',
            },
          },
          requireApiKey: {
            title: 'Wymagaj klucza API',
            description: 'Zabezpiecz zdalny czat kluczem, który kontrolujesz.',
            toggleAriaLabel: 'Przełącz wymaganie klucza API',
          },
          apiKey: {
            title: 'Wygeneruj klucz API',
            description:
              'Utwórz klucz o ograniczonym zakresie do integracji lub szybkiego udostępniania.',
            generating: 'Generowanie…',
            generate: 'Generuj',
            copied: 'Skopiowano!',
            savedAsHint:
              'Zapisano jako {{name}}. Zachowaj teraz — pełny klucz pokazujemy tylko raz.',
            keysIncludeTimestamp:
              'Klucze zawierają znacznik czasu, więc łatwo je rotować lub unieważniać.',
          },
          warning: {
            title: 'Ostrzeżenie:',
            description:
              'To czat zewnętrzny. Nie wpisuj danych wrażliwych, jeśli nie znasz twórcy.',
          },
        },
        versionHistoryPanel: {
          systemActor: 'system',
          loadingHistory: 'Ładowanie historii wersji…',
          compareLabel: 'Porównaj',
          toLabel: 'z',
          selectFrom: 'Wybierz od…',
          selectTo: 'Wybierz do…',
          selectTwoVersions: 'Wybierz dwie wersje do porównania.',
          loadingDelta: 'Ładowanie różnic…',
          sameVersionNoDifferences: 'Porównujesz tę samą wersję - brak różnic.',
          noDifferences: 'Brak różnic między tymi wersjami.',
          summary: 'Zmiany — Dodane {{added}}, Usunięte {{removed}}, Zmodyfikowane {{modified}}',
          oldLabel: 'Stare',
          newLabel: 'Nowe',
          empty: {
            currentVersionPrefix: 'Ten agent jest obecnie w wersji',
            currentVersionValue: 'v1.0',
            nextVersionHint: 'Zmiana narzędzi lub opisu utworzy wersję v1.1',
          },
          changeDescription: {
            added: 'Dodano {{field}}',
            removed: 'Usunięto {{field}}',
            modified: 'Zmieniono {{field}}',
          },
        },
      },
    },
  },
  nl: {
    translation: {
      agents: {
        toolsTab: {
          settingsAriaLabel: 'Tooltoegangsinstellingen',
          title: 'Tooltoegang',
          description:
            'Selecteer welke mogelijkheden deze agent mag aanroepen en stel de vereiste context in.',
          loadingTools: 'Beschikbare tools laden…',
          loadError: 'De toolcatalogus kon niet worden geladen. Probeer het zo opnieuw.',
          savedSuccess: 'Succesvol opgeslagen.',
          controls: {
            title: 'Tooltoegangscontrole',
            description:
              'Kies hoe deze agent om goedkeuring vraagt voordat tools worden uitgevoerd.',
            riskyApproval: {
              title: 'Goedkeuring voor risicovolle tools',
              description:
                'Pauzeer uitvoering en vraag een menselijke beslissing voordat tools worden uitgevoerd die bestanden kunnen wijzigen, data kunnen exfiltreren of nieuwe agents kunnen starten.',
            },
            askReason: {
              title: 'Vraag om reden',
              description: 'Toon de uitleg van de agent bij goedkeuringsverzoeken.',
            },
            timeout: {
              title: 'Tool-time-out',
              description:
                'Stop tools die langer draaien dan deze limiet, zodat sessies responsief blijven. Laat leeg voor geen time-out.',
              unit: 'sec',
            },
          },
        },
        skillsTab: {
          title: 'Skills',
          description:
            'Koppel globale skills die deze agent moet ontvangen als aanbevolen guidance.',
          searchPlaceholder: 'Skills zoeken',
          loading: 'Skills laden...',
          empty: 'Geen skills gevonden.',
          actionsSummary: 'Acties: {{actions}}',
          skillSubtitle: {
            website: 'Website: {{website}}',
            appWithName: 'App: {{appName}} ({{appId}})',
            app: 'App: {{appId}}',
            none: 'Geen beschrijving',
          },
        },
        publishConfigurator: {
          toggleAriaLabel: '{{title}} schakelen',
          freePlan: {
            noticeTitle: 'Melding gratis plan',
            noticeDescription:
              'Gratis links wisselen af en toe. Upgrade om een aangepast domein vast te zetten en sneller te provisionen.',
            upgradeAction: 'Plan upgraden',
          },
          visibility: {
            title: 'Zichtbaarheidsinstellingen',
            description: 'Bepaal wat bezoekers kunnen zien in de remote chatervaring.',
            publishFirstHint:
              'Publiceer eerst om deze schakelaars te ontgrendelen. Wijzigingen worden direct opgeslagen.',
          },
          preferences: {
            showToolActivity: {
              title: 'Toolactiviteit tonen',
              description: 'Neem tooluitvoeringen op in de tijdlijn.',
            },
          },
          requireApiKey: {
            title: 'API-sleutel verplicht',
            description: 'Bescherm remote chat met een sleutel die jij beheert.',
            toggleAriaLabel: 'API-sleutelvereiste schakelen',
          },
          apiKey: {
            title: 'Een API-sleutel genereren',
            description: 'Maak een scoped sleutel voor integraties of snel delen.',
            generating: 'Genereren…',
            generate: 'Genereren',
            copied: 'Gekopieerd!',
            savedAsHint: 'Opgeslagen als {{name}}. Sla nu veilig op — we tonen hem maar één keer.',
            keysIncludeTimestamp:
              'Sleutels bevatten een tijdstempel zodat je ze later kunt roteren of intrekken.',
          },
          warning: {
            title: 'Waarschuwing:',
            description:
              'Dit is een chat van derden. Vul geen gevoelige informatie in tenzij je de maker kent.',
          },
        },
        versionHistoryPanel: {
          systemActor: 'systeem',
          loadingHistory: 'Versiegeschiedenis laden…',
          compareLabel: 'Vergelijken',
          toLabel: 'met',
          selectFrom: 'Selecteer van…',
          selectTo: 'Selecteer tot…',
          selectTwoVersions: 'Selecteer twee versies om te vergelijken.',
          loadingDelta: 'Delta laden…',
          sameVersionNoDifferences: 'Dezelfde versie wordt vergeleken - geen verschillen.',
          noDifferences: 'Geen verschillen tussen deze versies.',
          summary:
            'Wijzigingen — Toegevoegd {{added}}, Verwijderd {{removed}}, Gewijzigd {{modified}}',
          oldLabel: 'Oud',
          newLabel: 'Nieuw',
          empty: {
            currentVersionPrefix: 'Deze agent staat momenteel op versie',
            currentVersionValue: 'v1.0',
            nextVersionHint: 'Wijzigingen aan tools of beschrijving maken versie v1.1',
          },
          changeDescription: {
            added: '{{field}} toegevoegd',
            removed: '{{field}} verwijderd',
            modified: '{{field}} gewijzigd',
          },
        },
      },
    },
  },
  yue: {
    translation: {
      agents: {
        toolsTab: {
          settingsAriaLabel: '工具存取設定',
          title: '工具存取',
          description: '揀選呢個智能體可以調用嘅能力，並設定所需內容。',
          loadingTools: '載入可用工具中…',
          loadError: '無法載入工具目錄，請稍後再試。',
          savedSuccess: '已成功儲存。',
          controls: {
            title: '工具存取控制',
            description: '設定智能體喺執行工具前點樣要求批准。',
            riskyApproval: {
              title: '高風險工具批准',
              description:
                '對可能修改檔案、外傳資料或觸發新智能體嘅工具，先暫停執行並要求人工決定。',
            },
            askReason: {
              title: '要求原因',
              description: '喺批准請求中一齊顯示智能體解釋。',
            },
            timeout: {
              title: '工具逾時',
              description: '超過此限制嘅工具會被中止，以保持會話流暢。留空代表唔設逾時。',
              unit: '秒',
            },
          },
        },
        skillsTab: {
          title: '技能',
          description: '附加全域技能，作為建議指引俾呢個智能體使用。',
          searchPlaceholder: '搜尋技能',
          loading: '載入技能中...',
          empty: '搵唔到技能。',
          actionsSummary: '動作：{{actions}}',
          skillSubtitle: {
            website: '網站：{{website}}',
            appWithName: 'App：{{appName}} ({{appId}})',
            app: 'App：{{appId}}',
            none: '冇描述',
          },
        },
        publishConfigurator: {
          toggleAriaLabel: '切換 {{title}}',
          freePlan: {
            noticeTitle: '免費方案提示',
            noticeDescription: '免費連結會不時輪換。升級可鎖定自訂網域同更快部署。',
            upgradeAction: '升級方案',
          },
          visibility: {
            title: '可見度設定',
            description: '決定訪客喺遠端聊天體驗中可以睇到咩內容。',
            publishFirstHint: '請先發佈先可以用呢啲開關。更新會即時儲存。',
          },
          preferences: {
            showToolActivity: {
              title: '顯示工具活動',
              description: '喺時間線中包含工具執行記錄。',
            },
          },
          requireApiKey: {
            title: '需要 API key',
            description: '用你控制嘅 key 保護遠端聊天。',
            toggleAriaLabel: '切換 API key 要求',
          },
          apiKey: {
            title: '產生 API key',
            description: '建立範圍限定 key，用於整合或快速分享。',
            generating: '產生中…',
            generate: '產生',
            copied: '已複製！',
            savedAsHint: '已儲存為 {{name}}。請即刻妥善保存，我哋只會顯示一次。',
            keysIncludeTimestamp: 'Key 會包含時間戳，方便之後輪換或撤銷。',
          },
          warning: {
            title: '警告：',
            description: '呢個係第三方聊天。除非你認識創建者，否則唔好輸入敏感資料。',
          },
        },
        versionHistoryPanel: {
          systemActor: '系統',
          loadingHistory: '載入版本記錄中…',
          compareLabel: '比較',
          toLabel: '到',
          selectFrom: '選擇由…',
          selectTo: '選擇到…',
          selectTwoVersions: '請選擇兩個版本作比較。',
          loadingDelta: '載入差異中…',
          sameVersionNoDifferences: '比較緊同一版本 - 冇差異。',
          noDifferences: '呢兩個版本之間冇差異。',
          summary: '變更 — 新增 {{added}}、移除 {{removed}}、修改 {{modified}}',
          oldLabel: '舊',
          newLabel: '新',
          empty: {
            currentVersionPrefix: '呢個智能體目前版本係',
            currentVersionValue: 'v1.0',
            nextVersionHint: '修改工具或描述後會建立 v1.1 版本',
          },
          changeDescription: {
            added: '新增 {{field}}',
            removed: '移除 {{field}}',
            modified: '修改 {{field}}',
          },
        },
      },
    },
  },
} as const;
