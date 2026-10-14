/**
 * Manual locale additions for setup wizard localization batch 1.
 */

const enSetupWizardBatch1 = {
  translation: {
    setupWizard: {
      dialog: {
        title: 'System Setup',
        back: 'Back',
        checking: 'Checking…',
        finishSetup: 'Finish setup',
        continue: 'Continue',
      },
      steps: {
        chromeJsFallback: {
          title: 'Enable AppleScript with JavaScript',
          subtitle: 'Fallback path for macOS when extension install is unavailable.',
          imageAlt: 'Chrome Developer menu showing Allow JavaScript from Apple Events option',
          waitingForToggle: 'Waiting for toggle…',
          openSetup: 'Open setup in Chrome',
          refreshStatus: 'Refresh status',
          status: {
            chromeNotDetected: 'Chrome is not detected on this machine.',
            enabled: 'JavaScript from Apple Events is enabled.',
            disabled: 'JavaScript from Apple Events is currently disabled.',
          },
          instructions: {
            step1: 'Click "Open setup in Chrome".',
            step2: 'In Chrome, open View and then Developer.',
            step3: 'Enable "Allow JavaScript from Apple Events".',
            step4: 'Return here and refresh status.',
          },
        },
        chromeExtension: {
          title: 'Browser extension',
          subtitle: 'Complete these two steps, then use Verify setup or continue below.',
          enableFallback: 'I cannot install the extension',
          imageAlt: 'Browser extension details page with Allow user scripts toggle',
          status: {
            ready: 'Browser extension setup looks complete.',
            incomplete: 'Browser extension setup is incomplete.',
          },
          download: {
            title: '1. Download browser extension',
            description: 'Install from the Chrome Web Store.',
          },
          userScripts: {
            title: '2. Enable user scripts',
            descriptionPrefix: 'Open extension details and enable',
            allowUserScripts: 'Allow user scripts',
          },
          actions: {
            open: 'Open',
            copyLink: 'Copy link',
            verifySetup: 'Verify setup',
            showScreenshot: 'Show screenshot',
          },
        },
        desktopPermissions: {
          title: 'Desktop permissions (macOS)',
          subtitle: 'Grant these once so Aglit can automate desktop workflows reliably.',
          completion: {
            ready: 'All required desktop permissions are granted.',
            incomplete:
              'Setup is incomplete until Accessibility and Screen Recording are both granted.',
          },
          status: {
            granted: 'Granted',
            notRequested: 'Not requested',
            restrictedByPolicy: 'Restricted by macOS policy',
            denied: 'Denied',
            unknown: 'Unknown',
          },
          accessibility: {
            title: 'Accessibility',
            description: 'Needed to click, type, and inspect native app UI.',
            detail:
              'Open System Settings > Privacy & Security > Accessibility and enable "Aglit AI".',
            requestLabel: 'Open accessibility settings',
          },
          screenRecording: {
            title: 'Screen Recording',
            description:
              'Needed to read the screen for screenshots, context, and visual validation.',
            detail: 'Grant "Aglit AI" in System Settings > Privacy & Security > Screen Recording.',
            requestLabel: 'Request screen recording',
          },
          actions: {
            working: 'Working...',
            recheckPermissions: 'Re-check permissions',
          },
          recheckHint: 'If macOS just granted access, re-check here before continuing.',
        },
        anywhereAccessMobile: {
          title: 'Download Anywhere Access mobile app',
          subtitle: 'Optional. Install on iOS or Android, or press {{advanceLabel}} to skip.',
          markedComplete: 'Marked complete.',
          actions: {
            openIos: 'Open iOS App Store',
            openAndroid: 'Open Google Play',
          },
        },
        enterpriseExtensionMaintenance: {
          title: 'Enterprise extension maintenance',
          subtitle: 'Optional tools for managed environments and unpacked extension workflows.',
          bullets: {
            unpackedSetup: 'Unpacked setup for enterprise environments.',
            reconnectOffline: 'Reconnect when extension is installed but offline.',
            reloadUpdates: 'Reload to apply bundled extension updates.',
          },
          actions: {
            downloading: 'Downloading…',
            downloadBundle: 'Download extension bundle',
            openExtensions: 'Open chrome://extensions',
            copyExtensions: 'Copy chrome://extensions',
            openDetails: 'Open extension details',
            copyDetails: 'Copy details link',
            refreshStatus: 'Refresh status',
          },
        },
        smartSummons: {
          title: 'Preferences',
          subtitle: 'Choose how autonomous smart summons should be.',
          wakeWord: {
            title: 'Wake Word',
            description: 'Allow wake words to start a new session.',
          },
          toolApproval: {
            title: 'Tool Approval',
            description:
              'Read-only mode allows file viewing without prompts and may expose sensitive local files to the LLM/provider.',
          },
          agentLearning: {
            title: 'Agent Learning',
            description: 'Let completed sessions generate learning proposals.',
          },
          options: {
            on: 'On',
            off: 'Off',
            readOnly: 'Read-only',
            askAlways: 'Ask Always',
          },
        },
        providerSelection: {
          title: 'Select your LLM provider',
          subtitle:
            'Choose the provider you want to use for chat. You can change this any time in Settings and per session.',
          providerLabel: 'Provider',
          apiKeySupportNote:
            'Gemini, Claude, Codex, and Qwen also support API keys. Configure API keys in the Settings dialog after initial setup.',
          providerDescriptions: {
            gemini: 'Free to start. Upgrading can unlock higher quotas.',
            claude: 'Requires a paid subscription.',
            codex: 'Free to use with quotas.',
            qwen: 'Free to use with quotas.',
            copilot: 'Free to use with quotas.',
            ollama: 'Runs locally on your machine.',
            default: 'Configure this provider in settings.',
          },
        },
        providerQuickStart: {
          connectTitle: 'Connect {{provider}}',
          actions: {
            launching: 'Launching…',
            retryLaunch: "Didn't launch? Click to retry",
          },
          description: {
            requiresAuth:
              "We're starting {{provider}} login in the background. Complete the auth flow, then come back here and continue.",
            noAuthRequired:
              "{{provider}} does not require CLI login. Press Continue when you're ready.",
            settingsHint: 'You can change chat and vision models anytime in Settings → System.',
          },
          status: {
            ready: '{{provider}} is configured and ready.',
            incompleteAuth:
              '{{provider}} setup is incomplete. Complete sign-in, then press Continue.',
            incompleteNoAuth:
              '{{provider}} is selected but not saved yet. Press Continue to apply this provider.',
          },
        },
      },
    },
  },
} as const;

export const manualLocalizationSetupWizardBatch1 = {
  'en-us': enSetupWizardBatch1,
  'en-gb': enSetupWizardBatch1,
  zh: {
    translation: {
      setupWizard: {
        dialog: {
          title: '系统设置',
          back: '返回',
          checking: '检查中…',
          finishSetup: '完成设置',
          continue: '继续',
        },
        steps: {
          chromeJsFallback: {
            title: '启用 AppleScript JavaScript 支持',
            subtitle: '当扩展安装不可用时的 macOS 备用路径。',
            imageAlt: 'Chrome 开发者菜单，显示“允许来自 Apple Events 的 JavaScript”选项',
            waitingForToggle: '等待开关生效…',
            openSetup: '在 Chrome 中打开设置',
            refreshStatus: '刷新状态',
            status: {
              chromeNotDetected: '此设备未检测到 Chrome。',
              enabled: '已启用来自 Apple Events 的 JavaScript。',
              disabled: '来自 Apple Events 的 JavaScript 当前未启用。',
            },
            instructions: {
              step1: '点击“在 Chrome 中打开设置”。',
              step2: '在 Chrome 中打开“查看”然后“开发者”。',
              step3: '启用“允许来自 Apple Events 的 JavaScript”。',
              step4: '返回此处并刷新状态。',
            },
          },
          chromeExtension: {
            title: '浏览器扩展',
            subtitle: '先完成这两个步骤，然后点击“验证设置”或继续。',
            enableFallback: '我无法安装扩展',
            imageAlt: '浏览器扩展详情页，显示“允许用户脚本”开关',
            status: {
              ready: '浏览器扩展设置已完成。',
              incomplete: '浏览器扩展设置尚未完成。',
            },
            download: {
              title: '1. 下载浏览器扩展',
              description: '从 Chrome 网上应用店安装。',
            },
            userScripts: {
              title: '2. 启用用户脚本',
              descriptionPrefix: '打开扩展详情并启用',
              allowUserScripts: '允许用户脚本',
            },
            actions: {
              open: '打开',
              copyLink: '复制链接',
              verifySetup: '验证设置',
              showScreenshot: '查看截图',
            },
          },
          desktopPermissions: {
            title: '桌面权限（macOS）',
            subtitle: '一次性授予以下权限，Aglit 才能稳定执行桌面自动化。',
            completion: {
              ready: '所有必需的桌面权限都已授予。',
              incomplete: '在“辅助功能”和“屏幕录制”都授予前，设置不会完成。',
            },
            status: {
              granted: '已授予',
              notRequested: '未请求',
              restrictedByPolicy: '受 macOS 策略限制',
              denied: '已拒绝',
              unknown: '未知',
            },
            accessibility: {
              title: '辅助功能',
              description: '用于点击、输入并读取原生应用界面。',
              detail: '打开 系统设置 > 隐私与安全性 > 辅助功能，并启用“Aglit AI”。',
              requestLabel: '打开辅助功能设置',
            },
            screenRecording: {
              title: '屏幕录制',
              description: '用于截图、上下文读取和视觉校验。',
              detail: '在 系统设置 > 隐私与安全性 > 屏幕录制 中允许“Aglit AI”。',
              requestLabel: '请求屏幕录制权限',
            },
            actions: {
              working: '处理中...',
              recheckPermissions: '重新检查权限',
            },
            recheckHint: '如果刚刚授予权限，请在继续前在此重新检查。',
          },
          anywhereAccessMobile: {
            title: '下载 Anywhere Access 移动应用',
            subtitle: '可选。安装 iOS 或 Android 应用，或点击 {{advanceLabel}} 跳过。',
            markedComplete: '已标记完成。',
            actions: {
              openIos: '打开 iOS App Store',
              openAndroid: '打开 Google Play',
            },
          },
          enterpriseExtensionMaintenance: {
            title: '企业扩展维护',
            subtitle: '面向受管环境和解压扩展流程的可选工具。',
            bullets: {
              unpackedSetup: '面向企业环境的解压扩展安装。',
              reconnectOffline: '扩展已安装但离线时重新连接。',
              reloadUpdates: '重新加载以应用打包扩展更新。',
            },
            actions: {
              downloading: '下载中…',
              downloadBundle: '下载扩展包',
              openExtensions: '打开 chrome://extensions',
              copyExtensions: '复制 chrome://extensions',
              openDetails: '打开扩展详情',
              copyDetails: '复制详情链接',
              refreshStatus: '刷新状态',
            },
          },
          smartSummons: {
            title: '偏好设置',
            subtitle: '选择 Smart Summons 的自动化程度。',
            wakeWord: {
              title: '唤醒词',
              description: '允许通过唤醒词启动新会话。',
            },
            toolApproval: {
              title: '工具审批',
              description: '只读模式允许无提示查看文件，并可能将本地敏感文件暴露给 LLM/提供商。',
            },
            agentLearning: {
              title: '智能体学习',
              description: '让已完成会话生成学习提案。',
            },
            options: {
              on: '开启',
              off: '关闭',
              readOnly: '只读',
              askAlways: '始终询问',
            },
          },
          providerSelection: {
            title: '选择你的 LLM 提供商',
            subtitle: '选择用于聊天的提供商。你可在设置中或每个会话中随时修改。',
            providerLabel: '提供商',
            apiKeySupportNote:
              'Gemini、Claude、Codex 和 Qwen 也支持 API Key。完成初始设置后可在设置中配置。',
            providerDescriptions: {
              gemini: '可免费开始。升级可解锁更高配额。',
              claude: '需要付费订阅。',
              codex: '需要付费订阅。',
              qwen: '可免费使用。',
              ollama: '在你的本地设备上运行。',
              default: '请在设置中配置此提供商。',
            },
          },
          providerQuickStart: {
            connectTitle: '连接 {{provider}}',
            actions: {
              launching: '启动中…',
              retryLaunch: '没有启动？点击重试',
            },
            description: {
              requiresAuth: '我们正在后台启动 {{provider}} 登录。完成认证后返回这里继续。',
              noAuthRequired: '{{provider}} 不需要 CLI 登录。准备好后点击继续。',
              settingsHint: '你可以随时在 设置 → 系统 中更改聊天和视觉模型。',
            },
            status: {
              ready: '{{provider}} 已配置并可用。',
              incompleteAuth: '{{provider}} 设置未完成。请先登录，然后点击继续。',
              incompleteNoAuth: '{{provider}} 已选择但尚未保存。点击继续以应用该提供商。',
            },
          },
        },
      },
    },
  },
  ja: {
    translation: {
      setupWizard: {
        dialog: {
          title: 'システム設定',
          back: '戻る',
          checking: '確認中…',
          finishSetup: '設定を完了',
          continue: '続行',
        },
        steps: {
          chromeJsFallback: {
            title: 'AppleScript で JavaScript を有効化',
            subtitle: '拡張機能をインストールできない場合の macOS 向け代替手順です。',
            imageAlt: 'Chrome の開発者メニューで「Allow JavaScript from Apple Events」を表示',
            waitingForToggle: '切り替え待機中…',
            openSetup: 'Chrome で設定を開く',
            refreshStatus: '状態を更新',
            status: {
              chromeNotDetected: 'この端末では Chrome が検出されません。',
              enabled: 'Apple Events からの JavaScript は有効です。',
              disabled: 'Apple Events からの JavaScript は現在無効です。',
            },
            instructions: {
              step1: '「Chrome で設定を開く」をクリックします。',
              step2: 'Chrome で「表示」→「開発者」を開きます。',
              step3: '「Allow JavaScript from Apple Events」を有効にします。',
              step4: 'ここに戻って状態を更新します。',
            },
          },
          chromeExtension: {
            title: 'ブラウザ拡張機能',
            subtitle: 'この 2 手順を完了してから、「設定を確認」または下へ進んでください。',
            enableFallback: '拡張機能をインストールできません',
            imageAlt: '拡張機能詳細ページの「Allow user scripts」トグル',
            status: {
              ready: 'ブラウザ拡張機能の設定は完了しています。',
              incomplete: 'ブラウザ拡張機能の設定が未完了です。',
            },
            download: {
              title: '1. 拡張機能をダウンロード',
              description: 'Chrome ウェブストアからインストールします。',
            },
            userScripts: {
              title: '2. ユーザースクリプトを有効化',
              descriptionPrefix: '拡張機能の詳細を開いて',
              allowUserScripts: 'Allow user scripts',
            },
            actions: {
              open: '開く',
              copyLink: 'リンクをコピー',
              verifySetup: '設定を確認',
              showScreenshot: 'スクリーンショットを表示',
            },
          },
          desktopPermissions: {
            title: 'デスクトップ権限（macOS）',
            subtitle: 'Aglit が安定して自動化を行えるよう、最初に一度だけ権限を付与します。',
            completion: {
              ready: '必要なデスクトップ権限はすべて付与されています。',
              incomplete: 'アクセシビリティと画面収録の両方が付与されるまで未完了です。',
            },
            status: {
              granted: '許可済み',
              notRequested: '未要求',
              restrictedByPolicy: 'macOS ポリシーにより制限',
              denied: '拒否',
              unknown: '不明',
            },
            accessibility: {
              title: 'アクセシビリティ',
              description: 'クリック・入力・ネイティブ UI の把握に必要です。',
              detail:
                'システム設定 > プライバシーとセキュリティ > アクセシビリティ を開き、「Aglit AI」を有効化してください。',
              requestLabel: 'アクセシビリティ設定を開く',
            },
            screenRecording: {
              title: '画面収録',
              description: 'スクリーンショット、文脈把握、視覚検証に必要です。',
              detail:
                'システム設定 > プライバシーとセキュリティ > 画面収録 で「Aglit AI」を許可してください。',
              requestLabel: '画面収録を要求',
            },
            actions: {
              working: '処理中...',
              recheckPermissions: '権限を再確認',
            },
            recheckHint: 'macOS で許可直後の場合は、続行前にここで再確認してください。',
          },
          anywhereAccessMobile: {
            title: 'Anywhere Access モバイルアプリをダウンロード',
            subtitle:
              '任意です。iOS または Android にインストールするか、{{advanceLabel}} を押してスキップできます。',
            markedComplete: '完了として記録しました。',
            actions: {
              openIos: 'iOS App Store を開く',
              openAndroid: 'Google Play を開く',
            },
          },
          enterpriseExtensionMaintenance: {
            title: 'エンタープライズ拡張機能メンテナンス',
            subtitle: '管理環境や展開済み拡張機能運用向けのオプションツールです。',
            bullets: {
              unpackedSetup: '企業環境向けの非パッケージ設定。',
              reconnectOffline: '拡張機能がインストール済みだがオフラインの場合に再接続。',
              reloadUpdates: '同梱拡張機能の更新を反映するため再読み込み。',
            },
            actions: {
              downloading: 'ダウンロード中…',
              downloadBundle: '拡張機能バンドルをダウンロード',
              openExtensions: 'chrome://extensions を開く',
              copyExtensions: 'chrome://extensions をコピー',
              openDetails: '拡張機能の詳細を開く',
              copyDetails: '詳細リンクをコピー',
              refreshStatus: '状態を更新',
            },
          },
          smartSummons: {
            title: '設定',
            subtitle: 'Smart Summons の自律性を選択します。',
            wakeWord: {
              title: 'ウェイクワード',
              description: 'ウェイクワードで新しいセッションを開始できるようにします。',
            },
            toolApproval: {
              title: 'ツール承認',
              description:
                '読み取り専用モードでは確認なしでファイル閲覧が可能になり、機密ファイルが LLM/プロバイダに露出する可能性があります。',
            },
            agentLearning: {
              title: 'エージェント学習',
              description: '完了したセッションから学習提案を生成します。',
            },
            options: {
              on: 'オン',
              off: 'オフ',
              readOnly: '読み取り専用',
              askAlways: '毎回確認',
            },
          },
          providerSelection: {
            title: 'LLM プロバイダを選択',
            subtitle:
              'チャットで使うプロバイダを選択してください。設定画面や各セッションでいつでも変更できます。',
            providerLabel: 'プロバイダ',
            apiKeySupportNote:
              'Gemini、Claude、Codex、Qwen は API キーにも対応しています。初期設定後に設定画面で構成できます。',
            providerDescriptions: {
              gemini: '無料で開始できます。アップグレードで上位クォータを利用可能。',
              claude: '有料サブスクリプションが必要です。',
              codex: '有料サブスクリプションが必要です。',
              qwen: '無料で利用できます。',
              ollama: 'ローカル環境で実行します。',
              default: 'このプロバイダは設定画面で構成してください。',
            },
          },
          providerQuickStart: {
            connectTitle: '{{provider}} に接続',
            actions: {
              launching: '起動中…',
              retryLaunch: '起動しませんか？クリックして再試行',
            },
            description: {
              requiresAuth:
                '{{provider}} のログインをバックグラウンドで開始しています。認証を完了してから戻って続行してください。',
              noAuthRequired:
                '{{provider}} は CLI ログインが不要です。準備ができたら続行を押してください。',
              settingsHint: 'チャット/ビジョンモデルは 設定 → システム でいつでも変更できます。',
            },
            status: {
              ready: '{{provider}} は設定済みで利用可能です。',
              incompleteAuth: '{{provider}} の設定が未完了です。サインイン後に続行してください。',
              incompleteNoAuth:
                '{{provider}} は選択済みですが未保存です。続行を押してこのプロバイダを適用してください。',
            },
          },
        },
      },
    },
  },
  ko: {
    translation: {
      setupWizard: {
        dialog: {
          title: '시스템 설정',
          back: '뒤로',
          checking: '확인 중…',
          finishSetup: '설정 완료',
          continue: '계속',
        },
        steps: {
          chromeJsFallback: {
            title: 'AppleScript용 JavaScript 활성화',
            subtitle: '확장 프로그램 설치가 불가능할 때 사용하는 macOS 대체 경로입니다.',
            imageAlt: 'Allow JavaScript from Apple Events 옵션이 보이는 Chrome 개발자 메뉴',
            waitingForToggle: '토글 대기 중…',
            openSetup: 'Chrome에서 설정 열기',
            refreshStatus: '상태 새로고침',
            status: {
              chromeNotDetected: '이 기기에서 Chrome이 감지되지 않았습니다.',
              enabled: 'Apple Events의 JavaScript가 활성화되었습니다.',
              disabled: 'Apple Events의 JavaScript가 현재 비활성화되어 있습니다.',
            },
            instructions: {
              step1: '"Chrome에서 설정 열기"를 클릭하세요.',
              step2: 'Chrome에서 보기 > 개발자를 여세요.',
              step3: '"Allow JavaScript from Apple Events"를 켜세요.',
              step4: '여기로 돌아와 상태를 새로고침하세요.',
            },
          },
          chromeExtension: {
            title: '브라우저 확장 프로그램',
            subtitle: '아래 두 단계를 완료한 뒤 설정 확인을 누르거나 계속 진행하세요.',
            enableFallback: '확장 프로그램을 설치할 수 없습니다',
            imageAlt: 'Allow user scripts 토글이 있는 확장 프로그램 상세 페이지',
            status: {
              ready: '브라우저 확장 설정이 완료되었습니다.',
              incomplete: '브라우저 확장 설정이 완료되지 않았습니다.',
            },
            download: {
              title: '1. 브라우저 확장 다운로드',
              description: 'Chrome 웹 스토어에서 설치하세요.',
            },
            userScripts: {
              title: '2. 사용자 스크립트 활성화',
              descriptionPrefix: '확장 프로그램 상세를 열고',
              allowUserScripts: 'Allow user scripts',
            },
            actions: {
              open: '열기',
              copyLink: '링크 복사',
              verifySetup: '설정 확인',
              showScreenshot: '스크린샷 보기',
            },
          },
          desktopPermissions: {
            title: '데스크톱 권한 (macOS)',
            subtitle: 'Aglit이 안정적으로 자동화하도록 처음 한 번 권한을 부여하세요.',
            completion: {
              ready: '필수 데스크톱 권한이 모두 부여되었습니다.',
              incomplete: '손쉬운 사용과 화면 기록 권한이 모두 필요합니다.',
            },
            status: {
              granted: '허용됨',
              notRequested: '요청 안 함',
              restrictedByPolicy: 'macOS 정책으로 제한됨',
              denied: '거부됨',
              unknown: '알 수 없음',
            },
            accessibility: {
              title: '손쉬운 사용',
              description: '클릭, 입력, 네이티브 앱 UI 확인에 필요합니다.',
              detail:
                '시스템 설정 > 개인정보 보호 및 보안 > 손쉬운 사용에서 "Aglit AI"를 허용하세요.',
              requestLabel: '손쉬운 사용 설정 열기',
            },
            screenRecording: {
              title: '화면 기록',
              description: '스크린샷, 컨텍스트 읽기, 시각 검증에 필요합니다.',
              detail:
                '시스템 설정 > 개인정보 보호 및 보안 > 화면 기록에서 "Aglit AI"를 허용하세요.',
              requestLabel: '화면 기록 요청',
            },
            actions: {
              working: '처리 중...',
              recheckPermissions: '권한 다시 확인',
            },
            recheckHint: 'macOS에서 방금 허용했다면 계속하기 전에 여기서 다시 확인하세요.',
          },
          anywhereAccessMobile: {
            title: 'Anywhere Access 모바일 앱 다운로드',
            subtitle:
              '선택 사항입니다. iOS/Android에 설치하거나 {{advanceLabel}}로 건너뛸 수 있습니다.',
            markedComplete: '완료로 표시되었습니다.',
            actions: {
              openIos: 'iOS App Store 열기',
              openAndroid: 'Google Play 열기',
            },
          },
          enterpriseExtensionMaintenance: {
            title: '엔터프라이즈 확장 유지보수',
            subtitle: '관리형 환경과 언팩 확장 워크플로우를 위한 선택 도구입니다.',
            bullets: {
              unpackedSetup: '엔터프라이즈 환경용 언팩 설치.',
              reconnectOffline: '확장이 설치됐지만 오프라인일 때 재연결.',
              reloadUpdates: '번들 확장 업데이트 적용을 위해 다시 로드.',
            },
            actions: {
              downloading: '다운로드 중…',
              downloadBundle: '확장 번들 다운로드',
              openExtensions: 'chrome://extensions 열기',
              copyExtensions: 'chrome://extensions 복사',
              openDetails: '확장 상세 열기',
              copyDetails: '상세 링크 복사',
              refreshStatus: '상태 새로고침',
            },
          },
          smartSummons: {
            title: '환경설정',
            subtitle: 'Smart Summons의 자동화 수준을 선택하세요.',
            wakeWord: {
              title: '웨이크 워드',
              description: '웨이크 워드로 새 세션을 시작할 수 있습니다.',
            },
            toolApproval: {
              title: '도구 승인',
              description:
                '읽기 전용 모드는 확인 없이 파일을 볼 수 있으며 민감한 로컬 파일이 LLM/제공자에 노출될 수 있습니다.',
            },
            agentLearning: {
              title: '에이전트 학습',
              description: '완료된 세션에서 학습 제안을 생성합니다.',
            },
            options: {
              on: '켜기',
              off: '끄기',
              readOnly: '읽기 전용',
              askAlways: '항상 확인',
            },
          },
          providerSelection: {
            title: 'LLM 제공자 선택',
            subtitle:
              '채팅에 사용할 제공자를 선택하세요. 설정이나 세션별로 언제든 변경할 수 있습니다.',
            providerLabel: '제공자',
            apiKeySupportNote:
              'Gemini, Claude, Codex, Qwen은 API 키도 지원합니다. 초기 설정 후 설정에서 구성하세요.',
            providerDescriptions: {
              gemini: '무료로 시작할 수 있으며 업그레이드 시 더 높은 할당량을 사용할 수 있습니다.',
              claude: '유료 구독이 필요합니다.',
              codex: '유료 구독이 필요합니다.',
              qwen: '무료로 사용할 수 있습니다.',
              ollama: '내 컴퓨터에서 로컬로 실행됩니다.',
              default: '설정에서 이 제공자를 구성하세요.',
            },
          },
          providerQuickStart: {
            connectTitle: '{{provider}} 연결',
            actions: {
              launching: '실행 중…',
              retryLaunch: '실행되지 않나요? 클릭해 다시 시도',
            },
            description: {
              requiresAuth:
                '{{provider}} 로그인을 백그라운드에서 시작하고 있습니다. 인증을 완료한 뒤 돌아와 계속하세요.',
              noAuthRequired:
                '{{provider}}는 CLI 로그인이 필요 없습니다. 준비되면 계속을 누르세요.',
              settingsHint: '채팅/비전 모델은 설정 → 시스템에서 언제든 변경할 수 있습니다.',
            },
            status: {
              ready: '{{provider}}가 구성되어 사용할 수 있습니다.',
              incompleteAuth: '{{provider}} 설정이 미완료입니다. 로그인 후 계속하세요.',
              incompleteNoAuth:
                '{{provider}}가 선택되었지만 아직 저장되지 않았습니다. 계속을 눌러 적용하세요.',
            },
          },
        },
      },
    },
  },
  hi: {
    translation: {
      setupWizard: {
        dialog: {
          title: 'सिस्टम सेटअप',
          back: 'वापस',
          checking: 'जांच हो रही है…',
          finishSetup: 'सेटअप पूरा करें',
          continue: 'जारी रखें',
        },
        steps: {
          chromeJsFallback: {
            title: 'AppleScript के साथ JavaScript सक्षम करें',
            subtitle: 'जब एक्सटेंशन इंस्टॉल उपलब्ध न हो, तब macOS के लिए वैकल्पिक तरीका।',
            imageAlt:
              'Chrome डेवलपर मेनू जिसमें Allow JavaScript from Apple Events विकल्प दिख रहा है',
            waitingForToggle: 'टॉगल का इंतज़ार…',
            openSetup: 'Chrome में सेटअप खोलें',
            refreshStatus: 'स्थिति रीफ़्रेश करें',
            status: {
              chromeNotDetected: 'इस मशीन पर Chrome नहीं मिला।',
              enabled: 'Apple Events से JavaScript सक्षम है।',
              disabled: 'Apple Events से JavaScript अभी अक्षम है।',
            },
            instructions: {
              step1: '“Chrome में सेटअप खोलें” पर क्लिक करें।',
              step2: 'Chrome में View और फिर Developer खोलें।',
              step3: '“Allow JavaScript from Apple Events” सक्षम करें।',
              step4: 'यहाँ वापस आएँ और स्थिति रीफ़्रेश करें।',
            },
          },
          chromeExtension: {
            title: 'ब्राउज़र एक्सटेंशन',
            subtitle: 'ये दो चरण पूरे करें, फिर Verify setup दबाएँ या नीचे जारी रखें।',
            enableFallback: 'मैं एक्सटेंशन इंस्टॉल नहीं कर सकता/सकती',
            imageAlt: 'Allow user scripts टॉगल वाला एक्सटेंशन विवरण पेज',
            status: {
              ready: 'ब्राउज़र एक्सटेंशन सेटअप पूरा है।',
              incomplete: 'ब्राउज़र एक्सटेंशन सेटअप अधूरा है।',
            },
            download: {
              title: '1. ब्राउज़र एक्सटेंशन डाउनलोड करें',
              description: 'Chrome Web Store से इंस्टॉल करें।',
            },
            userScripts: {
              title: '2. यूज़र स्क्रिप्ट सक्षम करें',
              descriptionPrefix: 'एक्सटेंशन विवरण खोलें और',
              allowUserScripts: 'Allow user scripts',
            },
            actions: {
              open: 'खोलें',
              copyLink: 'लिंक कॉपी करें',
              verifySetup: 'सेटअप सत्यापित करें',
              showScreenshot: 'स्क्रीनशॉट दिखाएँ',
            },
          },
          desktopPermissions: {
            title: 'डेस्कटॉप अनुमतियाँ (macOS)',
            subtitle: 'Aglit को भरोसेमंद तरीके से ऑटोमेशन चलाने के लिए इन्हें एक बार अनुमति दें।',
            completion: {
              ready: 'सभी आवश्यक डेस्कटॉप अनुमतियाँ मिल गई हैं।',
              incomplete: 'Accessibility और Screen Recording दोनों मिलने तक सेटअप अधूरा रहेगा।',
            },
            status: {
              granted: 'अनुमोदित',
              notRequested: 'अनुरोध नहीं किया गया',
              restrictedByPolicy: 'macOS नीति द्वारा प्रतिबंधित',
              denied: 'अस्वीकृत',
              unknown: 'अज्ञात',
            },
            accessibility: {
              title: 'Accessibility',
              description: 'क्लिक, टाइप और नेटिव ऐप UI देखने के लिए आवश्यक।',
              detail:
                'System Settings > Privacy & Security > Accessibility खोलें और "Aglit AI" सक्षम करें।',
              requestLabel: 'Accessibility सेटिंग्स खोलें',
            },
            screenRecording: {
              title: 'Screen Recording',
              description: 'स्क्रीनशॉट, संदर्भ और दृश्य सत्यापन के लिए आवश्यक।',
              detail:
                'System Settings > Privacy & Security > Screen Recording में "Aglit AI" को अनुमति दें।',
              requestLabel: 'Screen recording का अनुरोध करें',
            },
            actions: {
              working: 'काम हो रहा है...',
              recheckPermissions: 'अनुमतियाँ फिर से जांचें',
            },
            recheckHint: 'यदि macOS ने अभी अनुमति दी है, तो आगे बढ़ने से पहले यहाँ फिर जांच लें।',
          },
          anywhereAccessMobile: {
            title: 'Anywhere Access मोबाइल ऐप डाउनलोड करें',
            subtitle: 'वैकल्पिक। iOS/Android पर इंस्टॉल करें या {{advanceLabel}} दबाकर छोड़ दें।',
            markedComplete: 'पूर्ण के रूप में चिह्नित।',
            actions: {
              openIos: 'iOS App Store खोलें',
              openAndroid: 'Google Play खोलें',
            },
          },
          enterpriseExtensionMaintenance: {
            title: 'एंटरप्राइज़ एक्सटेंशन मेंटेनेंस',
            subtitle: 'मैनेज्ड वातावरण और unpacked extension workflows के लिए वैकल्पिक टूल।',
            bullets: {
              unpackedSetup: 'एंटरप्राइज़ वातावरण के लिए अनपैक्ड सेटअप।',
              reconnectOffline: 'एक्सटेंशन इंस्टॉल हो लेकिन ऑफ़लाइन हो तो पुन: कनेक्ट करें।',
              reloadUpdates: 'बंडल्ड एक्सटेंशन अपडेट लागू करने के लिए रीलोड करें।',
            },
            actions: {
              downloading: 'डाउनलोड हो रहा है…',
              downloadBundle: 'एक्सटेंशन बंडल डाउनलोड करें',
              openExtensions: 'chrome://extensions खोलें',
              copyExtensions: 'chrome://extensions कॉपी करें',
              openDetails: 'एक्सटेंशन विवरण खोलें',
              copyDetails: 'विवरण लिंक कॉपी करें',
              refreshStatus: 'स्थिति रीफ़्रेश करें',
            },
          },
          smartSummons: {
            title: 'पसंद',
            subtitle: 'चुनें कि Smart Summons कितना स्वायत्त होना चाहिए।',
            wakeWord: {
              title: 'Wake Word',
              description: 'Wake words से नया सत्र शुरू करने दें।',
            },
            toolApproval: {
              title: 'टूल अनुमोदन',
              description:
                'Read-only मोड बिना प्रॉम्प्ट फ़ाइल देखने देता है और संवेदनशील स्थानीय फ़ाइलें LLM/प्रदाता तक जा सकती हैं।',
            },
            agentLearning: {
              title: 'एजेंट लर्निंग',
              description: 'पूर्ण सत्रों से लर्निंग प्रस्ताव उत्पन्न करें।',
            },
            options: {
              on: 'चालू',
              off: 'बंद',
              readOnly: 'केवल-पठन',
              askAlways: 'हमेशा पूछें',
            },
          },
          providerSelection: {
            title: 'अपना LLM प्रदाता चुनें',
            subtitle: 'चैट के लिए प्रदाता चुनें। इसे सेटिंग्स और प्रति सत्र कभी भी बदल सकते हैं।',
            providerLabel: 'प्रदाता',
            apiKeySupportNote:
              'Gemini, Claude, Codex और Qwen API keys भी सपोर्ट करते हैं। प्रारंभिक सेटअप के बाद सेटिंग्स में कॉन्फ़िगर करें।',
            providerDescriptions: {
              gemini: 'फ्री में शुरू करें। अपग्रेड से अधिक quota मिल सकता है।',
              claude: 'पेड सब्सक्रिप्शन आवश्यक है।',
              codex: 'पेड सब्सक्रिप्शन आवश्यक है।',
              qwen: 'फ्री उपयोग उपलब्ध है।',
              ollama: 'आपकी मशीन पर लोकली चलता है।',
              default: 'इस प्रदाता को सेटिंग्स में कॉन्फ़िगर करें।',
            },
          },
          providerQuickStart: {
            connectTitle: '{{provider}} से कनेक्ट करें',
            actions: {
              launching: 'लॉन्च हो रहा है…',
              retryLaunch: 'लॉन्च नहीं हुआ? दोबारा कोशिश करें',
            },
            description: {
              requiresAuth:
                'हम बैकग्राउंड में {{provider}} लॉगिन शुरू कर रहे हैं। ऑथ पूरा करें, फिर वापस आकर जारी रखें।',
              noAuthRequired:
                '{{provider}} को CLI लॉगिन की जरूरत नहीं है। तैयार हों तो जारी रखें दबाएँ।',
              settingsHint: 'आप चैट और विज़न मॉडल कभी भी Settings → System में बदल सकते हैं।',
            },
            status: {
              ready: '{{provider}} कॉन्फ़िगर है और तैयार है।',
              incompleteAuth:
                '{{provider}} सेटअप अधूरा है। साइन-इन पूरा करें, फिर जारी रखें दबाएँ।',
              incompleteNoAuth:
                '{{provider}} चुना गया है लेकिन अभी सेव नहीं हुआ। लागू करने के लिए जारी रखें दबाएँ।',
            },
          },
        },
      },
    },
  },
  es: {
    translation: {
      setupWizard: {
        dialog: {
          title: 'Configuración del sistema',
          back: 'Atrás',
          checking: 'Comprobando…',
          finishSetup: 'Finalizar configuración',
          continue: 'Continuar',
        },
        steps: {
          chromeJsFallback: {
            title: 'Habilitar AppleScript con JavaScript',
            subtitle: 'Ruta alternativa en macOS cuando no se puede instalar la extensión.',
            imageAlt:
              'Menú de desarrollador de Chrome con la opción Allow JavaScript from Apple Events',
            waitingForToggle: 'Esperando el cambio…',
            openSetup: 'Abrir configuración en Chrome',
            refreshStatus: 'Actualizar estado',
            status: {
              chromeNotDetected: 'No se detectó Chrome en esta máquina.',
              enabled: 'JavaScript from Apple Events está habilitado.',
              disabled: 'JavaScript from Apple Events está deshabilitado actualmente.',
            },
            instructions: {
              step1: 'Haz clic en "Abrir configuración en Chrome".',
              step2: 'En Chrome, abre Ver y luego Desarrollador.',
              step3: 'Habilita "Allow JavaScript from Apple Events".',
              step4: 'Vuelve aquí y actualiza el estado.',
            },
          },
          chromeExtension: {
            title: 'Extensión del navegador',
            subtitle: 'Completa estos dos pasos y luego usa Verificar configuración o continúa.',
            enableFallback: 'No puedo instalar la extensión',
            imageAlt: 'Página de detalles de la extensión con el interruptor Allow user scripts',
            status: {
              ready: 'La configuración de la extensión parece completa.',
              incomplete: 'La configuración de la extensión está incompleta.',
            },
            download: {
              title: '1. Descargar la extensión',
              description: 'Instálala desde Chrome Web Store.',
            },
            userScripts: {
              title: '2. Habilitar scripts de usuario',
              descriptionPrefix: 'Abre los detalles de la extensión y activa',
              allowUserScripts: 'Allow user scripts',
            },
            actions: {
              open: 'Abrir',
              copyLink: 'Copiar enlace',
              verifySetup: 'Verificar configuración',
              showScreenshot: 'Mostrar captura',
            },
          },
          desktopPermissions: {
            title: 'Permisos de escritorio (macOS)',
            subtitle: 'Concédelos una vez para que Aglit pueda automatizar con fiabilidad.',
            completion: {
              ready: 'Todos los permisos requeridos están concedidos.',
              incomplete:
                'La configuración no se completa hasta conceder Accesibilidad y Grabación de pantalla.',
            },
            status: {
              granted: 'Concedido',
              notRequested: 'No solicitado',
              restrictedByPolicy: 'Restringido por política de macOS',
              denied: 'Denegado',
              unknown: 'Desconocido',
            },
            accessibility: {
              title: 'Accesibilidad',
              description: 'Necesario para hacer clic, escribir e inspeccionar la UI nativa.',
              detail:
                'Abre Configuración del sistema > Privacidad y seguridad > Accesibilidad y habilita "Aglit AI".',
              requestLabel: 'Abrir ajustes de accesibilidad',
            },
            screenRecording: {
              title: 'Grabación de pantalla',
              description: 'Necesario para capturas, contexto y validación visual.',
              detail:
                'Concede "Aglit AI" en Configuración del sistema > Privacidad y seguridad > Grabación de pantalla.',
              requestLabel: 'Solicitar grabación de pantalla',
            },
            actions: {
              working: 'Procesando...',
              recheckPermissions: 'Volver a comprobar permisos',
            },
            recheckHint:
              'Si macOS acaba de conceder acceso, vuelve a comprobar aquí antes de continuar.',
          },
          anywhereAccessMobile: {
            title: 'Descargar app móvil Anywhere Access',
            subtitle: 'Opcional. Instala en iOS o Android, o pulsa {{advanceLabel}} para omitir.',
            markedComplete: 'Marcado como completado.',
            actions: {
              openIos: 'Abrir iOS App Store',
              openAndroid: 'Abrir Google Play',
            },
          },
          enterpriseExtensionMaintenance: {
            title: 'Mantenimiento de extensión empresarial',
            subtitle: 'Herramientas opcionales para entornos gestionados y flujos unpacked.',
            bullets: {
              unpackedSetup: 'Configuración unpacked para entornos empresariales.',
              reconnectOffline: 'Reconectar cuando la extensión está instalada pero desconectada.',
              reloadUpdates: 'Recargar para aplicar actualizaciones de la extensión incluida.',
            },
            actions: {
              downloading: 'Descargando…',
              downloadBundle: 'Descargar paquete de extensión',
              openExtensions: 'Abrir chrome://extensions',
              copyExtensions: 'Copiar chrome://extensions',
              openDetails: 'Abrir detalles de la extensión',
              copyDetails: 'Copiar enlace de detalles',
              refreshStatus: 'Actualizar estado',
            },
          },
          smartSummons: {
            title: 'Preferencias',
            subtitle: 'Elige qué tan autónomo debe ser Smart Summons.',
            wakeWord: {
              title: 'Palabra de activación',
              description: 'Permitir iniciar una nueva sesión con palabra de activación.',
            },
            toolApproval: {
              title: 'Aprobación de herramientas',
              description:
                'El modo de solo lectura permite ver archivos sin confirmación y podría exponer archivos locales sensibles al LLM/proveedor.',
            },
            agentLearning: {
              title: 'Aprendizaje del agente',
              description: 'Permite generar propuestas de aprendizaje desde sesiones completadas.',
            },
            options: {
              on: 'Activado',
              off: 'Desactivado',
              readOnly: 'Solo lectura',
              askAlways: 'Preguntar siempre',
            },
          },
          providerSelection: {
            title: 'Selecciona tu proveedor LLM',
            subtitle:
              'Elige el proveedor para chat. Puedes cambiarlo en cualquier momento en Ajustes y por sesión.',
            providerLabel: 'Proveedor',
            apiKeySupportNote:
              'Gemini, Claude, Codex y Qwen también admiten API keys. Configúralas en Ajustes tras la configuración inicial.',
            providerDescriptions: {
              gemini: 'Gratis para empezar. Al actualizar puedes desbloquear cuotas más altas.',
              claude: 'Requiere suscripción de pago.',
              codex: 'Requiere suscripción de pago.',
              qwen: 'Gratis para usar.',
              ollama: 'Se ejecuta localmente en tu equipo.',
              default: 'Configura este proveedor en Ajustes.',
            },
          },
          providerQuickStart: {
            connectTitle: 'Conectar {{provider}}',
            actions: {
              launching: 'Iniciando…',
              retryLaunch: '¿No se abrió? Haz clic para reintentar',
            },
            description: {
              requiresAuth:
                'Estamos iniciando el login de {{provider}} en segundo plano. Completa la autenticación y vuelve para continuar.',
              noAuthRequired:
                '{{provider}} no requiere inicio de sesión por CLI. Pulsa Continuar cuando estés listo.',
              settingsHint: 'Puedes cambiar los modelos de chat y visión en Ajustes → Sistema.',
            },
            status: {
              ready: '{{provider}} está configurado y listo.',
              incompleteAuth:
                'La configuración de {{provider}} está incompleta. Completa el inicio de sesión y pulsa Continuar.',
              incompleteNoAuth:
                '{{provider}} está seleccionado pero aún no guardado. Pulsa Continuar para aplicarlo.',
            },
          },
        },
      },
    },
  },
  fr: {
    translation: {
      setupWizard: {
        dialog: {
          title: 'Configuration du système',
          back: 'Retour',
          checking: 'Vérification…',
          finishSetup: 'Terminer la configuration',
          continue: 'Continuer',
        },
        steps: {
          chromeJsFallback: {
            title: 'Activer AppleScript avec JavaScript',
            subtitle:
              'Chemin de secours macOS quand l’installation de l’extension est indisponible.',
            imageAlt:
              'Menu développeur Chrome affichant l’option Allow JavaScript from Apple Events',
            waitingForToggle: 'En attente du basculement…',
            openSetup: 'Ouvrir la configuration dans Chrome',
            refreshStatus: 'Actualiser le statut',
            status: {
              chromeNotDetected: 'Chrome n’est pas détecté sur cette machine.',
              enabled: 'JavaScript from Apple Events est activé.',
              disabled: 'JavaScript from Apple Events est actuellement désactivé.',
            },
            instructions: {
              step1: 'Cliquez sur « Ouvrir la configuration dans Chrome ».',
              step2: 'Dans Chrome, ouvrez Affichage puis Développeur.',
              step3: 'Activez « Allow JavaScript from Apple Events ».',
              step4: 'Revenez ici et actualisez le statut.',
            },
          },
          chromeExtension: {
            title: 'Extension de navigateur',
            subtitle:
              'Terminez ces deux étapes, puis utilisez Vérifier la configuration ou continuez.',
            enableFallback: 'Je ne peux pas installer l’extension',
            imageAlt: 'Page de détails de l’extension avec le bouton Allow user scripts',
            status: {
              ready: 'La configuration de l’extension semble terminée.',
              incomplete: 'La configuration de l’extension est incomplète.',
            },
            download: {
              title: '1. Télécharger l’extension',
              description: 'Installez-la depuis le Chrome Web Store.',
            },
            userScripts: {
              title: '2. Activer les scripts utilisateur',
              descriptionPrefix: 'Ouvrez les détails de l’extension et activez',
              allowUserScripts: 'Allow user scripts',
            },
            actions: {
              open: 'Ouvrir',
              copyLink: 'Copier le lien',
              verifySetup: 'Vérifier la configuration',
              showScreenshot: 'Afficher la capture',
            },
          },
          desktopPermissions: {
            title: 'Autorisations bureau (macOS)',
            subtitle: 'Accordez-les une fois pour que Aglit automatise de façon fiable.',
            completion: {
              ready: 'Toutes les autorisations requises sont accordées.',
              incomplete:
                'La configuration reste incomplète tant qu’Accessibilité et Enregistrement d’écran ne sont pas accordés.',
            },
            status: {
              granted: 'Accordé',
              notRequested: 'Non demandé',
              restrictedByPolicy: 'Restreint par la politique macOS',
              denied: 'Refusé',
              unknown: 'Inconnu',
            },
            accessibility: {
              title: 'Accessibilité',
              description: 'Nécessaire pour cliquer, saisir et inspecter l’UI native.',
              detail:
                'Ouvrez Réglages Système > Confidentialité et sécurité > Accessibilité puis activez « Aglit AI ».',
              requestLabel: 'Ouvrir les réglages Accessibilité',
            },
            screenRecording: {
              title: 'Enregistrement d’écran',
              description: 'Nécessaire pour captures, contexte et validation visuelle.',
              detail:
                'Autorisez « Aglit AI » dans Réglages Système > Confidentialité et sécurité > Enregistrement d’écran.',
              requestLabel: 'Demander l’enregistrement d’écran',
            },
            actions: {
              working: 'Traitement...',
              recheckPermissions: 'Revérifier les autorisations',
            },
            recheckHint: 'Si macOS vient d’accorder l’accès, revérifiez ici avant de continuer.',
          },
          anywhereAccessMobile: {
            title: 'Télécharger l’app mobile Anywhere Access',
            subtitle:
              'Optionnel. Installez sur iOS ou Android, ou appuyez sur {{advanceLabel}} pour ignorer.',
            markedComplete: 'Marqué comme terminé.',
            actions: {
              openIos: 'Ouvrir l’iOS App Store',
              openAndroid: 'Ouvrir Google Play',
            },
          },
          enterpriseExtensionMaintenance: {
            title: 'Maintenance extension entreprise',
            subtitle:
              'Outils optionnels pour environnements gérés et workflows d’extensions décompressées.',
            bullets: {
              unpackedSetup: 'Configuration décompressée pour environnements entreprise.',
              reconnectOffline: 'Reconnecter quand l’extension est installée mais hors ligne.',
              reloadUpdates: 'Recharger pour appliquer les mises à jour intégrées.',
            },
            actions: {
              downloading: 'Téléchargement…',
              downloadBundle: 'Télécharger le bundle de l’extension',
              openExtensions: 'Ouvrir chrome://extensions',
              copyExtensions: 'Copier chrome://extensions',
              openDetails: 'Ouvrir les détails de l’extension',
              copyDetails: 'Copier le lien de détails',
              refreshStatus: 'Actualiser le statut',
            },
          },
          smartSummons: {
            title: 'Préférences',
            subtitle: 'Choisissez le niveau d’autonomie de Smart Summons.',
            wakeWord: {
              title: 'Mot d’activation',
              description: 'Autoriser un nouveau session via mot d’activation.',
            },
            toolApproval: {
              title: 'Approbation des outils',
              description:
                'Le mode lecture seule permet d’ouvrir des fichiers sans invite et peut exposer des fichiers sensibles au LLM/fournisseur.',
            },
            agentLearning: {
              title: 'Apprentissage de l’agent',
              description: 'Permettre la génération de propositions d’apprentissage.',
            },
            options: {
              on: 'Activé',
              off: 'Désactivé',
              readOnly: 'Lecture seule',
              askAlways: 'Toujours demander',
            },
          },
          providerSelection: {
            title: 'Sélectionnez votre fournisseur LLM',
            subtitle:
              'Choisissez le fournisseur pour le chat. Vous pouvez le changer à tout moment dans Réglages et par session.',
            providerLabel: 'Fournisseur',
            apiKeySupportNote:
              'Gemini, Claude, Codex et Qwen prennent aussi en charge les clés API. Configurez-les dans les Réglages après l’installation initiale.',
            providerDescriptions: {
              gemini:
                'Gratuit pour démarrer. Une mise à niveau peut débloquer des quotas plus élevés.',
              claude: 'Nécessite un abonnement payant.',
              codex: 'Nécessite un abonnement payant.',
              qwen: 'Utilisation gratuite.',
              ollama: 'S’exécute localement sur votre machine.',
              default: 'Configurez ce fournisseur dans les Réglages.',
            },
          },
          providerQuickStart: {
            connectTitle: 'Connecter {{provider}}',
            actions: {
              launching: 'Lancement…',
              retryLaunch: 'Pas lancé ? Cliquez pour réessayer',
            },
            description: {
              requiresAuth:
                'Nous lançons la connexion {{provider}} en arrière-plan. Terminez l’authentification puis revenez ici.',
              noAuthRequired:
                '{{provider}} ne nécessite pas de connexion CLI. Appuyez sur Continuer quand vous êtes prêt.',
              settingsHint:
                'Vous pouvez changer les modèles chat/vision à tout moment dans Réglages → Système.',
            },
            status: {
              ready: '{{provider}} est configuré et prêt.',
              incompleteAuth:
                'La configuration de {{provider}} est incomplète. Terminez la connexion puis appuyez sur Continuer.',
              incompleteNoAuth:
                '{{provider}} est sélectionné mais pas encore enregistré. Appuyez sur Continuer pour l’appliquer.',
            },
          },
        },
      },
    },
  },
  de: {
    translation: {
      setupWizard: {
        dialog: {
          title: 'Systemeinrichtung',
          back: 'Zurück',
          checking: 'Wird geprüft…',
          finishSetup: 'Einrichtung abschließen',
          continue: 'Weiter',
        },
        steps: {
          chromeJsFallback: {
            title: 'AppleScript mit JavaScript aktivieren',
            subtitle:
              'Fallback-Pfad für macOS, wenn die Erweiterung nicht installiert werden kann.',
            imageAlt: 'Chrome-Entwicklermenü mit der Option Allow JavaScript from Apple Events',
            waitingForToggle: 'Warte auf Umschalten…',
            openSetup: 'Setup in Chrome öffnen',
            refreshStatus: 'Status aktualisieren',
            status: {
              chromeNotDetected: 'Chrome wurde auf diesem Gerät nicht erkannt.',
              enabled: 'JavaScript from Apple Events ist aktiviert.',
              disabled: 'JavaScript from Apple Events ist derzeit deaktiviert.',
            },
            instructions: {
              step1: 'Klicke auf „Setup in Chrome öffnen“.',
              step2: 'Öffne in Chrome „Darstellung“ und dann „Entwickler“.',
              step3: 'Aktiviere „Allow JavaScript from Apple Events“.',
              step4: 'Kehre hierher zurück und aktualisiere den Status.',
            },
          },
          chromeExtension: {
            title: 'Browser-Erweiterung',
            subtitle:
              'Schließe diese zwei Schritte ab und nutze dann Setup prüfen oder fahre fort.',
            enableFallback: 'Ich kann die Erweiterung nicht installieren',
            imageAlt: 'Erweiterungsdetails mit dem Schalter Allow user scripts',
            status: {
              ready: 'Die Erweiterungs-Einrichtung sieht vollständig aus.',
              incomplete: 'Die Erweiterungs-Einrichtung ist unvollständig.',
            },
            download: {
              title: '1. Browser-Erweiterung herunterladen',
              description: 'Im Chrome Web Store installieren.',
            },
            userScripts: {
              title: '2. Userskripte aktivieren',
              descriptionPrefix: 'Öffne die Erweiterungsdetails und aktiviere',
              allowUserScripts: 'Allow user scripts',
            },
            actions: {
              open: 'Öffnen',
              copyLink: 'Link kopieren',
              verifySetup: 'Setup prüfen',
              showScreenshot: 'Screenshot anzeigen',
            },
          },
          desktopPermissions: {
            title: 'Desktop-Berechtigungen (macOS)',
            subtitle:
              'Einmal erteilen, damit Aglit Desktop-Workflows zuverlässig automatisieren kann.',
            completion: {
              ready: 'Alle erforderlichen Desktop-Berechtigungen sind erteilt.',
              incomplete:
                'Das Setup ist erst vollständig, wenn Bedienungshilfen und Bildschirmaufnahme erteilt sind.',
            },
            status: {
              granted: 'Erteilt',
              notRequested: 'Nicht angefordert',
              restrictedByPolicy: 'Durch macOS-Richtlinie eingeschränkt',
              denied: 'Abgelehnt',
              unknown: 'Unbekannt',
            },
            accessibility: {
              title: 'Bedienungshilfen',
              description: 'Erforderlich zum Klicken, Tippen und Prüfen nativer App-UI.',
              detail:
                'Öffne Systemeinstellungen > Datenschutz & Sicherheit > Bedienungshilfen und aktiviere „Aglit AI“.',
              requestLabel: 'Bedienungshilfen öffnen',
            },
            screenRecording: {
              title: 'Bildschirmaufnahme',
              description: 'Erforderlich für Screenshots, Kontext und visuelle Validierung.',
              detail:
                'Erlaube „Aglit AI“ unter Systemeinstellungen > Datenschutz & Sicherheit > Bildschirmaufnahme.',
              requestLabel: 'Bildschirmaufnahme anfordern',
            },
            actions: {
              working: 'Wird ausgeführt...',
              recheckPermissions: 'Berechtigungen erneut prüfen',
            },
            recheckHint:
              'Wenn macOS den Zugriff gerade erteilt hat, prüfe hier erneut, bevor du fortfährst.',
          },
          anywhereAccessMobile: {
            title: 'Anywhere Access Mobile App herunterladen',
            subtitle:
              'Optional. Auf iOS oder Android installieren oder {{advanceLabel}} drücken, um zu überspringen.',
            markedComplete: 'Als erledigt markiert.',
            actions: {
              openIos: 'iOS App Store öffnen',
              openAndroid: 'Google Play öffnen',
            },
          },
          enterpriseExtensionMaintenance: {
            title: 'Enterprise-Erweiterungswartung',
            subtitle: 'Optionale Tools für verwaltete Umgebungen und unpacked Workflows.',
            bullets: {
              unpackedSetup: 'Unpacked-Setup für Enterprise-Umgebungen.',
              reconnectOffline: 'Neu verbinden, wenn die Erweiterung installiert aber offline ist.',
              reloadUpdates: 'Neu laden, um gebündelte Erweiterungsupdates anzuwenden.',
            },
            actions: {
              downloading: 'Lädt herunter…',
              downloadBundle: 'Erweiterungsbundle herunterladen',
              openExtensions: 'chrome://extensions öffnen',
              copyExtensions: 'chrome://extensions kopieren',
              openDetails: 'Erweiterungsdetails öffnen',
              copyDetails: 'Details-Link kopieren',
              refreshStatus: 'Status aktualisieren',
            },
          },
          smartSummons: {
            title: 'Einstellungen',
            subtitle: 'Wähle, wie autonom Smart Summons sein soll.',
            wakeWord: {
              title: 'Wake Word',
              description: 'Wake Words dürfen eine neue Sitzung starten.',
            },
            toolApproval: {
              title: 'Tool-Genehmigung',
              description:
                'Im Nur-Lesen-Modus können Dateien ohne Rückfrage angesehen werden; sensible lokale Dateien könnten an LLM/Provider gelangen.',
            },
            agentLearning: {
              title: 'Agent-Lernen',
              description: 'Abgeschlossene Sitzungen dürfen Lernvorschläge erzeugen.',
            },
            options: {
              on: 'Ein',
              off: 'Aus',
              readOnly: 'Nur lesen',
              askAlways: 'Immer fragen',
            },
          },
          providerSelection: {
            title: 'LLM-Provider auswählen',
            subtitle:
              'Wähle den Provider für Chat. Du kannst ihn jederzeit in den Einstellungen und pro Sitzung ändern.',
            providerLabel: 'Provider',
            apiKeySupportNote:
              'Gemini, Claude, Codex und Qwen unterstützen auch API-Keys. Konfiguriere sie nach dem Setup in den Einstellungen.',
            providerDescriptions: {
              gemini: 'Kostenlos starten. Ein Upgrade kann höhere Kontingente freischalten.',
              claude: 'Erfordert ein kostenpflichtiges Abonnement.',
              codex: 'Erfordert ein kostenpflichtiges Abonnement.',
              qwen: 'Kostenlos nutzbar.',
              ollama: 'Läuft lokal auf deinem Rechner.',
              default: 'Diesen Provider in den Einstellungen konfigurieren.',
            },
          },
          providerQuickStart: {
            connectTitle: '{{provider}} verbinden',
            actions: {
              launching: 'Wird gestartet…',
              retryLaunch: 'Nicht gestartet? Klicke zum Wiederholen',
            },
            description: {
              requiresAuth:
                'Wir starten den {{provider}}-Login im Hintergrund. Authentifizierung abschließen und dann hier fortfahren.',
              noAuthRequired:
                '{{provider}} benötigt keinen CLI-Login. Drücke Weiter, wenn du bereit bist.',
              settingsHint:
                'Chat- und Vision-Modelle kannst du jederzeit unter Einstellungen → System ändern.',
            },
            status: {
              ready: '{{provider}} ist konfiguriert und bereit.',
              incompleteAuth:
                '{{provider}} ist noch nicht vollständig eingerichtet. Anmeldung abschließen und dann Weiter drücken.',
              incompleteNoAuth:
                '{{provider}} ist ausgewählt, aber noch nicht gespeichert. Drücke Weiter, um ihn anzuwenden.',
            },
          },
        },
      },
    },
  },
  it: {
    translation: {
      setupWizard: {
        dialog: {
          title: 'Configurazione sistema',
          back: 'Indietro',
          checking: 'Verifica in corso…',
          finishSetup: 'Completa configurazione',
          continue: 'Continua',
        },
        steps: {
          chromeJsFallback: {
            title: 'Abilita AppleScript con JavaScript',
            subtitle:
              'Percorso alternativo su macOS quando l’installazione estensione non è disponibile.',
            imageAlt: 'Menu sviluppatore Chrome con opzione Allow JavaScript from Apple Events',
            waitingForToggle: 'In attesa del toggle…',
            openSetup: 'Apri configurazione in Chrome',
            refreshStatus: 'Aggiorna stato',
            status: {
              chromeNotDetected: 'Chrome non è rilevato su questa macchina.',
              enabled: 'JavaScript from Apple Events è abilitato.',
              disabled: 'JavaScript from Apple Events è attualmente disabilitato.',
            },
            instructions: {
              step1: 'Fai clic su "Apri configurazione in Chrome".',
              step2: 'In Chrome apri Vista e poi Sviluppatore.',
              step3: 'Abilita "Allow JavaScript from Apple Events".',
              step4: 'Torna qui e aggiorna lo stato.',
            },
          },
          chromeExtension: {
            title: 'Estensione browser',
            subtitle: 'Completa questi due passaggi, poi usa Verifica configurazione o continua.',
            enableFallback: 'Non riesco a installare l’estensione',
            imageAlt: 'Pagina dettagli estensione con toggle Allow user scripts',
            status: {
              ready: 'La configurazione dell’estensione sembra completa.',
              incomplete: 'La configurazione dell’estensione è incompleta.',
            },
            download: {
              title: '1. Scarica estensione browser',
              description: 'Installa dal Chrome Web Store.',
            },
            userScripts: {
              title: '2. Abilita user scripts',
              descriptionPrefix: 'Apri i dettagli estensione e abilita',
              allowUserScripts: 'Allow user scripts',
            },
            actions: {
              open: 'Apri',
              copyLink: 'Copia link',
              verifySetup: 'Verifica configurazione',
              showScreenshot: 'Mostra screenshot',
            },
          },
          desktopPermissions: {
            title: 'Permessi desktop (macOS)',
            subtitle:
              'Concedili una volta per consentire ad Aglit di automatizzare in modo affidabile.',
            completion: {
              ready: 'Tutti i permessi desktop richiesti sono concessi.',
              incomplete:
                'La configurazione è incompleta finché Accessibilità e Registrazione schermo non sono entrambe concesse.',
            },
            status: {
              granted: 'Concesso',
              notRequested: 'Non richiesto',
              restrictedByPolicy: 'Limitato da policy macOS',
              denied: 'Negato',
              unknown: 'Sconosciuto',
            },
            accessibility: {
              title: 'Accessibilità',
              description: 'Necessario per cliccare, digitare e ispezionare UI native.',
              detail:
                'Apri Impostazioni di Sistema > Privacy e sicurezza > Accessibilità e abilita "Aglit AI".',
              requestLabel: 'Apri impostazioni accessibilità',
            },
            screenRecording: {
              title: 'Registrazione schermo',
              description: 'Necessario per screenshot, contesto e validazione visiva.',
              detail:
                'Concedi "Aglit AI" in Impostazioni di Sistema > Privacy e sicurezza > Registrazione schermo.',
              requestLabel: 'Richiedi registrazione schermo',
            },
            actions: {
              working: 'Operazione in corso...',
              recheckPermissions: 'Ricontrolla permessi',
            },
            recheckHint:
              'Se macOS ha appena concesso l’accesso, ricontrolla qui prima di continuare.',
          },
          anywhereAccessMobile: {
            title: 'Scarica app mobile Anywhere Access',
            subtitle:
              'Opzionale. Installa su iOS o Android, oppure premi {{advanceLabel}} per saltare.',
            markedComplete: 'Contrassegnato come completato.',
            actions: {
              openIos: 'Apri iOS App Store',
              openAndroid: 'Apri Google Play',
            },
          },
          enterpriseExtensionMaintenance: {
            title: 'Manutenzione estensione enterprise',
            subtitle: 'Strumenti opzionali per ambienti gestiti e flussi unpacked.',
            bullets: {
              unpackedSetup: 'Setup unpacked per ambienti enterprise.',
              reconnectOffline: 'Riconnetti quando l’estensione è installata ma offline.',
              reloadUpdates: 'Ricarica per applicare aggiornamenti estensione inclusa.',
            },
            actions: {
              downloading: 'Download in corso…',
              downloadBundle: 'Scarica bundle estensione',
              openExtensions: 'Apri chrome://extensions',
              copyExtensions: 'Copia chrome://extensions',
              openDetails: 'Apri dettagli estensione',
              copyDetails: 'Copia link dettagli',
              refreshStatus: 'Aggiorna stato',
            },
          },
          smartSummons: {
            title: 'Preferenze',
            subtitle: 'Scegli quanto deve essere autonomo Smart Summons.',
            wakeWord: {
              title: 'Wake Word',
              description: 'Consenti alle wake word di avviare una nuova sessione.',
            },
            toolApproval: {
              title: 'Approvazione strumenti',
              description:
                'La modalità sola lettura consente la visualizzazione file senza prompt e può esporre file locali sensibili al LLM/provider.',
            },
            agentLearning: {
              title: 'Apprendimento agente',
              description:
                'Consenti la generazione di proposte di apprendimento da sessioni completate.',
            },
            options: {
              on: 'On',
              off: 'Off',
              readOnly: 'Sola lettura',
              askAlways: 'Chiedi sempre',
            },
          },
          providerSelection: {
            title: 'Seleziona il tuo provider LLM',
            subtitle:
              'Scegli il provider per la chat. Puoi cambiarlo in qualsiasi momento in Impostazioni e per sessione.',
            providerLabel: 'Provider',
            apiKeySupportNote:
              'Gemini, Claude, Codex e Qwen supportano anche API key. Configurale in Impostazioni dopo il setup iniziale.',
            providerDescriptions: {
              gemini: 'Gratis per iniziare. L’upgrade può sbloccare quote più alte.',
              claude: 'Richiede un abbonamento a pagamento.',
              codex: 'Richiede un abbonamento a pagamento.',
              qwen: 'Utilizzabile gratuitamente.',
              ollama: 'Esegue localmente sulla tua macchina.',
              default: 'Configura questo provider nelle Impostazioni.',
            },
          },
          providerQuickStart: {
            connectTitle: 'Connetti {{provider}}',
            actions: {
              launching: 'Avvio…',
              retryLaunch: 'Non si è avviato? Clicca per riprovare',
            },
            description: {
              requiresAuth:
                'Stiamo avviando il login {{provider}} in background. Completa l’autenticazione e poi torna qui.',
              noAuthRequired:
                '{{provider}} non richiede login CLI. Premi Continua quando sei pronto.',
              settingsHint:
                'Puoi cambiare modelli chat e vision in qualsiasi momento in Impostazioni → Sistema.',
            },
            status: {
              ready: '{{provider}} è configurato e pronto.',
              incompleteAuth:
                'La configurazione di {{provider}} è incompleta. Completa il login e poi premi Continua.',
              incompleteNoAuth:
                '{{provider}} è selezionato ma non ancora salvato. Premi Continua per applicarlo.',
            },
          },
        },
      },
    },
  },
  pt: {
    translation: {
      setupWizard: {
        dialog: {
          title: 'Configuração do sistema',
          back: 'Voltar',
          checking: 'Verificando…',
          finishSetup: 'Finalizar configuração',
          continue: 'Continuar',
        },
        steps: {
          chromeJsFallback: {
            title: 'Ativar AppleScript com JavaScript',
            subtitle:
              'Caminho alternativo no macOS quando a instalação da extensão não estiver disponível.',
            imageAlt:
              'Menu de desenvolvedor do Chrome com a opção Allow JavaScript from Apple Events',
            waitingForToggle: 'Aguardando alternância…',
            openSetup: 'Abrir configuração no Chrome',
            refreshStatus: 'Atualizar status',
            status: {
              chromeNotDetected: 'O Chrome não foi detectado nesta máquina.',
              enabled: 'JavaScript from Apple Events está ativado.',
              disabled: 'JavaScript from Apple Events está desativado no momento.',
            },
            instructions: {
              step1: 'Clique em "Abrir configuração no Chrome".',
              step2: 'No Chrome, abra Visualizar e depois Desenvolvedor.',
              step3: 'Ative "Allow JavaScript from Apple Events".',
              step4: 'Volte aqui e atualize o status.',
            },
          },
          chromeExtension: {
            title: 'Extensão do navegador',
            subtitle:
              'Conclua estas duas etapas e depois use Verificar configuração ou continue abaixo.',
            enableFallback: 'Não consigo instalar a extensão',
            imageAlt: 'Página de detalhes da extensão com o toggle Allow user scripts',
            status: {
              ready: 'A configuração da extensão parece concluída.',
              incomplete: 'A configuração da extensão está incompleta.',
            },
            download: {
              title: '1. Baixar extensão do navegador',
              description: 'Instale pela Chrome Web Store.',
            },
            userScripts: {
              title: '2. Ativar scripts de usuário',
              descriptionPrefix: 'Abra os detalhes da extensão e ative',
              allowUserScripts: 'Allow user scripts',
            },
            actions: {
              open: 'Abrir',
              copyLink: 'Copiar link',
              verifySetup: 'Verificar configuração',
              showScreenshot: 'Mostrar captura',
            },
          },
          desktopPermissions: {
            title: 'Permissões do desktop (macOS)',
            subtitle: 'Conceda uma vez para que o Aglit automatize com confiabilidade.',
            completion: {
              ready: 'Todas as permissões obrigatórias do desktop foram concedidas.',
              incomplete:
                'A configuração fica incompleta até Acessibilidade e Gravação de Tela serem concedidas.',
            },
            status: {
              granted: 'Concedido',
              notRequested: 'Não solicitado',
              restrictedByPolicy: 'Restrito por política do macOS',
              denied: 'Negado',
              unknown: 'Desconhecido',
            },
            accessibility: {
              title: 'Acessibilidade',
              description: 'Necessário para clicar, digitar e inspecionar UI nativa.',
              detail:
                'Abra Ajustes do Sistema > Privacidade e Segurança > Acessibilidade e habilite "Aglit AI".',
              requestLabel: 'Abrir ajustes de acessibilidade',
            },
            screenRecording: {
              title: 'Gravação de Tela',
              description: 'Necessário para capturas, contexto e validação visual.',
              detail:
                'Conceda "Aglit AI" em Ajustes do Sistema > Privacidade e Segurança > Gravação de Tela.',
              requestLabel: 'Solicitar gravação de tela',
            },
            actions: {
              working: 'Processando...',
              recheckPermissions: 'Verificar permissões novamente',
            },
            recheckHint:
              'Se o macOS acabou de conceder acesso, verifique novamente aqui antes de continuar.',
          },
          anywhereAccessMobile: {
            title: 'Baixar app móvel Anywhere Access',
            subtitle:
              'Opcional. Instale no iOS ou Android, ou pressione {{advanceLabel}} para pular.',
            markedComplete: 'Marcado como concluído.',
            actions: {
              openIos: 'Abrir iOS App Store',
              openAndroid: 'Abrir Google Play',
            },
          },
          enterpriseExtensionMaintenance: {
            title: 'Manutenção da extensão enterprise',
            subtitle: 'Ferramentas opcionais para ambientes gerenciados e fluxos unpacked.',
            bullets: {
              unpackedSetup: 'Configuração unpacked para ambientes enterprise.',
              reconnectOffline: 'Reconectar quando a extensão estiver instalada, mas offline.',
              reloadUpdates: 'Recarregar para aplicar atualizações da extensão embutida.',
            },
            actions: {
              downloading: 'Baixando…',
              downloadBundle: 'Baixar pacote da extensão',
              openExtensions: 'Abrir chrome://extensions',
              copyExtensions: 'Copiar chrome://extensions',
              openDetails: 'Abrir detalhes da extensão',
              copyDetails: 'Copiar link de detalhes',
              refreshStatus: 'Atualizar status',
            },
          },
          smartSummons: {
            title: 'Preferências',
            subtitle: 'Escolha quão autônomo o Smart Summons deve ser.',
            wakeWord: {
              title: 'Wake Word',
              description: 'Permitir wake words para iniciar nova sessão.',
            },
            toolApproval: {
              title: 'Aprovação de ferramentas',
              description:
                'O modo somente leitura permite visualizar arquivos sem prompt e pode expor arquivos locais sensíveis ao LLM/provedor.',
            },
            agentLearning: {
              title: 'Aprendizado do agente',
              description: 'Permitir que sessões concluídas gerem propostas de aprendizado.',
            },
            options: {
              on: 'Ligado',
              off: 'Desligado',
              readOnly: 'Somente leitura',
              askAlways: 'Perguntar sempre',
            },
          },
          providerSelection: {
            title: 'Selecione seu provedor LLM',
            subtitle:
              'Escolha o provedor para chat. Você pode mudar a qualquer momento em Configurações e por sessão.',
            providerLabel: 'Provedor',
            apiKeySupportNote:
              'Gemini, Claude, Codex e Qwen também suportam API keys. Configure em Configurações após o setup inicial.',
            providerDescriptions: {
              gemini: 'Grátis para começar. O upgrade pode desbloquear cotas maiores.',
              claude: 'Requer assinatura paga.',
              codex: 'Requer assinatura paga.',
              qwen: 'Uso gratuito.',
              ollama: 'Roda localmente na sua máquina.',
              default: 'Configure este provedor em Configurações.',
            },
          },
          providerQuickStart: {
            connectTitle: 'Conectar {{provider}}',
            actions: {
              launching: 'Iniciando…',
              retryLaunch: 'Não abriu? Clique para tentar de novo',
            },
            description: {
              requiresAuth:
                'Estamos iniciando o login do {{provider}} em segundo plano. Conclua a autenticação e volte para continuar.',
              noAuthRequired:
                '{{provider}} não requer login por CLI. Pressione Continuar quando estiver pronto.',
              settingsHint:
                'Você pode alterar modelos de chat e visão a qualquer momento em Configurações → Sistema.',
            },
            status: {
              ready: '{{provider}} está configurado e pronto.',
              incompleteAuth:
                'A configuração de {{provider}} está incompleta. Conclua o login e pressione Continuar.',
              incompleteNoAuth:
                '{{provider}} está selecionado, mas ainda não foi salvo. Pressione Continuar para aplicar.',
            },
          },
        },
      },
    },
  },
  ru: {
    translation: {
      setupWizard: {
        dialog: {
          title: 'Настройка системы',
          back: 'Назад',
          checking: 'Проверка…',
          finishSetup: 'Завершить настройку',
          continue: 'Продолжить',
        },
        steps: {
          chromeJsFallback: {
            title: 'Включить AppleScript с JavaScript',
            subtitle: 'Резервный путь для macOS, если установка расширения недоступна.',
            imageAlt: 'Меню разработчика Chrome с пунктом Allow JavaScript from Apple Events',
            waitingForToggle: 'Ожидание переключения…',
            openSetup: 'Открыть настройку в Chrome',
            refreshStatus: 'Обновить статус',
            status: {
              chromeNotDetected: 'Chrome не обнаружен на этом устройстве.',
              enabled: 'JavaScript from Apple Events включен.',
              disabled: 'JavaScript from Apple Events сейчас выключен.',
            },
            instructions: {
              step1: 'Нажмите «Открыть настройку в Chrome».',
              step2: 'В Chrome откройте Вид, затем Разработчик.',
              step3: 'Включите «Allow JavaScript from Apple Events».',
              step4: 'Вернитесь сюда и обновите статус.',
            },
          },
          chromeExtension: {
            title: 'Расширение браузера',
            subtitle:
              'Выполните эти два шага, затем нажмите «Проверить настройку» или продолжайте.',
            enableFallback: 'Я не могу установить расширение',
            imageAlt: 'Страница деталей расширения с переключателем Allow user scripts',
            status: {
              ready: 'Настройка расширения выглядит завершенной.',
              incomplete: 'Настройка расширения не завершена.',
            },
            download: {
              title: '1. Скачать расширение браузера',
              description: 'Установите из Chrome Web Store.',
            },
            userScripts: {
              title: '2. Включить пользовательские скрипты',
              descriptionPrefix: 'Откройте детали расширения и включите',
              allowUserScripts: 'Allow user scripts',
            },
            actions: {
              open: 'Открыть',
              copyLink: 'Копировать ссылку',
              verifySetup: 'Проверить настройку',
              showScreenshot: 'Показать скриншот',
            },
          },
          desktopPermissions: {
            title: 'Разрешения рабочего стола (macOS)',
            subtitle: 'Выдайте их один раз, чтобы Aglit стабильно автоматизировал действия.',
            completion: {
              ready: 'Все необходимые разрешения рабочего стола выданы.',
              incomplete:
                'Настройка не завершится, пока не выданы и «Универсальный доступ», и «Запись экрана».',
            },
            status: {
              granted: 'Выдано',
              notRequested: 'Не запрошено',
              restrictedByPolicy: 'Ограничено политикой macOS',
              denied: 'Отклонено',
              unknown: 'Неизвестно',
            },
            accessibility: {
              title: 'Универсальный доступ',
              description: 'Нужно для кликов, ввода и проверки нативного UI.',
              detail:
                'Откройте Системные настройки > Конфиденциальность и безопасность > Универсальный доступ и включите «Aglit AI».',
              requestLabel: 'Открыть настройки доступа',
            },
            screenRecording: {
              title: 'Запись экрана',
              description: 'Нужно для скриншотов, контекста и визуальной проверки.',
              detail:
                'Разрешите «Aglit AI» в Системные настройки > Конфиденциальность и безопасность > Запись экрана.',
              requestLabel: 'Запросить запись экрана',
            },
            actions: {
              working: 'Выполняется...',
              recheckPermissions: 'Проверить разрешения снова',
            },
            recheckHint:
              'Если macOS только что выдал доступ, проверьте здесь повторно перед продолжением.',
          },
          anywhereAccessMobile: {
            title: 'Скачать мобильное приложение Anywhere Access',
            subtitle:
              'Необязательно. Установите на iOS/Android или нажмите {{advanceLabel}}, чтобы пропустить.',
            markedComplete: 'Отмечено как завершено.',
            actions: {
              openIos: 'Открыть iOS App Store',
              openAndroid: 'Открыть Google Play',
            },
          },
          enterpriseExtensionMaintenance: {
            title: 'Обслуживание enterprise-расширения',
            subtitle: 'Дополнительные инструменты для управляемых сред и unpacked-процессов.',
            bullets: {
              unpackedSetup: 'Unpacked-настройка для enterprise-сред.',
              reconnectOffline: 'Повторное подключение, если расширение установлено, но офлайн.',
              reloadUpdates: 'Перезагрузка для применения встроенных обновлений расширения.',
            },
            actions: {
              downloading: 'Загрузка…',
              downloadBundle: 'Скачать пакет расширения',
              openExtensions: 'Открыть chrome://extensions',
              copyExtensions: 'Копировать chrome://extensions',
              openDetails: 'Открыть детали расширения',
              copyDetails: 'Копировать ссылку деталей',
              refreshStatus: 'Обновить статус',
            },
          },
          smartSummons: {
            title: 'Параметры',
            subtitle: 'Выберите уровень автономности Smart Summons.',
            wakeWord: {
              title: 'Wake Word',
              description: 'Разрешить запуск новой сессии по wake word.',
            },
            toolApproval: {
              title: 'Подтверждение инструментов',
              description:
                'Режим только чтения позволяет смотреть файлы без запроса и может раскрыть локальные чувствительные файлы LLM/провайдеру.',
            },
            agentLearning: {
              title: 'Обучение агента',
              description: 'Разрешить завершенным сессиям формировать предложения по обучению.',
            },
            options: {
              on: 'Вкл',
              off: 'Выкл',
              readOnly: 'Только чтение',
              askAlways: 'Всегда спрашивать',
            },
          },
          providerSelection: {
            title: 'Выберите LLM-провайдера',
            subtitle:
              'Выберите провайдера для чата. Можно изменить в настройках и отдельно для каждой сессии.',
            providerLabel: 'Провайдер',
            apiKeySupportNote:
              'Gemini, Claude, Codex и Qwen также поддерживают API keys. Настройте их после первичной установки.',
            providerDescriptions: {
              gemini: 'Можно начать бесплатно. Апгрейд дает более высокие лимиты.',
              claude: 'Требуется платная подписка.',
              codex: 'Требуется платная подписка.',
              qwen: 'Бесплатно для использования.',
              ollama: 'Работает локально на вашем компьютере.',
              default: 'Настройте этого провайдера в настройках.',
            },
          },
          providerQuickStart: {
            connectTitle: 'Подключить {{provider}}',
            actions: {
              launching: 'Запуск…',
              retryLaunch: 'Не запустилось? Нажмите, чтобы повторить',
            },
            description: {
              requiresAuth:
                'Мы запускаем вход {{provider}} в фоне. Завершите авторизацию и вернитесь сюда.',
              noAuthRequired:
                '{{provider}} не требует входа через CLI. Нажмите «Продолжить», когда будете готовы.',
              settingsHint:
                'Модели чата и vision можно менять в любой момент в Настройки → Система.',
            },
            status: {
              ready: '{{provider}} настроен и готов.',
              incompleteAuth:
                'Настройка {{provider}} не завершена. Завершите вход и нажмите «Продолжить».',
              incompleteNoAuth:
                '{{provider}} выбран, но еще не сохранен. Нажмите «Продолжить», чтобы применить.',
            },
          },
        },
      },
    },
  },
  pl: {
    translation: {
      setupWizard: {
        dialog: {
          title: 'Konfiguracja systemu',
          back: 'Wstecz',
          checking: 'Sprawdzanie…',
          finishSetup: 'Zakończ konfigurację',
          continue: 'Kontynuuj',
        },
        steps: {
          chromeJsFallback: {
            title: 'Włącz AppleScript z JavaScript',
            subtitle: 'Ścieżka awaryjna dla macOS, gdy instalacja rozszerzenia jest niedostępna.',
            imageAlt: 'Menu deweloperskie Chrome z opcją Allow JavaScript from Apple Events',
            waitingForToggle: 'Oczekiwanie na przełączenie…',
            openSetup: 'Otwórz konfigurację w Chrome',
            refreshStatus: 'Odśwież status',
            status: {
              chromeNotDetected: 'Nie wykryto Chrome na tym urządzeniu.',
              enabled: 'JavaScript from Apple Events jest włączony.',
              disabled: 'JavaScript from Apple Events jest obecnie wyłączony.',
            },
            instructions: {
              step1: 'Kliknij „Otwórz konfigurację w Chrome”.',
              step2: 'W Chrome otwórz Widok, a następnie Deweloper.',
              step3: 'Włącz „Allow JavaScript from Apple Events”.',
              step4: 'Wróć tutaj i odśwież status.',
            },
          },
          chromeExtension: {
            title: 'Rozszerzenie przeglądarki',
            subtitle: 'Wykonaj te dwa kroki, potem użyj „Sprawdź konfigurację” lub kontynuuj.',
            enableFallback: 'Nie mogę zainstalować rozszerzenia',
            imageAlt: 'Strona szczegółów rozszerzenia z przełącznikiem Allow user scripts',
            status: {
              ready: 'Konfiguracja rozszerzenia wygląda na ukończoną.',
              incomplete: 'Konfiguracja rozszerzenia jest niekompletna.',
            },
            download: {
              title: '1. Pobierz rozszerzenie',
              description: 'Zainstaluj z Chrome Web Store.',
            },
            userScripts: {
              title: '2. Włącz skrypty użytkownika',
              descriptionPrefix: 'Otwórz szczegóły rozszerzenia i włącz',
              allowUserScripts: 'Allow user scripts',
            },
            actions: {
              open: 'Otwórz',
              copyLink: 'Kopiuj link',
              verifySetup: 'Sprawdź konfigurację',
              showScreenshot: 'Pokaż zrzut',
            },
          },
          desktopPermissions: {
            title: 'Uprawnienia pulpitu (macOS)',
            subtitle: 'Przyznaj je raz, aby Aglit mógł niezawodnie automatyzować działania.',
            completion: {
              ready: 'Wszystkie wymagane uprawnienia pulpitu zostały przyznane.',
              incomplete:
                'Konfiguracja jest niepełna, dopóki nie przyznasz Dostępności i Nagrywania ekranu.',
            },
            status: {
              granted: 'Przyznane',
              notRequested: 'Nie żądano',
              restrictedByPolicy: 'Ograniczone polityką macOS',
              denied: 'Odrzucone',
              unknown: 'Nieznane',
            },
            accessibility: {
              title: 'Dostępność',
              description: 'Wymagane do klikania, pisania i analizy natywnego UI.',
              detail:
                'Otwórz Ustawienia systemowe > Prywatność i bezpieczeństwo > Dostępność i włącz „Aglit AI”.',
              requestLabel: 'Otwórz ustawienia dostępności',
            },
            screenRecording: {
              title: 'Nagrywanie ekranu',
              description: 'Wymagane do zrzutów, kontekstu i walidacji wizualnej.',
              detail:
                'Przyznaj „Aglit AI” w Ustawienia systemowe > Prywatność i bezpieczeństwo > Nagrywanie ekranu.',
              requestLabel: 'Poproś o nagrywanie ekranu',
            },
            actions: {
              working: 'Przetwarzanie...',
              recheckPermissions: 'Sprawdź uprawnienia ponownie',
            },
            recheckHint:
              'Jeśli macOS właśnie przyznał dostęp, sprawdź tutaj ponownie przed kontynuacją.',
          },
          anywhereAccessMobile: {
            title: 'Pobierz aplikację mobilną Anywhere Access',
            subtitle:
              'Opcjonalne. Zainstaluj na iOS/Android albo naciśnij {{advanceLabel}}, aby pominąć.',
            markedComplete: 'Oznaczono jako ukończone.',
            actions: {
              openIos: 'Otwórz iOS App Store',
              openAndroid: 'Otwórz Google Play',
            },
          },
          enterpriseExtensionMaintenance: {
            title: 'Utrzymanie rozszerzenia enterprise',
            subtitle: 'Opcjonalne narzędzia dla środowisk zarządzanych i przepływów unpacked.',
            bullets: {
              unpackedSetup: 'Konfiguracja unpacked dla środowisk enterprise.',
              reconnectOffline:
                'Ponowne połączenie, gdy rozszerzenie jest zainstalowane, ale offline.',
              reloadUpdates: 'Przeładuj, aby zastosować aktualizacje dołączonego rozszerzenia.',
            },
            actions: {
              downloading: 'Pobieranie…',
              downloadBundle: 'Pobierz pakiet rozszerzenia',
              openExtensions: 'Otwórz chrome://extensions',
              copyExtensions: 'Kopiuj chrome://extensions',
              openDetails: 'Otwórz szczegóły rozszerzenia',
              copyDetails: 'Kopiuj link szczegółów',
              refreshStatus: 'Odśwież status',
            },
          },
          smartSummons: {
            title: 'Preferencje',
            subtitle: 'Wybierz poziom autonomii Smart Summons.',
            wakeWord: {
              title: 'Wake Word',
              description: 'Pozwól, aby wake word uruchamiał nową sesję.',
            },
            toolApproval: {
              title: 'Zatwierdzanie narzędzi',
              description:
                'Tryb tylko do odczytu pozwala przeglądać pliki bez promptów i może ujawnić wrażliwe pliki lokalne do LLM/dostawcy.',
            },
            agentLearning: {
              title: 'Uczenie agenta',
              description: 'Pozwól zakończonym sesjom generować propozycje uczenia.',
            },
            options: {
              on: 'Wł.',
              off: 'Wył.',
              readOnly: 'Tylko odczyt',
              askAlways: 'Zawsze pytaj',
            },
          },
          providerSelection: {
            title: 'Wybierz dostawcę LLM',
            subtitle:
              'Wybierz dostawcę do czatu. Możesz zmienić go w każdej chwili w Ustawieniach i per sesja.',
            providerLabel: 'Dostawca',
            apiKeySupportNote:
              'Gemini, Claude, Codex i Qwen także obsługują API keys. Skonfiguruj je po wstępnej konfiguracji.',
            providerDescriptions: {
              gemini: 'Darmowy start. Aktualizacja może odblokować wyższe limity.',
              claude: 'Wymaga płatnej subskrypcji.',
              codex: 'Wymaga płatnej subskrypcji.',
              qwen: 'Darmowy w użyciu.',
              ollama: 'Działa lokalnie na Twoim komputerze.',
              default: 'Skonfiguruj tego dostawcę w Ustawieniach.',
            },
          },
          providerQuickStart: {
            connectTitle: 'Połącz {{provider}}',
            actions: {
              launching: 'Uruchamianie…',
              retryLaunch: 'Nie uruchomiło się? Kliknij, aby spróbować ponownie',
            },
            description: {
              requiresAuth:
                'Uruchamiamy logowanie {{provider}} w tle. Dokończ autoryzację i wróć tutaj.',
              noAuthRequired:
                '{{provider}} nie wymaga logowania CLI. Naciśnij Kontynuuj, gdy będziesz gotowy.',
              settingsHint: 'Modele czatu i wizji możesz zmienić w Ustawienia → System.',
            },
            status: {
              ready: '{{provider}} jest skonfigurowany i gotowy.',
              incompleteAuth:
                'Konfiguracja {{provider}} jest niekompletna. Dokończ logowanie i naciśnij Kontynuuj.',
              incompleteNoAuth:
                '{{provider}} jest wybrany, ale jeszcze nie zapisany. Naciśnij Kontynuuj, aby zastosować.',
            },
          },
        },
      },
    },
  },
  nl: {
    translation: {
      setupWizard: {
        dialog: {
          title: 'Systeeminstelling',
          back: 'Terug',
          checking: 'Controleren…',
          finishSetup: 'Instelling afronden',
          continue: 'Doorgaan',
        },
        steps: {
          chromeJsFallback: {
            title: 'AppleScript met JavaScript inschakelen',
            subtitle: 'Fallback-pad voor macOS wanneer extensie-installatie niet beschikbaar is.',
            imageAlt: 'Chrome-ontwikkelaarsmenu met optie Allow JavaScript from Apple Events',
            waitingForToggle: 'Wachten op schakelaar…',
            openSetup: 'Setup openen in Chrome',
            refreshStatus: 'Status verversen',
            status: {
              chromeNotDetected: 'Chrome is niet gedetecteerd op deze machine.',
              enabled: 'JavaScript from Apple Events is ingeschakeld.',
              disabled: 'JavaScript from Apple Events is momenteel uitgeschakeld.',
            },
            instructions: {
              step1: 'Klik op "Setup openen in Chrome".',
              step2: 'Open in Chrome Beeld en daarna Ontwikkelaar.',
              step3: 'Schakel "Allow JavaScript from Apple Events" in.',
              step4: 'Ga terug en ververs de status.',
            },
          },
          chromeExtension: {
            title: 'Browserextensie',
            subtitle: 'Voltooi deze twee stappen en gebruik daarna Setup verifiëren of ga verder.',
            enableFallback: 'Ik kan de extensie niet installeren',
            imageAlt: 'Extensiedetailpagina met Allow user scripts-schakelaar',
            status: {
              ready: 'De extensieconfiguratie lijkt compleet.',
              incomplete: 'De extensieconfiguratie is onvolledig.',
            },
            download: {
              title: '1. Browserextensie downloaden',
              description: 'Installeer via de Chrome Web Store.',
            },
            userScripts: {
              title: '2. Gebruikersscripts inschakelen',
              descriptionPrefix: 'Open extensiedetails en schakel in',
              allowUserScripts: 'Allow user scripts',
            },
            actions: {
              open: 'Openen',
              copyLink: 'Link kopiëren',
              verifySetup: 'Setup verifiëren',
              showScreenshot: 'Screenshot tonen',
            },
          },
          desktopPermissions: {
            title: 'Desktopmachtigingen (macOS)',
            subtitle: 'Geef deze één keer zodat Aglit betrouwbaar kan automatiseren.',
            completion: {
              ready: 'Alle vereiste desktopmachtigingen zijn verleend.',
              incomplete:
                'Setup is onvolledig totdat zowel Toegankelijkheid als Schermopname zijn verleend.',
            },
            status: {
              granted: 'Verleend',
              notRequested: 'Niet aangevraagd',
              restrictedByPolicy: 'Beperkt door macOS-beleid',
              denied: 'Geweigerd',
              unknown: 'Onbekend',
            },
            accessibility: {
              title: 'Toegankelijkheid',
              description: 'Nodig om te klikken, typen en native UI te inspecteren.',
              detail:
                'Open Systeeminstellingen > Privacy en beveiliging > Toegankelijkheid en schakel "Aglit AI" in.',
              requestLabel: 'Toegankelijkheidsinstellingen openen',
            },
            screenRecording: {
              title: 'Schermopname',
              description: 'Nodig voor screenshots, context en visuele validatie.',
              detail:
                'Geef "Aglit AI" toestemming in Systeeminstellingen > Privacy en beveiliging > Schermopname.',
              requestLabel: 'Schermopname aanvragen',
            },
            actions: {
              working: 'Bezig...',
              recheckPermissions: 'Machtigingen opnieuw controleren',
            },
            recheckHint:
              'Als macOS zojuist toegang gaf, controleer hier opnieuw voordat je doorgaat.',
          },
          anywhereAccessMobile: {
            title: 'Anywhere Access mobiele app downloaden',
            subtitle:
              'Optioneel. Installeer op iOS of Android, of druk op {{advanceLabel}} om over te slaan.',
            markedComplete: 'Gemarkeerd als voltooid.',
            actions: {
              openIos: 'iOS App Store openen',
              openAndroid: 'Google Play openen',
            },
          },
          enterpriseExtensionMaintenance: {
            title: 'Enterprise-extensie onderhoud',
            subtitle: 'Optionele tools voor beheerde omgevingen en unpacked workflows.',
            bullets: {
              unpackedSetup: 'Unpacked setup voor enterprise-omgevingen.',
              reconnectOffline: 'Opnieuw verbinden wanneer extensie geïnstalleerd maar offline is.',
              reloadUpdates: 'Herladen om gebundelde extensie-updates toe te passen.',
            },
            actions: {
              downloading: 'Downloaden…',
              downloadBundle: 'Extensiebundel downloaden',
              openExtensions: 'chrome://extensions openen',
              copyExtensions: 'chrome://extensions kopiëren',
              openDetails: 'Extensiedetails openen',
              copyDetails: 'Detailslink kopiëren',
              refreshStatus: 'Status verversen',
            },
          },
          smartSummons: {
            title: 'Voorkeuren',
            subtitle: 'Kies hoe autonoom Smart Summons moet zijn.',
            wakeWord: {
              title: 'Wake Word',
              description: 'Sta toe dat wake words een nieuwe sessie starten.',
            },
            toolApproval: {
              title: 'Toolgoedkeuring',
              description:
                'Alleen-lezenmodus laat bestandsinzage zonder prompts toe en kan gevoelige lokale bestanden blootstellen aan LLM/provider.',
            },
            agentLearning: {
              title: 'Agent learning',
              description: 'Laat afgeronde sessies leervoorstellen genereren.',
            },
            options: {
              on: 'Aan',
              off: 'Uit',
              readOnly: 'Alleen lezen',
              askAlways: 'Altijd vragen',
            },
          },
          providerSelection: {
            title: 'Selecteer je LLM-provider',
            subtitle:
              'Kies de provider voor chat. Je kunt dit op elk moment wijzigen in Instellingen en per sessie.',
            providerLabel: 'Provider',
            apiKeySupportNote:
              'Gemini, Claude, Codex en Qwen ondersteunen ook API keys. Configureer deze na de eerste setup in Instellingen.',
            providerDescriptions: {
              gemini: 'Gratis om te starten. Upgraden kan hogere quota ontgrendelen.',
              claude: 'Vereist een betaald abonnement.',
              codex: 'Vereist een betaald abonnement.',
              qwen: 'Gratis te gebruiken.',
              ollama: 'Draait lokaal op je machine.',
              default: 'Configureer deze provider in Instellingen.',
            },
          },
          providerQuickStart: {
            connectTitle: '{{provider}} verbinden',
            actions: {
              launching: 'Starten…',
              retryLaunch: 'Niet gestart? Klik om opnieuw te proberen',
            },
            description: {
              requiresAuth:
                'We starten de {{provider}}-login op de achtergrond. Rond de auth-flow af en kom terug.',
              noAuthRequired:
                '{{provider}} vereist geen CLI-login. Druk op Doorgaan wanneer je klaar bent.',
              settingsHint:
                'Je kunt chat- en vision-modellen altijd wijzigen via Instellingen → Systeem.',
            },
            status: {
              ready: '{{provider}} is geconfigureerd en klaar.',
              incompleteAuth:
                '{{provider}}-setup is onvolledig. Rond het inloggen af en druk daarna op Doorgaan.',
              incompleteNoAuth:
                '{{provider}} is geselecteerd maar nog niet opgeslagen. Druk op Doorgaan om toe te passen.',
            },
          },
        },
      },
    },
  },
  yue: {
    translation: {
      setupWizard: {
        dialog: {
          title: '系統設定',
          back: '返回',
          checking: '檢查中…',
          finishSetup: '完成設定',
          continue: '繼續',
        },
        steps: {
          chromeJsFallback: {
            title: '啟用 AppleScript JavaScript',
            subtitle: '當擴充功能無法安裝時，macOS 可用嘅後備流程。',
            imageAlt: 'Chrome 開發者選單顯示 Allow JavaScript from Apple Events 選項',
            waitingForToggle: '等候切換中…',
            openSetup: '喺 Chrome 開啟設定',
            refreshStatus: '重新整理狀態',
            status: {
              chromeNotDetected: '呢部機未偵測到 Chrome。',
              enabled: '已啟用 JavaScript from Apple Events。',
              disabled: 'JavaScript from Apple Events 目前未啟用。',
            },
            instructions: {
              step1: '按「喺 Chrome 開啟設定」。',
              step2: '喺 Chrome 開啟「檢視」再入「開發者」。',
              step3: '啟用「Allow JavaScript from Apple Events」。',
              step4: '返嚟呢度再重新整理狀態。',
            },
          },
          chromeExtension: {
            title: '瀏覽器擴充功能',
            subtitle: '先完成以下兩步，之後按「驗證設定」或者繼續。',
            enableFallback: '我裝唔到擴充功能',
            imageAlt: '擴充功能詳情頁，顯示 Allow user scripts 開關',
            status: {
              ready: '瀏覽器擴充功能設定睇落已完成。',
              incomplete: '瀏覽器擴充功能設定未完成。',
            },
            download: {
              title: '1. 下載瀏覽器擴充功能',
              description: '由 Chrome Web Store 安裝。',
            },
            userScripts: {
              title: '2. 啟用使用者腳本',
              descriptionPrefix: '打開擴充功能詳情並啟用',
              allowUserScripts: 'Allow user scripts',
            },
            actions: {
              open: '開啟',
              copyLink: '複製連結',
              verifySetup: '驗證設定',
              showScreenshot: '顯示截圖',
            },
          },
          desktopPermissions: {
            title: '桌面權限（macOS）',
            subtitle: '授權一次，Aglit 就可以穩定執行桌面自動化。',
            completion: {
              ready: '所有需要嘅桌面權限都已授予。',
              incomplete: '要同時授予「輔助使用」同「螢幕錄影」先算完成。',
            },
            status: {
              granted: '已授予',
              notRequested: '未請求',
              restrictedByPolicy: '受 macOS 政策限制',
              denied: '已拒絕',
              unknown: '未知',
            },
            accessibility: {
              title: '輔助使用',
              description: '用於點擊、輸入同檢視原生 App 介面。',
              detail: '打開 系統設定 > 私隱與保安 > 輔助使用，並啟用「Aglit AI」。',
              requestLabel: '打開輔助使用設定',
            },
            screenRecording: {
              title: '螢幕錄影',
              description: '用於截圖、上下文讀取同視覺驗證。',
              detail: '喺 系統設定 > 私隱與保安 > 螢幕錄影 授權「Aglit AI」。',
              requestLabel: '請求螢幕錄影',
            },
            actions: {
              working: '處理中...',
              recheckPermissions: '重新檢查權限',
            },
            recheckHint: '如果你啱啱授權咗，繼續前請喺呢度再檢查一次。',
          },
          anywhereAccessMobile: {
            title: '下載 Anywhere Access 手機 App',
            subtitle: '可選。安裝 iOS / Android，或者按 {{advanceLabel}} 跳過。',
            markedComplete: '已標記完成。',
            actions: {
              openIos: '開啟 iOS App Store',
              openAndroid: '開啟 Google Play',
            },
          },
          enterpriseExtensionMaintenance: {
            title: '企業擴充功能維護',
            subtitle: '針對受管環境同 unpacked workflow 嘅可選工具。',
            bullets: {
              unpackedSetup: '企業環境用嘅 unpacked 設定。',
              reconnectOffline: '擴充功能已安裝但離線時重新連線。',
              reloadUpdates: '重新載入以套用內建擴充功能更新。',
            },
            actions: {
              downloading: '下載中…',
              downloadBundle: '下載擴充功能套件',
              openExtensions: '開啟 chrome://extensions',
              copyExtensions: '複製 chrome://extensions',
              openDetails: '開啟擴充功能詳情',
              copyDetails: '複製詳情連結',
              refreshStatus: '重新整理狀態',
            },
          },
          smartSummons: {
            title: '偏好設定',
            subtitle: '揀 Smart Summons 要幾自主。',
            wakeWord: {
              title: '喚醒詞',
              description: '允許用喚醒詞開新會話。',
            },
            toolApproval: {
              title: '工具審批',
              description: '唯讀模式可免提示查看檔案，亦可能令本地敏感檔案暴露畀 LLM/供應商。',
            },
            agentLearning: {
              title: 'Agent 學習',
              description: '允許已完成會話產生學習提案。',
            },
            options: {
              on: '開',
              off: '關',
              readOnly: '唯讀',
              askAlways: '每次都問',
            },
          },
          providerSelection: {
            title: '選擇你嘅 LLM 供應商',
            subtitle: '揀用邊個供應商做聊天。你可喺設定同每個會話隨時更改。',
            providerLabel: '供應商',
            apiKeySupportNote:
              'Gemini、Claude、Codex、Qwen 都支援 API keys。完成初始設定後可喺設定中配置。',
            providerDescriptions: {
              gemini: '可免費開始，升級可解鎖更高配額。',
              claude: '需要付費訂閱。',
              codex: '需要付費訂閱。',
              qwen: '可免費使用。',
              ollama: '喺你部機本地執行。',
              default: '請喺設定中配置呢個供應商。',
            },
          },
          providerQuickStart: {
            connectTitle: '連接 {{provider}}',
            actions: {
              launching: '啟動中…',
              retryLaunch: '未啟動？按一下再試',
            },
            description: {
              requiresAuth: '我哋正喺背景啟動 {{provider}} 登入。完成驗證後返嚟繼續。',
              noAuthRequired: '{{provider}} 唔需要 CLI 登入。準備好就按「繼續」。',
              settingsHint: '你可隨時喺「設定 → 系統」更改聊天同視覺模型。',
            },
            status: {
              ready: '{{provider}} 已配置並可用。',
              incompleteAuth: '{{provider}} 設定未完成。請先登入再按「繼續」。',
              incompleteNoAuth: '{{provider}} 已選取但未儲存。按「繼續」即可套用。',
            },
          },
        },
      },
    },
  },
} as const;
