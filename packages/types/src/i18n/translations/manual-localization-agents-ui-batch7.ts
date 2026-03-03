/**
 * Manual locale additions for agents localization batch 7.
 */

const enConnectors = {
  translation: {
    agents: {
      connectors: {
        title: 'Connectors',
        description:
          'Connect your agent to ChatGPT, Claude Desktop, Codex, Claude Web/Mobile, and other AI assistants.',
        providers: {
          claudeWeb: 'Claude Web',
          claudeDesktop: 'Claude Desktop',
          claudeCode: 'Claude Code',
          chatgpt: 'ChatGPT',
          codex: 'Codex',
          geminiCode: 'Gemini Code',
          geminiWeb: 'Gemini Web',
          qwenCode: 'Qwen Code',
        },
        common: {
          setupInstructions: 'Setup Instructions:',
          publishing: 'Publishing...',
          publishNow: 'Publish now',
          resolvingCliPaths: 'Resolving CLI paths…',
        },
        mcp: {
          title: 'MCP',
          description:
            'Access your agent via Model Context Protocol (MCP). Use the URL for remote HTTP/SSE clients, or StdIO for local integrations.',
          providers: {
            url: 'URL',
            stdio: 'StdIO',
          },
        },
        cli: {
          status: {
            enabling: 'Enabling…',
            enabled: '✅ MCP Enabled',
            enableMcpServer: 'Enable MCP Server',
          },
          mcpUrlPublished: '✓ MCP URL published',
          publishMcpUrlFirst: 'Publish your MCP URL first.',
          steps: {
            reviewCommands: 'Review the commands below. They remove the server and add this agent.',
            clickLaunch: 'Click Launch to run them automatically.',
            copyAndPaste: 'Or copy and paste them into your terminal.',
          },
          commandsWeRun: 'Commands we run',
          copyCommands: 'Copy commands',
          emptyMessage: {
            claudeCode:
              'Unable to locate the packaged Claude CLI. We will fall back to the global `claude` binary if available.',
            codex:
              'Unable to locate the packaged Codex CLI. We will fall back to the global `codex` binary if available.',
            geminiCode:
              'Unable to locate the packaged Gemini CLI. We will fall back to the global `gemini` binary if available.',
            qwenCode:
              'Unable to locate the packaged Qwen CLI. We will fall back to the global `qwen` binary if available.',
          },
        },
        claudeDesktop: {
          status: {
            configuring: 'Configuring...',
            configured: '✅ Configured',
          },
          steps: {
            pressConfigure: 'Press the Configure button below.',
            autoConfigure: 'This will automatically configure Claude Desktop with this agent.',
            launchClaudeDesktop: 'Launch Claude Desktop to start using this agent.',
          },
          note: 'Note: Disable other connectors to avoid confusing the LLM.',
          successMessage: '✅ Successfully configured for Claude Desktop',
          errorMessage: '❌ Configuration failed. Use the Configure button below to try again.',
          imageAlt: 'Claude Desktop Guide',
        },
        remote: {
          anthropic: {
            goTo: 'Go to',
            addCustomConnector: 'Click "Add custom connector"',
            enterMcpEndpoint: 'Enter the MCP endpoint above',
            note: 'Note: We recommend disabling your other connectors to avoid confusing the LLM.',
            guideImageAlt: 'Anthropic Remote Guide - How to add MCP connector in Claude.ai',
          },
          chatgpt: {
            steps: {
              openChatgpt: 'Open ChatGPT and create or edit a Custom GPT.',
              openActions:
                'In the Configure tab, open the Actions section and choose "Add action".',
              useEndpoint:
                'Use the MCP endpoint above with a generated API key to connect your agent.',
            },
            tip: 'Tip: Use the Generate Instructions button below to finish the Custom GPT setup.',
            images: {
              connectorsAlt: 'OpenAI connectors panel showing how to add an MCP endpoint',
              devModeAlt: 'OpenAI dev mode instructions for configuring custom GPT actions',
            },
          },
          generic: {
            steps: {
              copyEndpoint: 'Copy the MCP endpoint above and generate an API key.',
              addServer:
                'Add a new MCP server in clients like Cursor, Windsurf, or Claude Desktop.',
              useEndpointAndKey: 'Use the copied endpoint URL and API key when prompted.',
            },
          },
          publishDescription:
            'Publish your agent to get a secure MCP endpoint compatible with Cursor, Windsurf, Claude Desktop, and other MCP clients.',
          publishHint: 'Use the "Publish" button below to create an MCP endpoint.',
        },
        stdio: {
          addStandaloneTitle: 'Add the standalone MCP server over stdio:',
          steps: {
            updateConfig:
              'Update your MCP config (Claude Desktop/CLI: ~/.claude.json, Codex CLI: ~/.config/codex/config.json).',
            insertJsonEntry: 'Insert the JSON entry below under "mcpServers".',
            restartClient: 'Restart your MCP client so it picks up the {{serverKey}} entry.',
          },
          fallbackCommandLabel: 'Fallback command (prints packaged path):',
          copyCommand: 'Copy command',
          unableToGenerateCommand: 'Unable to generate command.',
          resolvingPackagedPath: 'Resolving packaged path…',
          unableResolvePackagedPath:
            'Unable to resolve packaged path automatically. Use the fallback command below to print it.',
        },
      },
      wakeWordUpsell: {
        title: 'Enable Smart Summon',
        description: 'Turn on wake words to summon an agent hands-free.',
        introPrefix: 'After enabling, just say',
        examplePhrase: '"Hey Lucas"',
        introSuffix:
          'whenever you need your assistant. A voice window opens instantly so you can keep working without clicking around.',
        whatYouGetTitle: 'What you get',
        benefits: {
          handsFree: 'Say "Hey Lucas" to summon your assistant hands-free.',
          customizePhrases: 'Customize wake phrases for each agent.',
          alwaysOn: 'Always-on listening while you work.',
        },
        settingsHint: 'You can turn this off anytime in Settings → System.',
        actions: {
          openSettings: 'Open settings',
          notNow: 'Not now',
          enable: 'Enable Smart Summons',
        },
      },
      toolSelection: {
        filters: {
          selected: 'Selected',
        },
        searchPlaceholder: 'Search tools...',
        emptyState: {
          title: 'No tools match your filters',
          description: 'Try adjusting your search or filters',
        },
        showingRange: 'Showing {{start}}-{{end}} of {{total}} tools',
        pageOf: 'Page {{page}} of {{total}}',
      },
    },
  },
};

export const manualLocalizationAgentsUiBatch7 = {
  'en-us': enConnectors,
  'en-gb': enConnectors,
  zh: {
    translation: {
      agents: {
        connectors: {
          title: '连接器',
          description:
            '将你的智能体连接到 ChatGPT、Claude Desktop、Codex、Claude Web/移动端以及其他 AI 助手。',
          providers: {
            claudeWeb: 'Claude 网页版',
            claudeDesktop: 'Claude 桌面版',
            claudeCode: 'Claude Code',
            chatgpt: 'ChatGPT',
            codex: 'Codex',
            geminiCode: 'Gemini Code',
            geminiWeb: 'Gemini 网页版',
            qwenCode: 'Qwen Code',
          },
          common: {
            setupInstructions: '设置说明：',
            publishing: '发布中...',
            publishNow: '立即发布',
            resolvingCliPaths: '正在解析 CLI 路径…',
          },
          mcp: {
            title: 'MCP',
            description:
              '通过模型上下文协议（MCP）访问你的智能体。URL 用于远程 HTTP/SSE 客户端，StdIO 用于本地集成。',
            providers: {
              url: 'URL',
              stdio: 'StdIO',
            },
          },
          cli: {
            status: {
              enabling: '启用中…',
              enabled: '✅ MCP 已启用',
              enableMcpServer: '启用 MCP 服务器',
            },
            mcpUrlPublished: '✓ MCP URL 已发布',
            publishMcpUrlFirst: '请先发布你的 MCP URL。',
            steps: {
              reviewCommands: '先检查下面的命令：它们会移除旧服务器并添加当前智能体。',
              clickLaunch: '点击“启动”即可自动执行。',
              copyAndPaste: '或复制后在终端中粘贴执行。',
            },
            commandsWeRun: '将要执行的命令',
            copyCommands: '复制命令',
            emptyMessage: {
              claudeCode: '无法定位打包版 Claude CLI。若可用，将回退到全局 `claude` 二进制。',
              codex: '无法定位打包版 Codex CLI。若可用，将回退到全局 `codex` 二进制。',
              geminiCode: '无法定位打包版 Gemini CLI。若可用，将回退到全局 `gemini` 二进制。',
              qwenCode: '无法定位打包版 Qwen CLI。若可用，将回退到全局 `qwen` 二进制。',
            },
          },
          claudeDesktop: {
            status: {
              configuring: '配置中...',
              configured: '✅ 已配置',
            },
            steps: {
              pressConfigure: '点击下方“配置”按钮。',
              autoConfigure: '系统会自动将此智能体配置到 Claude Desktop。',
              launchClaudeDesktop: '启动 Claude Desktop 即可开始使用该智能体。',
            },
            note: '注意：建议禁用其他连接器，以避免 LLM 混淆。',
            successMessage: '✅ 已成功为 Claude Desktop 完成配置',
            errorMessage: '❌ 配置失败。请使用下方“配置”按钮重试。',
            imageAlt: 'Claude Desktop 使用指南',
          },
          remote: {
            anthropic: {
              goTo: '前往',
              addCustomConnector: '点击“添加自定义连接器”',
              enterMcpEndpoint: '输入上方 MCP 端点',
              note: '注意：建议禁用其他连接器，以避免 LLM 混淆。',
              guideImageAlt: 'Anthropic 远程指南 - 在 Claude.ai 中添加 MCP 连接器',
            },
            chatgpt: {
              steps: {
                openChatgpt: '打开 ChatGPT，并创建或编辑一个 Custom GPT。',
                openActions: '在“Configure”标签中打开“Actions”区域，选择“Add action”。',
                useEndpoint: '使用上方 MCP 端点和生成的 API Key 连接你的智能体。',
              },
              tip: '提示：使用下方“生成说明”按钮可完成 Custom GPT 设置。',
              images: {
                connectorsAlt: 'OpenAI 连接器面板，演示如何添加 MCP 端点',
                devModeAlt: 'OpenAI 开发模式下配置 Custom GPT Actions 的说明',
              },
            },
            generic: {
              steps: {
                copyEndpoint: '复制上方 MCP 端点并生成 API Key。',
                addServer: '在 Cursor、Windsurf 或 Claude Desktop 等客户端中添加新的 MCP 服务器。',
                useEndpointAndKey: '提示时使用刚复制的端点 URL 和 API Key。',
              },
            },
            publishDescription:
              '发布你的智能体后，可获得兼容 Cursor、Windsurf、Claude Desktop 等 MCP 客户端的安全端点。',
            publishHint: '点击下方“发布”按钮创建 MCP 端点。',
          },
          stdio: {
            addStandaloneTitle: '通过 stdio 添加独立 MCP 服务器：',
            steps: {
              updateConfig:
                '更新你的 MCP 配置（Claude Desktop/CLI：~/.claude.json，Codex CLI：~/.config/codex/config.json）。',
              insertJsonEntry: '将下方 JSON 条目插入到“mcpServers”下。',
              restartClient: '重启 MCP 客户端，使其加载 {{serverKey}} 条目。',
            },
            fallbackCommandLabel: '回退命令（用于打印打包路径）：',
            copyCommand: '复制命令',
            unableToGenerateCommand: '无法生成命令。',
            resolvingPackagedPath: '正在解析打包路径…',
            unableResolvePackagedPath: '无法自动解析打包路径。请使用下方回退命令进行输出。',
          },
        },
        wakeWordUpsell: {
          title: '启用智能唤醒',
          description: '开启唤醒词后，可免手动操作直接唤起智能体。',
          introPrefix: '启用后，只需说出',
          examplePhrase: '"Hey Lucas"',
          introSuffix: '，助手就会立即响应并打开语音窗口，让你无需点来点去。',
          whatYouGetTitle: '你将获得',
          benefits: {
            handsFree: '说出“Hey Lucas”即可免手操作唤起助手。',
            customizePhrases: '可为每个智能体自定义唤醒短语。',
            alwaysOn: '工作时支持常开监听。',
          },
          settingsHint: '你可随时在 设置 → 系统 中关闭此功能。',
          actions: {
            openSettings: '打开设置',
            notNow: '暂不',
            enable: '启用智能唤醒',
          },
        },
        toolSelection: {
          filters: {
            selected: '已选',
          },
          searchPlaceholder: '搜索工具...',
          emptyState: {
            title: '没有工具符合当前筛选条件',
            description: '请尝试调整搜索词或筛选条件',
          },
          showingRange: '显示 {{start}}-{{end}} / 共 {{total}} 个工具',
          pageOf: '第 {{page}} / {{total}} 页',
        },
      },
    },
  },
  ja: {
    translation: {
      agents: {
        connectors: {
          title: 'コネクタ',
          description:
            'エージェントを ChatGPT、Claude Desktop、Codex、Claude Web/モバイル、その他の AI アシスタントに接続します。',
          providers: {
            claudeWeb: 'Claude Web',
            claudeDesktop: 'Claude Desktop',
            claudeCode: 'Claude Code',
            chatgpt: 'ChatGPT',
            codex: 'Codex',
            geminiCode: 'Gemini Code',
            geminiWeb: 'Gemini Web',
            qwenCode: 'Qwen Code',
          },
          common: {
            setupInstructions: 'セットアップ手順:',
            publishing: '公開中...',
            publishNow: '今すぐ公開',
            resolvingCliPaths: 'CLI パスを解決中…',
          },
          mcp: {
            title: 'MCP',
            description:
              'Model Context Protocol (MCP) 経由でエージェントにアクセスします。URL はリモート HTTP/SSE クライアント向け、StdIO はローカル連携向けです。',
            providers: {
              url: 'URL',
              stdio: 'StdIO',
            },
          },
          cli: {
            status: {
              enabling: '有効化中…',
              enabled: '✅ MCP 有効',
              enableMcpServer: 'MCP サーバーを有効化',
            },
            mcpUrlPublished: '✓ MCP URL 公開済み',
            publishMcpUrlFirst: '先に MCP URL を公開してください。',
            steps: {
              reviewCommands:
                '以下のコマンドを確認してください。既存サーバーを削除し、このエージェントを追加します。',
              clickLaunch: '「Launch」を押すと自動実行されます。',
              copyAndPaste: 'またはコピーしてターミナルに貼り付けてください。',
            },
            commandsWeRun: '実行するコマンド',
            copyCommands: 'コマンドをコピー',
            emptyMessage: {
              claudeCode:
                'パッケージ版 Claude CLI が見つかりません。利用可能ならグローバルの `claude` を使用します。',
              codex:
                'パッケージ版 Codex CLI が見つかりません。利用可能ならグローバルの `codex` を使用します。',
              geminiCode:
                'パッケージ版 Gemini CLI が見つかりません。利用可能ならグローバルの `gemini` を使用します。',
              qwenCode:
                'パッケージ版 Qwen CLI が見つかりません。利用可能ならグローバルの `qwen` を使用します。',
            },
          },
          claudeDesktop: {
            status: {
              configuring: '設定中...',
              configured: '✅ 設定済み',
            },
            steps: {
              pressConfigure: '下の「Configure」ボタンを押してください。',
              autoConfigure: 'このエージェント用に Claude Desktop が自動設定されます。',
              launchClaudeDesktop:
                'Claude Desktop を起動すると、このエージェントを使い始められます。',
            },
            note: '注: LLM の混乱を避けるため、他のコネクタは無効化することをおすすめします。',
            successMessage: '✅ Claude Desktop 用の設定が完了しました',
            errorMessage: '❌ 設定に失敗しました。下の「Configure」ボタンで再試行してください。',
            imageAlt: 'Claude Desktop ガイド',
          },
          remote: {
            anthropic: {
              goTo: '次へ移動',
              addCustomConnector: '「Add custom connector」をクリック',
              enterMcpEndpoint: '上記の MCP エンドポイントを入力',
              note: '注: LLM の混乱を避けるため、他のコネクタを無効化することを推奨します。',
              guideImageAlt: 'Anthropic Remote Guide - Claude.ai に MCP コネクタを追加する方法',
            },
            chatgpt: {
              steps: {
                openChatgpt: 'ChatGPT を開いて Custom GPT を作成または編集します。',
                openActions:
                  'Configure タブで Actions セクションを開き、「Add action」を選択します。',
                useEndpoint:
                  '上記の MCP エンドポイントと生成した API キーでエージェントを接続します。',
              },
              tip: 'ヒント: 下の「Generate Instructions」ボタンで Custom GPT の設定を完了できます。',
              images: {
                connectorsAlt: 'MCP エンドポイント追加方法を示す OpenAI コネクタ画面',
                devModeAlt: 'Custom GPT の Actions 設定に関する OpenAI 開発モードの説明',
              },
            },
            generic: {
              steps: {
                copyEndpoint: '上の MCP エンドポイントをコピーし、API キーを生成します。',
                addServer:
                  'Cursor、Windsurf、Claude Desktop などのクライアントで新しい MCP サーバーを追加します。',
                useEndpointAndKey:
                  '求められたらコピーしたエンドポイント URL と API キーを使ってください。',
              },
            },
            publishDescription:
              'エージェントを公開すると、Cursor、Windsurf、Claude Desktop などの MCP クライアントで使える安全な MCP エンドポイントを取得できます。',
            publishHint: '下の「Publish」ボタンで MCP エンドポイントを作成します。',
          },
          stdio: {
            addStandaloneTitle: 'standalone MCP サーバーを stdio で追加:',
            steps: {
              updateConfig:
                'MCP 設定を更新します（Claude Desktop/CLI: ~/.claude.json、Codex CLI: ~/.config/codex/config.json）。',
              insertJsonEntry: '下記 JSON エントリを "mcpServers" の下に追加します。',
              restartClient:
                '{{serverKey}} エントリが反映されるよう MCP クライアントを再起動します。',
            },
            fallbackCommandLabel: 'フォールバックコマンド（パッケージパスを表示）:',
            copyCommand: 'コマンドをコピー',
            unableToGenerateCommand: 'コマンドを生成できません。',
            resolvingPackagedPath: 'パッケージパスを解決中…',
            unableResolvePackagedPath:
              'パッケージパスを自動解決できませんでした。下のフォールバックコマンドで出力してください。',
          },
        },
        wakeWordUpsell: {
          title: 'Smart Summon を有効化',
          description: 'ウェイクワードを有効にして、ハンズフリーでエージェントを呼び出します。',
          introPrefix: '有効にすると、',
          examplePhrase: '"Hey Lucas"',
          introSuffix:
            'と言うだけで、すぐに音声ウィンドウが開き、クリック操作なしで作業を続けられます。',
          whatYouGetTitle: 'できること',
          benefits: {
            handsFree: '"Hey Lucas" でハンズフリー起動。',
            customizePhrases: 'エージェントごとにウェイクフレーズをカスタマイズ。',
            alwaysOn: '作業中の常時リスニング。',
          },
          settingsHint: 'この機能は Settings → System からいつでもオフにできます。',
          actions: {
            openSettings: '設定を開く',
            notNow: '今はしない',
            enable: 'Smart Summons を有効化',
          },
        },
        toolSelection: {
          filters: {
            selected: '選択済み',
          },
          searchPlaceholder: 'ツールを検索...',
          emptyState: {
            title: 'フィルターに一致するツールがありません',
            description: '検索条件またはフィルターを調整してください',
          },
          showingRange: '{{total}} 件中 {{start}}-{{end}} を表示',
          pageOf: '{{total}} ページ中 {{page}}',
        },
      },
    },
  },
  ko: {
    translation: {
      agents: {
        connectors: {
          title: '커넥터',
          description:
            '에이전트를 ChatGPT, Claude Desktop, Codex, Claude Web/모바일 및 기타 AI 도우미와 연결하세요.',
          providers: {
            claudeWeb: 'Claude 웹',
            claudeDesktop: 'Claude 데스크톱',
            claudeCode: 'Claude Code',
            chatgpt: 'ChatGPT',
            codex: 'Codex',
            geminiCode: 'Gemini Code',
            geminiWeb: 'Gemini 웹',
            qwenCode: 'Qwen Code',
          },
          common: {
            setupInstructions: '설정 안내:',
            publishing: '게시 중...',
            publishNow: '지금 게시',
            resolvingCliPaths: 'CLI 경로 확인 중…',
          },
          mcp: {
            title: 'MCP',
            description:
              'Model Context Protocol(MCP)로 에이전트에 접근합니다. URL은 원격 HTTP/SSE 클라이언트용, StdIO는 로컬 통합용입니다.',
            providers: {
              url: 'URL',
              stdio: 'StdIO',
            },
          },
          cli: {
            status: {
              enabling: '활성화 중…',
              enabled: '✅ MCP 활성화됨',
              enableMcpServer: 'MCP 서버 활성화',
            },
            mcpUrlPublished: '✓ MCP URL 게시됨',
            publishMcpUrlFirst: '먼저 MCP URL을 게시하세요.',
            steps: {
              reviewCommands:
                '아래 명령을 확인하세요. 기존 서버를 제거하고 이 에이전트를 추가합니다.',
              clickLaunch: 'Launch를 누르면 자동으로 실행됩니다.',
              copyAndPaste: '또는 복사해서 터미널에 붙여넣으세요.',
            },
            commandsWeRun: '실행되는 명령',
            copyCommands: '명령 복사',
            emptyMessage: {
              claudeCode:
                '패키지된 Claude CLI를 찾을 수 없습니다. 가능하면 전역 `claude` 바이너리로 대체합니다.',
              codex:
                '패키지된 Codex CLI를 찾을 수 없습니다. 가능하면 전역 `codex` 바이너리로 대체합니다.',
              geminiCode:
                '패키지된 Gemini CLI를 찾을 수 없습니다. 가능하면 전역 `gemini` 바이너리로 대체합니다.',
              qwenCode:
                '패키지된 Qwen CLI를 찾을 수 없습니다. 가능하면 전역 `qwen` 바이너리로 대체합니다.',
            },
          },
          claudeDesktop: {
            status: {
              configuring: '구성 중...',
              configured: '✅ 구성됨',
            },
            steps: {
              pressConfigure: '아래 Configure 버튼을 누르세요.',
              autoConfigure: '이 에이전트로 Claude Desktop이 자동 구성됩니다.',
              launchClaudeDesktop: 'Claude Desktop을 실행해 이 에이전트를 사용하세요.',
            },
            note: '참고: LLM 혼동을 막기 위해 다른 커넥터를 비활성화하는 것을 권장합니다.',
            successMessage: '✅ Claude Desktop용 구성이 완료되었습니다',
            errorMessage: '❌ 구성에 실패했습니다. 아래 Configure 버튼으로 다시 시도하세요.',
            imageAlt: 'Claude Desktop 가이드',
          },
          remote: {
            anthropic: {
              goTo: '이동:',
              addCustomConnector: '"Add custom connector"를 클릭',
              enterMcpEndpoint: '위 MCP 엔드포인트를 입력',
              note: '참고: LLM 혼동을 막기 위해 다른 커넥터를 끄는 것을 권장합니다.',
              guideImageAlt: 'Anthropic 원격 가이드 - Claude.ai에 MCP 커넥터 추가 방법',
            },
            chatgpt: {
              steps: {
                openChatgpt: 'ChatGPT를 열고 Custom GPT를 새로 만들거나 수정하세요.',
                openActions: 'Configure 탭에서 Actions 섹션을 열고 "Add action"을 선택하세요.',
                useEndpoint: '위 MCP 엔드포인트와 생성한 API 키로 에이전트를 연결하세요.',
              },
              tip: '팁: 아래 Generate Instructions 버튼으로 Custom GPT 설정을 마무리하세요.',
              images: {
                connectorsAlt: 'MCP 엔드포인트 추가 방법을 보여주는 OpenAI 커넥터 화면',
                devModeAlt: 'Custom GPT Actions 설정을 위한 OpenAI 개발 모드 안내',
              },
            },
            generic: {
              steps: {
                copyEndpoint: '위 MCP 엔드포인트를 복사하고 API 키를 생성하세요.',
                addServer:
                  'Cursor, Windsurf, Claude Desktop 같은 클라이언트에 새 MCP 서버를 추가하세요.',
                useEndpointAndKey: '요청 시 복사한 엔드포인트 URL과 API 키를 사용하세요.',
              },
            },
            publishDescription:
              '에이전트를 게시하면 Cursor, Windsurf, Claude Desktop 등 MCP 클라이언트와 호환되는 안전한 MCP 엔드포인트를 받을 수 있습니다.',
            publishHint: '아래 "Publish" 버튼으로 MCP 엔드포인트를 생성하세요.',
          },
          stdio: {
            addStandaloneTitle: 'stdio로 standalone MCP 서버 추가:',
            steps: {
              updateConfig:
                'MCP 설정을 업데이트하세요 (Claude Desktop/CLI: ~/.claude.json, Codex CLI: ~/.config/codex/config.json).',
              insertJsonEntry: '아래 JSON 항목을 "mcpServers" 아래에 넣으세요.',
              restartClient: '{{serverKey}} 항목이 반영되도록 MCP 클라이언트를 재시작하세요.',
            },
            fallbackCommandLabel: '대체 명령(패키지 경로 출력):',
            copyCommand: '명령 복사',
            unableToGenerateCommand: '명령을 생성할 수 없습니다.',
            resolvingPackagedPath: '패키지 경로 확인 중…',
            unableResolvePackagedPath:
              '패키지 경로를 자동으로 확인할 수 없습니다. 아래 대체 명령으로 출력하세요.',
          },
        },
        wakeWordUpsell: {
          title: '스마트 호출 활성화',
          description: '웨이크 워드를 켜서 핸즈프리로 에이전트를 호출하세요.',
          introPrefix: '활성화하면',
          examplePhrase: '"Hey Lucas"',
          introSuffix: '라고 말하는 즉시 음성 창이 열려 클릭 없이 작업을 이어갈 수 있습니다.',
          whatYouGetTitle: '제공 기능',
          benefits: {
            handsFree: '"Hey Lucas"로 핸즈프리 호출.',
            customizePhrases: '에이전트별 웨이크 문구 커스터마이즈.',
            alwaysOn: '작업 중 상시 청취.',
          },
          settingsHint: '설정 → 시스템에서 언제든지 끌 수 있습니다.',
          actions: {
            openSettings: '설정 열기',
            notNow: '나중에',
            enable: '스마트 호출 활성화',
          },
        },
        toolSelection: {
          filters: {
            selected: '선택됨',
          },
          searchPlaceholder: '도구 검색...',
          emptyState: {
            title: '필터와 일치하는 도구가 없습니다',
            description: '검색어나 필터를 조정해 보세요',
          },
          showingRange: '{{total}}개 중 {{start}}-{{end}} 표시',
          pageOf: '{{page}} / {{total}} 페이지',
        },
      },
    },
  },
  hi: {
    translation: {
      agents: {
        connectors: {
          title: 'कनेक्टर्स',
          description:
            'अपने एजेंट को ChatGPT, Claude Desktop, Codex, Claude Web/Mobile और अन्य AI सहायक से जोड़ें।',
          providers: {
            claudeWeb: 'Claude Web',
            claudeDesktop: 'Claude Desktop',
            claudeCode: 'Claude Code',
            chatgpt: 'ChatGPT',
            codex: 'Codex',
            geminiCode: 'Gemini Code',
            geminiWeb: 'Gemini Web',
            qwenCode: 'Qwen Code',
          },
          common: {
            setupInstructions: 'सेटअप निर्देश:',
            publishing: 'प्रकाशित किया जा रहा है...',
            publishNow: 'अभी प्रकाशित करें',
            resolvingCliPaths: 'CLI पथ खोजे जा रहे हैं…',
          },
          mcp: {
            title: 'MCP',
            description:
              'Model Context Protocol (MCP) के ज़रिए अपने एजेंट तक पहुँचें। URL रिमोट HTTP/SSE क्लाइंट के लिए है, और StdIO लोकल इंटिग्रेशन के लिए।',
            providers: {
              url: 'URL',
              stdio: 'StdIO',
            },
          },
          cli: {
            status: {
              enabling: 'सक्रिय किया जा रहा है…',
              enabled: '✅ MCP सक्रिय',
              enableMcpServer: 'MCP सर्वर सक्रिय करें',
            },
            mcpUrlPublished: '✓ MCP URL प्रकाशित',
            publishMcpUrlFirst: 'पहले अपना MCP URL प्रकाशित करें।',
            steps: {
              reviewCommands:
                'नीचे दिए गए कमांड देखें। ये पुराने सर्वर को हटाकर इस एजेंट को जोड़ते हैं।',
              clickLaunch: 'उन्हें अपने-आप चलाने के लिए Launch दबाएँ।',
              copyAndPaste: 'या इन्हें कॉपी करके टर्मिनल में पेस्ट करें।',
            },
            commandsWeRun: 'जो कमांड चलेंगे',
            copyCommands: 'कमांड कॉपी करें',
            emptyMessage: {
              claudeCode:
                'पैकेज्ड Claude CLI नहीं मिला। उपलब्ध होने पर हम ग्लोबल `claude` बाइनरी का उपयोग करेंगे।',
              codex:
                'पैकेज्ड Codex CLI नहीं मिला। उपलब्ध होने पर हम ग्लोबल `codex` बाइनरी का उपयोग करेंगे।',
              geminiCode:
                'पैकेज्ड Gemini CLI नहीं मिला। उपलब्ध होने पर हम ग्लोबल `gemini` बाइनरी का उपयोग करेंगे।',
              qwenCode:
                'पैकेज्ड Qwen CLI नहीं मिला। उपलब्ध होने पर हम ग्लोबल `qwen` बाइनरी का उपयोग करेंगे।',
            },
          },
          claudeDesktop: {
            status: {
              configuring: 'कॉन्फ़िगर किया जा रहा है...',
              configured: '✅ कॉन्फ़िगर हो गया',
            },
            steps: {
              pressConfigure: 'नीचे Configure बटन दबाएँ।',
              autoConfigure: 'यह इस एजेंट के साथ Claude Desktop को अपने-आप कॉन्फ़िगर करेगा।',
              launchClaudeDesktop: 'इस एजेंट का उपयोग शुरू करने के लिए Claude Desktop खोलें।',
            },
            note: 'नोट: LLM के भ्रम से बचने के लिए दूसरे कनेक्टर्स बंद रखने की सलाह है।',
            successMessage: '✅ Claude Desktop के लिए सफलतापूर्वक कॉन्फ़िगर किया गया',
            errorMessage: '❌ कॉन्फ़िगरेशन विफल। फिर प्रयास करने के लिए नीचे Configure बटन दबाएँ।',
            imageAlt: 'Claude Desktop गाइड',
          },
          remote: {
            anthropic: {
              goTo: 'जाएँ',
              addCustomConnector: '"Add custom connector" पर क्लिक करें',
              enterMcpEndpoint: 'ऊपर दिया MCP endpoint दर्ज करें',
              note: 'नोट: LLM को भ्रमित होने से बचाने के लिए अन्य कनेक्टर्स बंद करना बेहतर है।',
              guideImageAlt: 'Anthropic Remote Guide - Claude.ai में MCP connector जोड़ने का तरीका',
            },
            chatgpt: {
              steps: {
                openChatgpt: 'ChatGPT खोलें और एक Custom GPT बनाएँ या संपादित करें।',
                openActions: 'Configure टैब में Actions सेक्शन खोलें और "Add action" चुनें।',
                useEndpoint:
                  'अपने एजेंट को जोड़ने के लिए ऊपर का MCP endpoint और generated API key उपयोग करें।',
              },
              tip: 'टिप: Custom GPT सेटअप पूरा करने के लिए नीचे Generate Instructions बटन इस्तेमाल करें।',
              images: {
                connectorsAlt:
                  'OpenAI connectors पैनल जिसमें MCP endpoint जोड़ने का तरीका दिख रहा है',
                devModeAlt: 'Custom GPT actions कॉन्फ़िगर करने के लिए OpenAI dev mode निर्देश',
              },
            },
            generic: {
              steps: {
                copyEndpoint: 'ऊपर का MCP endpoint कॉपी करें और API key बनाएँ।',
                addServer:
                  'Cursor, Windsurf या Claude Desktop जैसे क्लाइंट में नया MCP server जोड़ें।',
                useEndpointAndKey:
                  'प्रॉम्प्ट आने पर कॉपी किया endpoint URL और API key इस्तेमाल करें।',
              },
            },
            publishDescription:
              'अपने एजेंट को प्रकाशित करें ताकि Cursor, Windsurf, Claude Desktop और अन्य MCP क्लाइंट के साथ संगत सुरक्षित MCP endpoint मिले।',
            publishHint: 'MCP endpoint बनाने के लिए नीचे "Publish" बटन का उपयोग करें।',
          },
          stdio: {
            addStandaloneTitle: 'stdio के जरिए standalone MCP server जोड़ें:',
            steps: {
              updateConfig:
                'अपना MCP config अपडेट करें (Claude Desktop/CLI: ~/.claude.json, Codex CLI: ~/.config/codex/config.json)।',
              insertJsonEntry: 'नीचे दिया JSON एंट्री "mcpServers" के अंदर जोड़ें।',
              restartClient: '{{serverKey}} एंट्री लोड करने के लिए MCP client रीस्टार्ट करें।',
            },
            fallbackCommandLabel: 'Fallback command (पैकेज्ड पथ प्रिंट करता है):',
            copyCommand: 'कमांड कॉपी करें',
            unableToGenerateCommand: 'कमांड जनरेट नहीं किया जा सका।',
            resolvingPackagedPath: 'पैकेज्ड पथ निकाला जा रहा है…',
            unableResolvePackagedPath:
              'पैकेज्ड पथ अपने-आप नहीं निकला। नीचे fallback command से इसे प्रिंट करें।',
          },
        },
        wakeWordUpsell: {
          title: 'Smart Summon सक्षम करें',
          description: 'wake words चालू करें ताकि एजेंट को hands-free बुला सकें।',
          introPrefix: 'सक्षम करने के बाद बस',
          examplePhrase: '"Hey Lucas"',
          introSuffix:
            'कहें। आपकी मदद के लिए तुरंत voice window खुल जाएगी और आपको क्लिक नहीं करना पड़ेगा।',
          whatYouGetTitle: 'आपको क्या मिलेगा',
          benefits: {
            handsFree: '"Hey Lucas" कहकर hands-free एजेंट बुलाएँ।',
            customizePhrases: 'हर एजेंट के लिए wake phrase कस्टमाइज़ करें।',
            alwaysOn: 'काम करते समय हमेशा सुनने की सुविधा।',
          },
          settingsHint: 'इसे आप कभी भी Settings → System में बंद कर सकते हैं।',
          actions: {
            openSettings: 'सेटिंग्स खोलें',
            notNow: 'अभी नहीं',
            enable: 'Smart Summons सक्षम करें',
          },
        },
        toolSelection: {
          filters: {
            selected: 'चयनित',
          },
          searchPlaceholder: 'टूल खोजें...',
          emptyState: {
            title: 'आपके फ़िल्टर से कोई टूल मेल नहीं खाता',
            description: 'अपना सर्च या फ़िल्टर बदलकर देखें',
          },
          showingRange: '{{total}} में से {{start}}-{{end}} टूल दिख रहे हैं',
          pageOf: 'पेज {{page}} / {{total}}',
        },
      },
    },
  },
  es: {
    translation: {
      agents: {
        connectors: {
          title: 'Conectores',
          description:
            'Conecta tu agente con ChatGPT, Claude Desktop, Codex, Claude Web/Mobile y otros asistentes de IA.',
          providers: {
            claudeWeb: 'Claude Web',
            claudeDesktop: 'Claude Desktop',
            claudeCode: 'Claude Code',
            chatgpt: 'ChatGPT',
            codex: 'Codex',
            geminiCode: 'Gemini Code',
            geminiWeb: 'Gemini Web',
            qwenCode: 'Qwen Code',
          },
          common: {
            setupInstructions: 'Instrucciones de configuración:',
            publishing: 'Publicando...',
            publishNow: 'Publicar ahora',
            resolvingCliPaths: 'Resolviendo rutas de CLI…',
          },
          mcp: {
            title: 'MCP',
            description:
              'Accede a tu agente mediante Model Context Protocol (MCP). Usa la URL para clientes remotos HTTP/SSE y StdIO para integraciones locales.',
            providers: {
              url: 'URL',
              stdio: 'StdIO',
            },
          },
          cli: {
            status: {
              enabling: 'Habilitando…',
              enabled: '✅ MCP habilitado',
              enableMcpServer: 'Habilitar servidor MCP',
            },
            mcpUrlPublished: '✓ URL de MCP publicada',
            publishMcpUrlFirst: 'Publica primero tu URL de MCP.',
            steps: {
              reviewCommands:
                'Revisa los comandos de abajo. Eliminan el servidor y agregan este agente.',
              clickLaunch: 'Haz clic en Launch para ejecutarlos automáticamente.',
              copyAndPaste: 'O cópialos y pégalos en tu terminal.',
            },
            commandsWeRun: 'Comandos que ejecutamos',
            copyCommands: 'Copiar comandos',
            emptyMessage: {
              claudeCode:
                'No se pudo localizar el CLI empaquetado de Claude. Usaremos el binario global `claude` si está disponible.',
              codex:
                'No se pudo localizar el CLI empaquetado de Codex. Usaremos el binario global `codex` si está disponible.',
              geminiCode:
                'No se pudo localizar el CLI empaquetado de Gemini. Usaremos el binario global `gemini` si está disponible.',
              qwenCode:
                'No se pudo localizar el CLI empaquetado de Qwen. Usaremos el binario global `qwen` si está disponible.',
            },
          },
          claudeDesktop: {
            status: {
              configuring: 'Configurando...',
              configured: '✅ Configurado',
            },
            steps: {
              pressConfigure: 'Pulsa el botón Configure de abajo.',
              autoConfigure: 'Esto configurará automáticamente Claude Desktop con este agente.',
              launchClaudeDesktop: 'Abre Claude Desktop para empezar a usar este agente.',
            },
            note: 'Nota: recomendamos desactivar otros conectores para evitar confundir al LLM.',
            successMessage: '✅ Configuración completada correctamente para Claude Desktop',
            errorMessage:
              '❌ Falló la configuración. Usa el botón Configure de abajo para intentarlo de nuevo.',
            imageAlt: 'Guía de Claude Desktop',
          },
          remote: {
            anthropic: {
              goTo: 'Ir a',
              addCustomConnector: 'Haz clic en "Add custom connector"',
              enterMcpEndpoint: 'Introduce el endpoint MCP de arriba',
              note: 'Nota: recomendamos desactivar otros conectores para evitar confundir al LLM.',
              guideImageAlt: 'Guía remota de Anthropic - Cómo añadir un conector MCP en Claude.ai',
            },
            chatgpt: {
              steps: {
                openChatgpt: 'Abre ChatGPT y crea o edita un Custom GPT.',
                openActions:
                  'En la pestaña Configure, abre la sección Actions y elige "Add action".',
                useEndpoint:
                  'Usa el endpoint MCP de arriba junto con una API key generada para conectar tu agente.',
              },
              tip: 'Consejo: usa el botón Generate Instructions de abajo para completar la configuración del Custom GPT.',
              images: {
                connectorsAlt:
                  'Panel de conectores de OpenAI mostrando cómo añadir un endpoint MCP',
                devModeAlt:
                  'Instrucciones de modo desarrollo de OpenAI para configurar acciones de Custom GPT',
              },
            },
            generic: {
              steps: {
                copyEndpoint: 'Copia el endpoint MCP de arriba y genera una API key.',
                addServer:
                  'Añade un nuevo servidor MCP en clientes como Cursor, Windsurf o Claude Desktop.',
                useEndpointAndKey:
                  'Cuando se solicite, usa la URL del endpoint copiada y la API key.',
              },
            },
            publishDescription:
              'Publica tu agente para obtener un endpoint MCP seguro compatible con Cursor, Windsurf, Claude Desktop y otros clientes MCP.',
            publishHint: 'Usa el botón "Publish" de abajo para crear un endpoint MCP.',
          },
          stdio: {
            addStandaloneTitle: 'Añade el servidor MCP standalone por stdio:',
            steps: {
              updateConfig:
                'Actualiza tu configuración MCP (Claude Desktop/CLI: ~/.claude.json, Codex CLI: ~/.config/codex/config.json).',
              insertJsonEntry: 'Inserta la entrada JSON de abajo dentro de "mcpServers".',
              restartClient: 'Reinicia tu cliente MCP para que cargue la entrada {{serverKey}}.',
            },
            fallbackCommandLabel: 'Comando de respaldo (imprime la ruta empaquetada):',
            copyCommand: 'Copiar comando',
            unableToGenerateCommand: 'No se pudo generar el comando.',
            resolvingPackagedPath: 'Resolviendo ruta empaquetada…',
            unableResolvePackagedPath:
              'No se pudo resolver automáticamente la ruta empaquetada. Usa el comando de respaldo de abajo para imprimirla.',
          },
        },
        wakeWordUpsell: {
          title: 'Activar invocación inteligente',
          description: 'Activa las palabras de activación para invocar un agente con manos libres.',
          introPrefix: 'Después de activarlo, solo di',
          examplePhrase: '"Hey Lucas"',
          introSuffix:
            'cuando necesites ayuda. Se abrirá una ventana de voz al instante para que sigas trabajando sin hacer clic.',
          whatYouGetTitle: 'Qué obtienes',
          benefits: {
            handsFree: 'Di "Hey Lucas" para invocar tu asistente con manos libres.',
            customizePhrases: 'Personaliza frases de activación para cada agente.',
            alwaysOn: 'Escucha continua mientras trabajas.',
          },
          settingsHint: 'Puedes desactivarlo en cualquier momento en Ajustes → Sistema.',
          actions: {
            openSettings: 'Abrir ajustes',
            notNow: 'Ahora no',
            enable: 'Activar invocación inteligente',
          },
        },
        toolSelection: {
          filters: {
            selected: 'Seleccionado',
          },
          searchPlaceholder: 'Buscar herramientas...',
          emptyState: {
            title: 'Ninguna herramienta coincide con tus filtros',
            description: 'Prueba ajustando la búsqueda o los filtros',
          },
          showingRange: 'Mostrando {{start}}-{{end}} de {{total}} herramientas',
          pageOf: 'Página {{page}} de {{total}}',
        },
      },
    },
  },
  fr: {
    translation: {
      agents: {
        connectors: {
          title: 'Connecteurs',
          description:
            "Connectez votre agent à ChatGPT, Claude Desktop, Codex, Claude Web/Mobile et d'autres assistants IA.",
          providers: {
            claudeWeb: 'Claude Web',
            claudeDesktop: 'Claude Desktop',
            claudeCode: 'Claude Code',
            chatgpt: 'ChatGPT',
            codex: 'Codex',
            geminiCode: 'Gemini Code',
            geminiWeb: 'Gemini Web',
            qwenCode: 'Qwen Code',
          },
          common: {
            setupInstructions: 'Instructions de configuration :',
            publishing: 'Publication en cours...',
            publishNow: 'Publier maintenant',
            resolvingCliPaths: 'Résolution des chemins CLI…',
          },
          mcp: {
            title: 'MCP',
            description:
              "Accédez à votre agent via Model Context Protocol (MCP). Utilisez l'URL pour les clients HTTP/SSE distants et StdIO pour les intégrations locales.",
            providers: {
              url: 'URL',
              stdio: 'StdIO',
            },
          },
          cli: {
            status: {
              enabling: 'Activation…',
              enabled: '✅ MCP activé',
              enableMcpServer: 'Activer le serveur MCP',
            },
            mcpUrlPublished: '✓ URL MCP publiée',
            publishMcpUrlFirst: "Publiez d'abord votre URL MCP.",
            steps: {
              reviewCommands:
                'Vérifiez les commandes ci-dessous. Elles suppriment le serveur puis ajoutent cet agent.',
              clickLaunch: 'Cliquez sur Launch pour les exécuter automatiquement.',
              copyAndPaste: 'Ou copiez-les dans votre terminal.',
            },
            commandsWeRun: 'Commandes exécutées',
            copyCommands: 'Copier les commandes',
            emptyMessage: {
              claudeCode:
                'Impossible de localiser le CLI Claude empaqueté. Nous basculerons sur le binaire global `claude` si disponible.',
              codex:
                'Impossible de localiser le CLI Codex empaqueté. Nous basculerons sur le binaire global `codex` si disponible.',
              geminiCode:
                'Impossible de localiser le CLI Gemini empaqueté. Nous basculerons sur le binaire global `gemini` si disponible.',
              qwenCode:
                'Impossible de localiser le CLI Qwen empaqueté. Nous basculerons sur le binaire global `qwen` si disponible.',
            },
          },
          claudeDesktop: {
            status: {
              configuring: 'Configuration...',
              configured: '✅ Configuré',
            },
            steps: {
              pressConfigure: 'Appuyez sur le bouton Configure ci-dessous.',
              autoConfigure: 'Cela configurera automatiquement Claude Desktop avec cet agent.',
              launchClaudeDesktop: 'Lancez Claude Desktop pour commencer à utiliser cet agent.',
            },
            note: 'Remarque : désactivez les autres connecteurs pour éviter de perturber le LLM.',
            successMessage: '✅ Configuration réussie pour Claude Desktop',
            errorMessage:
              '❌ Échec de la configuration. Utilisez le bouton Configure ci-dessous pour réessayer.',
            imageAlt: 'Guide Claude Desktop',
          },
          remote: {
            anthropic: {
              goTo: 'Accéder à',
              addCustomConnector: 'Cliquez sur "Add custom connector"',
              enterMcpEndpoint: 'Saisissez le point de terminaison MCP ci-dessus',
              note: 'Remarque : nous recommandons de désactiver les autres connecteurs pour éviter de perturber le LLM.',
              guideImageAlt: 'Guide Anthropic distant - Ajouter un connecteur MCP dans Claude.ai',
            },
            chatgpt: {
              steps: {
                openChatgpt: 'Ouvrez ChatGPT et créez ou modifiez un Custom GPT.',
                openActions:
                  'Dans l\'onglet Configure, ouvrez la section Actions et choisissez "Add action".',
                useEndpoint:
                  'Utilisez le point de terminaison MCP ci-dessus avec une clé API générée pour connecter votre agent.',
              },
              tip: 'Astuce : utilisez le bouton Generate Instructions ci-dessous pour finaliser la configuration du Custom GPT.',
              images: {
                connectorsAlt:
                  'Panneau des connecteurs OpenAI montrant comment ajouter un endpoint MCP',
                devModeAlt:
                  'Instructions OpenAI en mode dev pour configurer les actions de Custom GPT',
              },
            },
            generic: {
              steps: {
                copyEndpoint:
                  'Copiez le point de terminaison MCP ci-dessus et générez une clé API.',
                addServer:
                  'Ajoutez un nouveau serveur MCP dans des clients comme Cursor, Windsurf ou Claude Desktop.',
                useEndpointAndKey:
                  "Lorsqu'on vous le demande, utilisez l'URL d'endpoint copiée et la clé API.",
              },
            },
            publishDescription:
              "Publiez votre agent pour obtenir un endpoint MCP sécurisé compatible avec Cursor, Windsurf, Claude Desktop et d'autres clients MCP.",
            publishHint: 'Utilisez le bouton "Publish" ci-dessous pour créer un endpoint MCP.',
          },
          stdio: {
            addStandaloneTitle: 'Ajouter le serveur MCP standalone via stdio :',
            steps: {
              updateConfig:
                'Mettez à jour votre configuration MCP (Claude Desktop/CLI : ~/.claude.json, Codex CLI : ~/.config/codex/config.json).',
              insertJsonEntry: 'Insérez l\'entrée JSON ci-dessous sous "mcpServers".',
              restartClient:
                "Redémarrez votre client MCP pour prendre en compte l'entrée {{serverKey}}.",
            },
            fallbackCommandLabel: 'Commande de secours (affiche le chemin empaqueté) :',
            copyCommand: 'Copier la commande',
            unableToGenerateCommand: 'Impossible de générer la commande.',
            resolvingPackagedPath: 'Résolution du chemin empaqueté…',
            unableResolvePackagedPath:
              "Impossible de résoudre automatiquement le chemin empaqueté. Utilisez la commande de secours ci-dessous pour l'afficher.",
          },
        },
        wakeWordUpsell: {
          title: "Activer l'invocation intelligente",
          description: "Activez les mots d'activation pour invoquer un agent en mains libres.",
          introPrefix: 'Après activation, dites simplement',
          examplePhrase: '"Hey Lucas"',
          introSuffix:
            "quand vous avez besoin de votre assistant. Une fenêtre vocale s'ouvre instantanément pour continuer à travailler sans cliquer.",
          whatYouGetTitle: 'Ce que vous obtenez',
          benefits: {
            handsFree: 'Dites "Hey Lucas" pour invoquer votre assistant en mains libres.',
            customizePhrases: "Personnalisez les phrases d'activation pour chaque agent.",
            alwaysOn: 'Écoute permanente pendant que vous travaillez.',
          },
          settingsHint: 'Vous pouvez désactiver cela à tout moment dans Réglages → Système.',
          actions: {
            openSettings: 'Ouvrir les réglages',
            notNow: 'Pas maintenant',
            enable: "Activer l'invocation intelligente",
          },
        },
        toolSelection: {
          filters: {
            selected: 'Sélectionné',
          },
          searchPlaceholder: 'Rechercher des outils...',
          emptyState: {
            title: 'Aucun outil ne correspond à vos filtres',
            description: "Essayez d'ajuster votre recherche ou vos filtres",
          },
          showingRange: 'Affichage de {{start}} à {{end}} sur {{total}} outils',
          pageOf: 'Page {{page}} sur {{total}}',
        },
      },
    },
  },
  de: {
    translation: {
      agents: {
        connectors: {
          title: 'Konnektoren',
          description:
            'Verbinde deinen Agenten mit ChatGPT, Claude Desktop, Codex, Claude Web/Mobile und anderen KI-Assistenten.',
          providers: {
            claudeWeb: 'Claude Web',
            claudeDesktop: 'Claude Desktop',
            claudeCode: 'Claude Code',
            chatgpt: 'ChatGPT',
            codex: 'Codex',
            geminiCode: 'Gemini Code',
            geminiWeb: 'Gemini Web',
            qwenCode: 'Qwen Code',
          },
          common: {
            setupInstructions: 'Einrichtungsanleitung:',
            publishing: 'Wird veröffentlicht...',
            publishNow: 'Jetzt veröffentlichen',
            resolvingCliPaths: 'CLI-Pfade werden aufgelöst…',
          },
          mcp: {
            title: 'MCP',
            description:
              'Greife über Model Context Protocol (MCP) auf deinen Agenten zu. Verwende die URL für entfernte HTTP/SSE-Clients oder StdIO für lokale Integrationen.',
            providers: {
              url: 'URL',
              stdio: 'StdIO',
            },
          },
          cli: {
            status: {
              enabling: 'Wird aktiviert…',
              enabled: '✅ MCP aktiviert',
              enableMcpServer: 'MCP-Server aktivieren',
            },
            mcpUrlPublished: '✓ MCP-URL veröffentlicht',
            publishMcpUrlFirst: 'Veröffentliche zuerst deine MCP-URL.',
            steps: {
              reviewCommands:
                'Prüfe die untenstehenden Befehle. Sie entfernen den Server und fügen diesen Agenten hinzu.',
              clickLaunch: 'Klicke auf Launch, um sie automatisch auszuführen.',
              copyAndPaste: 'Oder kopiere sie und füge sie im Terminal ein.',
            },
            commandsWeRun: 'Ausgeführte Befehle',
            copyCommands: 'Befehle kopieren',
            emptyMessage: {
              claudeCode:
                'Die gepackte Claude-CLI konnte nicht gefunden werden. Falls verfügbar, wird auf die globale `claude`-Binärdatei zurückgegriffen.',
              codex:
                'Die gepackte Codex-CLI konnte nicht gefunden werden. Falls verfügbar, wird auf die globale `codex`-Binärdatei zurückgegriffen.',
              geminiCode:
                'Die gepackte Gemini-CLI konnte nicht gefunden werden. Falls verfügbar, wird auf die globale `gemini`-Binärdatei zurückgegriffen.',
              qwenCode:
                'Die gepackte Qwen-CLI konnte nicht gefunden werden. Falls verfügbar, wird auf die globale `qwen`-Binärdatei zurückgegriffen.',
            },
          },
          claudeDesktop: {
            status: {
              configuring: 'Wird konfiguriert...',
              configured: '✅ Konfiguriert',
            },
            steps: {
              pressConfigure: 'Drücke unten auf die Schaltfläche Configure.',
              autoConfigure:
                'Dadurch wird Claude Desktop automatisch für diesen Agenten konfiguriert.',
              launchClaudeDesktop: 'Starte Claude Desktop, um diesen Agenten zu verwenden.',
            },
            note: 'Hinweis: Deaktiviere andere Konnektoren, um Verwirrung beim LLM zu vermeiden.',
            successMessage: '✅ Erfolgreich für Claude Desktop konfiguriert',
            errorMessage:
              '❌ Konfiguration fehlgeschlagen. Nutze die Schaltfläche Configure unten, um es erneut zu versuchen.',
            imageAlt: 'Claude Desktop Anleitung',
          },
          remote: {
            anthropic: {
              goTo: 'Gehe zu',
              addCustomConnector: 'Klicke auf "Add custom connector"',
              enterMcpEndpoint: 'Trage den MCP-Endpunkt oben ein',
              note: 'Hinweis: Wir empfehlen, andere Konnektoren zu deaktivieren, damit das LLM nicht verwirrt wird.',
              guideImageAlt: 'Anthropic Remote Guide - MCP-Konnektor in Claude.ai hinzufügen',
            },
            chatgpt: {
              steps: {
                openChatgpt: 'Öffne ChatGPT und erstelle oder bearbeite ein Custom GPT.',
                openActions: 'Öffne im Configure-Tab den Bereich Actions und wähle "Add action".',
                useEndpoint:
                  'Nutze den MCP-Endpunkt oben zusammen mit einem erzeugten API-Schlüssel, um deinen Agenten zu verbinden.',
              },
              tip: 'Tipp: Nutze unten die Schaltfläche Generate Instructions, um das Custom-GPT-Setup abzuschließen.',
              images: {
                connectorsAlt:
                  'OpenAI-Connector-Panel mit Anleitung zum Hinzufügen eines MCP-Endpunkts',
                devModeAlt: 'OpenAI-Dev-Mode-Anleitung zum Konfigurieren von Custom-GPT-Actions',
              },
            },
            generic: {
              steps: {
                copyEndpoint: 'Kopiere den MCP-Endpunkt oben und erstelle einen API-Schlüssel.',
                addServer:
                  'Füge in Clients wie Cursor, Windsurf oder Claude Desktop einen neuen MCP-Server hinzu.',
                useEndpointAndKey:
                  'Verwende bei der Abfrage die kopierte Endpunkt-URL und den API-Schlüssel.',
              },
            },
            publishDescription:
              'Veröffentliche deinen Agenten, um einen sicheren MCP-Endpunkt zu erhalten, der mit Cursor, Windsurf, Claude Desktop und anderen MCP-Clients kompatibel ist.',
            publishHint:
              'Nutze unten die Schaltfläche "Publish", um einen MCP-Endpunkt zu erstellen.',
          },
          stdio: {
            addStandaloneTitle: 'Standalone-MCP-Server über stdio hinzufügen:',
            steps: {
              updateConfig:
                'Aktualisiere deine MCP-Konfiguration (Claude Desktop/CLI: ~/.claude.json, Codex CLI: ~/.config/codex/config.json).',
              insertJsonEntry: 'Füge den untenstehenden JSON-Eintrag unter "mcpServers" ein.',
              restartClient:
                'Starte deinen MCP-Client neu, damit der Eintrag {{serverKey}} übernommen wird.',
            },
            fallbackCommandLabel: 'Fallback-Befehl (gibt den gepackten Pfad aus):',
            copyCommand: 'Befehl kopieren',
            unableToGenerateCommand: 'Befehl konnte nicht erstellt werden.',
            resolvingPackagedPath: 'Gepackter Pfad wird aufgelöst…',
            unableResolvePackagedPath:
              'Der gepackte Pfad konnte nicht automatisch aufgelöst werden. Nutze den Fallback-Befehl unten, um ihn auszugeben.',
          },
        },
        wakeWordUpsell: {
          title: 'Smart Summon aktivieren',
          description: 'Aktiviere Wake Words, um einen Agenten freihändig aufzurufen.',
          introPrefix: 'Nach der Aktivierung sag einfach',
          examplePhrase: '"Hey Lucas"',
          introSuffix:
            'wann immer du deinen Assistenten brauchst. Ein Sprachfenster öffnet sich sofort, damit du ohne Klicken weiterarbeiten kannst.',
          whatYouGetTitle: 'Was du bekommst',
          benefits: {
            handsFree: 'Sage "Hey Lucas", um deinen Assistenten freihändig aufzurufen.',
            customizePhrases: 'Passe Wake-Phrasen für jeden Agenten an.',
            alwaysOn: 'Dauerhaftes Zuhören während der Arbeit.',
          },
          settingsHint: 'Du kannst dies jederzeit unter Einstellungen → System deaktivieren.',
          actions: {
            openSettings: 'Einstellungen öffnen',
            notNow: 'Nicht jetzt',
            enable: 'Smart Summons aktivieren',
          },
        },
        toolSelection: {
          filters: {
            selected: 'Ausgewählt',
          },
          searchPlaceholder: 'Tools suchen...',
          emptyState: {
            title: 'Keine Tools entsprechen deinen Filtern',
            description: 'Passe deine Suche oder Filter an',
          },
          showingRange: '{{start}}-{{end}} von {{total}} Tools werden angezeigt',
          pageOf: 'Seite {{page}} von {{total}}',
        },
      },
    },
  },
  it: {
    translation: {
      agents: {
        connectors: {
          title: 'Connettori',
          description:
            'Collega il tuo agente a ChatGPT, Claude Desktop, Codex, Claude Web/Mobile e altri assistenti AI.',
          providers: {
            claudeWeb: 'Claude Web',
            claudeDesktop: 'Claude Desktop',
            claudeCode: 'Claude Code',
            chatgpt: 'ChatGPT',
            codex: 'Codex',
            geminiCode: 'Gemini Code',
            geminiWeb: 'Gemini Web',
            qwenCode: 'Qwen Code',
          },
          common: {
            setupInstructions: 'Istruzioni di configurazione:',
            publishing: 'Pubblicazione in corso...',
            publishNow: 'Pubblica ora',
            resolvingCliPaths: 'Risoluzione percorsi CLI…',
          },
          mcp: {
            title: 'MCP',
            description:
              "Accedi al tuo agente tramite Model Context Protocol (MCP). Usa l'URL per client remoti HTTP/SSE e StdIO per integrazioni locali.",
            providers: {
              url: 'URL',
              stdio: 'StdIO',
            },
          },
          cli: {
            status: {
              enabling: 'Abilitazione…',
              enabled: '✅ MCP abilitato',
              enableMcpServer: 'Abilita server MCP',
            },
            mcpUrlPublished: '✓ URL MCP pubblicato',
            publishMcpUrlFirst: 'Pubblica prima il tuo URL MCP.',
            steps: {
              reviewCommands:
                'Controlla i comandi qui sotto. Rimuovono il server e aggiungono questo agente.',
              clickLaunch: 'Fai clic su Launch per eseguirli automaticamente.',
              copyAndPaste: 'Oppure copiali e incollali nel terminale.',
            },
            commandsWeRun: 'Comandi eseguiti',
            copyCommands: 'Copia comandi',
            emptyMessage: {
              claudeCode:
                'Impossibile trovare la CLI Claude pacchettizzata. Se disponibile, useremo il binario globale `claude`.',
              codex:
                'Impossibile trovare la CLI Codex pacchettizzata. Se disponibile, useremo il binario globale `codex`.',
              geminiCode:
                'Impossibile trovare la CLI Gemini pacchettizzata. Se disponibile, useremo il binario globale `gemini`.',
              qwenCode:
                'Impossibile trovare la CLI Qwen pacchettizzata. Se disponibile, useremo il binario globale `qwen`.',
            },
          },
          claudeDesktop: {
            status: {
              configuring: 'Configurazione...',
              configured: '✅ Configurato',
            },
            steps: {
              pressConfigure: 'Premi il pulsante Configure qui sotto.',
              autoConfigure: 'Configurerà automaticamente Claude Desktop con questo agente.',
              launchClaudeDesktop: 'Avvia Claude Desktop per iniziare a usare questo agente.',
            },
            note: 'Nota: disattiva gli altri connettori per evitare confusione nel LLM.',
            successMessage: '✅ Configurazione completata con successo per Claude Desktop',
            errorMessage:
              '❌ Configurazione non riuscita. Usa il pulsante Configure qui sotto per riprovare.',
            imageAlt: 'Guida Claude Desktop',
          },
          remote: {
            anthropic: {
              goTo: 'Vai a',
              addCustomConnector: 'Fai clic su "Add custom connector"',
              enterMcpEndpoint: "Inserisci l'endpoint MCP sopra",
              note: 'Nota: consigliamo di disattivare gli altri connettori per evitare confusione nel LLM.',
              guideImageAlt:
                'Guida remota Anthropic - Come aggiungere un connettore MCP in Claude.ai',
            },
            chatgpt: {
              steps: {
                openChatgpt: 'Apri ChatGPT e crea o modifica un Custom GPT.',
                openActions:
                  'Nella scheda Configure, apri la sezione Actions e scegli "Add action".',
                useEndpoint:
                  "Usa l'endpoint MCP sopra con una API key generata per collegare il tuo agente.",
              },
              tip: 'Suggerimento: usa il pulsante Generate Instructions qui sotto per completare la configurazione del Custom GPT.',
              images: {
                connectorsAlt:
                  'Pannello connettori OpenAI che mostra come aggiungere un endpoint MCP',
                devModeAlt:
                  'Istruzioni OpenAI in modalità dev per configurare le azioni Custom GPT',
              },
            },
            generic: {
              steps: {
                copyEndpoint: "Copia l'endpoint MCP sopra e genera una API key.",
                addServer:
                  'Aggiungi un nuovo server MCP in client come Cursor, Windsurf o Claude Desktop.',
                useEndpointAndKey: "Quando richiesto, usa l'URL endpoint copiato e la API key.",
              },
            },
            publishDescription:
              'Pubblica il tuo agente per ottenere un endpoint MCP sicuro compatibile con Cursor, Windsurf, Claude Desktop e altri client MCP.',
            publishHint: 'Usa il pulsante "Publish" qui sotto per creare un endpoint MCP.',
          },
          stdio: {
            addStandaloneTitle: 'Aggiungi il server MCP standalone via stdio:',
            steps: {
              updateConfig:
                'Aggiorna la configurazione MCP (Claude Desktop/CLI: ~/.claude.json, Codex CLI: ~/.config/codex/config.json).',
              insertJsonEntry: 'Inserisci la voce JSON qui sotto dentro "mcpServers".',
              restartClient: 'Riavvia il client MCP per caricare la voce {{serverKey}}.',
            },
            fallbackCommandLabel: 'Comando di fallback (stampa il percorso pacchettizzato):',
            copyCommand: 'Copia comando',
            unableToGenerateCommand: 'Impossibile generare il comando.',
            resolvingPackagedPath: 'Risoluzione percorso pacchettizzato…',
            unableResolvePackagedPath:
              'Impossibile risolvere automaticamente il percorso pacchettizzato. Usa il comando di fallback qui sotto per stamparlo.',
          },
        },
        wakeWordUpsell: {
          title: 'Abilita richiamo intelligente',
          description: 'Attiva le wake word per richiamare un agente a mani libere.',
          introPrefix: "Dopo l'attivazione, basta dire",
          examplePhrase: '"Hey Lucas"',
          introSuffix:
            'quando hai bisogno del tuo assistente. Si apre subito una finestra vocale così continui a lavorare senza clic.',
          whatYouGetTitle: 'Cosa ottieni',
          benefits: {
            handsFree: 'Di\' "Hey Lucas" per richiamare l\'assistente a mani libere.',
            customizePhrases: 'Personalizza le frasi di attivazione per ogni agente.',
            alwaysOn: 'Ascolto sempre attivo mentre lavori.',
          },
          settingsHint: 'Puoi disattivarlo in qualsiasi momento da Impostazioni → Sistema.',
          actions: {
            openSettings: 'Apri impostazioni',
            notNow: 'Non ora',
            enable: 'Abilita richiamo intelligente',
          },
        },
        toolSelection: {
          filters: {
            selected: 'Selezionato',
          },
          searchPlaceholder: 'Cerca strumenti...',
          emptyState: {
            title: 'Nessuno strumento corrisponde ai filtri',
            description: 'Prova a modificare ricerca o filtri',
          },
          showingRange: 'Mostrando {{start}}-{{end}} di {{total}} strumenti',
          pageOf: 'Pagina {{page}} di {{total}}',
        },
      },
    },
  },
  pt: {
    translation: {
      agents: {
        connectors: {
          title: 'Conectores',
          description:
            'Conecte seu agente ao ChatGPT, Claude Desktop, Codex, Claude Web/Mobile e outros assistentes de IA.',
          providers: {
            claudeWeb: 'Claude Web',
            claudeDesktop: 'Claude Desktop',
            claudeCode: 'Claude Code',
            chatgpt: 'ChatGPT',
            codex: 'Codex',
            geminiCode: 'Gemini Code',
            geminiWeb: 'Gemini Web',
            qwenCode: 'Qwen Code',
          },
          common: {
            setupInstructions: 'Instruções de configuração:',
            publishing: 'Publicando...',
            publishNow: 'Publicar agora',
            resolvingCliPaths: 'Resolvendo caminhos de CLI…',
          },
          mcp: {
            title: 'MCP',
            description:
              'Acesse seu agente via Model Context Protocol (MCP). Use a URL para clientes remotos HTTP/SSE e StdIO para integrações locais.',
            providers: {
              url: 'URL',
              stdio: 'StdIO',
            },
          },
          cli: {
            status: {
              enabling: 'Ativando…',
              enabled: '✅ MCP ativado',
              enableMcpServer: 'Ativar servidor MCP',
            },
            mcpUrlPublished: '✓ URL MCP publicada',
            publishMcpUrlFirst: 'Publique primeiro sua URL MCP.',
            steps: {
              reviewCommands:
                'Revise os comandos abaixo. Eles removem o servidor e adicionam este agente.',
              clickLaunch: 'Clique em Launch para executá-los automaticamente.',
              copyAndPaste: 'Ou copie e cole no seu terminal.',
            },
            commandsWeRun: 'Comandos executados',
            copyCommands: 'Copiar comandos',
            emptyMessage: {
              claudeCode:
                'Não foi possível localizar o CLI empacotado do Claude. Faremos fallback para o binário global `claude` se disponível.',
              codex:
                'Não foi possível localizar o CLI empacotado do Codex. Faremos fallback para o binário global `codex` se disponível.',
              geminiCode:
                'Não foi possível localizar o CLI empacotado do Gemini. Faremos fallback para o binário global `gemini` se disponível.',
              qwenCode:
                'Não foi possível localizar o CLI empacotado do Qwen. Faremos fallback para o binário global `qwen` se disponível.',
            },
          },
          claudeDesktop: {
            status: {
              configuring: 'Configurando...',
              configured: '✅ Configurado',
            },
            steps: {
              pressConfigure: 'Pressione o botão Configure abaixo.',
              autoConfigure: 'Isso configurará automaticamente o Claude Desktop com este agente.',
              launchClaudeDesktop: 'Abra o Claude Desktop para começar a usar este agente.',
            },
            note: 'Observação: desative outros conectores para evitar confundir o LLM.',
            successMessage: '✅ Configurado com sucesso para Claude Desktop',
            errorMessage:
              '❌ Falha na configuração. Use o botão Configure abaixo para tentar novamente.',
            imageAlt: 'Guia do Claude Desktop',
          },
          remote: {
            anthropic: {
              goTo: 'Acesse',
              addCustomConnector: 'Clique em "Add custom connector"',
              enterMcpEndpoint: 'Informe o endpoint MCP acima',
              note: 'Observação: recomendamos desativar outros conectores para não confundir o LLM.',
              guideImageAlt: 'Guia remoto da Anthropic - Como adicionar conector MCP no Claude.ai',
            },
            chatgpt: {
              steps: {
                openChatgpt: 'Abra o ChatGPT e crie ou edite um Custom GPT.',
                openActions: 'Na aba Configure, abra a seção Actions e escolha "Add action".',
                useEndpoint:
                  'Use o endpoint MCP acima com uma API key gerada para conectar seu agente.',
              },
              tip: 'Dica: use o botão Generate Instructions abaixo para concluir a configuração do Custom GPT.',
              images: {
                connectorsAlt:
                  'Painel de conectores da OpenAI mostrando como adicionar um endpoint MCP',
                devModeAlt: 'Instruções do modo dev da OpenAI para configurar ações de Custom GPT',
              },
            },
            generic: {
              steps: {
                copyEndpoint: 'Copie o endpoint MCP acima e gere uma API key.',
                addServer:
                  'Adicione um novo servidor MCP em clientes como Cursor, Windsurf ou Claude Desktop.',
                useEndpointAndKey: 'Quando solicitado, use a URL do endpoint copiada e a API key.',
              },
            },
            publishDescription:
              'Publique seu agente para obter um endpoint MCP seguro compatível com Cursor, Windsurf, Claude Desktop e outros clientes MCP.',
            publishHint: 'Use o botão "Publish" abaixo para criar um endpoint MCP.',
          },
          stdio: {
            addStandaloneTitle: 'Adicione o servidor MCP standalone via stdio:',
            steps: {
              updateConfig:
                'Atualize sua configuração MCP (Claude Desktop/CLI: ~/.claude.json, Codex CLI: ~/.config/codex/config.json).',
              insertJsonEntry: 'Insira a entrada JSON abaixo em "mcpServers".',
              restartClient: 'Reinicie seu cliente MCP para carregar a entrada {{serverKey}}.',
            },
            fallbackCommandLabel: 'Comando de fallback (imprime o caminho empacotado):',
            copyCommand: 'Copiar comando',
            unableToGenerateCommand: 'Não foi possível gerar o comando.',
            resolvingPackagedPath: 'Resolvendo caminho empacotado…',
            unableResolvePackagedPath:
              'Não foi possível resolver automaticamente o caminho empacotado. Use o comando de fallback abaixo para imprimi-lo.',
          },
        },
        wakeWordUpsell: {
          title: 'Ativar invocação inteligente',
          description: 'Ative palavras de ativação para chamar um agente sem usar as mãos.',
          introPrefix: 'Depois de ativar, basta dizer',
          examplePhrase: '"Hey Lucas"',
          introSuffix:
            'sempre que precisar do seu assistente. Uma janela de voz abre na hora para você continuar trabalhando sem cliques.',
          whatYouGetTitle: 'O que você recebe',
          benefits: {
            handsFree: 'Diga "Hey Lucas" para chamar seu assistente com mãos livres.',
            customizePhrases: 'Personalize frases de ativação para cada agente.',
            alwaysOn: 'Escuta contínua enquanto você trabalha.',
          },
          settingsHint: 'Você pode desativar isso a qualquer momento em Configurações → Sistema.',
          actions: {
            openSettings: 'Abrir configurações',
            notNow: 'Agora não',
            enable: 'Ativar invocação inteligente',
          },
        },
        toolSelection: {
          filters: {
            selected: 'Selecionado',
          },
          searchPlaceholder: 'Pesquisar ferramentas...',
          emptyState: {
            title: 'Nenhuma ferramenta corresponde aos seus filtros',
            description: 'Tente ajustar sua busca ou os filtros',
          },
          showingRange: 'Mostrando {{start}}-{{end}} de {{total}} ferramentas',
          pageOf: 'Página {{page}} de {{total}}',
        },
      },
    },
  },
  ru: {
    translation: {
      agents: {
        connectors: {
          title: 'Коннекторы',
          description:
            'Подключите вашего агента к ChatGPT, Claude Desktop, Codex, Claude Web/Mobile и другим ИИ-помощникам.',
          providers: {
            claudeWeb: 'Claude Web',
            claudeDesktop: 'Claude Desktop',
            claudeCode: 'Claude Code',
            chatgpt: 'ChatGPT',
            codex: 'Codex',
            geminiCode: 'Gemini Code',
            geminiWeb: 'Gemini Web',
            qwenCode: 'Qwen Code',
          },
          common: {
            setupInstructions: 'Инструкция по настройке:',
            publishing: 'Публикация...',
            publishNow: 'Опубликовать сейчас',
            resolvingCliPaths: 'Определение путей CLI…',
          },
          mcp: {
            title: 'MCP',
            description:
              'Доступ к агенту через Model Context Protocol (MCP). URL для удалённых HTTP/SSE-клиентов, StdIO — для локальных интеграций.',
            providers: {
              url: 'URL',
              stdio: 'StdIO',
            },
          },
          cli: {
            status: {
              enabling: 'Включение…',
              enabled: '✅ MCP включён',
              enableMcpServer: 'Включить MCP-сервер',
            },
            mcpUrlPublished: '✓ MCP URL опубликован',
            publishMcpUrlFirst: 'Сначала опубликуйте MCP URL.',
            steps: {
              reviewCommands:
                'Проверьте команды ниже. Они удаляют сервер и добавляют этого агента.',
              clickLaunch: 'Нажмите Launch, чтобы выполнить их автоматически.',
              copyAndPaste: 'Или скопируйте и вставьте их в терминал.',
            },
            commandsWeRun: 'Выполняемые команды',
            copyCommands: 'Копировать команды',
            emptyMessage: {
              claudeCode:
                'Не удалось найти упакованный Claude CLI. Если доступен, будет использован глобальный `claude`.',
              codex:
                'Не удалось найти упакованный Codex CLI. Если доступен, будет использован глобальный `codex`.',
              geminiCode:
                'Не удалось найти упакованный Gemini CLI. Если доступен, будет использован глобальный `gemini`.',
              qwenCode:
                'Не удалось найти упакованный Qwen CLI. Если доступен, будет использован глобальный `qwen`.',
            },
          },
          claudeDesktop: {
            status: {
              configuring: 'Настройка...',
              configured: '✅ Настроено',
            },
            steps: {
              pressConfigure: 'Нажмите кнопку Configure ниже.',
              autoConfigure: 'Claude Desktop будет автоматически настроен с этим агентом.',
              launchClaudeDesktop:
                'Запустите Claude Desktop, чтобы начать использовать этого агента.',
            },
            note: 'Примечание: отключите другие коннекторы, чтобы не путать LLM.',
            successMessage: '✅ Успешно настроено для Claude Desktop',
            errorMessage:
              '❌ Ошибка настройки. Используйте кнопку Configure ниже, чтобы попробовать снова.',
            imageAlt: 'Руководство Claude Desktop',
          },
          remote: {
            anthropic: {
              goTo: 'Перейдите на',
              addCustomConnector: 'Нажмите "Add custom connector"',
              enterMcpEndpoint: 'Введите MCP-эндпоинт выше',
              note: 'Примечание: рекомендуем отключить другие коннекторы, чтобы не запутать LLM.',
              guideImageAlt:
                'Удалённое руководство Anthropic — как добавить MCP-коннектор в Claude.ai',
            },
            chatgpt: {
              steps: {
                openChatgpt: 'Откройте ChatGPT и создайте или отредактируйте Custom GPT.',
                openActions:
                  'На вкладке Configure откройте раздел Actions и выберите "Add action".',
                useEndpoint:
                  'Используйте MCP-эндпоинт выше и сгенерированный API-ключ, чтобы подключить агента.',
              },
              tip: 'Совет: используйте кнопку Generate Instructions ниже, чтобы завершить настройку Custom GPT.',
              images: {
                connectorsAlt: 'Панель коннекторов OpenAI с примером добавления MCP-эндпоинта',
                devModeAlt: 'Инструкции OpenAI dev mode по настройке действий Custom GPT',
              },
            },
            generic: {
              steps: {
                copyEndpoint: 'Скопируйте MCP-эндпоинт выше и сгенерируйте API-ключ.',
                addServer:
                  'Добавьте новый MCP-сервер в клиентах вроде Cursor, Windsurf или Claude Desktop.',
                useEndpointAndKey:
                  'При запросе используйте скопированный URL эндпоинта и API-ключ.',
              },
            },
            publishDescription:
              'Опубликуйте агента, чтобы получить безопасный MCP-эндпоинт, совместимый с Cursor, Windsurf, Claude Desktop и другими MCP-клиентами.',
            publishHint: 'Используйте кнопку "Publish" ниже, чтобы создать MCP-эндпоинт.',
          },
          stdio: {
            addStandaloneTitle: 'Добавьте standalone MCP-сервер через stdio:',
            steps: {
              updateConfig:
                'Обновите конфиг MCP (Claude Desktop/CLI: ~/.claude.json, Codex CLI: ~/.config/codex/config.json).',
              insertJsonEntry: 'Вставьте JSON-запись ниже в "mcpServers".',
              restartClient: 'Перезапустите MCP-клиент, чтобы подхватить запись {{serverKey}}.',
            },
            fallbackCommandLabel: 'Резервная команда (печатает путь из пакета):',
            copyCommand: 'Копировать команду',
            unableToGenerateCommand: 'Не удалось сгенерировать команду.',
            resolvingPackagedPath: 'Определение пути из пакета…',
            unableResolvePackagedPath:
              'Не удалось автоматически определить путь из пакета. Используйте резервную команду ниже, чтобы вывести его.',
          },
        },
        wakeWordUpsell: {
          title: 'Включить умный вызов',
          description: 'Включите ключевые слова, чтобы вызывать агента без рук.',
          introPrefix: 'После включения просто скажите',
          examplePhrase: '"Hey Lucas"',
          introSuffix:
            'когда вам нужен помощник. Голосовое окно откроется сразу, и вы сможете продолжать работу без кликов.',
          whatYouGetTitle: 'Что вы получите',
          benefits: {
            handsFree: 'Скажите "Hey Lucas", чтобы вызвать помощника без рук.',
            customizePhrases: 'Настраивайте фразы активации для каждого агента.',
            alwaysOn: 'Постоянное прослушивание во время работы.',
          },
          settingsHint: 'Эту функцию можно отключить в любой момент в Настройки → Система.',
          actions: {
            openSettings: 'Открыть настройки',
            notNow: 'Не сейчас',
            enable: 'Включить умный вызов',
          },
        },
        toolSelection: {
          filters: {
            selected: 'Выбрано',
          },
          searchPlaceholder: 'Поиск инструментов...',
          emptyState: {
            title: 'Нет инструментов под текущие фильтры',
            description: 'Попробуйте изменить поиск или фильтры',
          },
          showingRange: 'Показано {{start}}-{{end}} из {{total}} инструментов',
          pageOf: 'Страница {{page}} из {{total}}',
        },
      },
    },
  },
  pl: {
    translation: {
      agents: {
        connectors: {
          title: 'Łączniki',
          description:
            'Połącz agenta z ChatGPT, Claude Desktop, Codex, Claude Web/Mobile i innymi asystentami AI.',
          providers: {
            claudeWeb: 'Claude Web',
            claudeDesktop: 'Claude Desktop',
            claudeCode: 'Claude Code',
            chatgpt: 'ChatGPT',
            codex: 'Codex',
            geminiCode: 'Gemini Code',
            geminiWeb: 'Gemini Web',
            qwenCode: 'Qwen Code',
          },
          common: {
            setupInstructions: 'Instrukcje konfiguracji:',
            publishing: 'Publikowanie...',
            publishNow: 'Opublikuj teraz',
            resolvingCliPaths: 'Rozwiązywanie ścieżek CLI…',
          },
          mcp: {
            title: 'MCP',
            description:
              'Uzyskaj dostęp do agenta przez Model Context Protocol (MCP). URL dla zdalnych klientów HTTP/SSE, a StdIO dla integracji lokalnych.',
            providers: {
              url: 'URL',
              stdio: 'StdIO',
            },
          },
          cli: {
            status: {
              enabling: 'Włączanie…',
              enabled: '✅ MCP włączony',
              enableMcpServer: 'Włącz serwer MCP',
            },
            mcpUrlPublished: '✓ URL MCP opublikowany',
            publishMcpUrlFirst: 'Najpierw opublikuj URL MCP.',
            steps: {
              reviewCommands: 'Sprawdź poniższe komendy. Usuwają serwer i dodają tego agenta.',
              clickLaunch: 'Kliknij Launch, aby uruchomić je automatycznie.',
              copyAndPaste: 'Albo skopiuj i wklej je do terminala.',
            },
            commandsWeRun: 'Uruchamiane komendy',
            copyCommands: 'Kopiuj komendy',
            emptyMessage: {
              claudeCode:
                'Nie udało się znaleźć spakowanego Claude CLI. Jeśli dostępny, użyjemy globalnego `claude`.',
              codex:
                'Nie udało się znaleźć spakowanego Codex CLI. Jeśli dostępny, użyjemy globalnego `codex`.',
              geminiCode:
                'Nie udało się znaleźć spakowanego Gemini CLI. Jeśli dostępny, użyjemy globalnego `gemini`.',
              qwenCode:
                'Nie udało się znaleźć spakowanego Qwen CLI. Jeśli dostępny, użyjemy globalnego `qwen`.',
            },
          },
          claudeDesktop: {
            status: {
              configuring: 'Konfigurowanie...',
              configured: '✅ Skonfigurowano',
            },
            steps: {
              pressConfigure: 'Kliknij przycisk Configure poniżej.',
              autoConfigure: 'To automatycznie skonfiguruje Claude Desktop dla tego agenta.',
              launchClaudeDesktop: 'Uruchom Claude Desktop, aby zacząć korzystać z tego agenta.',
            },
            note: 'Uwaga: wyłącz inne łączniki, aby nie mylić LLM.',
            successMessage: '✅ Pomyślnie skonfigurowano dla Claude Desktop',
            errorMessage:
              '❌ Konfiguracja nie powiodła się. Użyj przycisku Configure poniżej, aby spróbować ponownie.',
            imageAlt: 'Przewodnik Claude Desktop',
          },
          remote: {
            anthropic: {
              goTo: 'Przejdź do',
              addCustomConnector: 'Kliknij "Add custom connector"',
              enterMcpEndpoint: 'Wprowadź endpoint MCP powyżej',
              note: 'Uwaga: zalecamy wyłączenie innych łączników, aby nie mylić LLM.',
              guideImageAlt: 'Zdalny przewodnik Anthropic - jak dodać łącznik MCP w Claude.ai',
            },
            chatgpt: {
              steps: {
                openChatgpt: 'Otwórz ChatGPT i utwórz lub edytuj Custom GPT.',
                openActions: 'W zakładce Configure otwórz sekcję Actions i wybierz "Add action".',
                useEndpoint:
                  'Użyj endpointu MCP powyżej i wygenerowanego klucza API, aby połączyć agenta.',
              },
              tip: 'Wskazówka: użyj przycisku Generate Instructions poniżej, aby dokończyć konfigurację Custom GPT.',
              images: {
                connectorsAlt: 'Panel łączników OpenAI pokazujący dodanie endpointu MCP',
                devModeAlt: 'Instrukcje OpenAI dev mode dla konfiguracji akcji Custom GPT',
              },
            },
            generic: {
              steps: {
                copyEndpoint: 'Skopiuj endpoint MCP powyżej i wygeneruj klucz API.',
                addServer:
                  'Dodaj nowy serwer MCP w klientach takich jak Cursor, Windsurf lub Claude Desktop.',
                useEndpointAndKey:
                  'Po wyświetleniu monitu użyj skopiowanego URL endpointu i klucza API.',
              },
            },
            publishDescription:
              'Opublikuj agenta, aby uzyskać bezpieczny endpoint MCP zgodny z Cursor, Windsurf, Claude Desktop i innymi klientami MCP.',
            publishHint: 'Użyj przycisku "Publish" poniżej, aby utworzyć endpoint MCP.',
          },
          stdio: {
            addStandaloneTitle: 'Dodaj standalone MCP server przez stdio:',
            steps: {
              updateConfig:
                'Zaktualizuj konfigurację MCP (Claude Desktop/CLI: ~/.claude.json, Codex CLI: ~/.config/codex/config.json).',
              insertJsonEntry: 'Wstaw wpis JSON poniżej pod "mcpServers".',
              restartClient: 'Uruchom ponownie klienta MCP, aby wczytał wpis {{serverKey}}.',
            },
            fallbackCommandLabel: 'Komenda zapasowa (wypisuje ścieżkę z pakietu):',
            copyCommand: 'Kopiuj komendę',
            unableToGenerateCommand: 'Nie udało się wygenerować komendy.',
            resolvingPackagedPath: 'Rozwiązywanie ścieżki z pakietu…',
            unableResolvePackagedPath:
              'Nie udało się automatycznie ustalić ścieżki z pakietu. Użyj komendy zapasowej poniżej, aby ją wypisać.',
          },
        },
        wakeWordUpsell: {
          title: 'Włącz inteligentne wywoływanie',
          description: 'Włącz słowa aktywacyjne, aby wywoływać agenta bez użycia rąk.',
          introPrefix: 'Po włączeniu wystarczy powiedzieć',
          examplePhrase: '"Hey Lucas"',
          introSuffix:
            'kiedy potrzebujesz asystenta. Okno głosowe otworzy się od razu, więc możesz pracować bez klikania.',
          whatYouGetTitle: 'Co zyskujesz',
          benefits: {
            handsFree: 'Powiedz "Hey Lucas", aby wywołać asystenta bez użycia rąk.',
            customizePhrases: 'Dostosuj frazy wybudzania dla każdego agenta.',
            alwaysOn: 'Stałe nasłuchiwanie podczas pracy.',
          },
          settingsHint: 'Możesz to wyłączyć w dowolnym momencie w Ustawienia → System.',
          actions: {
            openSettings: 'Otwórz ustawienia',
            notNow: 'Nie teraz',
            enable: 'Włącz inteligentne wywoływanie',
          },
        },
        toolSelection: {
          filters: {
            selected: 'Wybrane',
          },
          searchPlaceholder: 'Szukaj narzędzi...',
          emptyState: {
            title: 'Brak narzędzi pasujących do filtrów',
            description: 'Spróbuj zmienić wyszukiwanie lub filtry',
          },
          showingRange: 'Wyświetlanie {{start}}-{{end}} z {{total}} narzędzi',
          pageOf: 'Strona {{page}} z {{total}}',
        },
      },
    },
  },
  nl: {
    translation: {
      agents: {
        connectors: {
          title: 'Connectors',
          description:
            'Verbind je agent met ChatGPT, Claude Desktop, Codex, Claude Web/Mobile en andere AI-assistenten.',
          providers: {
            claudeWeb: 'Claude Web',
            claudeDesktop: 'Claude Desktop',
            claudeCode: 'Claude Code',
            chatgpt: 'ChatGPT',
            codex: 'Codex',
            geminiCode: 'Gemini Code',
            geminiWeb: 'Gemini Web',
            qwenCode: 'Qwen Code',
          },
          common: {
            setupInstructions: 'Installatie-instructies:',
            publishing: 'Publiceren...',
            publishNow: 'Nu publiceren',
            resolvingCliPaths: 'CLI-paden worden bepaald…',
          },
          mcp: {
            title: 'MCP',
            description:
              'Gebruik Model Context Protocol (MCP) om je agent te benaderen. Gebruik de URL voor externe HTTP/SSE-clients en StdIO voor lokale integraties.',
            providers: {
              url: 'URL',
              stdio: 'StdIO',
            },
          },
          cli: {
            status: {
              enabling: 'Inschakelen…',
              enabled: '✅ MCP ingeschakeld',
              enableMcpServer: 'MCP-server inschakelen',
            },
            mcpUrlPublished: '✓ MCP-URL gepubliceerd',
            publishMcpUrlFirst: 'Publiceer eerst je MCP-URL.',
            steps: {
              reviewCommands:
                'Bekijk de onderstaande opdrachten. Ze verwijderen de server en voegen deze agent toe.',
              clickLaunch: 'Klik op Launch om ze automatisch uit te voeren.',
              copyAndPaste: 'Of kopieer en plak ze in je terminal.',
            },
            commandsWeRun: 'Opdrachten die we uitvoeren',
            copyCommands: 'Opdrachten kopiëren',
            emptyMessage: {
              claudeCode:
                'Kan de meegeleverde Claude CLI niet vinden. We vallen terug op de globale `claude`-binary als die beschikbaar is.',
              codex:
                'Kan de meegeleverde Codex CLI niet vinden. We vallen terug op de globale `codex`-binary als die beschikbaar is.',
              geminiCode:
                'Kan de meegeleverde Gemini CLI niet vinden. We vallen terug op de globale `gemini`-binary als die beschikbaar is.',
              qwenCode:
                'Kan de meegeleverde Qwen CLI niet vinden. We vallen terug op de globale `qwen`-binary als die beschikbaar is.',
            },
          },
          claudeDesktop: {
            status: {
              configuring: 'Configureren...',
              configured: '✅ Geconfigureerd',
            },
            steps: {
              pressConfigure: 'Druk op de knop Configure hieronder.',
              autoConfigure:
                'Hiermee wordt Claude Desktop automatisch met deze agent geconfigureerd.',
              launchClaudeDesktop: 'Start Claude Desktop om deze agent te gebruiken.',
            },
            note: 'Let op: schakel andere connectors uit om verwarring bij het LLM te voorkomen.',
            successMessage: '✅ Succesvol geconfigureerd voor Claude Desktop',
            errorMessage:
              '❌ Configuratie mislukt. Gebruik de knop Configure hieronder om opnieuw te proberen.',
            imageAlt: 'Claude Desktop-gids',
          },
          remote: {
            anthropic: {
              goTo: 'Ga naar',
              addCustomConnector: 'Klik op "Add custom connector"',
              enterMcpEndpoint: 'Voer hierboven het MCP-endpoint in',
              note: 'Let op: we raden aan andere connectors uit te schakelen om het LLM niet te verwarren.',
              guideImageAlt:
                'Anthropic Remote Guide - Hoe je een MCP-connector toevoegt in Claude.ai',
            },
            chatgpt: {
              steps: {
                openChatgpt: 'Open ChatGPT en maak of bewerk een Custom GPT.',
                openActions:
                  'Open in het tabblad Configure de sectie Actions en kies "Add action".',
                useEndpoint:
                  'Gebruik het MCP-endpoint hierboven met een gegenereerde API-sleutel om je agent te koppelen.',
              },
              tip: 'Tip: gebruik de knop Generate Instructions hieronder om de setup van de Custom GPT af te ronden.',
              images: {
                connectorsAlt:
                  'OpenAI-connectorspaneel dat laat zien hoe je een MCP-endpoint toevoegt',
                devModeAlt:
                  'OpenAI dev mode-instructies voor het configureren van Custom GPT-actions',
              },
            },
            generic: {
              steps: {
                copyEndpoint: 'Kopieer het MCP-endpoint hierboven en genereer een API-sleutel.',
                addServer:
                  'Voeg een nieuwe MCP-server toe in clients zoals Cursor, Windsurf of Claude Desktop.',
                useEndpointAndKey:
                  'Gebruik bij de prompt de gekopieerde endpoint-URL en API-sleutel.',
              },
            },
            publishDescription:
              'Publiceer je agent om een veilig MCP-endpoint te krijgen dat compatibel is met Cursor, Windsurf, Claude Desktop en andere MCP-clients.',
            publishHint: 'Gebruik de knop "Publish" hieronder om een MCP-endpoint te maken.',
          },
          stdio: {
            addStandaloneTitle: 'Voeg de standalone MCP-server toe via stdio:',
            steps: {
              updateConfig:
                'Werk je MCP-configuratie bij (Claude Desktop/CLI: ~/.claude.json, Codex CLI: ~/.config/codex/config.json).',
              insertJsonEntry: 'Plaats de JSON-entry hieronder onder "mcpServers".',
              restartClient: 'Herstart je MCP-client zodat de entry {{serverKey}} wordt opgepikt.',
            },
            fallbackCommandLabel: 'Fallback-opdracht (print het meegeleverde pad):',
            copyCommand: 'Opdracht kopiëren',
            unableToGenerateCommand: 'Kan opdracht niet genereren.',
            resolvingPackagedPath: 'Meegeleverd pad wordt bepaald…',
            unableResolvePackagedPath:
              'Kan het meegeleverde pad niet automatisch bepalen. Gebruik de fallback-opdracht hieronder om het te tonen.',
          },
        },
        wakeWordUpsell: {
          title: 'Slim oproepen inschakelen',
          description: 'Zet wake words aan om een agent handsfree op te roepen.',
          introPrefix: 'Na inschakelen hoef je alleen',
          examplePhrase: '"Hey Lucas"',
          introSuffix:
            'te zeggen wanneer je je assistent nodig hebt. Er opent direct een spraakvenster zodat je zonder klikken kunt doorwerken.',
          whatYouGetTitle: 'Wat je krijgt',
          benefits: {
            handsFree: 'Zeg "Hey Lucas" om je assistent handsfree op te roepen.',
            customizePhrases: 'Pas wake-zinnen per agent aan.',
            alwaysOn: 'Altijd luisteren terwijl je werkt.',
          },
          settingsHint: 'Je kunt dit altijd uitzetten via Instellingen → Systeem.',
          actions: {
            openSettings: 'Instellingen openen',
            notNow: 'Nu niet',
            enable: 'Slim oproepen inschakelen',
          },
        },
        toolSelection: {
          filters: {
            selected: 'Geselecteerd',
          },
          searchPlaceholder: 'Tools zoeken...',
          emptyState: {
            title: 'Geen tools komen overeen met je filters',
            description: 'Probeer je zoekopdracht of filters aan te passen',
          },
          showingRange: '{{start}}-{{end}} van {{total}} tools weergegeven',
          pageOf: 'Pagina {{page}} van {{total}}',
        },
      },
    },
  },
  yue: {
    translation: {
      agents: {
        connectors: {
          title: '連接器',
          description:
            '將你嘅代理連接到 ChatGPT、Claude Desktop、Codex、Claude Web/手機版，同其他 AI 助手。',
          providers: {
            claudeWeb: 'Claude 網頁版',
            claudeDesktop: 'Claude 桌面版',
            claudeCode: 'Claude Code',
            chatgpt: 'ChatGPT',
            codex: 'Codex',
            geminiCode: 'Gemini Code',
            geminiWeb: 'Gemini 網頁版',
            qwenCode: 'Qwen Code',
          },
          common: {
            setupInstructions: '設定步驟：',
            publishing: '發佈中...',
            publishNow: '即刻發佈',
            resolvingCliPaths: '解析 CLI 路徑中…',
          },
          mcp: {
            title: 'MCP',
            description:
              '透過 Model Context Protocol (MCP) 存取你嘅代理。URL 用於遠端 HTTP/SSE 客戶端；StdIO 用於本機整合。',
            providers: {
              url: 'URL',
              stdio: 'StdIO',
            },
          },
          cli: {
            status: {
              enabling: '啟用中…',
              enabled: '✅ MCP 已啟用',
              enableMcpServer: '啟用 MCP 伺服器',
            },
            mcpUrlPublished: '✓ MCP URL 已發佈',
            publishMcpUrlFirst: '請先發佈你嘅 MCP URL。',
            steps: {
              reviewCommands: '先睇吓下面指令。佢哋會移除伺服器，再加返呢個代理。',
              clickLaunch: '撳 Launch 就會自動執行。',
              copyAndPaste: '或者複製再貼去終端機。',
            },
            commandsWeRun: '會執行嘅指令',
            copyCommands: '複製指令',
            emptyMessage: {
              claudeCode: '搵唔到打包版 Claude CLI。若可用，會改用全域 `claude`。',
              codex: '搵唔到打包版 Codex CLI。若可用，會改用全域 `codex`。',
              geminiCode: '搵唔到打包版 Gemini CLI。若可用，會改用全域 `gemini`。',
              qwenCode: '搵唔到打包版 Qwen CLI。若可用，會改用全域 `qwen`。',
            },
          },
          claudeDesktop: {
            status: {
              configuring: '設定中...',
              configured: '✅ 已設定',
            },
            steps: {
              pressConfigure: '請撳下面 Configure 按鈕。',
              autoConfigure: '系統會自動幫你用呢個代理設定 Claude Desktop。',
              launchClaudeDesktop: '開啟 Claude Desktop 就可以開始用呢個代理。',
            },
            note: '注意：建議關閉其他連接器，避免 LLM 搞亂。',
            successMessage: '✅ 已成功為 Claude Desktop 完成設定',
            errorMessage: '❌ 設定失敗。請用下面 Configure 按鈕再試一次。',
            imageAlt: 'Claude Desktop 指南',
          },
          remote: {
            anthropic: {
              goTo: '去到',
              addCustomConnector: '撳「Add custom connector」',
              enterMcpEndpoint: '輸入上面嘅 MCP 端點',
              note: '注意：建議停用其他連接器，避免 LLM 混亂。',
              guideImageAlt: 'Anthropic 遠端指南 - 喺 Claude.ai 加入 MCP 連接器',
            },
            chatgpt: {
              steps: {
                openChatgpt: '開 ChatGPT，建立或編輯一個 Custom GPT。',
                openActions: '喺 Configure 分頁打開 Actions 區，揀「Add action」。',
                useEndpoint: '用上面 MCP 端點同已產生 API key 去連接你個代理。',
              },
              tip: '提示：用下面 Generate Instructions 按鈕可完成 Custom GPT 設定。',
              images: {
                connectorsAlt: 'OpenAI 連接器畫面，示範點樣加入 MCP 端點',
                devModeAlt: 'OpenAI 開發模式指引：設定 Custom GPT actions',
              },
            },
            generic: {
              steps: {
                copyEndpoint: '複製上面 MCP 端點，然後產生 API key。',
                addServer: '喺 Cursor、Windsurf 或 Claude Desktop 等客戶端加入新 MCP server。',
                useEndpointAndKey: '系統提示時，用返複製嘅 endpoint URL 同 API key。',
              },
            },
            publishDescription:
              '發佈你嘅代理，就可以得到安全 MCP 端點，兼容 Cursor、Windsurf、Claude Desktop 同其他 MCP 客戶端。',
            publishHint: '用下面「Publish」按鈕建立 MCP 端點。',
          },
          stdio: {
            addStandaloneTitle: '經 stdio 加入 standalone MCP server：',
            steps: {
              updateConfig:
                '更新你嘅 MCP 設定（Claude Desktop/CLI：~/.claude.json，Codex CLI：~/.config/codex/config.json）。',
              insertJsonEntry: '將下面 JSON 項目加入到「mcpServers」底下。',
              restartClient: '重新啟動 MCP client，令佢讀取 {{serverKey}} 項目。',
            },
            fallbackCommandLabel: '後備指令（會列印打包路徑）：',
            copyCommand: '複製指令',
            unableToGenerateCommand: '無法產生指令。',
            resolvingPackagedPath: '解析打包路徑中…',
            unableResolvePackagedPath: '無法自動解析打包路徑。請用下面後備指令輸出。',
          },
        },
        wakeWordUpsell: {
          title: '啟用智能喚醒',
          description: '開啟喚醒詞之後，可以免手操作召喚代理。',
          introPrefix: '啟用後，你只要講',
          examplePhrase: '"Hey Lucas"',
          introSuffix: '，語音視窗就會即時打開，唔使四圍撳都可以繼續做嘢。',
          whatYouGetTitle: '你會得到',
          benefits: {
            handsFree: '講「Hey Lucas」就可以免手召喚助手。',
            customizePhrases: '可為每個代理自訂喚醒短語。',
            alwaysOn: '工作時保持常開聆聽。',
          },
          settingsHint: '你可以隨時去「設定 → 系統」關閉。',
          actions: {
            openSettings: '打開設定',
            notNow: '暫時唔使',
            enable: '啟用智能喚醒',
          },
        },
        toolSelection: {
          filters: {
            selected: '已選',
          },
          searchPlaceholder: '搜尋工具...',
          emptyState: {
            title: '冇工具符合你而家嘅篩選',
            description: '試下調整搜尋字詞或篩選條件',
          },
          showingRange: '顯示緊第 {{start}}-{{end}} 個，共 {{total}} 個工具',
          pageOf: '第 {{page}} / {{total}} 頁',
        },
      },
    },
  },
} as const;
