/**
 * Manual locale additions for recently localized UI strings.
 * These are hand-translated to avoid machine-translation artifacts.
 */

export const manualAdditions = {
  zh: {
    translation: {
      common: { action: { configure: '配置', previous: '上一步' }, na: '不适用' },
      skillsEditor: {
        common: { never: '从不' },
        details: {
          title: '详情',
          description: '技能元数据与范围。',
          fields: {
            name: '名称',
            description: '描述',
            kind: '类型',
            website: '网站',
            appId: '应用 ID',
            tags: '标签',
          },
          kinds: { general: '通用', website: '网站', app: '应用' },
          placeholders: { tags: 'meshy, image-editing, upload' },
          created: '创建于 {{date}}',
        },
        actions: {
          title: '动作',
          description: '定义单独的动作，便于搜索和推荐定位到具体流程。',
          addAction: '添加动作',
          empty: '暂无动作。请至少添加一个动作流程。',
          actionIndex: '动作 {{index}}',
          fields: {
            name: '动作名称',
            tags: '动作标签',
            description: '动作描述',
            steps: '动作步骤',
          },
          placeholders: {
            name: 'create_3d_from_image',
            tags: 'upload, generate, download',
            description: '上传图片并生成带纹理的 3D 模型',
            steps:
              '1. p1_browser navigate https://www.meshy.ai/workspace\n2. p1_browser select_file ...',
          },
        },
        notes: { title: '备注', description: '所有动作共享的可选顶层上下文。' },
        agents: {
          title: '智能体',
          description: '关联后，这些智能体会接收该技能用于推荐和宏注入。',
        },
      },
      liveStream: {
        debugger: {
          title: '实时流调试器',
          tabs: { overview: '概览', tools: '工具', frames: '帧', settings: '设置' },
          actions: {
            copyToClipboard: '复制到剪贴板',
            copyEntireObject: '复制完整流对象',
            copied: '已复制！',
            copyJson: '复制 JSON',
            downloadJsonTitle: '将流下载为 JSON 文件',
            streamSettings: '流设置',
          },
          overview: {
            streamId: '流 ID',
            sessionId: '会话 ID',
            employeeId: '智能体 ID',
            appId: '应用 ID',
            appName: '应用名称',
            windowId: '窗口 ID',
            windowName: '窗口名称',
            status: '状态',
            createdAt: '创建时间',
            updatedAt: '更新时间',
            totalFrames: '总帧数',
            totalAnnotations: '总注释数',
          },
          tools: {
            unknownAction: '未知',
            actionFallback: '动作',
            empty: '暂无工具注释',
            runCount: '{{count}} 次运行',
            runCount_other: '{{count}} 次运行',
            recentActions: '最近动作（{{shown}} / {{total}}）',
          },
          frames: {
            empty: '暂无可用帧',
            currentUrl: '当前 URL',
            frameAlt: '帧 {{index}}',
            noPreview: '无预览',
            totalCount: '共 {{count}} 帧',
            totalCount_other: '共 {{count}} 帧',
          },
          settings: {
            unavailable: '此资源暂不提供流专属设置。',
            manageCredentialsTitle: '管理凭据',
            manageCredentialsDescription:
              '打开本会话使用的共享浏览器配置文件以直接登录。该操作使用与浏览器页面相同的配置文件实例（不分叉），已保存的 Cookie 和登录状态会保留。',
            opening: '正在打开…',
            openBrowser: '打开浏览器',
            profileIdLabel: '配置文件 ID：',
            missingProfileId: '此会话未捕获浏览器配置文件 ID。',
            reuseCookiesHint: '在此登录后，后续会话会复用授权 Cookie。',
          },
        },
      },
      toolPreviews: {
        browser: {
          navigateToUrl: '导航到 URL',
          pageTitleLabel: '页面标题：{{title}}',
          pageLoaded: '页面已加载',
          navigationFailed: '导航失败',
          titleLabel: '标题：',
          browserLabel: '浏览器：',
          pageScreenshotAlt: '页面截图',
          clickElement: '点击元素',
          coordinatesLabel: '坐标：',
          selectorLabel: '选择器：',
          typeText: '输入文本',
          targetLabel: '目标：',
          scrollPage: '滚动页面',
          directionLabel: '方向：',
          amountLabel: '距离：',
          executeJavaScript: '执行 JavaScript',
          noOutput: '无输出',
          browserSnapshot: '浏览器快照',
          urlLabel: 'URL：',
          downloadFile: '下载文件',
          fileLabel: '文件：',
          pathLabel: '路径：',
          streamIdLabel: '流 ID：',
          downloadComplete: '下载完成',
          downloadFailed: '下载失败',
          downloadProgress: '下载进行中',
          progressLabel: '进度：',
          savedToLabel: '保存到：',
          sizeLabel: '大小：',
        },
      },
      webApp: {
        openSource: {
          title: '阅读代码，自行运行。',
          intro: 'Aglit 采用开放核心模式。源代码位于 GitHub，各部分有各自的许可证。',
          coreTitle: '核心',
          coreBody: '此处未列出的所有内容，包括桌面和手机应用、Console 和服务器。',
          clientsTitle: 'CLI、SDK 和客户端库',
          clientsBody: 'CLI、SDK，以及 types、crypto 和公共 API 客户端软件包。也可用于专有软件。',
          teamTitle: '团队功能',
          teamBody: 'ee/ 中的席位、邀请、团队管理和角色。源代码公开供阅读和审计，但不属于开源。',
          selfHostTitle: '在你的 tailnet 上自托管',
          selfHostBody: '在你的 Tailscale 网络中运行自己的 Aglit 服务器，并使用 Tailscale 登录。无需公共域名或反向代理。',
          pricing: '一个人最多在五台设备上免费使用，包括自托管。第二个人加入时开始 30 天团队试用，之后每人需要一个席位。',
          viewSource: '在 GitHub 上查看源代码',
          selfHostLink: '自托管步骤',
        },
        seo: {
          home: {
            title: 'Aglit AI | 让你的电脑为你工作',
            description:
              '使用 Aglit AI 让你的电脑为你工作。它是一款安全的电脑智能体，可自动执行浏览器、应用和终端流程，并提供明确审批、范围权限与本地优先控制。',
            keywords:
              '安全电脑智能体, OpenClaw 替代方案, AI 电脑操作, 浏览器自动化 AI, 终端自动化 AI, 桌面 AI 智能体, AI 智能体安全, 审批机制, 范围权限, MCP 智能体',
            ogImageAlt: 'Aglit AI 安全电脑智能体平台',
          },
          app: {
            title: 'Aglit AI 应用 | 安全电脑智能体工作区',
            description:
              '使用 Aglit AI 应用运行安全的电脑智能体，并通过受控访问与审批流程保持掌控。',
            ogImageAlt: 'Aglit AI 安全电脑智能体',
          },
          privacy: {
            title: '隐私政策 | Aglit AI',
            description: '了解 Aglit AI 如何处理其安全电脑智能体平台中的数据、分析、留存与安全。',
            ogImageAlt: 'Aglit AI 隐私政策',
          },
          terms: {
            title: '服务条款 | Aglit AI',
            description: '查看 Aglit AI 服务条款，包括电脑智能体使用相关的安全提醒与责任。',
            ogImageAlt: 'Aglit AI 服务条款',
          },
          security: {
            title: '安全 | Aglit AI',
            description:
              '了解 Aglit AI 如何通过审批关卡、范围权限和可审计操作来保障电脑智能体自动化安全。',
            ogImageAlt: 'Aglit AI 安全概览',
            pageName: 'Aglit AI 安全',
            pageDescription: 'Aglit AI 电脑智能体安全概览，包括审批、范围访问与可观测性。',
          },
          blog: {
            title: 'Aglit AI 博客 | 安全电脑智能体洞察',
            description: '阅读关于安全电脑智能体、自动化安全和可控 SI工作流的实用指南。',
            ogImageAlt: 'Aglit AI 博客',
            topicNotFoundTitle: '未找到主题 | Aglit AI 博客',
            topicNotFoundDescription: '浏览 Aglit AI 博客，获取安全电脑智能体指南。',
            articleNotFoundTitle: '未找到文章 | Aglit AI 博客',
            articleNotFoundDescription: '浏览 Aglit AI 博客，获取安全电脑智能体指南。',
          },
          subscription: {
            successTitle: '订阅已激活 | Aglit AI',
            successDescription: 'Aglit AI 订阅激活状态。',
            cancelledTitle: '订阅已取消 | Aglit AI',
            cancelledDescription: 'Aglit AI 订阅取消状态。',
          },
        },
      },
    },
  },
  ja: {
    translation: {
      common: { action: { configure: '設定', previous: '前へ' }, na: '該当なし' },
      skillsEditor: {
        common: { never: 'なし' },
        details: {
          title: '詳細',
          description: 'スキルのメタデータと適用範囲。',
          fields: {
            name: '名前',
            description: '説明',
            kind: '種類',
            website: 'Webサイト',
            appId: 'アプリ ID',
            tags: 'タグ',
          },
          kinds: { general: '一般', website: 'Webサイト', app: 'アプリ' },
          placeholders: { tags: 'meshy, image-editing, upload' },
          created: '作成日 {{date}}',
        },
        actions: {
          title: 'アクション',
          description:
            '個別のアクションを定義し、検索や推薦がワークフロー単位で機能するようにします。',
          addAction: 'アクションを追加',
          empty: 'アクションがありません。少なくとも1つ追加してください。',
          actionIndex: 'アクション {{index}}',
          fields: {
            name: 'アクション名',
            tags: 'アクションタグ',
            description: 'アクション説明',
            steps: 'アクション手順',
          },
          placeholders: {
            name: 'create_3d_from_image',
            tags: 'upload, generate, download',
            description: '画像をアップロードしてテクスチャ付き3Dモデルを生成します',
            steps:
              '1. p1_browser navigate https://www.meshy.ai/workspace\n2. p1_browser select_file ...',
          },
        },
        notes: {
          title: 'メモ',
          description: 'すべてのアクションで共有される任意の上位コンテキスト。',
        },
        agents: {
          title: 'エージェント',
          description: 'ここでリンクしたエージェントは、このスキルを推薦とマクロ注入で利用します。',
        },
      },
      liveStream: {
        debugger: {
          title: 'ライブストリーム デバッガー',
          tabs: { overview: '概要', tools: 'ツール', frames: 'フレーム', settings: '設定' },
          actions: {
            copyToClipboard: 'クリップボードにコピー',
            copyEntireObject: 'ストリーム全体をコピー',
            copied: 'コピーしました！',
            copyJson: 'JSON をコピー',
            downloadJsonTitle: 'ストリームを JSON ファイルとしてダウンロード',
            streamSettings: 'ストリーム設定',
          },
          overview: {
            streamId: 'ストリーム ID',
            sessionId: 'セッション ID',
            employeeId: 'エージェント ID',
            appId: 'アプリ ID',
            appName: 'アプリ名',
            windowId: 'ウィンドウ ID',
            windowName: 'ウィンドウ名',
            status: 'ステータス',
            createdAt: '作成日時',
            updatedAt: '更新日時',
            totalFrames: '総フレーム数',
            totalAnnotations: '総注釈数',
          },
          tools: {
            unknownAction: '不明',
            actionFallback: 'アクション',
            empty: 'ツール注釈はありません',
            runCount: '{{count}} 回実行',
            runCount_other: '{{count}} 回実行',
            recentActions: '最近のアクション（{{shown}} / {{total}}）',
          },
          frames: {
            empty: '利用可能なフレームがありません',
            currentUrl: '現在の URL',
            frameAlt: 'フレーム {{index}}',
            noPreview: 'プレビューなし',
            totalCount: '合計 {{count}} フレーム',
            totalCount_other: '合計 {{count}} フレーム',
          },
          settings: {
            unavailable: 'このリソースではストリーム固有の設定はまだ利用できません。',
            manageCredentialsTitle: '認証情報を管理',
            manageCredentialsDescription:
              'このセッションで使用した共有ブラウザープロファイルを開いて直接サインインします。Browser ページに表示される同じプロファイル（分岐なし）を使うため、保存済み Cookie やログイン状態は保持されます。',
            opening: '開いています…',
            openBrowser: 'ブラウザーを開く',
            profileIdLabel: 'プロファイル ID:',
            missingProfileId:
              'このセッションではブラウザープロファイル ID を取得できませんでした。',
            reuseCookiesHint:
              'ここでログインすると、以降のセッションで認可 Cookie が再利用されます。',
          },
        },
      },
      toolPreviews: {
        browser: {
          navigateToUrl: 'URL へ移動',
          pageTitleLabel: 'ページタイトル: {{title}}',
          pageLoaded: 'ページを読み込みました',
          navigationFailed: '移動に失敗しました',
          titleLabel: 'タイトル:',
          browserLabel: 'ブラウザー:',
          pageScreenshotAlt: 'ページのスクリーンショット',
          clickElement: '要素をクリック',
          coordinatesLabel: '座標:',
          selectorLabel: 'セレクター:',
          typeText: 'テキスト入力',
          targetLabel: '対象:',
          scrollPage: 'ページをスクロール',
          directionLabel: '方向:',
          amountLabel: '量:',
          executeJavaScript: 'JavaScript を実行',
          noOutput: '出力なし',
          browserSnapshot: 'ブラウザースナップショット',
          urlLabel: 'URL:',
          downloadFile: 'ファイルをダウンロード',
          fileLabel: 'ファイル:',
          pathLabel: 'パス:',
          streamIdLabel: 'ストリーム ID:',
          downloadComplete: 'ダウンロード完了',
          downloadFailed: 'ダウンロード失敗',
          downloadProgress: 'ダウンロード中',
          progressLabel: '進行状況:',
          savedToLabel: '保存先:',
          sizeLabel: 'サイズ:',
        },
      },
      webApp: {
        openSource: {
          title: 'コードを読み、自分で動かす。',
          intro: 'Aglit はオープンコアです。ソースは GitHub にあり、部分ごとにライセンスが異なります。',
          coreTitle: 'コア',
          coreBody: 'ここに記載のないすべて。デスクトップアプリ、スマートフォンアプリ、Console、サーバーを含みます。',
          clientsTitle: 'CLI、SDK、クライアントライブラリ',
          clientsBody: 'CLI、SDK、および types、crypto、公開 API クライアントの各パッケージ。プロプライエタリなソフトウェアでも使用できます。',
          teamTitle: 'チーム機能',
          teamBody: 'ee/ にあるシート、招待、チーム管理、ロール。ソースは閲覧と監査のために公開されていますが、オープンソースではありません。',
          selfHostTitle: '自分の tailnet でセルフホスト',
          selfHostBody: 'Tailscale ネットワーク内で自分の Aglit サーバーを動かし、Tailscale でサインインします。公開ドメインやリバースプロキシは不要です。',
          pricing: '1 人で 5 台までのデバイスなら、セルフホストも含めて無料です。2 人目が加わると 30 日間のチーム試用が始まり、その後は 1 人につき 1 シートが必要です。',
          viewSource: 'GitHub でソースを見る',
          selfHostLink: 'セルフホストの手順',
        },
        seo: {
          home: {
            title: 'Aglit AI | あなたの代わりにコンピューターが働く',
            description:
              'Aglit AI なら、コンピューターがあなたの代わりに働きます。明示的な承認、スコープ付き権限、ローカルファースト制御で、ブラウザー・アプリ・ターミナルの作業を安全に自動化します。',
            keywords:
              '安全なコンピューターエージェント, OpenClaw 代替, AI コンピューター操作, ブラウザー自動化 AI, ターミナル自動化 AI, デスクトップ AI エージェント, AI エージェント セキュリティ, 承認フロー, スコープ権限, MCP エージェント',
            ogImageAlt: 'Aglit AI セキュア コンピューターエージェント プラットフォーム',
          },
          app: {
            title: 'Aglit AI アプリ | セキュアなコンピューターエージェント ワークスペース',
            description:
              'Aglit AI アプリで安全なコンピューターエージェントを実行し、制御されたアクセスと承認フローを運用できます。',
            ogImageAlt: 'Aglit AI セキュア コンピューターエージェント',
          },
          privacy: {
            title: 'プライバシーポリシー | Aglit AI',
            description:
              'Aglit AI がセキュアなコンピューターエージェント基盤でデータ、分析、保持、セキュリティをどう扱うかを確認できます。',
            ogImageAlt: 'Aglit AI プライバシーポリシー',
          },
          terms: {
            title: '利用規約 | Aglit AI',
            description:
              'コンピューターエージェント利用時のセキュリティ注意事項と責任を含む Aglit AI の利用規約をご確認ください。',
            ogImageAlt: 'Aglit AI 利用規約',
          },
          security: {
            title: 'セキュリティ | Aglit AI',
            description:
              '承認ゲート、スコープ付き権限、監査可能な操作により、Aglit AI が自動化をどう保護するかを紹介します。',
            ogImageAlt: 'Aglit AI セキュリティ概要',
            pageName: 'Aglit AI セキュリティ',
            pageDescription:
              '承認、スコープ付きアクセス、可観測性を含む Aglit AI コンピューターエージェントのセキュリティ概要。',
          },
          blog: {
            title: 'Aglit AI ブログ | セキュアなコンピューターエージェント知見',
            description:
              'セキュアなコンピューターエージェント、自動化の安全性、制御可能な SIワークフローに関する実践ガイド。',
            ogImageAlt: 'Aglit AI ブログ',
            topicNotFoundTitle: 'トピックが見つかりません | Aglit AI ブログ',
            topicNotFoundDescription:
              'Aglit AI ブログでセキュアなコンピューターエージェントのガイドを閲覧してください。',
            articleNotFoundTitle: '記事が見つかりません | Aglit AI ブログ',
            articleNotFoundDescription:
              'Aglit AI ブログでセキュアなコンピューターエージェントのガイドを閲覧してください。',
          },
          subscription: {
            successTitle: 'サブスクリプションが有効化されました | Aglit AI',
            successDescription: 'Aglit AI サブスクリプションの有効化ステータスです。',
            cancelledTitle: 'サブスクリプションがキャンセルされました | Aglit AI',
            cancelledDescription: 'Aglit AI サブスクリプションのキャンセルステータスです。',
          },
        },
      },
    },
  },
  ko: {
    translation: {
      common: { action: { configure: '구성', previous: '이전' }, na: '해당 없음' },
      skillsEditor: {
        common: { never: '없음' },
        details: {
          title: '세부정보',
          description: '스킬 메타데이터와 범위입니다.',
          fields: {
            name: '이름',
            description: '설명',
            kind: '유형',
            website: '웹사이트',
            appId: '앱 ID',
            tags: '태그',
          },
          kinds: { general: '일반', website: '웹사이트', app: '앱' },
          placeholders: { tags: 'meshy, image-editing, upload' },
          created: '{{date}} 생성',
        },
        actions: {
          title: '액션',
          description: '개별 액션을 정의해 검색과 추천이 정확한 워크플로를 찾을 수 있게 합니다.',
          addAction: '액션 추가',
          empty: '아직 액션이 없습니다. 최소 한 개를 추가하세요.',
          actionIndex: '액션 {{index}}',
          fields: {
            name: '액션 이름',
            tags: '액션 태그',
            description: '액션 설명',
            steps: '액션 단계',
          },
          placeholders: {
            name: 'create_3d_from_image',
            tags: 'upload, generate, download',
            description: '이미지를 업로드하고 텍스처가 적용된 3D 모델을 생성합니다',
            steps:
              '1. p1_browser navigate https://www.meshy.ai/workspace\n2. p1_browser select_file ...',
          },
        },
        notes: { title: '노트', description: '모든 액션에서 공유되는 선택적 상위 컨텍스트입니다.' },
        agents: {
          title: '에이전트',
          description: '여기에 연결된 에이전트는 추천 및 매크로 주입에 이 스킬을 사용합니다.',
        },
      },
      liveStream: {
        debugger: {
          title: '라이브 스트림 디버거',
          tabs: { overview: '개요', tools: '도구', frames: '프레임', settings: '설정' },
          actions: {
            copyToClipboard: '클립보드에 복사',
            copyEntireObject: '전체 스트림 객체 복사',
            copied: '복사됨!',
            copyJson: 'JSON 복사',
            downloadJsonTitle: '스트림을 JSON 파일로 다운로드',
            streamSettings: '스트림 설정',
          },
          overview: {
            streamId: '스트림 ID',
            sessionId: '세션 ID',
            employeeId: '에이전트 ID',
            appId: '앱 ID',
            appName: '앱 이름',
            windowId: '창 ID',
            windowName: '창 이름',
            status: '상태',
            createdAt: '생성 시각',
            updatedAt: '수정 시각',
            totalFrames: '총 프레임',
            totalAnnotations: '총 주석',
          },
          tools: {
            unknownAction: '알 수 없음',
            actionFallback: '액션',
            empty: '도구 주석이 없습니다',
            runCount: '{{count}}회 실행',
            runCount_other: '{{count}}회 실행',
            recentActions: '최근 액션 ({{shown}} / {{total}})',
          },
          frames: {
            empty: '사용 가능한 프레임이 없습니다',
            currentUrl: '현재 URL',
            frameAlt: '프레임 {{index}}',
            noPreview: '미리보기 없음',
            totalCount: '총 {{count}}개 프레임',
            totalCount_other: '총 {{count}}개 프레임',
          },
          settings: {
            unavailable: '이 리소스에는 아직 스트림별 설정이 없습니다.',
            manageCredentialsTitle: '자격 증명 관리',
            manageCredentialsDescription:
              '이 세션에서 사용한 공유 브라우저 프로필을 열어 직접 로그인합니다. Browser 페이지와 동일한 프로필 인스턴스(분기 없음)를 사용하므로 저장된 쿠키와 로그인 상태가 유지됩니다.',
            opening: '여는 중…',
            openBrowser: '브라우저 열기',
            profileIdLabel: '프로필 ID:',
            missingProfileId: '이 세션은 브라우저 프로필 ID를 캡처하지 못했습니다.',
            reuseCookiesHint: '여기서 로그인하면 이후 세션에서 인증 쿠키가 재사용됩니다.',
          },
        },
      },
      toolPreviews: {
        browser: {
          navigateToUrl: 'URL로 이동',
          pageTitleLabel: '페이지 제목: {{title}}',
          pageLoaded: '페이지 로드됨',
          navigationFailed: '탐색 실패',
          titleLabel: '제목:',
          browserLabel: '브라우저:',
          pageScreenshotAlt: '페이지 스크린샷',
          clickElement: '요소 클릭',
          coordinatesLabel: '좌표:',
          selectorLabel: '선택자:',
          typeText: '텍스트 입력',
          targetLabel: '대상:',
          scrollPage: '페이지 스크롤',
          directionLabel: '방향:',
          amountLabel: '양:',
          executeJavaScript: 'JavaScript 실행',
          noOutput: '출력 없음',
          browserSnapshot: '브라우저 스냅샷',
          urlLabel: 'URL:',
          downloadFile: '파일 다운로드',
          fileLabel: '파일:',
          pathLabel: '경로:',
          streamIdLabel: '스트림 ID:',
          downloadComplete: '다운로드 완료',
          downloadFailed: '다운로드 실패',
          downloadProgress: '다운로드 진행 중',
          progressLabel: '진행률:',
          savedToLabel: '저장 위치:',
          sizeLabel: '크기:',
        },
      },
      webApp: {
        openSource: {
          title: '코드를 읽고 직접 실행하세요.',
          intro: 'Aglit은 오픈 코어입니다. 소스는 GitHub에 있으며 부분마다 라이선스가 다릅니다.',
          coreTitle: '코어',
          coreBody: '여기에 나열되지 않은 모든 것. 데스크톱 및 휴대폰 앱, Console, 서버를 포함합니다.',
          clientsTitle: 'CLI, SDK 및 클라이언트 라이브러리',
          clientsBody: 'CLI, SDK, 그리고 types, crypto, 공개 API 클라이언트 패키지. 독점 소프트웨어에서도 사용할 수 있습니다.',
          teamTitle: '팀 기능',
          teamBody: 'ee/에 있는 좌석, 초대, 팀 관리 및 역할. 소스는 읽고 감사할 수 있도록 공개되지만 오픈 소스는 아닙니다.',
          selfHostTitle: '내 tailnet에서 셀프 호스팅',
          selfHostBody: 'Tailscale 네트워크 안에서 자체 Aglit 서버를 실행하고 Tailscale로 로그인하세요. 공개 도메인이나 리버스 프록시가 필요 없습니다.',
          pricing: '셀프 호스팅을 포함해 한 사람이 최대 5대의 기기에서 무료로 사용할 수 있습니다. 두 번째 사람이 참여하면 30일 팀 체험이 시작되고, 이후에는 1인당 좌석이 하나씩 필요합니다.',
          viewSource: 'GitHub에서 소스 보기',
          selfHostLink: '셀프 호스팅 단계',
        },
        seo: {
          home: {
            title: 'Aglit AI | 컴퓨터가 당신을 위해 일하게 하세요',
            description:
              'Aglit AI로 컴퓨터가 대신 일하게 하세요. 명시적 승인, 범위 제한 권한, 로컬 우선 제어로 브라우저·앱·터미널 워크플로를 안전하게 자동화합니다.',
            keywords:
              '보안 컴퓨터 에이전트, OpenClaw 대안, AI 컴퓨터 사용, 브라우저 자동화 AI, 터미널 자동화 AI, 데스크톱 AI 에이전트, AI 에이전트 보안, 승인 게이트, 범위 권한, MCP 에이전트',
            ogImageAlt: 'Aglit AI 보안 컴퓨터 에이전트 플랫폼',
          },
          app: {
            title: 'Aglit AI 앱 | 보안 컴퓨터 에이전트 워크스페이스',
            description:
              'Aglit AI 앱에서 보안 컴퓨터 에이전트를 실행하고 제어된 접근 및 승인 워크플로를 운영하세요.',
            ogImageAlt: 'Aglit AI 보안 컴퓨터 에이전트',
          },
          privacy: {
            title: '개인정보 처리방침 | Aglit AI',
            description:
              'Aglit AI가 보안 컴퓨터 에이전트 플랫폼에서 데이터, 분석, 보존, 보안을 처리하는 방식을 확인하세요.',
            ogImageAlt: 'Aglit AI 개인정보 처리방침',
          },
          terms: {
            title: '이용약관 | Aglit AI',
            description:
              '컴퓨터 에이전트 사용 시 보안 경고와 책임을 포함한 Aglit AI 이용약관을 확인하세요.',
            ogImageAlt: 'Aglit AI 이용약관',
          },
          security: {
            title: '보안 | Aglit AI',
            description:
              'Aglit AI가 승인 게이트, 범위 권한, 감사 가능한 작업으로 컴퓨터 에이전트 자동화를 어떻게 보호하는지 알아보세요.',
            ogImageAlt: 'Aglit AI 보안 개요',
            pageName: 'Aglit AI 보안',
            pageDescription:
              '승인, 범위 접근, 가시성을 포함한 Aglit AI 컴퓨터 에이전트 보안 개요입니다.',
          },
          blog: {
            title: 'Aglit AI 블로그 | 보안 컴퓨터 에이전트 인사이트',
            description:
              '보안 컴퓨터 에이전트, 자동화 안전성, 통제 가능한 SI 워크플로 운영 가이드를 읽어보세요.',
            ogImageAlt: 'Aglit AI 블로그',
            topicNotFoundTitle: '주제를 찾을 수 없음 | Aglit AI 블로그',
            topicNotFoundDescription:
              '보안 컴퓨터 에이전트 가이드를 보려면 Aglit AI 블로그를 둘러보세요.',
            articleNotFoundTitle: '문서를 찾을 수 없음 | Aglit AI 블로그',
            articleNotFoundDescription:
              '보안 컴퓨터 에이전트 가이드를 보려면 Aglit AI 블로그를 둘러보세요.',
          },
          subscription: {
            successTitle: '구독 활성화됨 | Aglit AI',
            successDescription: 'Aglit AI 구독 활성화 상태입니다.',
            cancelledTitle: '구독 취소됨 | Aglit AI',
            cancelledDescription: 'Aglit AI 구독 취소 상태입니다.',
          },
        },
      },
    },
  },
  hi: {
    translation: {
      common: { action: { configure: 'कॉन्फ़िगर करें', previous: 'पिछला' }, na: 'लागू नहीं' },
      skillsEditor: {
        common: { never: 'कभी नहीं' },
        details: {
          title: 'विवरण',
          description: 'स्किल मेटाडेटा और दायरा।',
          fields: {
            name: 'नाम',
            description: 'विवरण',
            kind: 'प्रकार',
            website: 'वेबसाइट',
            appId: 'ऐप ID',
            tags: 'टैग',
          },
          kinds: { general: 'सामान्य', website: 'वेबसाइट', app: 'ऐप' },
          placeholders: { tags: 'meshy, image-editing, upload' },
          created: '{{date}} को बनाया गया',
        },
        actions: {
          title: 'एक्शन',
          description:
            'अलग-अलग एक्शन परिभाषित करें ताकि खोज और सुझाव सही वर्कफ़्लो को लक्षित कर सकें।',
          addAction: 'एक्शन जोड़ें',
          empty: 'अभी कोई एक्शन नहीं है। कम से कम एक जोड़ें।',
          actionIndex: 'एक्शन {{index}}',
          fields: {
            name: 'एक्शन नाम',
            tags: 'एक्शन टैग',
            description: 'एक्शन विवरण',
            steps: 'एक्शन स्टेप्स',
          },
          placeholders: {
            name: 'create_3d_from_image',
            tags: 'upload, generate, download',
            description: 'इमेज अपलोड करके टेक्सचर वाला 3D मॉडल बनाता है',
            steps:
              '1. p1_browser navigate https://www.meshy.ai/workspace\n2. p1_browser select_file ...',
          },
        },
        notes: {
          title: 'नोट्स',
          description: 'सभी एक्शनों के लिए साझा वैकल्पिक शीर्ष-स्तरीय संदर्भ।',
        },
        agents: {
          title: 'एजेंट्स',
          description:
            'यहाँ लिंक किए गए एजेंट इस स्किल को सिफारिश और मैक्रो इंजेक्शन के लिए उपयोग करेंगे।',
        },
      },
      liveStream: {
        debugger: {
          title: 'लाइव स्ट्रीम डिबगर',
          tabs: { overview: 'ओवरव्यू', tools: 'टूल्स', frames: 'फ़्रेम', settings: 'सेटिंग्स' },
          actions: {
            copyToClipboard: 'क्लिपबोर्ड में कॉपी करें',
            copyEntireObject: 'पूरा स्ट्रीम ऑब्जेक्ट कॉपी करें',
            copied: 'कॉपी हो गया!',
            copyJson: 'JSON कॉपी करें',
            downloadJsonTitle: 'स्ट्रीम को JSON फ़ाइल के रूप में डाउनलोड करें',
            streamSettings: 'स्ट्रीम सेटिंग्स',
          },
          overview: {
            streamId: 'स्ट्रीम ID',
            sessionId: 'सेशन ID',
            employeeId: 'एजेंट ID',
            appId: 'ऐप ID',
            appName: 'ऐप नाम',
            windowId: 'विंडो ID',
            windowName: 'विंडो नाम',
            status: 'स्थिति',
            createdAt: 'बनाया गया',
            updatedAt: 'अपडेट किया गया',
            totalFrames: 'कुल फ़्रेम',
            totalAnnotations: 'कुल एनोटेशन',
          },
          tools: {
            unknownAction: 'अज्ञात',
            actionFallback: 'एक्शन',
            empty: 'कोई टूल एनोटेशन उपलब्ध नहीं',
            runCount: '{{count}} रन',
            runCount_other: '{{count}} रन',
            recentActions: 'हाल के एक्शन ({{shown}} / {{total}})',
          },
          frames: {
            empty: 'कोई फ़्रेम उपलब्ध नहीं',
            currentUrl: 'वर्तमान URL',
            frameAlt: 'फ़्रेम {{index}}',
            noPreview: 'कोई प्रीव्यू नहीं',
            totalCount: 'कुल {{count}} फ़्रेम',
            totalCount_other: 'कुल {{count}} फ़्रेम',
          },
          settings: {
            unavailable: 'इस संसाधन के लिए अभी कोई स्ट्रीम-विशिष्ट सेटिंग उपलब्ध नहीं है।',
            manageCredentialsTitle: 'क्रेडेंशियल प्रबंधित करें',
            manageCredentialsDescription:
              'इस सेशन में उपयोग किए गए साझा ब्राउज़र प्रोफ़ाइल को खोलकर सीधे साइन-इन करें। यह Browser पेज वाले उसी प्रोफ़ाइल इंस्टेंस (बिना फोर्क) का उपयोग करता है, इसलिए सेव किए गए कुकीज़ और लॉगिन बने रहते हैं।',
            opening: 'खोला जा रहा है…',
            openBrowser: 'ब्राउज़र खोलें',
            profileIdLabel: 'प्रोफ़ाइल ID:',
            missingProfileId: 'इस सेशन ने ब्राउज़र प्रोफ़ाइल ID कैप्चर नहीं की।',
            reuseCookiesHint:
              'यहाँ लॉगिन करने पर, बाद के सेशनों में ऑथराइज़ेशन कुकीज़ दोबारा उपयोग होंगी।',
          },
        },
      },
      toolPreviews: {
        browser: {
          navigateToUrl: 'URL पर जाएँ',
          pageTitleLabel: 'पेज शीर्षक: {{title}}',
          pageLoaded: 'पेज लोड हो गया',
          navigationFailed: 'नेविगेशन विफल',
          titleLabel: 'शीर्षक:',
          browserLabel: 'ब्राउज़र:',
          pageScreenshotAlt: 'पेज स्क्रीनशॉट',
          clickElement: 'एलिमेंट क्लिक करें',
          coordinatesLabel: 'कोऑर्डिनेट्स:',
          selectorLabel: 'सेलेक्टर:',
          typeText: 'टेक्स्ट टाइप करें',
          targetLabel: 'टार्गेट:',
          scrollPage: 'पेज स्क्रॉल करें',
          directionLabel: 'दिशा:',
          amountLabel: 'मात्रा:',
          executeJavaScript: 'JavaScript चलाएँ',
          noOutput: 'कोई आउटपुट नहीं',
          browserSnapshot: 'ब्राउज़र स्नैपशॉट',
          urlLabel: 'URL:',
          downloadFile: 'फ़ाइल डाउनलोड करें',
          fileLabel: 'फ़ाइल:',
          pathLabel: 'पथ:',
          streamIdLabel: 'स्ट्रीम ID:',
          downloadComplete: 'डाउनलोड पूरा',
          downloadFailed: 'डाउनलोड विफल',
          downloadProgress: 'डाउनलोड प्रगति पर',
          progressLabel: 'प्रगति:',
          savedToLabel: 'यहाँ सहेजा गया:',
          sizeLabel: 'आकार:',
        },
      },
      webApp: {
        openSource: {
          title: 'कोड पढ़ें। इसे खुद चलाएँ।',
          intro: 'Aglit ओपन कोर है। सोर्स GitHub पर है और हर हिस्से का अपना लाइसेंस है।',
          coreTitle: 'कोर',
          coreBody: 'वह सब जो यहाँ सूचीबद्ध नहीं है, जिसमें डेस्कटॉप और फ़ोन ऐप, Console और सर्वर शामिल हैं।',
          clientsTitle: 'CLI, SDK और क्लाइंट लाइब्रेरी',
          clientsBody: 'CLI, SDK, और types, crypto तथा सार्वजनिक API क्लाइंट पैकेज। इन्हें प्रोप्राइटरी सॉफ़्टवेयर में भी इस्तेमाल कर सकते हैं।',
          teamTitle: 'टीम सुविधाएँ',
          teamBody: 'ee/ में सीटें, आमंत्रण, टीम प्रबंधन और भूमिकाएँ। सोर्स पढ़ने और ऑडिट के लिए प्रकाशित है, लेकिन यह ओपन सोर्स नहीं है।',
          selfHostTitle: 'अपने tailnet पर सेल्फ-होस्ट करें',
          selfHostBody: 'अपने Tailscale नेटवर्क में अपना Aglit सर्वर चलाएँ और Tailscale से साइन इन करें। सार्वजनिक डोमेन या रिवर्स प्रॉक्सी की ज़रूरत नहीं है।',
          pricing: 'एक व्यक्ति के लिए पाँच डिवाइस तक मुफ़्त, सेल्फ-होस्टेड सहित। दूसरा व्यक्ति जुड़ने पर 30 दिन का टीम ट्रायल शुरू होता है, फिर हर व्यक्ति को एक सीट चाहिए।',
          viewSource: 'GitHub पर सोर्स देखें',
          selfHostLink: 'सेल्फ-होस्टिंग के चरण',
        },
        seo: {
          home: {
            title: 'Aglit AI | अपने कंप्यूटर से अपना काम करवाएँ',
            description:
              'Aglit AI के साथ अपने कंप्यूटर से काम करवाएँ। यह एक सुरक्षित कंप्यूटर एजेंट है जो स्पष्ट अप्रूवल, सीमित अनुमतियों और लोकल-फर्स्ट नियंत्रण के साथ ब्राउज़र, ऐप और टर्मिनल वर्कफ़्लो ऑटोमेट करता है।',
            keywords:
              'सुरक्षित कंप्यूटर एजेंट, OpenClaw विकल्प, AI कंप्यूटर उपयोग, ब्राउज़र ऑटोमेशन AI, टर्मिनल ऑटोमेशन AI, डेस्कटॉप AI एजेंट, AI एजेंट सुरक्षा, अनुमोदन, सीमित अनुमतियाँ, MCP एजेंट',
            ogImageAlt: 'Aglit AI सुरक्षित कंप्यूटर एजेंट प्लेटफ़ॉर्म',
          },
          app: {
            title: 'Aglit AI ऐप | सुरक्षित कंप्यूटर एजेंट वर्कस्पेस',
            description:
              'Aglit AI ऐप का उपयोग करके सुरक्षित कंप्यूटर एजेंट चलाएँ और नियंत्रित एक्सेस व अप्रूवल वर्कफ़्लो के साथ काम करें।',
            ogImageAlt: 'Aglit AI सुरक्षित कंप्यूटर एजेंट',
          },
          privacy: {
            title: 'गोपनीयता नीति | Aglit AI',
            description:
              'जानें कि Aglit AI अपने सुरक्षित कंप्यूटर एजेंट प्लेटफ़ॉर्म में डेटा, एनालिटिक्स, रिटेंशन और सुरक्षा को कैसे संभालता है।',
            ogImageAlt: 'Aglit AI गोपनीयता नीति',
          },
          terms: {
            title: 'सेवा की शर्तें | Aglit AI',
            description:
              'कंप्यूटर एजेंट उपयोग से जुड़ी सुरक्षा चेतावनियों और ज़िम्मेदारियों सहित Aglit AI की सेवा शर्तें पढ़ें।',
            ogImageAlt: 'Aglit AI सेवा शर्तें',
          },
          security: {
            title: 'सुरक्षा | Aglit AI',
            description:
              'जानें कि Aglit AI अप्रूवल गेट, सीमित अनुमतियों और ऑडिट योग्य कार्रवाइयों से कंप्यूटर एजेंट ऑटोमेशन को कैसे सुरक्षित करता है।',
            ogImageAlt: 'Aglit AI सुरक्षा अवलोकन',
            pageName: 'Aglit AI सुरक्षा',
            pageDescription:
              'Aglit AI कंप्यूटर एजेंट की सुरक्षा का अवलोकन, जिसमें अप्रूवल, सीमित एक्सेस और ऑब्ज़र्वेबिलिटी शामिल है।',
          },
          blog: {
            title: 'Aglit AI ब्लॉग | सुरक्षित कंप्यूटर एजेंट इनसाइट्स',
            description:
              'सुरक्षित कंप्यूटर एजेंट, ऑटोमेशन सुरक्षा और नियंत्रित SI वर्कफ़्लो पर व्यावहारिक गाइड पढ़ें।',
            ogImageAlt: 'Aglit AI ब्लॉग',
            topicNotFoundTitle: 'विषय नहीं मिला | Aglit AI ब्लॉग',
            topicNotFoundDescription: 'सुरक्षित कंप्यूटर एजेंट गाइड के लिए Aglit AI ब्लॉग देखें।',
            articleNotFoundTitle: 'लेख नहीं मिला | Aglit AI ब्लॉग',
            articleNotFoundDescription: 'सुरक्षित कंप्यूटर एजेंट गाइड के लिए Aglit AI ब्लॉग देखें।',
          },
          subscription: {
            successTitle: 'सब्सक्रिप्शन सक्रिय | Aglit AI',
            successDescription: 'Aglit AI सब्सक्रिप्शन सक्रियण स्थिति।',
            cancelledTitle: 'सब्सक्रिप्शन रद्द | Aglit AI',
            cancelledDescription: 'Aglit AI सब्सक्रिप्शन रद्द स्थिति।',
          },
        },
      },
    },
  },
  es: {
    translation: {
      common: { action: { configure: 'Configurar', previous: 'Anterior' }, na: 'N/D' },
      skillsEditor: {
        common: { never: 'Nunca' },
        details: {
          title: 'Detalles',
          description: 'Metadatos y alcance de la habilidad.',
          fields: {
            name: 'Nombre',
            description: 'Descripción',
            kind: 'Tipo',
            website: 'Sitio web',
            appId: 'ID de app',
            tags: 'Etiquetas',
          },
          kinds: { general: 'General', website: 'Sitio web', app: 'App' },
          placeholders: { tags: 'meshy, image-editing, upload' },
          created: 'Creado {{date}}',
        },
        actions: {
          title: 'Acciones',
          description:
            'Define acciones individuales para que la búsqueda y las recomendaciones apunten a flujos exactos.',
          addAction: 'Agregar acción',
          empty: 'Aún no hay acciones. Agrega al menos un flujo de acción.',
          actionIndex: 'Acción {{index}}',
          fields: {
            name: 'Nombre de acción',
            tags: 'Etiquetas de acción',
            description: 'Descripción de acción',
            steps: 'Pasos de acción',
          },
          placeholders: {
            name: 'create_3d_from_image',
            tags: 'upload, generate, download',
            description: 'Sube una imagen y genera un modelo 3D con textura',
            steps:
              '1. p1_browser navigate https://www.meshy.ai/workspace\n2. p1_browser select_file ...',
          },
        },
        notes: {
          title: 'Notas',
          description: 'Contexto opcional de nivel superior compartido por todas las acciones.',
        },
        agents: {
          title: 'Agentes',
          description:
            'Los agentes vinculados aquí reciben esta habilidad para recomendaciones e inyección de macros.',
        },
      },
      liveStream: {
        debugger: {
          title: 'Depurador de transmisión en vivo',
          tabs: {
            overview: 'Resumen',
            tools: 'Herramientas',
            frames: 'Fotogramas',
            settings: 'Configuración',
          },
          actions: {
            copyToClipboard: 'Copiar al portapapeles',
            copyEntireObject: 'Copiar objeto completo del stream',
            copied: '¡Copiado!',
            copyJson: 'Copiar JSON',
            downloadJsonTitle: 'Descargar stream como archivo JSON',
            streamSettings: 'Configuración del stream',
          },
          overview: {
            streamId: 'ID del stream',
            sessionId: 'ID de sesión',
            employeeId: 'ID de agente',
            appId: 'ID de app',
            appName: 'Nombre de app',
            windowId: 'ID de ventana',
            windowName: 'Nombre de ventana',
            status: 'Estado',
            createdAt: 'Creado',
            updatedAt: 'Actualizado',
            totalFrames: 'Total de fotogramas',
            totalAnnotations: 'Total de anotaciones',
          },
          tools: {
            unknownAction: 'desconocido',
            actionFallback: 'Acción',
            empty: 'No hay anotaciones de herramientas',
            runCount: '{{count}} ejecución',
            runCount_other: '{{count}} ejecuciones',
            recentActions: 'Acciones recientes ({{shown}} de {{total}})',
          },
          frames: {
            empty: 'No hay fotogramas disponibles',
            currentUrl: 'URL actual',
            frameAlt: 'Fotograma {{index}}',
            noPreview: 'Sin vista previa',
            totalCount: '{{count}} fotograma total',
            totalCount_other: '{{count}} fotogramas totales',
          },
          settings: {
            unavailable: 'Aún no hay configuraciones específicas de stream para este recurso.',
            manageCredentialsTitle: 'Administrar credenciales',
            manageCredentialsDescription:
              'Abre el perfil de navegador compartido usado en esta sesión para iniciar sesión directamente. Usa la misma instancia de perfil mostrada en la página Browser (sin bifurcar), por lo que se conservan cookies y sesiones.',
            opening: 'Abriendo…',
            openBrowser: 'Abrir navegador',
            profileIdLabel: 'ID de perfil:',
            missingProfileId: 'Esta sesión no capturó un ID de perfil de navegador.',
            reuseCookiesHint:
              'Cuando inicies sesión aquí, las cookies de autorización se reutilizarán en sesiones posteriores.',
          },
        },
      },
      toolPreviews: {
        browser: {
          navigateToUrl: 'Ir a URL',
          pageTitleLabel: 'Título de la página: {{title}}',
          pageLoaded: 'Página cargada',
          navigationFailed: 'Error de navegación',
          titleLabel: 'Título:',
          browserLabel: 'Navegador:',
          pageScreenshotAlt: 'Captura de página',
          clickElement: 'Hacer clic en elemento',
          coordinatesLabel: 'Coordenadas:',
          selectorLabel: 'Selector:',
          typeText: 'Escribir texto',
          targetLabel: 'Objetivo:',
          scrollPage: 'Desplazar página',
          directionLabel: 'Dirección:',
          amountLabel: 'Cantidad:',
          executeJavaScript: 'Ejecutar JavaScript',
          noOutput: 'Sin salida',
          browserSnapshot: 'Instantánea del navegador',
          urlLabel: 'URL:',
          downloadFile: 'Descargar archivo',
          fileLabel: 'Archivo:',
          pathLabel: 'Ruta:',
          streamIdLabel: 'ID del stream:',
          downloadComplete: 'Descarga completa',
          downloadFailed: 'Descarga fallida',
          downloadProgress: 'Descarga en progreso',
          progressLabel: 'Progreso:',
          savedToLabel: 'Guardado en:',
          sizeLabel: 'Tamaño:',
        },
      },
      webApp: {
        openSource: {
          title: 'Lee el código. Ejecútalo tú mismo.',
          intro: 'Aglit es open core. El código fuente está en GitHub y cada parte tiene su propia licencia.',
          coreTitle: 'El núcleo',
          coreBody: 'Todo lo que no aparece aquí, incluidas las apps de escritorio y teléfono, la Console y el servidor.',
          clientsTitle: 'CLI, SDK y bibliotecas cliente',
          clientsBody: 'La CLI, el SDK y los paquetes types, crypto y cliente de la API pública. También puedes usarlos en software propietario.',
          teamTitle: 'Funciones de equipo',
          teamBody: 'Puestos, invitaciones, gestión de equipos y roles, en ee/. El código se publica para leerlo y auditarlo, pero no es de código abierto.',
          selfHostTitle: 'Autoalojamiento en tu tailnet',
          selfHostBody: 'Ejecuta tu propio servidor de Aglit dentro de tu red Tailscale e inicia sesión con Tailscale. No necesitas dominio público ni proxy inverso.',
          pricing: 'Gratis para una persona en hasta cinco dispositivos, también con autoalojamiento. Con la segunda persona empieza una prueba de equipo de 30 días; después, cada persona necesita un puesto.',
          viewSource: 'Ver el código en GitHub',
          selfHostLink: 'Pasos de autoalojamiento',
        },
        seo: {
          home: {
            title: 'Aglit AI | Deja que tu computadora trabaje por ti',
            description:
              'Deja que tu computadora trabaje por ti con Aglit AI, un agente de computadora seguro que automatiza flujos en navegador, apps y terminal con aprobaciones explícitas, permisos acotados y control local.',
            keywords:
              'agente de computadora seguro, alternativa a OpenClaw, uso de computadora con IA, automatización de navegador con IA, automatización de terminal con IA, agente de escritorio con IA, seguridad de agentes de IA, aprobaciones, permisos acotados, agente MCP',
            ogImageAlt: 'Plataforma de agente de computadora seguro de Aglit AI',
          },
          app: {
            title: 'Aglit AI App | Espacio de trabajo seguro para agentes de computadora',
            description:
              'Usa la app de Aglit AI para ejecutar agentes de computadora seguros con acceso controlado y flujos de aprobación.',
            ogImageAlt: 'Agente de computadora seguro de Aglit AI',
          },
          privacy: {
            title: 'Política de privacidad | Aglit AI',
            description:
              'Consulta cómo Aglit AI gestiona datos, analítica, retención y seguridad en su plataforma de agentes de computadora seguros.',
            ogImageAlt: 'Política de privacidad de Aglit AI',
          },
          terms: {
            title: 'Términos del servicio | Aglit AI',
            description:
              'Revisa los términos del servicio de Aglit AI, incluidas advertencias de seguridad y responsabilidades al usar agentes de computadora.',
            ogImageAlt: 'Términos del servicio de Aglit AI',
          },
          security: {
            title: 'Seguridad | Aglit AI',
            description:
              'Descubre cómo Aglit AI protege la automatización con agentes de computadora mediante puertas de aprobación, permisos acotados y acciones auditables.',
            ogImageAlt: 'Resumen de seguridad de Aglit AI',
            pageName: 'Seguridad de Aglit AI',
            pageDescription:
              'Resumen de seguridad para agentes de computadora de Aglit AI, incluyendo aprobaciones, acceso acotado y observabilidad.',
          },
          blog: {
            title: 'Blog de Aglit AI | Ideas sobre agentes de computadora seguros',
            description:
              'Lee guías prácticas sobre agentes de computadora seguros, seguridad en automatización y operación de flujos de SI con control.',
            ogImageAlt: 'Blog de Aglit AI',
            topicNotFoundTitle: 'Tema no encontrado | Blog de Aglit AI',
            topicNotFoundDescription:
              'Explora el blog de Aglit AI para guías sobre agentes de computadora seguros.',
            articleNotFoundTitle: 'Artículo no encontrado | Blog de Aglit AI',
            articleNotFoundDescription:
              'Explora el blog de Aglit AI para guías sobre agentes de computadora seguros.',
          },
          subscription: {
            successTitle: 'Suscripción activada | Aglit AI',
            successDescription: 'Estado de activación de la suscripción de Aglit AI.',
            cancelledTitle: 'Suscripción cancelada | Aglit AI',
            cancelledDescription: 'Estado de cancelación de la suscripción de Aglit AI.',
          },
        },
      },
    },
  },
  fr: {
    translation: {
      common: { action: { configure: 'Configurer', previous: 'Précédent' }, na: 'N/A' },
      skillsEditor: {
        common: { never: 'Jamais' },
        details: {
          title: 'Détails',
          description: 'Métadonnées et périmètre de la compétence.',
          fields: {
            name: 'Nom',
            description: 'Description',
            kind: 'Type',
            website: 'Site web',
            appId: 'ID app',
            tags: 'Tags',
          },
          kinds: { general: 'Général', website: 'Site web', app: 'App' },
          placeholders: { tags: 'meshy, image-editing, upload' },
          created: 'Créé {{date}}',
        },
        actions: {
          title: 'Actions',
          description:
            'Définissez des actions individuelles pour que la recherche et les recommandations ciblent des workflows précis.',
          addAction: 'Ajouter une action',
          empty: 'Aucune action pour le moment. Ajoutez au moins un workflow.',
          actionIndex: 'Action {{index}}',
          fields: {
            name: 'Nom de l’action',
            tags: 'Tags d’action',
            description: 'Description de l’action',
            steps: 'Étapes de l’action',
          },
          placeholders: {
            name: 'create_3d_from_image',
            tags: 'upload, generate, download',
            description: 'Téléverse une image et génère un modèle 3D texturé',
            steps:
              '1. p1_browser navigate https://www.meshy.ai/workspace\n2. p1_browser select_file ...',
          },
        },
        notes: {
          title: 'Notes',
          description: 'Contexte global optionnel partagé par toutes les actions.',
        },
        agents: {
          title: 'Agents',
          description:
            'Les agents liés ici reçoivent cette compétence pour les recommandations et l’injection de macros.',
        },
      },
      liveStream: {
        debugger: {
          title: 'Débogueur de flux en direct',
          tabs: { overview: 'Aperçu', tools: 'Outils', frames: 'Images', settings: 'Paramètres' },
          actions: {
            copyToClipboard: 'Copier dans le presse-papiers',
            copyEntireObject: 'Copier l’objet de flux complet',
            copied: 'Copié !',
            copyJson: 'Copier JSON',
            downloadJsonTitle: 'Télécharger le flux en fichier JSON',
            streamSettings: 'Paramètres du flux',
          },
          overview: {
            streamId: 'ID du flux',
            sessionId: 'ID de session',
            employeeId: 'ID agent',
            appId: 'ID app',
            appName: 'Nom de l’app',
            windowId: 'ID fenêtre',
            windowName: 'Nom de fenêtre',
            status: 'Statut',
            createdAt: 'Créé le',
            updatedAt: 'Mis à jour le',
            totalFrames: 'Total d’images',
            totalAnnotations: 'Total d’annotations',
          },
          tools: {
            unknownAction: 'inconnu',
            actionFallback: 'Action',
            empty: 'Aucune annotation d’outil disponible',
            runCount: '{{count}} exécution',
            runCount_other: '{{count}} exécutions',
            recentActions: 'Actions récentes ({{shown}} sur {{total}})',
          },
          frames: {
            empty: 'Aucune image disponible',
            currentUrl: 'URL actuelle',
            frameAlt: 'Image {{index}}',
            noPreview: 'Pas d’aperçu',
            totalCount: '{{count}} image au total',
            totalCount_other: '{{count}} images au total',
          },
          settings: {
            unavailable:
              'Aucun paramètre spécifique au flux n’est disponible pour cette ressource pour le moment.',
            manageCredentialsTitle: 'Gérer les identifiants',
            manageCredentialsDescription:
              'Ouvrez le profil navigateur partagé utilisé pour cette session afin de vous connecter directement. Cela utilise la même instance de profil que sur la page Browser (sans fork), donc les cookies et connexions sont conservés.',
            opening: 'Ouverture…',
            openBrowser: 'Ouvrir le navigateur',
            profileIdLabel: 'ID du profil :',
            missingProfileId: 'Cette session n’a pas capturé d’ID de profil navigateur.',
            reuseCookiesHint:
              'Lorsque vous vous connectez ici, les cookies d’autorisation seront réutilisés lors des sessions suivantes.',
          },
        },
      },
      toolPreviews: {
        browser: {
          navigateToUrl: 'Naviguer vers l’URL',
          pageTitleLabel: 'Titre de page : {{title}}',
          pageLoaded: 'Page chargée',
          navigationFailed: 'Échec de navigation',
          titleLabel: 'Titre :',
          browserLabel: 'Navigateur :',
          pageScreenshotAlt: 'Capture de page',
          clickElement: 'Cliquer sur un élément',
          coordinatesLabel: 'Coordonnées :',
          selectorLabel: 'Sélecteur :',
          typeText: 'Saisir du texte',
          targetLabel: 'Cible :',
          scrollPage: 'Faire défiler la page',
          directionLabel: 'Direction :',
          amountLabel: 'Quantité :',
          executeJavaScript: 'Exécuter JavaScript',
          noOutput: 'Aucune sortie',
          browserSnapshot: 'Instantané du navigateur',
          urlLabel: 'URL :',
          downloadFile: 'Télécharger le fichier',
          fileLabel: 'Fichier :',
          pathLabel: 'Chemin :',
          streamIdLabel: 'ID du flux :',
          downloadComplete: 'Téléchargement terminé',
          downloadFailed: 'Échec du téléchargement',
          downloadProgress: 'Téléchargement en cours',
          progressLabel: 'Progression :',
          savedToLabel: 'Enregistré dans :',
          sizeLabel: 'Taille :',
        },
      },
      webApp: {
        openSource: {
          title: 'Lisez le code. Exécutez-le vous-même.',
          intro: 'Aglit est open core. Le code source est sur GitHub et chaque partie a sa propre licence.',
          coreTitle: 'Le cœur',
          coreBody: 'Tout ce qui n’est pas listé ici, y compris les apps pour ordinateur et téléphone, la Console et le serveur.',
          clientsTitle: 'CLI, SDK et bibliothèques clientes',
          clientsBody: 'La CLI, le SDK et les paquets types, crypto et client de l’API publique. Vous pouvez aussi les utiliser dans des logiciels propriétaires.',
          teamTitle: 'Fonctions d’équipe',
          teamBody: 'Sièges, invitations, gestion d’équipe et rôles, dans ee/. Le code est publié pour être lu et audité, mais il n’est pas open source.',
          selfHostTitle: 'Auto-hébergement sur votre tailnet',
          selfHostBody: 'Exécutez votre propre serveur Aglit dans votre réseau Tailscale et connectez-vous avec Tailscale. Aucun domaine public ni proxy inverse n’est nécessaire.',
          pricing: 'Gratuit pour une personne sur cinq appareils au plus, auto-hébergement compris. L’arrivée d’une deuxième personne lance un essai d’équipe de 30 jours, puis chaque personne a besoin d’un siège.',
          viewSource: 'Voir le code sur GitHub',
          selfHostLink: 'Étapes d’auto-hébergement',
        },
        seo: {
          home: {
            title: 'Aglit AI | Laissez votre ordinateur travailler pour vous',
            description:
              'Laissez votre ordinateur travailler pour vous avec Aglit AI, un agent informatique sécurisé qui automatise navigateur, applications et terminal avec validations explicites, permissions limitées et contrôle local.',
            keywords:
              'agent informatique sécurisé, alternative OpenClaw, usage informatique IA, automatisation navigateur IA, automatisation terminal IA, agent desktop IA, sécurité des agents IA, validations, permissions limitées, agent MCP',
            ogImageAlt: 'Plateforme d’agent informatique sécurisé Aglit AI',
          },
          app: {
            title: 'Application Aglit AI | Espace de travail sécurisé pour agents informatiques',
            description:
              'Utilisez l’application Aglit AI pour exécuter des agents informatiques sécurisés avec accès contrôlé et workflows d’approbation.',
            ogImageAlt: 'Agent informatique sécurisé Aglit AI',
          },
          privacy: {
            title: 'Politique de confidentialité | Aglit AI',
            description:
              'Découvrez comment Aglit AI gère les données, l’analytique, la rétention et la sécurité sur sa plateforme d’agents informatiques sécurisés.',
            ogImageAlt: 'Politique de confidentialité Aglit AI',
          },
          terms: {
            title: 'Conditions d’utilisation | Aglit AI',
            description:
              'Consultez les conditions d’utilisation d’Aglit AI, y compris les avertissements de sécurité et responsabilités liées à l’usage des agents informatiques.',
            ogImageAlt: 'Conditions d’utilisation Aglit AI',
          },
          security: {
            title: 'Sécurité | Aglit AI',
            description:
              'Découvrez comment Aglit AI sécurise l’automatisation par agents informatiques avec validations, permissions limitées et actions auditables.',
            ogImageAlt: 'Vue d’ensemble sécurité Aglit AI',
            pageName: 'Sécurité Aglit AI',
            pageDescription:
              'Vue d’ensemble de la sécurité des agents informatiques Aglit AI, incluant validations, accès limité et observabilité.',
          },
          blog: {
            title: 'Blog Aglit AI | Insights sur les agents informatiques sécurisés',
            description:
              'Lisez des guides pratiques sur les agents informatiques sécurisés, la sécurité de l’automatisation et l’exploitation contrôlée des workflows de SI.',
            ogImageAlt: 'Blog Aglit AI',
            topicNotFoundTitle: 'Sujet introuvable | Blog Aglit AI',
            topicNotFoundDescription:
              'Parcourez le blog Aglit AI pour des guides sur les agents informatiques sécurisés.',
            articleNotFoundTitle: 'Article introuvable | Blog Aglit AI',
            articleNotFoundDescription:
              'Parcourez le blog Aglit AI pour des guides sur les agents informatiques sécurisés.',
          },
          subscription: {
            successTitle: 'Abonnement activé | Aglit AI',
            successDescription: 'État d’activation de l’abonnement Aglit AI.',
            cancelledTitle: 'Abonnement annulé | Aglit AI',
            cancelledDescription: 'État d’annulation de l’abonnement Aglit AI.',
          },
        },
      },
    },
  },
  de: {
    translation: {
      common: { action: { configure: 'Konfigurieren', previous: 'Zurück' }, na: 'k. A.' },
      toolPreviews: {
        browser: {
          navigateToUrl: 'Zur URL navigieren',
          pageTitleLabel: 'Seitentitel: {{title}}',
          pageLoaded: 'Seite geladen',
          navigationFailed: 'Navigation fehlgeschlagen',
          titleLabel: 'Titel:',
          browserLabel: 'Browser:',
          pageScreenshotAlt: 'Seiten-Screenshot',
          clickElement: 'Element klicken',
          coordinatesLabel: 'Koordinaten:',
          selectorLabel: 'Selektor:',
          typeText: 'Text eingeben',
          targetLabel: 'Ziel:',
          scrollPage: 'Seite scrollen',
          directionLabel: 'Richtung:',
          amountLabel: 'Menge:',
          executeJavaScript: 'JavaScript ausführen',
          noOutput: 'Keine Ausgabe',
          browserSnapshot: 'Browser-Snapshot',
          urlLabel: 'URL:',
          downloadFile: 'Datei herunterladen',
          fileLabel: 'Datei:',
          pathLabel: 'Pfad:',
          streamIdLabel: 'Stream-ID:',
          downloadComplete: 'Download abgeschlossen',
          downloadFailed: 'Download fehlgeschlagen',
          downloadProgress: 'Download läuft',
          progressLabel: 'Fortschritt:',
          savedToLabel: 'Gespeichert unter:',
          sizeLabel: 'Größe:',
        },
      },
      liveStream: {
        debugger: {
          title: 'Live-Stream-Debugger',
          tabs: {
            overview: 'Übersicht',
            tools: 'Tools',
            frames: 'Frames',
            settings: 'Einstellungen',
          },
        },
      },
      skillsEditor: {
        details: { title: 'Details' },
        actions: { title: 'Aktionen', addAction: 'Aktion hinzufügen' },
        notes: { title: 'Notizen' },
        agents: { title: 'Agenten' },
      },
      webApp: {
        openSource: {
          title: 'Lies den Code. Betreibe ihn selbst.',
          intro: 'Aglit ist Open Core. Der Quellcode liegt auf GitHub, und jeder Teil hat seine eigene Lizenz.',
          coreTitle: 'Der Kern',
          coreBody: 'Alles, was hier nicht aufgeführt ist, einschließlich der Desktop- und Handy-Apps, der Console und des Servers.',
          clientsTitle: 'CLI, SDK und Client-Bibliotheken',
          clientsBody: 'Die CLI, das SDK und die Pakete types, crypto und der Client der öffentlichen API. Du kannst sie auch in proprietärer Software verwenden.',
          teamTitle: 'Teamfunktionen',
          teamBody: 'Plätze, Einladungen, Teamverwaltung und Rollen in ee/. Der Quellcode ist zum Lesen und Prüfen veröffentlicht, aber nicht Open Source.',
          selfHostTitle: 'Selbst hosten im eigenen Tailnet',
          selfHostBody: 'Betreibe deinen eigenen Aglit-Server in deinem Tailscale-Netzwerk und melde dich mit Tailscale an. Du brauchst weder eine öffentliche Domain noch einen Reverse Proxy.',
          pricing: 'Kostenlos für eine Person auf bis zu fünf Geräten, auch selbst gehostet. Mit der zweiten Person beginnt eine 30-tägige Team-Testphase, danach braucht jede Person einen Platz.',
          viewSource: 'Quellcode auf GitHub ansehen',
          selfHostLink: 'Schritte zum Selbsthosten',
        },
        seo: {
          home: {
            title: 'Aglit AI | Lass deinen Computer für dich arbeiten',
            description:
              'Lass deinen Computer mit Aglit AI für dich arbeiten: ein sicherer Computer-Agent, der Browser-, App- und Terminal-Workflows mit expliziten Freigaben, begrenzten Rechten und lokalem Kontrollmodell automatisiert.',
            keywords:
              'sicherer Computer-Agent, OpenClaw Alternative, KI-Computerbedienung, Browser-Automatisierung KI, Terminal-Automatisierung KI, Desktop-KI-Agent, KI-Agent-Sicherheit, Freigaben, begrenzte Berechtigungen, MCP-Agent',
            ogImageAlt: 'Aglit AI Plattform für sichere Computer-Agenten',
          },
          app: {
            title: 'Aglit AI App | Sicherer Workspace für Computer-Agenten',
            description:
              'Nutze die Aglit AI App, um sichere Computer-Agenten mit kontrolliertem Zugriff und Freigabe-Workflows auszuführen.',
            ogImageAlt: 'Aglit AI sicherer Computer-Agent',
          },
          privacy: {
            title: 'Datenschutzerklärung | Aglit AI',
            description:
              'Erfahre, wie Aglit AI Daten, Analysen, Aufbewahrung und Sicherheit in seiner Plattform für sichere Computer-Agenten verarbeitet.',
            ogImageAlt: 'Aglit AI Datenschutzerklärung',
          },
          terms: {
            title: 'Nutzungsbedingungen | Aglit AI',
            description:
              'Lies die Aglit AI Nutzungsbedingungen einschließlich Sicherheitshinweisen und Verantwortlichkeiten bei der Nutzung von Computer-Agenten.',
            ogImageAlt: 'Aglit AI Nutzungsbedingungen',
          },
          security: {
            title: 'Sicherheit | Aglit AI',
            description:
              'Erfahre, wie Aglit AI die Automatisierung mit Computer-Agenten durch Freigabe-Gates, begrenzte Berechtigungen und auditierbare Aktionen absichert.',
            ogImageAlt: 'Aglit AI Sicherheitsüberblick',
            pageName: 'Aglit AI Sicherheit',
            pageDescription:
              'Sicherheitsüberblick für Aglit AI Computer-Agenten mit Freigaben, begrenztem Zugriff und Observability.',
          },
          blog: {
            title: 'Aglit AI Blog | Einblicke zu sicheren Computer-Agenten',
            description:
              'Lies praxisnahe Leitfäden zu sicheren Computer-Agenten, Automatisierungssicherheit und dem kontrollierten Einsatz von SI in Workflows.',
            ogImageAlt: 'Aglit AI Blog',
            topicNotFoundTitle: 'Thema nicht gefunden | Aglit AI Blog',
            topicNotFoundDescription:
              'Durchsuche den Aglit AI Blog nach Leitfäden zu sicheren Computer-Agenten.',
            articleNotFoundTitle: 'Artikel nicht gefunden | Aglit AI Blog',
            articleNotFoundDescription:
              'Durchsuche den Aglit AI Blog nach Leitfäden zu sicheren Computer-Agenten.',
          },
          subscription: {
            successTitle: 'Abonnement aktiviert | Aglit AI',
            successDescription: 'Aktivierungsstatus des Aglit AI Abonnements.',
            cancelledTitle: 'Abonnement gekündigt | Aglit AI',
            cancelledDescription: 'Kündigungsstatus des Aglit AI Abonnements.',
          },
        },
      },
    },
  },
  it: {
    translation: {
      common: { action: { configure: 'Configura', previous: 'Precedente' }, na: 'N/D' },
      toolPreviews: {
        browser: {
          navigateToUrl: 'Vai all’URL',
          pageTitleLabel: 'Titolo pagina: {{title}}',
          pageLoaded: 'Pagina caricata',
          navigationFailed: 'Navigazione non riuscita',
          titleLabel: 'Titolo:',
          browserLabel: 'Browser:',
          pageScreenshotAlt: 'Screenshot pagina',
          clickElement: 'Clicca elemento',
          coordinatesLabel: 'Coordinate:',
          selectorLabel: 'Selettore:',
          typeText: 'Digita testo',
          targetLabel: 'Target:',
          scrollPage: 'Scorri pagina',
          directionLabel: 'Direzione:',
          amountLabel: 'Quantità:',
          executeJavaScript: 'Esegui JavaScript',
          noOutput: 'Nessun output',
          browserSnapshot: 'Snapshot browser',
          urlLabel: 'URL:',
          downloadFile: 'Scarica file',
          fileLabel: 'File:',
          pathLabel: 'Percorso:',
          streamIdLabel: 'ID stream:',
          downloadComplete: 'Download completato',
          downloadFailed: 'Download non riuscito',
          downloadProgress: 'Download in corso',
          progressLabel: 'Avanzamento:',
          savedToLabel: 'Salvato in:',
          sizeLabel: 'Dimensione:',
        },
      },
      liveStream: {
        debugger: {
          title: 'Debugger Live Stream',
          tabs: {
            overview: 'Panoramica',
            tools: 'Strumenti',
            frames: 'Frame',
            settings: 'Impostazioni',
          },
        },
      },
      skillsEditor: {
        details: { title: 'Dettagli' },
        actions: { title: 'Azioni', addAction: 'Aggiungi azione' },
        notes: { title: 'Note' },
        agents: { title: 'Agenti' },
      },
      webApp: {
        openSource: {
          title: 'Leggi il codice. Eseguilo tu.',
          intro: 'Aglit è open core. Il codice sorgente è su GitHub e ogni parte ha la propria licenza.',
          coreTitle: 'Il core',
          coreBody: 'Tutto ciò che non è elencato qui, comprese le app desktop e per telefono, la Console e il server.',
          clientsTitle: 'CLI, SDK e librerie client',
          clientsBody: 'La CLI, l’SDK e i pacchetti types, crypto e client dell’API pubblica. Puoi usarli anche in software proprietario.',
          teamTitle: 'Funzioni per i team',
          teamBody: 'Postazioni, inviti, gestione dei team e ruoli, in ee/. Il codice è pubblicato per essere letto e verificato, ma non è open source.',
          selfHostTitle: 'Self-hosting sulla tua tailnet',
          selfHostBody: 'Esegui il tuo server Aglit nella tua rete Tailscale e accedi con Tailscale. Non servono un dominio pubblico né un reverse proxy.',
          pricing: 'Gratis per una persona su un massimo di cinque dispositivi, anche in self-hosting. Con la seconda persona inizia una prova team di 30 giorni, poi ogni persona ha bisogno di una postazione.',
          viewSource: 'Vedi il codice su GitHub',
          selfHostLink: 'Passaggi per il self-hosting',
        },
        seo: {
          home: {
            title: 'Aglit AI | Lascia che il tuo computer lavori per te',
            description:
              'Con Aglit AI, il tuo computer lavora per te. È un agente computer sicuro che automatizza browser, app e terminale con approvazioni esplicite, permessi limitati e controllo locale.',
            keywords:
              'agente computer sicuro, alternativa a OpenClaw, uso del computer con IA, automazione browser IA, automazione terminale IA, agente desktop IA, sicurezza agenti IA, approvazioni, permessi limitati, agente MCP',
            ogImageAlt: 'Piattaforma Aglit AI per agenti computer sicuri',
          },
          app: {
            title: 'App Aglit AI | Workspace sicuro per agenti computer',
            description:
              'Usa l’app Aglit AI per eseguire agenti computer sicuri con accesso controllato e flussi di approvazione.',
            ogImageAlt: 'Agente computer sicuro Aglit AI',
          },
          privacy: {
            title: 'Informativa sulla privacy | Aglit AI',
            description:
              'Scopri come Aglit AI gestisce dati, analytics, conservazione e sicurezza nella sua piattaforma di agenti computer sicuri.',
            ogImageAlt: 'Informativa privacy Aglit AI',
          },
          terms: {
            title: 'Termini di servizio | Aglit AI',
            description:
              'Consulta i termini di servizio di Aglit AI, incluse avvertenze di sicurezza e responsabilità per l’uso degli agenti computer.',
            ogImageAlt: 'Termini di servizio Aglit AI',
          },
          security: {
            title: 'Sicurezza | Aglit AI',
            description:
              'Scopri come Aglit AI protegge l’automazione con agenti computer tramite gate di approvazione, permessi limitati e azioni verificabili.',
            ogImageAlt: 'Panoramica sicurezza Aglit AI',
            pageName: 'Sicurezza Aglit AI',
            pageDescription:
              'Panoramica della sicurezza per gli agenti computer Aglit AI, incluse approvazioni, accesso limitato e osservabilità.',
          },
          blog: {
            title: 'Blog Aglit AI | Insight su agenti computer sicuri',
            description:
              'Leggi guide pratiche su agenti computer sicuri, sicurezza dell’automazione e gestione controllata dei workflow basati sulla SI.',
            ogImageAlt: 'Blog Aglit AI',
            topicNotFoundTitle: 'Argomento non trovato | Blog Aglit AI',
            topicNotFoundDescription:
              'Sfoglia il blog Aglit AI per guide sugli agenti computer sicuri.',
            articleNotFoundTitle: 'Articolo non trovato | Blog Aglit AI',
            articleNotFoundDescription:
              'Sfoglia il blog Aglit AI per guide sugli agenti computer sicuri.',
          },
          subscription: {
            successTitle: 'Abbonamento attivato | Aglit AI',
            successDescription: 'Stato di attivazione dell’abbonamento Aglit AI.',
            cancelledTitle: 'Abbonamento annullato | Aglit AI',
            cancelledDescription: 'Stato di annullamento dell’abbonamento Aglit AI.',
          },
        },
      },
    },
  },
  pt: {
    translation: {
      common: { action: { configure: 'Configurar', previous: 'Anterior' }, na: 'N/D' },
      toolPreviews: {
        browser: {
          navigateToUrl: 'Navegar para URL',
          pageTitleLabel: 'Título da página: {{title}}',
          pageLoaded: 'Página carregada',
          navigationFailed: 'Falha na navegação',
          titleLabel: 'Título:',
          browserLabel: 'Navegador:',
          pageScreenshotAlt: 'Captura da página',
          clickElement: 'Clicar elemento',
          coordinatesLabel: 'Coordenadas:',
          selectorLabel: 'Seletor:',
          typeText: 'Digitar texto',
          targetLabel: 'Alvo:',
          scrollPage: 'Rolar página',
          directionLabel: 'Direção:',
          amountLabel: 'Quantidade:',
          executeJavaScript: 'Executar JavaScript',
          noOutput: 'Sem saída',
          browserSnapshot: 'Snapshot do navegador',
          urlLabel: 'URL:',
          downloadFile: 'Baixar arquivo',
          fileLabel: 'Arquivo:',
          pathLabel: 'Caminho:',
          streamIdLabel: 'ID do stream:',
          downloadComplete: 'Download concluído',
          downloadFailed: 'Falha no download',
          downloadProgress: 'Download em andamento',
          progressLabel: 'Progresso:',
          savedToLabel: 'Salvo em:',
          sizeLabel: 'Tamanho:',
        },
      },
      liveStream: {
        debugger: {
          title: 'Depurador de Live Stream',
          tabs: {
            overview: 'Visão geral',
            tools: 'Ferramentas',
            frames: 'Quadros',
            settings: 'Configurações',
          },
        },
      },
      skillsEditor: {
        details: { title: 'Detalhes' },
        actions: { title: 'Ações', addAction: 'Adicionar ação' },
        notes: { title: 'Notas' },
        agents: { title: 'Agentes' },
      },
      webApp: {
        openSource: {
          title: 'Leia o código. Execute você mesmo.',
          intro: 'O Aglit é open core. O código-fonte está no GitHub e cada parte tem sua própria licença.',
          coreTitle: 'O núcleo',
          coreBody: 'Tudo o que não está listado aqui, incluindo os apps para computador e celular, o Console e o servidor.',
          clientsTitle: 'CLI, SDK e bibliotecas de cliente',
          clientsBody: 'A CLI, o SDK e os pacotes types, crypto e cliente da API pública. Você também pode usá-los em software proprietário.',
          teamTitle: 'Recursos de equipe',
          teamBody: 'Licenças por pessoa, convites, gestão de equipes e funções, em ee/. O código é publicado para leitura e auditoria, mas não é open source.',
          selfHostTitle: 'Hospede na sua tailnet',
          selfHostBody: 'Execute seu próprio servidor Aglit na sua rede Tailscale e entre com o Tailscale. Você não precisa de domínio público nem de proxy reverso.',
          pricing: 'Grátis para uma pessoa em até cinco dispositivos, inclusive com hospedagem própria. A segunda pessoa inicia um teste de equipe de 30 dias; depois, cada pessoa precisa de uma licença.',
          viewSource: 'Ver o código no GitHub',
          selfHostLink: 'Etapas de hospedagem própria',
        },
        seo: {
          home: {
            title: 'Aglit AI | Deixe seu computador trabalhar por você',
            description:
              'Com a Aglit AI, seu computador trabalha por você. É um agente de computador seguro que automatiza navegador, apps e terminal com aprovações explícitas, permissões limitadas e controle local.',
            keywords:
              'agente de computador seguro, alternativa ao OpenClaw, uso de computador com IA, automação de navegador com IA, automação de terminal com IA, agente de desktop com IA, segurança de agentes de IA, aprovações, permissões limitadas, agente MCP',
            ogImageAlt: 'Plataforma de agente de computador seguro da Aglit AI',
          },
          app: {
            title: 'App Aglit AI | Espaço seguro para agentes de computador',
            description:
              'Use o app da Aglit AI para executar agentes de computador seguros com acesso controlado e fluxos de aprovação.',
            ogImageAlt: 'Agente de computador seguro da Aglit AI',
          },
          privacy: {
            title: 'Política de privacidade | Aglit AI',
            description:
              'Veja como a Aglit AI trata dados, analytics, retenção e segurança em sua plataforma de agentes de computador seguros.',
            ogImageAlt: 'Política de privacidade da Aglit AI',
          },
          terms: {
            title: 'Termos de serviço | Aglit AI',
            description:
              'Revise os termos de serviço da Aglit AI, incluindo alertas de segurança e responsabilidades no uso de agentes de computador.',
            ogImageAlt: 'Termos de serviço da Aglit AI',
          },
          security: {
            title: 'Segurança | Aglit AI',
            description:
              'Saiba como a Aglit AI protege a automação com agentes de computador por meio de aprovações, permissões limitadas e ações auditáveis.',
            ogImageAlt: 'Visão geral de segurança da Aglit AI',
            pageName: 'Segurança da Aglit AI',
            pageDescription:
              'Visão geral de segurança dos agentes de computador da Aglit AI, incluindo aprovações, acesso limitado e observabilidade.',
          },
          blog: {
            title: 'Blog da Aglit AI | Insights sobre agentes de computador seguros',
            description:
              'Leia guias práticos sobre agentes de computador seguros, segurança de automação e operação de fluxos de SI com controle.',
            ogImageAlt: 'Blog da Aglit AI',
            topicNotFoundTitle: 'Tópico não encontrado | Blog da Aglit AI',
            topicNotFoundDescription:
              'Navegue pelo blog da Aglit AI para guias sobre agentes de computador seguros.',
            articleNotFoundTitle: 'Artigo não encontrado | Blog da Aglit AI',
            articleNotFoundDescription:
              'Navegue pelo blog da Aglit AI para guias sobre agentes de computador seguros.',
          },
          subscription: {
            successTitle: 'Assinatura ativada | Aglit AI',
            successDescription: 'Status de ativação da assinatura da Aglit AI.',
            cancelledTitle: 'Assinatura cancelada | Aglit AI',
            cancelledDescription: 'Status de cancelamento da assinatura da Aglit AI.',
          },
        },
      },
    },
  },
  ru: {
    translation: {
      common: { action: { configure: 'Настроить', previous: 'Назад' }, na: 'Н/Д' },
      toolPreviews: {
        browser: {
          navigateToUrl: 'Перейти по URL',
          pageTitleLabel: 'Заголовок страницы: {{title}}',
          pageLoaded: 'Страница загружена',
          navigationFailed: 'Ошибка навигации',
          titleLabel: 'Заголовок:',
          browserLabel: 'Браузер:',
          pageScreenshotAlt: 'Скриншот страницы',
          clickElement: 'Нажать элемент',
          coordinatesLabel: 'Координаты:',
          selectorLabel: 'Селектор:',
          typeText: 'Ввести текст',
          targetLabel: 'Цель:',
          scrollPage: 'Прокрутить страницу',
          directionLabel: 'Направление:',
          amountLabel: 'Величина:',
          executeJavaScript: 'Выполнить JavaScript',
          noOutput: 'Нет вывода',
          browserSnapshot: 'Снимок браузера',
          urlLabel: 'URL:',
          downloadFile: 'Скачать файл',
          fileLabel: 'Файл:',
          pathLabel: 'Путь:',
          streamIdLabel: 'ID потока:',
          downloadComplete: 'Загрузка завершена',
          downloadFailed: 'Ошибка загрузки',
          downloadProgress: 'Идет загрузка',
          progressLabel: 'Прогресс:',
          savedToLabel: 'Сохранено в:',
          sizeLabel: 'Размер:',
        },
      },
      liveStream: {
        debugger: {
          title: 'Отладчик Live Stream',
          tabs: { overview: 'Обзор', tools: 'Инструменты', frames: 'Кадры', settings: 'Настройки' },
        },
      },
      skillsEditor: {
        details: { title: 'Детали' },
        actions: { title: 'Действия', addAction: 'Добавить действие' },
        notes: { title: 'Заметки' },
        agents: { title: 'Агенты' },
      },
      webApp: {
        openSource: {
          title: 'Читайте код. Запускайте сами.',
          intro: 'Aglit построен по модели open core. Исходный код размещён на GitHub, у каждой части своя лицензия.',
          coreTitle: 'Ядро',
          coreBody: 'Всё, что не указано здесь, включая приложения для компьютера и телефона, Console и сервер.',
          clientsTitle: 'CLI, SDK и клиентские библиотеки',
          clientsBody: 'CLI, SDK и пакеты types, crypto и клиент публичного API. Их можно использовать и в проприетарном ПО.',
          teamTitle: 'Командные функции',
          teamBody: 'Места, приглашения, управление командой и роли в ee/. Код опубликован для чтения и аудита, но не является открытым ПО.',
          selfHostTitle: 'Свой сервер в вашей tailnet',
          selfHostBody: 'Запустите собственный сервер Aglit в своей сети Tailscale и входите через Tailscale. Публичный домен и обратный прокси не нужны.',
          pricing: 'Бесплатно для одного человека на пяти устройствах или меньше, в том числе на своём сервере. Со вторым человеком начинается 30-дневный командный пробный период, затем каждому нужно место.',
          viewSource: 'Открыть код на GitHub',
          selfHostLink: 'Как развернуть свой сервер',
        },
        seo: {
          home: {
            title: 'Aglit AI | Пусть компьютер работает за вас',
            description:
              'С Aglit AI ваш компьютер работает за вас. Это безопасный компьютерный агент, который автоматизирует браузер, приложения и терминал с явными подтверждениями, ограниченными правами и локальным контролем.',
            keywords:
              'безопасный компьютерный агент, альтернатива OpenClaw, использование компьютера с ИИ, автоматизация браузера ИИ, автоматизация терминала ИИ, desktop ИИ агент, безопасность ИИ агентов, подтверждения, ограниченные разрешения, MCP агент',
            ogImageAlt: 'Платформа безопасных компьютерных агентов Aglit AI',
          },
          app: {
            title: 'Приложение Aglit AI | Безопасное рабочее пространство компьютерных агентов',
            description:
              'Используйте приложение Aglit AI для запуска безопасных компьютерных агентов с контролируемым доступом и процессами подтверждения.',
            ogImageAlt: 'Безопасный компьютерный агент Aglit AI',
          },
          privacy: {
            title: 'Политика конфиденциальности | Aglit AI',
            description:
              'Узнайте, как Aglit AI обрабатывает данные, аналитику, хранение и безопасность в своей платформе безопасных компьютерных агентов.',
            ogImageAlt: 'Политика конфиденциальности Aglit AI',
          },
          terms: {
            title: 'Условия использования | Aglit AI',
            description:
              'Ознакомьтесь с условиями использования Aglit AI, включая предупреждения по безопасности и ответственность при работе с компьютерными агентами.',
            ogImageAlt: 'Условия использования Aglit AI',
          },
          security: {
            title: 'Безопасность | Aglit AI',
            description:
              'Узнайте, как Aglit AI защищает автоматизацию компьютерных агентов с помощью этапов подтверждения, ограниченных прав и аудируемых действий.',
            ogImageAlt: 'Обзор безопасности Aglit AI',
            pageName: 'Безопасность Aglit AI',
            pageDescription:
              'Обзор безопасности компьютерных агентов Aglit AI, включая подтверждения, ограниченный доступ и наблюдаемость.',
          },
          blog: {
            title: 'Блог Aglit AI | Инсайты по безопасным компьютерным агентам',
            description:
              'Читайте практические руководства по безопасным компьютерным агентам, безопасности автоматизации и управлению рабочими процессами с SI.',
            ogImageAlt: 'Блог Aglit AI',
            topicNotFoundTitle: 'Тема не найдена | Блог Aglit AI',
            topicNotFoundDescription:
              'Просмотрите блог Aglit AI, чтобы найти руководства по безопасным компьютерным агентам.',
            articleNotFoundTitle: 'Статья не найдена | Блог Aglit AI',
            articleNotFoundDescription:
              'Просмотрите блог Aglit AI, чтобы найти руководства по безопасным компьютерным агентам.',
          },
          subscription: {
            successTitle: 'Подписка активирована | Aglit AI',
            successDescription: 'Статус активации подписки Aglit AI.',
            cancelledTitle: 'Подписка отменена | Aglit AI',
            cancelledDescription: 'Статус отмены подписки Aglit AI.',
          },
        },
      },
    },
  },
  pl: {
    translation: {
      common: { action: { configure: 'Skonfiguruj', previous: 'Poprzedni' }, na: 'brak danych' },
      toolPreviews: {
        browser: {
          navigateToUrl: 'Przejdź do URL',
          pageTitleLabel: 'Tytuł strony: {{title}}',
          pageLoaded: 'Strona załadowana',
          navigationFailed: 'Nawigacja nie powiodła się',
          titleLabel: 'Tytuł:',
          browserLabel: 'Przeglądarka:',
          pageScreenshotAlt: 'Zrzut strony',
          clickElement: 'Kliknij element',
          coordinatesLabel: 'Współrzędne:',
          selectorLabel: 'Selektor:',
          typeText: 'Wpisz tekst',
          targetLabel: 'Cel:',
          scrollPage: 'Przewiń stronę',
          directionLabel: 'Kierunek:',
          amountLabel: 'Ilość:',
          executeJavaScript: 'Uruchom JavaScript',
          noOutput: 'Brak wyjścia',
          browserSnapshot: 'Migawka przeglądarki',
          urlLabel: 'URL:',
          downloadFile: 'Pobierz plik',
          fileLabel: 'Plik:',
          pathLabel: 'Ścieżka:',
          streamIdLabel: 'ID strumienia:',
          downloadComplete: 'Pobieranie zakończone',
          downloadFailed: 'Pobieranie nie powiodło się',
          downloadProgress: 'Pobieranie w toku',
          progressLabel: 'Postęp:',
          savedToLabel: 'Zapisano w:',
          sizeLabel: 'Rozmiar:',
        },
      },
      liveStream: {
        debugger: {
          title: 'Debuger Live Stream',
          tabs: {
            overview: 'Przegląd',
            tools: 'Narzędzia',
            frames: 'Klatki',
            settings: 'Ustawienia',
          },
        },
      },
      skillsEditor: {
        details: { title: 'Szczegóły' },
        actions: { title: 'Akcje', addAction: 'Dodaj akcję' },
        notes: { title: 'Notatki' },
        agents: { title: 'Agenci' },
      },
      webApp: {
        openSource: {
          title: 'Przeczytaj kod. Uruchom go samodzielnie.',
          intro: 'Aglit działa w modelu open core. Kod źródłowy jest na GitHubie, a każda część ma własną licencję.',
          coreTitle: 'Rdzeń',
          coreBody: 'Wszystko, czego tu nie wymieniono, w tym aplikacje na komputer i telefon, Console i serwer.',
          clientsTitle: 'CLI, SDK i biblioteki klienckie',
          clientsBody: 'CLI, SDK oraz pakiety types, crypto i klient publicznego API. Możesz ich używać także w oprogramowaniu własnościowym.',
          teamTitle: 'Funkcje zespołowe',
          teamBody: 'Miejsca, zaproszenia, zarządzanie zespołem i role w ee/. Kod jest opublikowany do wglądu i audytu, ale nie jest open source.',
          selfHostTitle: 'Własny serwer w Twojej sieci tailnet',
          selfHostBody: 'Uruchom własny serwer Aglit w swojej sieci Tailscale i loguj się przez Tailscale. Nie potrzebujesz publicznej domeny ani reverse proxy.',
          pricing: 'Bezpłatnie dla jednej osoby na maksymalnie pięciu urządzeniach, także na własnym serwerze. Druga osoba rozpoczyna 30-dniowy okres próbny dla zespołu, a potem każda osoba potrzebuje miejsca.',
          viewSource: 'Zobacz kod na GitHubie',
          selfHostLink: 'Jak uruchomić własny serwer',
        },
        seo: {
          home: {
            title: 'Aglit AI | Pozwól komputerowi pracować za Ciebie',
            description:
              'Z Aglit AI Twój komputer może pracować za Ciebie. To bezpieczny agent komputerowy automatyzujący przeglądarkę, aplikacje i terminal dzięki jawnym zgodom, ograniczonym uprawnieniom i lokalnej kontroli.',
            keywords:
              'bezpieczny agent komputerowy, alternatywa OpenClaw, użycie komputera z AI, automatyzacja przeglądarki AI, automatyzacja terminala AI, desktopowy agent AI, bezpieczeństwo agentów AI, zgody, ograniczone uprawnienia, agent MCP',
            ogImageAlt: 'Platforma bezpiecznych agentów komputerowych Aglit AI',
          },
          app: {
            title: 'Aplikacja Aglit AI | Bezpieczna przestrzeń pracy dla agentów komputerowych',
            description:
              'Korzystaj z aplikacji Aglit AI, aby uruchamiać bezpiecznych agentów komputerowych z kontrolowanym dostępem i przepływami zatwierdzeń.',
            ogImageAlt: 'Bezpieczny agent komputerowy Aglit AI',
          },
          privacy: {
            title: 'Polityka prywatności | Aglit AI',
            description:
              'Sprawdź, jak Aglit AI obsługuje dane, analitykę, retencję i bezpieczeństwo na swojej platformie bezpiecznych agentów komputerowych.',
            ogImageAlt: 'Polityka prywatności Aglit AI',
          },
          terms: {
            title: 'Regulamin | Aglit AI',
            description:
              'Zapoznaj się z regulaminem Aglit AI, w tym ostrzeżeniami bezpieczeństwa i odpowiedzialnością za korzystanie z agentów komputerowych.',
            ogImageAlt: 'Regulamin Aglit AI',
          },
          security: {
            title: 'Bezpieczeństwo | Aglit AI',
            description:
              'Zobacz, jak Aglit AI zabezpiecza automatyzację agentów komputerowych przez bramki zatwierdzeń, ograniczone uprawnienia i audytowalne działania.',
            ogImageAlt: 'Przegląd bezpieczeństwa Aglit AI',
            pageName: 'Bezpieczeństwo Aglit AI',
            pageDescription:
              'Przegląd bezpieczeństwa agentów komputerowych Aglit AI: zatwierdzenia, ograniczony dostęp i obserwowalność.',
          },
          blog: {
            title: 'Blog Aglit AI | Wiedza o bezpiecznych agentach komputerowych',
            description:
              'Czytaj praktyczne poradniki o bezpiecznych agentach komputerowych, bezpieczeństwie automatyzacji i kontrolowanym prowadzeniu przepływów pracy z SI.',
            ogImageAlt: 'Blog Aglit AI',
            topicNotFoundTitle: 'Nie znaleziono tematu | Blog Aglit AI',
            topicNotFoundDescription:
              'Przeglądaj blog Aglit AI, aby znaleźć poradniki o bezpiecznych agentach komputerowych.',
            articleNotFoundTitle: 'Nie znaleziono artykułu | Blog Aglit AI',
            articleNotFoundDescription:
              'Przeglądaj blog Aglit AI, aby znaleźć poradniki o bezpiecznych agentach komputerowych.',
          },
          subscription: {
            successTitle: 'Subskrypcja aktywowana | Aglit AI',
            successDescription: 'Status aktywacji subskrypcji Aglit AI.',
            cancelledTitle: 'Subskrypcja anulowana | Aglit AI',
            cancelledDescription: 'Status anulowania subskrypcji Aglit AI.',
          },
        },
      },
    },
  },
  nl: {
    translation: {
      common: { action: { configure: 'Configureren', previous: 'Vorige' }, na: 'n.v.t.' },
      toolPreviews: {
        browser: {
          navigateToUrl: 'Naar URL navigeren',
          pageTitleLabel: 'Paginatitel: {{title}}',
          pageLoaded: 'Pagina geladen',
          navigationFailed: 'Navigatie mislukt',
          titleLabel: 'Titel:',
          browserLabel: 'Browser:',
          pageScreenshotAlt: 'Paginascreenshot',
          clickElement: 'Element klikken',
          coordinatesLabel: 'Coördinaten:',
          selectorLabel: 'Selector:',
          typeText: 'Tekst typen',
          targetLabel: 'Doel:',
          scrollPage: 'Pagina scrollen',
          directionLabel: 'Richting:',
          amountLabel: 'Hoeveelheid:',
          executeJavaScript: 'JavaScript uitvoeren',
          noOutput: 'Geen uitvoer',
          browserSnapshot: 'Browser-snapshot',
          urlLabel: 'URL:',
          downloadFile: 'Bestand downloaden',
          fileLabel: 'Bestand:',
          pathLabel: 'Pad:',
          streamIdLabel: 'Stream-ID:',
          downloadComplete: 'Download voltooid',
          downloadFailed: 'Download mislukt',
          downloadProgress: 'Download bezig',
          progressLabel: 'Voortgang:',
          savedToLabel: 'Opgeslagen in:',
          sizeLabel: 'Grootte:',
        },
      },
      liveStream: {
        debugger: {
          title: 'Live Stream Debugger',
          tabs: {
            overview: 'Overzicht',
            tools: 'Tools',
            frames: 'Frames',
            settings: 'Instellingen',
          },
        },
      },
      skillsEditor: {
        details: { title: 'Details' },
        actions: { title: 'Acties', addAction: 'Actie toevoegen' },
        notes: { title: 'Notities' },
        agents: { title: 'Agents' },
      },
      webApp: {
        openSource: {
          title: 'Lees de code. Draai het zelf.',
          intro: 'Aglit is open core. De broncode staat op GitHub en elk onderdeel heeft een eigen licentie.',
          coreTitle: 'De kern',
          coreBody: 'Alles wat hier niet staat, inclusief de desktop- en telefoonapps, de Console en de server.',
          clientsTitle: 'CLI, SDK en clientbibliotheken',
          clientsBody: 'De CLI, de SDK en de pakketten types, crypto en de client voor de openbare API. Je kunt ze ook in propriëtaire software gebruiken.',
          teamTitle: 'Teamfuncties',
          teamBody: 'Plaatsen, uitnodigingen, teambeheer en rollen, in ee/. De broncode is gepubliceerd om te lezen en te controleren, maar is geen open source.',
          selfHostTitle: 'Zelf hosten op je tailnet',
          selfHostBody: 'Draai je eigen Aglit-server binnen je Tailscale-netwerk en log in met Tailscale. Je hebt geen openbaar domein of reverse proxy nodig.',
          pricing: 'Gratis voor één persoon op maximaal vijf apparaten, ook zelf gehost. Met een tweede persoon begint een teamproef van 30 dagen, daarna heeft elke persoon een plaats nodig.',
          viewSource: 'Bekijk de code op GitHub',
          selfHostLink: 'Stappen voor zelf hosten',
        },
        seo: {
          home: {
            title: 'Aglit AI | Laat je computer voor je werken',
            description:
              'Met Aglit AI laat je je computer voor je werken. Het is een veilige computeragent die browser-, app- en terminalworkflows automatiseert met expliciete goedkeuringen, beperkte rechten en lokale controle.',
            keywords:
              'veilige computeragent, OpenClaw alternatief, AI computergebruik, browserautomatisering AI, terminalautomatisering AI, desktop AI-agent, AI-agentbeveiliging, goedkeuringen, beperkte rechten, MCP-agent',
            ogImageAlt: 'Aglit AI platform voor veilige computeragenten',
          },
          app: {
            title: 'Aglit AI App | Veilige werkruimte voor computeragenten',
            description:
              'Gebruik de Aglit AI-app om veilige computeragenten uit te voeren met gecontroleerde toegang en goedkeuringsworkflows.',
            ogImageAlt: 'Aglit AI veilige computeragent',
          },
          privacy: {
            title: 'Privacybeleid | Aglit AI',
            description:
              'Lees hoe Aglit AI omgaat met data, analytics, bewaartermijnen en beveiliging op zijn platform voor veilige computeragenten.',
            ogImageAlt: 'Aglit AI privacybeleid',
          },
          terms: {
            title: 'Servicevoorwaarden | Aglit AI',
            description:
              'Bekijk de servicevoorwaarden van Aglit AI, inclusief beveiligingswaarschuwingen en verantwoordelijkheden bij gebruik van computeragenten.',
            ogImageAlt: 'Aglit AI servicevoorwaarden',
          },
          security: {
            title: 'Beveiliging | Aglit AI',
            description:
              'Ontdek hoe Aglit AI computeragent-automatisering beveiligt met goedkeuringspoorten, beperkte rechten en auditbare acties.',
            ogImageAlt: 'Aglit AI beveiligingsoverzicht',
            pageName: 'Aglit AI Beveiliging',
            pageDescription:
              'Beveiligingsoverzicht van Aglit AI computeragenten, inclusief goedkeuringen, beperkte toegang en observability.',
          },
          blog: {
            title: 'Aglit AI Blog | Inzichten over veilige computeragenten',
            description:
              'Lees praktische gidsen over veilige computeragenten, automatiseringsveiligheid en gecontroleerde workflows met SI.',
            ogImageAlt: 'Aglit AI Blog',
            topicNotFoundTitle: 'Onderwerp niet gevonden | Aglit AI Blog',
            topicNotFoundDescription:
              'Bekijk de Aglit AI-blog voor gidsen over veilige computeragenten.',
            articleNotFoundTitle: 'Artikel niet gevonden | Aglit AI Blog',
            articleNotFoundDescription:
              'Bekijk de Aglit AI-blog voor gidsen over veilige computeragenten.',
          },
          subscription: {
            successTitle: 'Abonnement geactiveerd | Aglit AI',
            successDescription: 'Status van abonnementactivatie van Aglit AI.',
            cancelledTitle: 'Abonnement geannuleerd | Aglit AI',
            cancelledDescription: 'Status van abonnementannulering van Aglit AI.',
          },
        },
      },
    },
  },
  yue: {
    translation: {
      common: { action: { configure: '設定', previous: '上一個' }, na: '不適用' },
      toolPreviews: {
        browser: {
          navigateToUrl: '去網址',
          pageTitleLabel: '頁面標題：{{title}}',
          pageLoaded: '頁面已載入',
          navigationFailed: '導覽失敗',
          titleLabel: '標題：',
          browserLabel: '瀏覽器：',
          pageScreenshotAlt: '頁面截圖',
          clickElement: '點擊元素',
          coordinatesLabel: '座標：',
          selectorLabel: '選擇器：',
          typeText: '輸入文字',
          targetLabel: '目標：',
          scrollPage: '捲動頁面',
          directionLabel: '方向：',
          amountLabel: '數量：',
          executeJavaScript: '執行 JavaScript',
          noOutput: '無輸出',
          browserSnapshot: '瀏覽器快照',
          urlLabel: 'URL：',
          downloadFile: '下載檔案',
          fileLabel: '檔案：',
          pathLabel: '路徑：',
          streamIdLabel: '串流 ID：',
          downloadComplete: '下載完成',
          downloadFailed: '下載失敗',
          downloadProgress: '下載中',
          progressLabel: '進度：',
          savedToLabel: '儲存到：',
          sizeLabel: '大小：',
        },
      },
      liveStream: {
        debugger: {
          title: '即時串流除錯器',
          tabs: { overview: '概覽', tools: '工具', frames: '畫面', settings: '設定' },
        },
      },
      skillsEditor: {
        details: { title: '詳情' },
        actions: { title: '動作', addAction: '新增動作' },
        notes: { title: '備註' },
        agents: { title: '代理' },
      },
      webApp: {
        openSource: {
          title: '睇代碼，自己運行。',
          intro: 'Aglit 採用開放核心模式。原始碼喺 GitHub，每個部分有自己嘅授權條款。',
          coreTitle: '核心',
          coreBody: '呢度冇列出嘅所有內容，包括桌面同手機應用程式、Console 同伺服器。',
          clientsTitle: 'CLI、SDK 同客戶端程式庫',
          clientsBody: 'CLI、SDK，以及 types、crypto 同公開 API 客戶端套件。亦可以用喺專有軟件。',
          teamTitle: '團隊功能',
          teamBody: 'ee/ 入面嘅席位、邀請、團隊管理同角色。原始碼公開畀人閱讀同審計，但唔屬於開源。',
          selfHostTitle: '喺你嘅 tailnet 自行託管',
          selfHostBody: '喺你嘅 Tailscale 網絡入面運行自己嘅 Aglit 伺服器，並用 Tailscale 登入。唔需要公開網域或者反向代理。',
          pricing: '一個人最多喺五部裝置免費使用，包括自行託管。第二個人加入就開始 30 日團隊試用，之後每人需要一個席位。',
          viewSource: '喺 GitHub 睇原始碼',
          selfHostLink: '自行託管步驟',
        },
        seo: {
          home: {
            title: 'Aglit AI | 令你部電腦幫你做事',
            description:
              '用 Aglit AI 令你部電腦幫你做事。佢係一個安全電腦代理，可以自動化瀏覽器、App 同終端流程，並提供明確批准、範圍權限同本地優先控制。',
            keywords:
              '安全電腦代理, OpenClaw 替代方案, AI 電腦操作, 瀏覽器自動化 AI, 終端自動化 AI, 桌面 AI 代理, AI 代理安全, 批准流程, 範圍權限, MCP 代理',
            ogImageAlt: 'Aglit AI 安全電腦代理平台',
          },
          app: {
            title: 'Aglit AI App | 安全電腦代理工作區',
            description: '用 Aglit AI App 執行安全電腦代理，透過受控存取同批准流程保持掌控。',
            ogImageAlt: 'Aglit AI 安全電腦代理',
          },
          privacy: {
            title: '私隱政策 | Aglit AI',
            description: '了解 Aglit AI 點樣喺安全電腦代理平台處理資料、分析、保留同安全。',
            ogImageAlt: 'Aglit AI 私隱政策',
          },
          terms: {
            title: '服務條款 | Aglit AI',
            description: '查看 Aglit AI 服務條款，包括使用電腦代理時嘅安全警告同責任。',
            ogImageAlt: 'Aglit AI 服務條款',
          },
          security: {
            title: '安全 | Aglit AI',
            description: '了解 Aglit AI 點樣用批准關卡、範圍權限同可審計操作保護電腦代理自動化。',
            ogImageAlt: 'Aglit AI 安全概覽',
            pageName: 'Aglit AI 安全',
            pageDescription: 'Aglit AI 電腦代理安全概覽，包括批准、範圍存取同可觀測性。',
          },
          blog: {
            title: 'Aglit AI Blog | 安全電腦代理洞察',
            description: '閱讀有關安全電腦代理、自動化安全同可控 SI工作流程嘅實用指南。',
            ogImageAlt: 'Aglit AI Blog',
            topicNotFoundTitle: '搵唔到主題 | Aglit AI Blog',
            topicNotFoundDescription: '瀏覽 Aglit AI Blog，查看安全電腦代理指南。',
            articleNotFoundTitle: '搵唔到文章 | Aglit AI Blog',
            articleNotFoundDescription: '瀏覽 Aglit AI Blog，查看安全電腦代理指南。',
          },
          subscription: {
            successTitle: '訂閱已啟用 | Aglit AI',
            successDescription: 'Aglit AI 訂閱啟用狀態。',
            cancelledTitle: '訂閱已取消 | Aglit AI',
            cancelledDescription: 'Aglit AI 訂閱取消狀態。',
          },
        },
      },
    },
  },
} as const;
