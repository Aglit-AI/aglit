/**
 * Manual locale additions for settings/auth/dialog localization batch 1.
 */

const enSettingsUiBatch1 = {
  translation: {
    common: {
      toast: {
        closeNotification: 'Close notification',
      },
    },
    auth: {
      providerButtons: {
        signInWithGoogle: 'Sign in with Google',
        signInWithApple: 'Sign in with Apple',
        google: 'Google',
        apple: 'Apple',
      },
    },
    dialogs: {
      apiKeyAccess: {
        title: 'Access company Aglit',
        description:
          'Enter an Aglit API key to open a scoped, read-only workspace for that company/org/team.',
        apiKeyLabel: 'API key',
        apiKeyPlaceholder: 'sk_...',
        validating: 'Validating...',
        submit: 'Enter workspace',
        errors: {
          required: 'API key is required.',
          invalid: 'Invalid API key',
        },
      },
    },
    settings: {
      anywhereAccessUnlock: {
        title: 'Unlock Anywhere Access',
        description:
          'Use a paid plan or share Aglit AI to get a one-time 30-day Anywhere Access unlock.',
        shareText: 'I use Aglit AI to run agents from desktop, web, and mobile.',
        platform: {
          facebook: 'Facebook',
          messages: 'Messages',
          tiktok: 'TikTok',
          instagram: 'Instagram',
          shareLink: 'Share Link',
        },
        optionUpgrade: {
          title: 'Option 1: Upgrade your plan',
          description: 'Paid plans include persistent Anywhere Access without a monthly re-share.',
          action: 'Upgrade plan',
        },
        optionShare: {
          title: 'Option 2: Share and unlock for 30 days',
          description: 'Share Aglit AI on one supported platform, then claim your one-time unlock.',
        },
        badges: {
          oneTimeUnlock: 'One-time unlock',
          platformRequired: 'Platform required',
        },
        actions: {
          copyShareableLink: 'Copy shareable link',
          activating: 'Activating unlock...',
          selectPlatform: 'Select a platform to continue',
          confirmingShareIntent: 'Confirming share intent ({{seconds}}s)',
          activateAfterShare: 'I shared on {{platform}} - Activate Anywhere Access',
        },
        messages: {
          postThenClaim:
            'Post your share on {{platform}}, then come back and claim your 1-month unlock.',
          completeThenClaim:
            'Complete your {{platform}} share, then come back and claim your 1-month unlock.',
          shareLinkCopied:
            'Shareable link copied. Share it anywhere, then claim your 1-month unlock.',
          bestEffortWait:
            'Best-effort check: wait {{seconds}}s after opening the share flow before claiming.',
        },
        errors: {
          copyFailedWithReason: '{{reason}}. You can still share manually: {{shareLink}}',
          copyFailed: 'Could not copy link. You can still share manually: {{shareLink}}',
          activateFailed: 'Unable to activate Anywhere Access. Please try again.',
          alreadyClaimed:
            'This account has already used the one-time social unlock. Upgrade to keep Anywhere Access enabled.',
          claimFailed: 'Failed to claim unlock.',
        },
      },
      sttCorrections: {
        title: 'Speech Corrections',
        subtitle: 'Fix commonly misheard words',
        noCorrectionsConfigured: 'No corrections configured',
        correctionCount: '{{count}} correction',
        correctionCount_other: '{{count}} corrections',
        dialogDescription:
          'Add corrections for words that are commonly misheard by speech recognition. For example, "you kiss" might be misheard for "Lucas".',
        fields: {
          misheard: 'Misheard',
          corrected: 'Corrected',
          misheardWord: 'Misheard word',
          correctWord: 'Correct word',
        },
        actions: {
          removeCorrection: 'Remove correction',
          addNewCorrection: 'Add new correction',
          addCorrection: 'Add correction',
        },
        errors: {
          loadFailed: 'Failed to load STT corrections:',
          saveFailed: 'Failed to save STT corrections:',
        },
      },
    },
  },
} as const;

export const manualLocalizationSettingsUiBatch1 = {
  'en-us': enSettingsUiBatch1,
  'en-gb': enSettingsUiBatch1,
  zh: {
    translation: {
      common: {
        toast: {
          closeNotification: '关闭通知',
        },
      },
      auth: {
        providerButtons: {
          signInWithGoogle: '使用 Google 登录',
          signInWithApple: '使用 Apple 登录',
          google: 'Google',
          apple: 'Apple',
        },
      },
      dialogs: {
        apiKeyAccess: {
          title: '访问企业 Aglit',
          description: '输入 Aglit API key 以打开该公司/组织/团队的只读工作区。',
          apiKeyLabel: 'API key',
          apiKeyPlaceholder: 'sk_...',
          validating: '验证中...',
          submit: '进入工作区',
          errors: {
            required: 'API key 为必填项。',
            invalid: 'API key 无效',
          },
        },
      },
      settings: {
        anywhereAccessUnlock: {
          title: '解锁 Anywhere Access',
          description: '升级付费方案或分享 Aglit AI，可一次性解锁 30 天 Anywhere Access。',
          shareText: '我在用 Aglit AI 从桌面、网页和手机运行智能体。',
          platform: {
            facebook: 'Facebook',
            messages: 'Messages',
            tiktok: 'TikTok',
            instagram: 'Instagram',
            shareLink: '分享链接',
          },
          optionUpgrade: {
            title: '方案 1：升级你的套餐',
            description: '付费方案包含持续可用的 Anywhere Access，无需每月重复分享。',
            action: '升级套餐',
          },
          optionShare: {
            title: '方案 2：分享后解锁 30 天',
            description: '在一个支持的平台分享 Aglit AI，然后领取一次性解锁。',
          },
          badges: {
            oneTimeUnlock: '一次性解锁',
            platformRequired: '需要平台分享',
          },
          actions: {
            copyShareableLink: '复制分享链接',
            activating: '正在激活解锁...',
            selectPlatform: '请选择一个平台继续',
            confirmingShareIntent: '正在确认分享意图（{{seconds}}秒）',
            activateAfterShare: '我已在 {{platform}} 分享 - 激活 Anywhere Access',
          },
          messages: {
            postThenClaim: '请在 {{platform}} 发布分享，然后回来领取你的一个月解锁。',
            completeThenClaim: '请完成在 {{platform}} 的分享，然后回来领取你的一个月解锁。',
            shareLinkCopied: '分享链接已复制。你可在任意平台分享后回来领取解锁。',
            bestEffortWait: '尽力校验：打开分享流程后请等待 {{seconds}} 秒再领取。',
          },
          errors: {
            copyFailedWithReason: '{{reason}}。你仍可手动分享：{{shareLink}}',
            copyFailed: '复制链接失败。你仍可手动分享：{{shareLink}}',
            activateFailed: '无法激活 Anywhere Access，请重试。',
            alreadyClaimed: '该账号已使用过一次性社交解锁。请升级以继续使用 Anywhere Access。',
            claimFailed: '领取解锁失败。',
          },
        },
        sttCorrections: {
          title: '语音纠错',
          subtitle: '修正常见误识别词',
          noCorrectionsConfigured: '尚未配置纠错',
          correctionCount: '{{count}} 条纠错',
          correctionCount_other: '{{count}} 条纠错',
          dialogDescription:
            '添加语音识别中常见误听词的修正。例如 "you kiss" 可能被误听成 "Lucas"。',
          fields: {
            misheard: '误识别词',
            corrected: '修正词',
            misheardWord: '误识别词',
            correctWord: '正确词',
          },
          actions: {
            removeCorrection: '删除纠错',
            addNewCorrection: '添加新纠错',
            addCorrection: '添加纠错',
          },
          errors: {
            loadFailed: '加载 STT 纠错失败：',
            saveFailed: '保存 STT 纠错失败：',
          },
        },
      },
    },
  },
  ja: {
    translation: {
      common: {
        toast: {
          closeNotification: '通知を閉じる',
        },
      },
      auth: {
        providerButtons: {
          signInWithGoogle: 'Googleでサインイン',
          signInWithApple: 'Appleでサインイン',
          google: 'Google',
          apple: 'Apple',
        },
      },
      dialogs: {
        apiKeyAccess: {
          title: '会社Aglitにアクセス',
          description:
            'Aglit APIキーを入力すると、その会社/組織/チーム向けのスコープ付き読み取り専用ワークスペースを開けます。',
          apiKeyLabel: 'APIキー',
          apiKeyPlaceholder: 'sk_...',
          validating: '検証中...',
          submit: 'ワークスペースに入る',
          errors: {
            required: 'APIキーは必須です。',
            invalid: 'APIキーが無効です',
          },
        },
      },
      settings: {
        anywhereAccessUnlock: {
          title: 'Anywhere Accessを解除',
          description:
            '有料プランへのアップグレード、またはAglit AIの共有で、30日間の一回限り解除を利用できます。',
          shareText: 'Aglit AIでデスクトップ・Web・モバイルからエージェントを実行しています。',
          platform: {
            facebook: 'Facebook',
            messages: 'Messages',
            tiktok: 'TikTok',
            instagram: 'Instagram',
            shareLink: '共有リンク',
          },
          optionUpgrade: {
            title: '方法1: プランをアップグレード',
            description: '有料プランなら毎月の再共有なしでAnywhere Accessを継続利用できます。',
            action: 'プランをアップグレード',
          },
          optionShare: {
            title: '方法2: 共有して30日間解除',
            description:
              '対応プラットフォームでAglit AIを共有し、一回限りの解除を申請してください。',
          },
          badges: {
            oneTimeUnlock: '一回限り解除',
            platformRequired: 'プラットフォーム共有が必要',
          },
          actions: {
            copyShareableLink: '共有リンクをコピー',
            activating: '解除を有効化中...',
            selectPlatform: '続行するにはプラットフォームを選択してください',
            confirmingShareIntent: '共有意図を確認中（{{seconds}}秒）',
            activateAfterShare: '{{platform}}で共有済み - Anywhere Accessを有効化',
          },
          messages: {
            postThenClaim: '{{platform}}で投稿後、戻って1か月解除を申請してください。',
            completeThenClaim: '{{platform}}で共有を完了後、戻って1か月解除を申請してください。',
            shareLinkCopied: '共有リンクをコピーしました。どこかで共有後、解除を申請してください。',
            bestEffortWait:
              'ベストエフォート確認: 共有フローを開いてから{{seconds}}秒待って申請してください。',
          },
          errors: {
            copyFailedWithReason: '{{reason}}。手動共有は可能です: {{shareLink}}',
            copyFailed: 'リンクをコピーできませんでした。手動共有は可能です: {{shareLink}}',
            activateFailed: 'Anywhere Accessを有効化できませんでした。再試行してください。',
            alreadyClaimed:
              'このアカウントは一回限りのSNS解除を既に使用しています。継続利用にはアップグレードしてください。',
            claimFailed: '解除の申請に失敗しました。',
          },
        },
        sttCorrections: {
          title: '音声認識補正',
          subtitle: 'よくある聞き取りミスを修正',
          noCorrectionsConfigured: '補正は未設定です',
          correctionCount: '{{count}} 件の補正',
          correctionCount_other: '{{count}} 件の補正',
          dialogDescription:
            '音声認識でよく誤認識される語の補正を追加します。例: "you kiss" が "Lucas" と誤認識される場合。',
          fields: {
            misheard: '誤認識',
            corrected: '正しい語',
            misheardWord: '誤認識語',
            correctWord: '正しい語',
          },
          actions: {
            removeCorrection: '補正を削除',
            addNewCorrection: '新しい補正を追加',
            addCorrection: '補正を追加',
          },
          errors: {
            loadFailed: 'STT補正の読み込みに失敗:',
            saveFailed: 'STT補正の保存に失敗:',
          },
        },
      },
    },
  },
  ko: {
    translation: {
      common: {
        toast: {
          closeNotification: '알림 닫기',
        },
      },
      auth: {
        providerButtons: {
          signInWithGoogle: 'Google로 로그인',
          signInWithApple: 'Apple로 로그인',
          google: 'Google',
          apple: 'Apple',
        },
      },
      dialogs: {
        apiKeyAccess: {
          title: '회사 Aglit 접근',
          description: 'Aglit API 키를 입력하면 해당 회사/조직/팀의 읽기 전용 작업공간을 엽니다.',
          apiKeyLabel: 'API 키',
          apiKeyPlaceholder: 'sk_...',
          validating: '검증 중...',
          submit: '작업공간 진입',
          errors: {
            required: 'API 키가 필요합니다.',
            invalid: '유효하지 않은 API 키',
          },
        },
      },
      settings: {
        anywhereAccessUnlock: {
          title: 'Anywhere Access 잠금 해제',
          description:
            '유료 플랜 업그레이드 또는 Aglit AI 공유로 30일 1회 잠금 해제를 받을 수 있습니다.',
          shareText: '저는 Aglit AI로 데스크톱, 웹, 모바일에서 에이전트를 실행합니다.',
          platform: {
            facebook: 'Facebook',
            messages: 'Messages',
            tiktok: 'TikTok',
            instagram: 'Instagram',
            shareLink: '공유 링크',
          },
          optionUpgrade: {
            title: '옵션 1: 플랜 업그레이드',
            description: '유료 플랜은 월별 재공유 없이 Anywhere Access를 지속 제공합니다.',
            action: '플랜 업그레이드',
          },
          optionShare: {
            title: '옵션 2: 공유 후 30일 잠금 해제',
            description: '지원 플랫폼 하나에 공유한 뒤 1회 잠금 해제를 신청하세요.',
          },
          badges: {
            oneTimeUnlock: '1회 잠금 해제',
            platformRequired: '플랫폼 공유 필요',
          },
          actions: {
            copyShareableLink: '공유 링크 복사',
            activating: '잠금 해제 활성화 중...',
            selectPlatform: '계속하려면 플랫폼을 선택하세요',
            confirmingShareIntent: '공유 의도 확인 중 ({{seconds}}초)',
            activateAfterShare: '{{platform}}에 공유함 - Anywhere Access 활성화',
          },
          messages: {
            postThenClaim: '{{platform}}에 게시한 뒤 돌아와 1개월 잠금 해제를 신청하세요.',
            completeThenClaim: '{{platform}} 공유를 완료한 뒤 돌아와 1개월 잠금 해제를 신청하세요.',
            shareLinkCopied: '공유 링크가 복사되었습니다. 어디든 공유한 뒤 잠금 해제를 신청하세요.',
            bestEffortWait: '최선 확인: 공유 플로우를 연 뒤 {{seconds}}초 기다린 후 신청하세요.',
          },
          errors: {
            copyFailedWithReason: '{{reason}}. 수동 공유는 가능합니다: {{shareLink}}',
            copyFailed: '링크를 복사할 수 없습니다. 수동 공유는 가능합니다: {{shareLink}}',
            activateFailed: 'Anywhere Access를 활성화할 수 없습니다. 다시 시도하세요.',
            alreadyClaimed:
              '이 계정은 1회 소셜 잠금 해제를 이미 사용했습니다. 계속 사용하려면 업그레이드하세요.',
            claimFailed: '잠금 해제 신청에 실패했습니다.',
          },
        },
        sttCorrections: {
          title: '음성 교정',
          subtitle: '자주 잘못 인식되는 단어를 수정',
          noCorrectionsConfigured: '설정된 교정이 없습니다',
          correctionCount: '{{count}}개 교정',
          correctionCount_other: '{{count}}개 교정',
          dialogDescription:
            '음성 인식에서 자주 잘못 들리는 단어 교정을 추가합니다. 예: "you kiss"가 "Lucas"로 오인식될 수 있습니다.',
          fields: {
            misheard: '오인식',
            corrected: '수정값',
            misheardWord: '오인식 단어',
            correctWord: '정답 단어',
          },
          actions: {
            removeCorrection: '교정 삭제',
            addNewCorrection: '새 교정 추가',
            addCorrection: '교정 추가',
          },
          errors: {
            loadFailed: 'STT 교정 로드 실패:',
            saveFailed: 'STT 교정 저장 실패:',
          },
        },
      },
    },
  },
  hi: {
    translation: {
      common: {
        toast: {
          closeNotification: 'सूचना बंद करें',
        },
      },
      auth: {
        providerButtons: {
          signInWithGoogle: 'Google से साइन इन करें',
          signInWithApple: 'Apple से साइन इन करें',
          google: 'Google',
          apple: 'Apple',
        },
      },
      dialogs: {
        apiKeyAccess: {
          title: 'कंपनी Aglit एक्सेस',
          description:
            'उस कंपनी/ऑर्ग/टीम के लिए scoped, read-only workspace खोलने हेतु Aglit API key दर्ज करें।',
          apiKeyLabel: 'API key',
          apiKeyPlaceholder: 'sk_...',
          validating: 'सत्यापित किया जा रहा है...',
          submit: 'वर्कस्पेस खोलें',
          errors: {
            required: 'API key आवश्यक है।',
            invalid: 'अमान्य API key',
          },
        },
      },
      settings: {
        anywhereAccessUnlock: {
          title: 'Anywhere Access अनलॉक करें',
          description:
            'पेड प्लान लें या Aglit AI शेयर करें और 30 दिनों का एक-बार वाला Anywhere Access अनलॉक पाएँ।',
          shareText: 'मैं Aglit AI से डेस्कटॉप, वेब और मोबाइल पर एजेंट चलाता/चलाती हूँ।',
          platform: {
            facebook: 'Facebook',
            messages: 'Messages',
            tiktok: 'TikTok',
            instagram: 'Instagram',
            shareLink: 'शेयर लिंक',
          },
          optionUpgrade: {
            title: 'विकल्प 1: प्लान अपग्रेड करें',
            description: 'पेड प्लान में बिना मासिक री-शेयर के लगातार Anywhere Access मिलता है।',
            action: 'प्लान अपग्रेड करें',
          },
          optionShare: {
            title: 'विकल्प 2: शेयर करें और 30 दिन अनलॉक करें',
            description:
              'किसी समर्थित प्लेटफ़ॉर्म पर Aglit AI शेयर करें, फिर अपना one-time unlock क्लेम करें।',
          },
          badges: {
            oneTimeUnlock: 'एक-बार अनलॉक',
            platformRequired: 'प्लेटफ़ॉर्म आवश्यक',
          },
          actions: {
            copyShareableLink: 'शेयर लिंक कॉपी करें',
            activating: 'अनलॉक सक्रिय किया जा रहा है...',
            selectPlatform: 'जारी रखने के लिए प्लेटफ़ॉर्म चुनें',
            confirmingShareIntent: 'शेयर इंटेंट की पुष्टि ({{seconds}}से)',
            activateAfterShare: 'मैंने {{platform}} पर शेयर किया - Anywhere Access सक्रिय करें',
          },
          messages: {
            postThenClaim: '{{platform}} पर पोस्ट करें, फिर लौटकर 1-महीने का अनलॉक क्लेम करें।',
            completeThenClaim:
              '{{platform}} शेयर पूरा करें, फिर लौटकर 1-महीने का अनलॉक क्लेम करें।',
            shareLinkCopied: 'शेयर लिंक कॉपी हो गया। कहीं भी शेयर करें, फिर अनलॉक क्लेम करें।',
            bestEffortWait:
              'Best-effort जाँच: शेयर फ्लो खोलने के बाद क्लेम करने से पहले {{seconds}}से रुकें।',
          },
          errors: {
            copyFailedWithReason: '{{reason}}. आप फिर भी मैन्युअली शेयर कर सकते हैं: {{shareLink}}',
            copyFailed:
              'लिंक कॉपी नहीं हो सका। आप फिर भी मैन्युअली शेयर कर सकते हैं: {{shareLink}}',
            activateFailed: 'Anywhere Access सक्रिय नहीं हो सका। कृपया फिर से प्रयास करें।',
            alreadyClaimed:
              'इस खाते ने one-time social unlock पहले ही उपयोग कर लिया है। Anywhere Access जारी रखने के लिए अपग्रेड करें।',
            claimFailed: 'अनलॉक क्लेम नहीं हो सका।',
          },
        },
        sttCorrections: {
          title: 'स्पीच करेक्शन',
          subtitle: 'आम गलत सुने गए शब्द ठीक करें',
          noCorrectionsConfigured: 'कोई करेक्शन कॉन्फ़िगर नहीं है',
          correctionCount: '{{count}} करेक्शन',
          correctionCount_other: '{{count}} करेक्शन',
          dialogDescription:
            'उन शब्दों के लिए करेक्शन जोड़ें जिन्हें speech recognition अक्सर गलत सुनती है। जैसे "you kiss" को "Lucas" समझ लिया जाए।',
          fields: {
            misheard: 'गलत सुना गया',
            corrected: 'सही शब्द',
            misheardWord: 'गलत सुना गया शब्द',
            correctWord: 'सही शब्द',
          },
          actions: {
            removeCorrection: 'करेक्शन हटाएँ',
            addNewCorrection: 'नया करेक्शन जोड़ें',
            addCorrection: 'करेक्शन जोड़ें',
          },
          errors: {
            loadFailed: 'STT करेक्शन लोड नहीं हो सके:',
            saveFailed: 'STT करेक्शन सेव नहीं हो सके:',
          },
        },
      },
    },
  },
  es: {
    translation: {
      common: { toast: { closeNotification: 'Cerrar notificación' } },
      auth: {
        providerButtons: {
          signInWithGoogle: 'Iniciar sesión con Google',
          signInWithApple: 'Iniciar sesión con Apple',
          google: 'Google',
          apple: 'Apple',
        },
      },
      dialogs: {
        apiKeyAccess: {
          title: 'Acceder a empresa Aglit',
          description:
            'Introduce una API key de Aglit para abrir un espacio de trabajo acotado y de solo lectura para esa empresa/org/equipo.',
          apiKeyLabel: 'API key',
          apiKeyPlaceholder: 'sk_...',
          validating: 'Validando...',
          submit: 'Entrar al workspace',
          errors: { required: 'La API key es obligatoria.', invalid: 'API key inválida' },
        },
      },
      settings: {
        anywhereAccessUnlock: {
          title: 'Desbloquear Anywhere Access',
          description:
            'Usa un plan de pago o comparte Aglit AI para obtener un desbloqueo único de 30 días.',
          shareText: 'Uso Aglit AI para ejecutar agentes desde escritorio, web y móvil.',
          platform: {
            facebook: 'Facebook',
            messages: 'Messages',
            tiktok: 'TikTok',
            instagram: 'Instagram',
            shareLink: 'Compartir enlace',
          },
          optionUpgrade: {
            title: 'Opción 1: Mejora tu plan',
            description:
              'Los planes de pago incluyen Anywhere Access persistente sin volver a compartir cada mes.',
            action: 'Mejorar plan',
          },
          optionShare: {
            title: 'Opción 2: Comparte y desbloquea por 30 días',
            description:
              'Comparte Aglit AI en una plataforma compatible y luego reclama tu desbloqueo único.',
          },
          badges: { oneTimeUnlock: 'Desbloqueo único', platformRequired: 'Plataforma requerida' },
          actions: {
            copyShareableLink: 'Copiar enlace para compartir',
            activating: 'Activando desbloqueo...',
            selectPlatform: 'Selecciona una plataforma para continuar',
            confirmingShareIntent: 'Confirmando intención de compartir ({{seconds}}s)',
            activateAfterShare: 'Compartí en {{platform}} - Activar Anywhere Access',
          },
          messages: {
            postThenClaim:
              'Publica tu contenido en {{platform}} y vuelve para reclamar 1 mes de desbloqueo.',
            completeThenClaim:
              'Completa tu share en {{platform}} y vuelve para reclamar 1 mes de desbloqueo.',
            shareLinkCopied:
              'Enlace copiado. Compártelo donde quieras y luego reclama tu desbloqueo.',
            bestEffortWait:
              'Comprobación de buena fe: espera {{seconds}}s después de abrir el flujo antes de reclamar.',
          },
          errors: {
            copyFailedWithReason: '{{reason}}. Aun así puedes compartir manualmente: {{shareLink}}',
            copyFailed:
              'No se pudo copiar el enlace. Aun así puedes compartir manualmente: {{shareLink}}',
            activateFailed: 'No se pudo activar Anywhere Access. Inténtalo de nuevo.',
            alreadyClaimed:
              'Esta cuenta ya usó el desbloqueo social único. Mejora el plan para mantener Anywhere Access.',
            claimFailed: 'No se pudo reclamar el desbloqueo.',
          },
        },
        sttCorrections: {
          title: 'Correcciones de voz',
          subtitle: 'Corrige palabras mal entendidas con frecuencia',
          noCorrectionsConfigured: 'No hay correcciones configuradas',
          correctionCount: '{{count}} corrección',
          correctionCount_other: '{{count}} correcciones',
          dialogDescription:
            'Agrega correcciones para palabras que el reconocimiento de voz suele entender mal. Por ejemplo, "you kiss" podría oírse como "Lucas".',
          fields: {
            misheard: 'Mal oído',
            corrected: 'Corregido',
            misheardWord: 'Palabra mal oída',
            correctWord: 'Palabra correcta',
          },
          actions: {
            removeCorrection: 'Eliminar corrección',
            addNewCorrection: 'Agregar nueva corrección',
            addCorrection: 'Agregar corrección',
          },
          errors: {
            loadFailed: 'Error al cargar correcciones STT:',
            saveFailed: 'Error al guardar correcciones STT:',
          },
        },
      },
    },
  },
  fr: {
    translation: {
      common: { toast: { closeNotification: 'Fermer la notification' } },
      auth: {
        providerButtons: {
          signInWithGoogle: 'Se connecter avec Google',
          signInWithApple: 'Se connecter avec Apple',
          google: 'Google',
          apple: 'Apple',
        },
      },
      dialogs: {
        apiKeyAccess: {
          title: 'Accéder à l’entreprise Aglit',
          description:
            'Entrez une clé API Aglit pour ouvrir un espace de travail limité et en lecture seule pour cette entreprise/org/équipe.',
          apiKeyLabel: 'Clé API',
          apiKeyPlaceholder: 'sk_...',
          validating: 'Validation...',
          submit: 'Entrer dans l’espace',
          errors: { required: 'La clé API est requise.', invalid: 'Clé API invalide' },
        },
      },
      settings: {
        anywhereAccessUnlock: {
          title: 'Débloquer Anywhere Access',
          description:
            'Utilisez un plan payant ou partagez Aglit AI pour obtenir un déverrouillage unique de 30 jours.',
          shareText: 'J’utilise Aglit AI pour exécuter des agents depuis desktop, web et mobile.',
          platform: {
            facebook: 'Facebook',
            messages: 'Messages',
            tiktok: 'TikTok',
            instagram: 'Instagram',
            shareLink: 'Lien de partage',
          },
          optionUpgrade: {
            title: 'Option 1 : Mettre à niveau votre plan',
            description:
              'Les plans payants incluent un Anywhere Access persistant sans repartage mensuel.',
            action: 'Mettre à niveau',
          },
          optionShare: {
            title: 'Option 2 : Partager et déverrouiller pendant 30 jours',
            description:
              'Partagez Aglit AI sur une plateforme prise en charge, puis réclamez votre déverrouillage unique.',
          },
          badges: {
            oneTimeUnlock: 'Déverrouillage unique',
            platformRequired: 'Plateforme requise',
          },
          actions: {
            copyShareableLink: 'Copier le lien de partage',
            activating: 'Activation du déverrouillage...',
            selectPlatform: 'Sélectionnez une plateforme pour continuer',
            confirmingShareIntent: 'Confirmation de l’intention de partage ({{seconds}}s)',
            activateAfterShare: 'J’ai partagé sur {{platform}} - Activer Anywhere Access',
          },
          messages: {
            postThenClaim:
              'Publiez votre partage sur {{platform}}, puis revenez réclamer 1 mois de déverrouillage.',
            completeThenClaim:
              'Terminez le partage {{platform}}, puis revenez réclamer 1 mois de déverrouillage.',
            shareLinkCopied:
              'Lien copié. Partagez-le n’importe où puis réclamez votre déverrouillage.',
            bestEffortWait:
              'Vérification best-effort : attendez {{seconds}}s après ouverture du flux avant de réclamer.',
          },
          errors: {
            copyFailedWithReason:
              '{{reason}}. Vous pouvez quand même partager manuellement : {{shareLink}}',
            copyFailed:
              'Impossible de copier le lien. Vous pouvez quand même partager manuellement : {{shareLink}}',
            activateFailed: 'Impossible d’activer Anywhere Access. Veuillez réessayer.',
            alreadyClaimed:
              'Ce compte a déjà utilisé le déverrouillage social unique. Passez à un plan payant pour conserver Anywhere Access.',
            claimFailed: 'Échec de la demande de déverrouillage.',
          },
        },
        sttCorrections: {
          title: 'Corrections vocales',
          subtitle: 'Corrigez les mots souvent mal reconnus',
          noCorrectionsConfigured: 'Aucune correction configurée',
          correctionCount: '{{count}} correction',
          correctionCount_other: '{{count}} corrections',
          dialogDescription:
            'Ajoutez des corrections pour les mots souvent mal compris par la reconnaissance vocale. Par exemple, « you kiss » peut être entendu comme « Lucas ».',
          fields: {
            misheard: 'Entendu',
            corrected: 'Corrigé',
            misheardWord: 'Mot mal entendu',
            correctWord: 'Mot correct',
          },
          actions: {
            removeCorrection: 'Supprimer la correction',
            addNewCorrection: 'Ajouter une correction',
            addCorrection: 'Ajouter',
          },
          errors: {
            loadFailed: 'Échec du chargement des corrections STT :',
            saveFailed: 'Échec de l’enregistrement des corrections STT :',
          },
        },
      },
    },
  },
  de: {
    translation: {
      common: { toast: { closeNotification: 'Benachrichtigung schließen' } },
      auth: {
        providerButtons: {
          signInWithGoogle: 'Mit Google anmelden',
          signInWithApple: 'Mit Apple anmelden',
          google: 'Google',
          apple: 'Apple',
        },
      },
      dialogs: {
        apiKeyAccess: {
          title: 'Unternehmens-Aglit öffnen',
          description:
            'Gib einen Aglit-API-Schlüssel ein, um einen scoped, schreibgeschützten Workspace für dieses Unternehmen/Org/Team zu öffnen.',
          apiKeyLabel: 'API-Schlüssel',
          apiKeyPlaceholder: 'sk_...',
          validating: 'Wird validiert...',
          submit: 'Workspace öffnen',
          errors: {
            required: 'API-Schlüssel ist erforderlich.',
            invalid: 'Ungültiger API-Schlüssel',
          },
        },
      },
      settings: {
        anywhereAccessUnlock: {
          title: 'Anywhere Access freischalten',
          description:
            'Nutze einen kostenpflichtigen Plan oder teile Aglit AI, um eine einmalige 30-Tage-Freischaltung zu erhalten.',
          shareText: 'Ich nutze Aglit AI, um Agenten von Desktop, Web und Mobil auszuführen.',
          platform: {
            facebook: 'Facebook',
            messages: 'Messages',
            tiktok: 'TikTok',
            instagram: 'Instagram',
            shareLink: 'Link teilen',
          },
          optionUpgrade: {
            title: 'Option 1: Plan upgraden',
            description:
              'Bezahlte Pläne enthalten dauerhaftes Anywhere Access ohne monatliches Re-Share.',
            action: 'Plan upgraden',
          },
          optionShare: {
            title: 'Option 2: Teilen und 30 Tage freischalten',
            description:
              'Teile Aglit AI auf einer unterstützten Plattform und beantrage dann die einmalige Freischaltung.',
          },
          badges: {
            oneTimeUnlock: 'Einmalige Freischaltung',
            platformRequired: 'Plattform erforderlich',
          },
          actions: {
            copyShareableLink: 'Teilbaren Link kopieren',
            activating: 'Freischaltung wird aktiviert...',
            selectPlatform: 'Wähle eine Plattform zum Fortfahren',
            confirmingShareIntent: 'Share-Intent wird bestätigt ({{seconds}}s)',
            activateAfterShare: 'Ich habe auf {{platform}} geteilt - Anywhere Access aktivieren',
          },
          messages: {
            postThenClaim:
              'Poste deinen Share auf {{platform}} und komme dann zurück, um 1 Monat freizuschalten.',
            completeThenClaim:
              'Schließe deinen Share auf {{platform}} ab und komme dann zurück zum Freischalten.',
            shareLinkCopied:
              'Teilbarer Link kopiert. Teile ihn und beantrage dann die Freischaltung.',
            bestEffortWait:
              'Best-Effort-Prüfung: warte {{seconds}}s nach dem Öffnen des Share-Flows, bevor du beantragst.',
          },
          errors: {
            copyFailedWithReason: '{{reason}}. Du kannst trotzdem manuell teilen: {{shareLink}}',
            copyFailed:
              'Link konnte nicht kopiert werden. Du kannst trotzdem manuell teilen: {{shareLink}}',
            activateFailed:
              'Anywhere Access konnte nicht aktiviert werden. Bitte erneut versuchen.',
            alreadyClaimed:
              'Dieses Konto hat die einmalige Social-Freischaltung bereits genutzt. Upgrade erforderlich, um Anywhere Access zu behalten.',
            claimFailed: 'Freischaltung konnte nicht beantragt werden.',
          },
        },
        sttCorrections: {
          title: 'Sprachkorrekturen',
          subtitle: 'Häufig falsch erkannte Wörter korrigieren',
          noCorrectionsConfigured: 'Keine Korrekturen konfiguriert',
          correctionCount: '{{count}} Korrektur',
          correctionCount_other: '{{count}} Korrekturen',
          dialogDescription:
            'Füge Korrekturen für Wörter hinzu, die von der Spracherkennung häufig falsch verstanden werden. Beispiel: „you kiss“ wird als „Lucas“ erkannt.',
          fields: {
            misheard: 'Fehlgehört',
            corrected: 'Korrekt',
            misheardWord: 'Fehlgehörtes Wort',
            correctWord: 'Korrektes Wort',
          },
          actions: {
            removeCorrection: 'Korrektur entfernen',
            addNewCorrection: 'Neue Korrektur hinzufügen',
            addCorrection: 'Korrektur hinzufügen',
          },
          errors: {
            loadFailed: 'STT-Korrekturen konnten nicht geladen werden:',
            saveFailed: 'STT-Korrekturen konnten nicht gespeichert werden:',
          },
        },
      },
    },
  },
  it: {
    translation: {
      common: { toast: { closeNotification: 'Chiudi notifica' } },
      auth: {
        providerButtons: {
          signInWithGoogle: 'Accedi con Google',
          signInWithApple: 'Accedi con Apple',
          google: 'Google',
          apple: 'Apple',
        },
      },
      dialogs: {
        apiKeyAccess: {
          title: 'Accedi ad Aglit aziendale',
          description:
            'Inserisci una API key Aglit per aprire un workspace scoped in sola lettura per azienda/org/team.',
          apiKeyLabel: 'API key',
          apiKeyPlaceholder: 'sk_...',
          validating: 'Convalida in corso...',
          submit: 'Entra nel workspace',
          errors: { required: 'API key obbligatoria.', invalid: 'API key non valida' },
        },
      },
      settings: {
        anywhereAccessUnlock: {
          title: 'Sblocca Anywhere Access',
          description:
            'Usa un piano a pagamento o condividi Aglit AI per ottenere uno sblocco una tantum di 30 giorni.',
          shareText: 'Uso Aglit AI per eseguire agent da desktop, web e mobile.',
          platform: {
            facebook: 'Facebook',
            messages: 'Messages',
            tiktok: 'TikTok',
            instagram: 'Instagram',
            shareLink: 'Condividi link',
          },
          optionUpgrade: {
            title: 'Opzione 1: Aggiorna il piano',
            description:
              'I piani a pagamento includono Anywhere Access persistente senza nuova condivisione mensile.',
            action: 'Aggiorna piano',
          },
          optionShare: {
            title: 'Opzione 2: Condividi e sblocca per 30 giorni',
            description:
              'Condividi Aglit AI su una piattaforma supportata e poi richiedi lo sblocco una tantum.',
          },
          badges: {
            oneTimeUnlock: 'Sblocco una tantum',
            platformRequired: 'Piattaforma richiesta',
          },
          actions: {
            copyShareableLink: 'Copia link condivisibile',
            activating: 'Attivazione sblocco...',
            selectPlatform: 'Seleziona una piattaforma per continuare',
            confirmingShareIntent: 'Conferma intento di condivisione ({{seconds}}s)',
            activateAfterShare: 'Ho condiviso su {{platform}} - Attiva Anywhere Access',
          },
          messages: {
            postThenClaim: 'Pubblica su {{platform}}, poi torna e richiedi 1 mese di sblocco.',
            completeThenClaim:
              'Completa la condivisione su {{platform}}, poi torna e richiedi 1 mese di sblocco.',
            shareLinkCopied: 'Link copiato. Condividilo dove vuoi, poi richiedi lo sblocco.',
            bestEffortWait:
              'Controllo best-effort: attendi {{seconds}}s dopo aver aperto il flusso prima di richiedere.',
          },
          errors: {
            copyFailedWithReason:
              '{{reason}}. Puoi comunque condividere manualmente: {{shareLink}}',
            copyFailed:
              'Impossibile copiare il link. Puoi comunque condividere manualmente: {{shareLink}}',
            activateFailed: 'Impossibile attivare Anywhere Access. Riprova.',
            alreadyClaimed:
              'Questo account ha già usato lo sblocco social una tantum. Aggiorna il piano per mantenere Anywhere Access.',
            claimFailed: 'Impossibile richiedere lo sblocco.',
          },
        },
        sttCorrections: {
          title: 'Correzioni vocali',
          subtitle: 'Correggi parole spesso capite male',
          noCorrectionsConfigured: 'Nessuna correzione configurata',
          correctionCount: '{{count}} correzione',
          correctionCount_other: '{{count}} correzioni',
          dialogDescription:
            'Aggiungi correzioni per parole spesso fraintese dal riconoscimento vocale. Ad esempio, "you kiss" può essere sentito come "Lucas".',
          fields: {
            misheard: 'Frainteso',
            corrected: 'Corretto',
            misheardWord: 'Parola fraintesa',
            correctWord: 'Parola corretta',
          },
          actions: {
            removeCorrection: 'Rimuovi correzione',
            addNewCorrection: 'Aggiungi nuova correzione',
            addCorrection: 'Aggiungi correzione',
          },
          errors: {
            loadFailed: 'Impossibile caricare correzioni STT:',
            saveFailed: 'Impossibile salvare correzioni STT:',
          },
        },
      },
    },
  },
  pt: {
    translation: {
      common: { toast: { closeNotification: 'Fechar notificação' } },
      auth: {
        providerButtons: {
          signInWithGoogle: 'Entrar com Google',
          signInWithApple: 'Entrar com Apple',
          google: 'Google',
          apple: 'Apple',
        },
      },
      dialogs: {
        apiKeyAccess: {
          title: 'Acessar Aglit da empresa',
          description:
            'Insira uma API key da Aglit para abrir um workspace com escopo e somente leitura para empresa/org/time.',
          apiKeyLabel: 'API key',
          apiKeyPlaceholder: 'sk_...',
          validating: 'Validando...',
          submit: 'Entrar no workspace',
          errors: { required: 'API key é obrigatória.', invalid: 'API key inválida' },
        },
      },
      settings: {
        anywhereAccessUnlock: {
          title: 'Desbloquear Anywhere Access',
          description:
            'Use um plano pago ou compartilhe a Aglit AI para obter um desbloqueio único de 30 dias.',
          shareText: 'Uso Aglit AI para executar agentes no desktop, web e mobile.',
          platform: {
            facebook: 'Facebook',
            messages: 'Messages',
            tiktok: 'TikTok',
            instagram: 'Instagram',
            shareLink: 'Link de compartilhamento',
          },
          optionUpgrade: {
            title: 'Opção 1: Faça upgrade do plano',
            description:
              'Planos pagos incluem Anywhere Access contínuo sem novo compartilhamento mensal.',
            action: 'Fazer upgrade',
          },
          optionShare: {
            title: 'Opção 2: Compartilhe e desbloqueie por 30 dias',
            description:
              'Compartilhe Aglit AI em uma plataforma suportada e depois reivindique seu desbloqueio único.',
          },
          badges: {
            oneTimeUnlock: 'Desbloqueio único',
            platformRequired: 'Plataforma obrigatória',
          },
          actions: {
            copyShareableLink: 'Copiar link de compartilhamento',
            activating: 'Ativando desbloqueio...',
            selectPlatform: 'Selecione uma plataforma para continuar',
            confirmingShareIntent: 'Confirmando intenção de compartilhamento ({{seconds}}s)',
            activateAfterShare: 'Compartilhei no {{platform}} - Ativar Anywhere Access',
          },
          messages: {
            postThenClaim:
              'Publique no {{platform}} e depois volte para reivindicar 1 mês de desbloqueio.',
            completeThenClaim:
              'Conclua o compartilhamento no {{platform}} e depois volte para reivindicar 1 mês de desbloqueio.',
            shareLinkCopied:
              'Link copiado. Compartilhe onde quiser e depois reivindique o desbloqueio.',
            bestEffortWait:
              'Checagem best-effort: aguarde {{seconds}}s após abrir o fluxo antes de reivindicar.',
          },
          errors: {
            copyFailedWithReason:
              '{{reason}}. Ainda é possível compartilhar manualmente: {{shareLink}}',
            copyFailed:
              'Não foi possível copiar o link. Ainda é possível compartilhar manualmente: {{shareLink}}',
            activateFailed: 'Não foi possível ativar Anywhere Access. Tente novamente.',
            alreadyClaimed:
              'Esta conta já usou o desbloqueio social único. Faça upgrade para manter Anywhere Access.',
            claimFailed: 'Falha ao reivindicar desbloqueio.',
          },
        },
        sttCorrections: {
          title: 'Correções de fala',
          subtitle: 'Corrija palavras comumente reconhecidas errado',
          noCorrectionsConfigured: 'Nenhuma correção configurada',
          correctionCount: '{{count}} correção',
          correctionCount_other: '{{count}} correções',
          dialogDescription:
            'Adicione correções para palavras que o reconhecimento de fala costuma entender errado. Ex.: "you kiss" pode ser ouvido como "Lucas".',
          fields: {
            misheard: 'Ouvido errado',
            corrected: 'Correto',
            misheardWord: 'Palavra ouvida errado',
            correctWord: 'Palavra correta',
          },
          actions: {
            removeCorrection: 'Remover correção',
            addNewCorrection: 'Adicionar nova correção',
            addCorrection: 'Adicionar correção',
          },
          errors: {
            loadFailed: 'Falha ao carregar correções STT:',
            saveFailed: 'Falha ao salvar correções STT:',
          },
        },
      },
    },
  },
  ru: {
    translation: {
      common: { toast: { closeNotification: 'Закрыть уведомление' } },
      auth: {
        providerButtons: {
          signInWithGoogle: 'Войти через Google',
          signInWithApple: 'Войти через Apple',
          google: 'Google',
          apple: 'Apple',
        },
      },
      dialogs: {
        apiKeyAccess: {
          title: 'Доступ к корпоративному Aglit',
          description:
            'Введите API key Aglit, чтобы открыть ограниченное рабочее пространство только для чтения для компании/организации/команды.',
          apiKeyLabel: 'API key',
          apiKeyPlaceholder: 'sk_...',
          validating: 'Проверка...',
          submit: 'Войти в workspace',
          errors: { required: 'Требуется API key.', invalid: 'Неверный API key' },
        },
      },
      settings: {
        anywhereAccessUnlock: {
          title: 'Разблокировать Anywhere Access',
          description:
            'Используйте платный план или поделитесь Aglit AI, чтобы получить разовую разблокировку на 30 дней.',
          shareText: 'Я использую Aglit AI для запуска агентов с десктопа, веба и мобильного.',
          platform: {
            facebook: 'Facebook',
            messages: 'Messages',
            tiktok: 'TikTok',
            instagram: 'Instagram',
            shareLink: 'Ссылка для шаринга',
          },
          optionUpgrade: {
            title: 'Вариант 1: Обновить план',
            description:
              'Платные планы включают постоянный Anywhere Access без ежемесячного повторного шаринга.',
            action: 'Обновить план',
          },
          optionShare: {
            title: 'Вариант 2: Поделиться и разблокировать на 30 дней',
            description:
              'Поделитесь Aglit AI на поддерживаемой платформе, затем запросите разовую разблокировку.',
          },
          badges: {
            oneTimeUnlock: 'Разовая разблокировка',
            platformRequired: 'Требуется платформа',
          },
          actions: {
            copyShareableLink: 'Скопировать ссылку для шаринга',
            activating: 'Активация разблокировки...',
            selectPlatform: 'Выберите платформу для продолжения',
            confirmingShareIntent: 'Подтверждение намерения шаринга ({{seconds}}с)',
            activateAfterShare: 'Я поделился в {{platform}} - Активировать Anywhere Access',
          },
          messages: {
            postThenClaim:
              'Опубликуйте на {{platform}}, затем вернитесь и запросите разблокировку на 1 месяц.',
            completeThenClaim:
              'Завершите шаринг в {{platform}}, затем вернитесь и запросите разблокировку на 1 месяц.',
            shareLinkCopied:
              'Ссылка скопирована. Поделитесь где угодно и затем запросите разблокировку.',
            bestEffortWait:
              'Best-effort проверка: подождите {{seconds}}с после открытия шаринга перед запросом.',
          },
          errors: {
            copyFailedWithReason: '{{reason}}. Можно поделиться вручную: {{shareLink}}',
            copyFailed: 'Не удалось скопировать ссылку. Можно поделиться вручную: {{shareLink}}',
            activateFailed: 'Не удалось активировать Anywhere Access. Повторите попытку.',
            alreadyClaimed:
              'Этот аккаунт уже использовал разовую social-разблокировку. Обновите план, чтобы сохранить Anywhere Access.',
            claimFailed: 'Не удалось запросить разблокировку.',
          },
        },
        sttCorrections: {
          title: 'Исправления речи',
          subtitle: 'Исправляйте часто неверно распознанные слова',
          noCorrectionsConfigured: 'Исправления не настроены',
          correctionCount: '{{count}} исправление',
          correctionCount_other: '{{count}} исправления',
          dialogDescription:
            'Добавьте исправления для слов, которые распознавание речи часто слышит неверно. Например, "you kiss" может быть распознано как "Lucas".',
          fields: {
            misheard: 'Ошибочно услышано',
            corrected: 'Исправлено',
            misheardWord: 'Неверно услышанное слово',
            correctWord: 'Правильное слово',
          },
          actions: {
            removeCorrection: 'Удалить исправление',
            addNewCorrection: 'Добавить новое исправление',
            addCorrection: 'Добавить исправление',
          },
          errors: {
            loadFailed: 'Не удалось загрузить STT-исправления:',
            saveFailed: 'Не удалось сохранить STT-исправления:',
          },
        },
      },
    },
  },
  pl: {
    translation: {
      common: { toast: { closeNotification: 'Zamknij powiadomienie' } },
      auth: {
        providerButtons: {
          signInWithGoogle: 'Zaloguj przez Google',
          signInWithApple: 'Zaloguj przez Apple',
          google: 'Google',
          apple: 'Apple',
        },
      },
      dialogs: {
        apiKeyAccess: {
          title: 'Dostęp do firmowego Aglit',
          description:
            'Wprowadź klucz API Aglit, aby otworzyć ograniczony workspace tylko do odczytu dla firmy/org/zespołu.',
          apiKeyLabel: 'Klucz API',
          apiKeyPlaceholder: 'sk_...',
          validating: 'Weryfikacja...',
          submit: 'Wejdź do workspace',
          errors: { required: 'Klucz API jest wymagany.', invalid: 'Nieprawidłowy klucz API' },
        },
      },
      settings: {
        anywhereAccessUnlock: {
          title: 'Odblokuj Anywhere Access',
          description:
            'Użyj płatnego planu lub udostępnij Aglit AI, aby uzyskać jednorazowe odblokowanie na 30 dni.',
          shareText: 'Używam Aglit AI do uruchamiania agentów z desktopu, webu i mobile.',
          platform: {
            facebook: 'Facebook',
            messages: 'Messages',
            tiktok: 'TikTok',
            instagram: 'Instagram',
            shareLink: 'Udostępnij link',
          },
          optionUpgrade: {
            title: 'Opcja 1: Zaktualizuj plan',
            description:
              'Płatne plany obejmują stały Anywhere Access bez comiesięcznego ponownego udostępniania.',
            action: 'Zaktualizuj plan',
          },
          optionShare: {
            title: 'Opcja 2: Udostępnij i odblokuj na 30 dni',
            description:
              'Udostępnij Aglit AI na wspieranej platformie, a potem odbierz jednorazowe odblokowanie.',
          },
          badges: {
            oneTimeUnlock: 'Jednorazowe odblokowanie',
            platformRequired: 'Wymagana platforma',
          },
          actions: {
            copyShareableLink: 'Skopiuj link do udostępnienia',
            activating: 'Aktywowanie odblokowania...',
            selectPlatform: 'Wybierz platformę, aby kontynuować',
            confirmingShareIntent: 'Potwierdzanie intencji udostępnienia ({{seconds}}s)',
            activateAfterShare: 'Udostępniłem na {{platform}} - Aktywuj Anywhere Access',
          },
          messages: {
            postThenClaim:
              'Opublikuj na {{platform}}, potem wróć i odbierz 1-miesięczne odblokowanie.',
            completeThenClaim:
              'Dokończ udostępnienie na {{platform}}, potem wróć i odbierz 1-miesięczne odblokowanie.',
            shareLinkCopied: 'Link skopiowany. Udostępnij go gdziekolwiek i odbierz odblokowanie.',
            bestEffortWait:
              'Sprawdzenie best-effort: odczekaj {{seconds}}s po otwarciu flow przed odebraniem.',
          },
          errors: {
            copyFailedWithReason: '{{reason}}. Nadal możesz udostępnić ręcznie: {{shareLink}}',
            copyFailed:
              'Nie udało się skopiować linku. Nadal możesz udostępnić ręcznie: {{shareLink}}',
            activateFailed: 'Nie udało się aktywować Anywhere Access. Spróbuj ponownie.',
            alreadyClaimed:
              'To konto już użyło jednorazowego social unlock. Ulepsz plan, aby zachować Anywhere Access.',
            claimFailed: 'Nie udało się odebrać odblokowania.',
          },
        },
        sttCorrections: {
          title: 'Korekty mowy',
          subtitle: 'Popraw często błędnie rozpoznawane słowa',
          noCorrectionsConfigured: 'Brak skonfigurowanych korekt',
          correctionCount: '{{count}} korekta',
          correctionCount_other: '{{count}} korekty',
          dialogDescription:
            'Dodaj korekty dla słów, które rozpoznawanie mowy często błędnie słyszy. Np. "you kiss" może zostać usłyszane jako "Lucas".',
          fields: {
            misheard: 'Źle usłyszane',
            corrected: 'Poprawne',
            misheardWord: 'Źle usłyszane słowo',
            correctWord: 'Poprawne słowo',
          },
          actions: {
            removeCorrection: 'Usuń korektę',
            addNewCorrection: 'Dodaj nową korektę',
            addCorrection: 'Dodaj korektę',
          },
          errors: {
            loadFailed: 'Nie udało się wczytać korekt STT:',
            saveFailed: 'Nie udało się zapisać korekt STT:',
          },
        },
      },
    },
  },
  nl: {
    translation: {
      common: { toast: { closeNotification: 'Melding sluiten' } },
      auth: {
        providerButtons: {
          signInWithGoogle: 'Inloggen met Google',
          signInWithApple: 'Inloggen met Apple',
          google: 'Google',
          apple: 'Apple',
        },
      },
      dialogs: {
        apiKeyAccess: {
          title: 'Toegang tot bedrijfs-Aglit',
          description:
            'Voer een Aglit API key in om een scoped, alleen-lezen workspace voor dit bedrijf/org/team te openen.',
          apiKeyLabel: 'API key',
          apiKeyPlaceholder: 'sk_...',
          validating: 'Valideren...',
          submit: 'Workspace openen',
          errors: { required: 'API key is vereist.', invalid: 'Ongeldige API key' },
        },
      },
      settings: {
        anywhereAccessUnlock: {
          title: 'Anywhere Access ontgrendelen',
          description:
            'Gebruik een betaald plan of deel Aglit AI om een eenmalige ontgrendeling van 30 dagen te krijgen.',
          shareText: 'Ik gebruik Aglit AI om agents te draaien vanaf desktop, web en mobiel.',
          platform: {
            facebook: 'Facebook',
            messages: 'Messages',
            tiktok: 'TikTok',
            instagram: 'Instagram',
            shareLink: 'Deellink',
          },
          optionUpgrade: {
            title: 'Optie 1: Upgrade je plan',
            description:
              'Betaalde plannen bevatten blijvende Anywhere Access zonder maandelijks opnieuw delen.',
            action: 'Plan upgraden',
          },
          optionShare: {
            title: 'Optie 2: Deel en ontgrendel 30 dagen',
            description:
              'Deel Aglit AI op een ondersteund platform en claim daarna je eenmalige ontgrendeling.',
          },
          badges: {
            oneTimeUnlock: 'Eenmalige ontgrendeling',
            platformRequired: 'Platform vereist',
          },
          actions: {
            copyShareableLink: 'Deellink kopiëren',
            activating: 'Ontgrendeling activeren...',
            selectPlatform: 'Selecteer een platform om door te gaan',
            confirmingShareIntent: 'Share-intent bevestigen ({{seconds}}s)',
            activateAfterShare: 'Ik heb gedeeld op {{platform}} - Anywhere Access activeren',
          },
          messages: {
            postThenClaim: 'Plaats je share op {{platform}} en kom terug om 1 maand te claimen.',
            completeThenClaim:
              'Voltooi je share op {{platform}} en kom terug om 1 maand te claimen.',
            shareLinkCopied: 'Link gekopieerd. Deel hem ergens en claim daarna je ontgrendeling.',
            bestEffortWait:
              'Best-effort check: wacht {{seconds}}s na openen van de flow voordat je claimt.',
          },
          errors: {
            copyFailedWithReason: '{{reason}}. Je kunt nog handmatig delen: {{shareLink}}',
            copyFailed: 'Kon link niet kopiëren. Je kunt nog handmatig delen: {{shareLink}}',
            activateFailed: 'Kon Anywhere Access niet activeren. Probeer opnieuw.',
            alreadyClaimed:
              'Dit account heeft de eenmalige social unlock al gebruikt. Upgrade om Anywhere Access te behouden.',
            claimFailed: 'Ontgrendeling claimen mislukt.',
          },
        },
        sttCorrections: {
          title: 'Spraakcorrecties',
          subtitle: 'Corrigeer vaak verkeerd herkende woorden',
          noCorrectionsConfigured: 'Geen correcties geconfigureerd',
          correctionCount: '{{count}} correctie',
          correctionCount_other: '{{count}} correcties',
          dialogDescription:
            'Voeg correcties toe voor woorden die spraakherkenning vaak verkeerd hoort. Bijvoorbeeld "you kiss" kan als "Lucas" worden gehoord.',
          fields: {
            misheard: 'Verkeerd gehoord',
            corrected: 'Gecorrigeerd',
            misheardWord: 'Verkeerd gehoord woord',
            correctWord: 'Correct woord',
          },
          actions: {
            removeCorrection: 'Correctie verwijderen',
            addNewCorrection: 'Nieuwe correctie toevoegen',
            addCorrection: 'Correctie toevoegen',
          },
          errors: {
            loadFailed: 'Laden van STT-correcties mislukt:',
            saveFailed: 'Opslaan van STT-correcties mislukt:',
          },
        },
      },
    },
  },
  yue: {
    translation: {
      common: { toast: { closeNotification: '關閉通知' } },
      auth: {
        providerButtons: {
          signInWithGoogle: '用 Google 登入',
          signInWithApple: '用 Apple 登入',
          google: 'Google',
          apple: 'Apple',
        },
      },
      dialogs: {
        apiKeyAccess: {
          title: '存取公司 Aglit',
          description: '輸入 Aglit API key，可開啟該公司/組織/團隊嘅唯讀工作區。',
          apiKeyLabel: 'API key',
          apiKeyPlaceholder: 'sk_...',
          validating: '驗證中...',
          submit: '進入工作區',
          errors: { required: '需要 API key。', invalid: 'API key 無效' },
        },
      },
      settings: {
        anywhereAccessUnlock: {
          title: '解鎖 Anywhere Access',
          description: '升級付費方案或者分享 Aglit AI，可獲得一次性 30 日解鎖。',
          shareText: '我用 Aglit AI 喺桌面、網頁同手機運行 agents。',
          platform: {
            facebook: 'Facebook',
            messages: 'Messages',
            tiktok: 'TikTok',
            instagram: 'Instagram',
            shareLink: '分享連結',
          },
          optionUpgrade: {
            title: '方案 1：升級計劃',
            description: '付費方案提供持續 Anywhere Access，唔使每月再分享。',
            action: '升級計劃',
          },
          optionShare: {
            title: '方案 2：分享並解鎖 30 日',
            description: '喺支援平台分享 Aglit AI，然後申請你嘅一次性解鎖。',
          },
          badges: { oneTimeUnlock: '一次性解鎖', platformRequired: '需要平台分享' },
          actions: {
            copyShareableLink: '複製分享連結',
            activating: '啟動解鎖中...',
            selectPlatform: '請先揀一個平台再繼續',
            confirmingShareIntent: '確認分享意圖中（{{seconds}}秒）',
            activateAfterShare: '我已喺 {{platform}} 分享 - 啟動 Anywhere Access',
          },
          messages: {
            postThenClaim: '喺 {{platform}} 發佈後，返嚟申請 1 個月解鎖。',
            completeThenClaim: '完成 {{platform}} 分享後，返嚟申請 1 個月解鎖。',
            shareLinkCopied: '已複製分享連結。你可任意分享，再返嚟申請解鎖。',
            bestEffortWait: 'Best-effort 檢查：打開分享流程後，請等 {{seconds}} 秒先申請。',
          },
          errors: {
            copyFailedWithReason: '{{reason}}。你仍可手動分享：{{shareLink}}',
            copyFailed: '複製連結失敗。你仍可手動分享：{{shareLink}}',
            activateFailed: '無法啟動 Anywhere Access，請再試。',
            alreadyClaimed: '此帳戶已用過一次性社交解鎖。請升級以保留 Anywhere Access。',
            claimFailed: '申請解鎖失敗。',
          },
        },
        sttCorrections: {
          title: '語音修正',
          subtitle: '修正常見聽錯字詞',
          noCorrectionsConfigured: '未設定任何修正',
          correctionCount: '{{count}} 項修正',
          correctionCount_other: '{{count}} 項修正',
          dialogDescription:
            '新增語音辨識常見誤聽字詞修正。例如「you kiss」可能會被聽成「Lucas」。',
          fields: {
            misheard: '誤聽詞',
            corrected: '修正詞',
            misheardWord: '誤聽字詞',
            correctWord: '正確字詞',
          },
          actions: {
            removeCorrection: '移除修正',
            addNewCorrection: '新增修正',
            addCorrection: '加入修正',
          },
          errors: { loadFailed: '載入 STT 修正失敗：', saveFailed: '儲存 STT 修正失敗：' },
        },
      },
    },
  },
} as const;
