/**
 * Manual locale additions for widget management UI and markdown widget support.
 */

const enWidgetsManagementBatch1 = {
  translation: {
    home: {
      widgets: {
        noMarkdownContent: 'No markdown content yet.',
      },
    },
    widgetsManagement: {
      title: 'Widgets',
      pageDescription: 'Create and manage widget definitions for your sidebar and dashboards.',
      searchPlaceholder: 'Search widgets...',
      emptyStateTitle: 'No widgets yet',
      emptyStateDescription: 'Create your first widget to get started.',
      noResultsTitle: 'No widgets found',
      noResultsDescription: 'Try a different search query.',
      createButtonText: 'Create Widget',
      createDialogTitle: 'Create Widget',
      confirmDelete: 'Delete widget "{{name}}"?',
      tabs: {
        details: 'Details',
      },
      detail: {
        fallbackTitle: 'Widget',
        subtitle: '{{type}} • Order {{order}}',
        emptyStateTitle: 'Select a widget',
        emptyStateDescription: 'Choose a widget from the list or create a new one.',
        sectionTitle: 'Widget details',
        sectionDescription: 'Configure widget name, type, and display order.',
        orderHint: 'Lower numbers appear first.',
      },
      fields: {
        name: 'Name',
        description: 'Description',
        widgetType: 'Widget Type',
        order: 'Order',
      },
      placeholders: {
        widgetName: 'Widget name',
        widgetDescription: 'Describe this widget',
        widgetDescriptionDetail: 'Describe what this widget is for',
      },
      list: {
        noDescription: 'No description',
        itemDescription: '{{description}} • {{type}} • Order {{order}}',
      },
      validation: {
        nameRequired: 'Widget name is required.',
        orderInvalid: 'Order must be a whole number 0 or greater.',
      },
      toasts: {
        created: 'Created widget "{{name}}".',
        deleted: 'Deleted widget "{{name}}".',
        createFailed: 'Failed to create widget.',
        deleteFailed: 'Failed to delete widget.',
        updated: 'Widget updated.',
        updateFailed: 'Failed to update widget.',
      },
      types: {
        metricTiles: 'Metric Tiles',
        lineChart: 'Line Chart',
        barChart: 'Bar Chart',
        csvPreview: 'CSV Preview',
        markdownText: 'Markdown Text',
      },
    },
  },
} as const;

export const manualLocalizationWidgetsManagementBatch1 = {
  'en-us': enWidgetsManagementBatch1,
  'en-gb': enWidgetsManagementBatch1,
  zh: {
    translation: {
      home: {
        widgets: {
          noMarkdownContent: '暂无 Markdown 内容。',
        },
      },
      widgetsManagement: {
        title: '组件',
        pageDescription: '创建并管理侧边栏和仪表盘使用的组件定义。',
        searchPlaceholder: '搜索组件...',
        emptyStateTitle: '还没有组件',
        emptyStateDescription: '创建你的第一个组件开始使用。',
        noResultsTitle: '未找到组件',
        noResultsDescription: '请尝试其他搜索词。',
        createButtonText: '创建组件',
        createDialogTitle: '创建组件',
        confirmDelete: '删除组件“{{name}}”？',
        tabs: {
          details: '详情',
        },
        detail: {
          fallbackTitle: '组件',
          subtitle: '{{type}} • 顺序 {{order}}',
          emptyStateTitle: '选择一个组件',
          emptyStateDescription: '从列表中选择组件或创建一个新的。',
          sectionTitle: '组件详情',
          sectionDescription: '配置组件名称、类型和显示顺序。',
          orderHint: '数字越小越靠前显示。',
        },
        fields: {
          name: '名称',
          description: '描述',
          widgetType: '组件类型',
          order: '顺序',
        },
        placeholders: {
          widgetName: '组件名称',
          widgetDescription: '描述这个组件',
          widgetDescriptionDetail: '说明此组件的用途',
        },
        list: {
          noDescription: '无描述',
          itemDescription: '{{description}} • {{type}} • 顺序 {{order}}',
        },
        validation: {
          nameRequired: '组件名称不能为空。',
          orderInvalid: '顺序必须是大于或等于 0 的整数。',
        },
        toasts: {
          created: '已创建组件“{{name}}”。',
          deleted: '已删除组件“{{name}}”。',
          createFailed: '创建组件失败。',
          deleteFailed: '删除组件失败。',
          updated: '组件已更新。',
          updateFailed: '更新组件失败。',
        },
        types: {
          metricTiles: '指标卡片',
          lineChart: '折线图',
          barChart: '柱状图',
          csvPreview: 'CSV 预览',
          markdownText: 'Markdown 文本',
        },
      },
    },
  },
  ja: {
    translation: {
      home: {
        widgets: {
          noMarkdownContent: 'Markdown コンテンツはまだありません。',
        },
      },
      widgetsManagement: {
        title: 'ウィジェット',
        pageDescription: 'サイドバーとダッシュボード用のウィジェット定義を作成・管理します。',
        searchPlaceholder: 'ウィジェットを検索...',
        emptyStateTitle: 'ウィジェットがありません',
        emptyStateDescription: '最初のウィジェットを作成しましょう。',
        noResultsTitle: 'ウィジェットが見つかりません',
        noResultsDescription: '別の検索語を試してください。',
        createButtonText: 'ウィジェットを作成',
        createDialogTitle: 'ウィジェットを作成',
        confirmDelete: '「{{name}}」を削除しますか？',
        tabs: {
          details: '詳細',
        },
        detail: {
          fallbackTitle: 'ウィジェット',
          subtitle: '{{type}} • 順序 {{order}}',
          emptyStateTitle: 'ウィジェットを選択',
          emptyStateDescription: '一覧から選択するか、新しく作成してください。',
          sectionTitle: 'ウィジェット詳細',
          sectionDescription: '名前、種類、表示順を設定します。',
          orderHint: '数字が小さいほど先に表示されます。',
        },
        fields: {
          name: '名前',
          description: '説明',
          widgetType: 'ウィジェット種類',
          order: '順序',
        },
        placeholders: {
          widgetName: 'ウィジェット名',
          widgetDescription: 'このウィジェットの説明',
          widgetDescriptionDetail: 'このウィジェットの用途を説明',
        },
        list: {
          noDescription: '説明なし',
          itemDescription: '{{description}} • {{type}} • 順序 {{order}}',
        },
        validation: {
          nameRequired: 'ウィジェット名は必須です。',
          orderInvalid: '順序は 0 以上の整数で入力してください。',
        },
        toasts: {
          created: '「{{name}}」を作成しました。',
          deleted: '「{{name}}」を削除しました。',
          createFailed: 'ウィジェットの作成に失敗しました。',
          deleteFailed: 'ウィジェットの削除に失敗しました。',
          updated: 'ウィジェットを更新しました。',
          updateFailed: 'ウィジェットの更新に失敗しました。',
        },
        types: {
          metricTiles: 'メトリックタイル',
          lineChart: '折れ線グラフ',
          barChart: '棒グラフ',
          csvPreview: 'CSV プレビュー',
          markdownText: 'Markdown テキスト',
        },
      },
    },
  },
  ko: {
    translation: {
      home: {
        widgets: {
          noMarkdownContent: '아직 Markdown 콘텐츠가 없습니다.',
        },
      },
      widgetsManagement: {
        title: '위젯',
        pageDescription: '사이드바와 대시보드용 위젯 정의를 만들고 관리합니다.',
        searchPlaceholder: '위젯 검색...',
        emptyStateTitle: '아직 위젯이 없습니다',
        emptyStateDescription: '첫 번째 위젯을 만들어 시작하세요.',
        noResultsTitle: '위젯을 찾을 수 없습니다',
        noResultsDescription: '다른 검색어를 시도해 보세요.',
        createButtonText: '위젯 만들기',
        createDialogTitle: '위젯 만들기',
        confirmDelete: '"{{name}}" 위젯을 삭제할까요?',
        tabs: {
          details: '세부 정보',
        },
        detail: {
          fallbackTitle: '위젯',
          subtitle: '{{type}} • 순서 {{order}}',
          emptyStateTitle: '위젯 선택',
          emptyStateDescription: '목록에서 위젯을 선택하거나 새로 만드세요.',
          sectionTitle: '위젯 세부 정보',
          sectionDescription: '위젯 이름, 유형, 표시 순서를 설정합니다.',
          orderHint: '숫자가 낮을수록 먼저 표시됩니다.',
        },
        fields: {
          name: '이름',
          description: '설명',
          widgetType: '위젯 유형',
          order: '순서',
        },
        placeholders: {
          widgetName: '위젯 이름',
          widgetDescription: '이 위젯 설명',
          widgetDescriptionDetail: '이 위젯의 용도를 설명하세요',
        },
        list: {
          noDescription: '설명 없음',
          itemDescription: '{{description}} • {{type}} • 순서 {{order}}',
        },
        validation: {
          nameRequired: '위젯 이름은 필수입니다.',
          orderInvalid: '순서는 0 이상의 정수여야 합니다.',
        },
        toasts: {
          created: '"{{name}}" 위젯을 만들었습니다.',
          deleted: '"{{name}}" 위젯을 삭제했습니다.',
          createFailed: '위젯 생성에 실패했습니다.',
          deleteFailed: '위젯 삭제에 실패했습니다.',
          updated: '위젯이 업데이트되었습니다.',
          updateFailed: '위젯 업데이트에 실패했습니다.',
        },
        types: {
          metricTiles: '메트릭 타일',
          lineChart: '선 그래프',
          barChart: '막대 그래프',
          csvPreview: 'CSV 미리보기',
          markdownText: 'Markdown 텍스트',
        },
      },
    },
  },
  hi: {
    translation: {
      home: {
        widgets: {
          noMarkdownContent: 'अभी कोई Markdown सामग्री नहीं है।',
        },
      },
      widgetsManagement: {
        title: 'विजेट',
        pageDescription: 'अपने साइडबार और डैशबोर्ड के लिए विजेट परिभाषाएँ बनाएँ और प्रबंधित करें।',
        searchPlaceholder: 'विजेट खोजें...',
        emptyStateTitle: 'अभी कोई विजेट नहीं है',
        emptyStateDescription: 'शुरू करने के लिए अपना पहला विजेट बनाएँ।',
        noResultsTitle: 'कोई विजेट नहीं मिला',
        noResultsDescription: 'कोई दूसरा खोज शब्द आज़माएँ।',
        createButtonText: 'विजेट बनाएँ',
        createDialogTitle: 'विजेट बनाएँ',
        confirmDelete: '"{{name}}" विजेट हटाएँ?',
        tabs: {
          details: 'विवरण',
        },
        detail: {
          fallbackTitle: 'विजेट',
          subtitle: '{{type}} • क्रम {{order}}',
          emptyStateTitle: 'एक विजेट चुनें',
          emptyStateDescription: 'सूची से विजेट चुनें या नया विजेट बनाएँ।',
          sectionTitle: 'विजेट विवरण',
          sectionDescription: 'विजेट का नाम, प्रकार और क्रम सेट करें।',
          orderHint: 'छोटे नंबर पहले दिखाई देते हैं।',
        },
        fields: {
          name: 'नाम',
          description: 'विवरण',
          widgetType: 'विजेट प्रकार',
          order: 'क्रम',
        },
        placeholders: {
          widgetName: 'विजेट नाम',
          widgetDescription: 'इस विजेट का विवरण दें',
          widgetDescriptionDetail: 'यह विजेट किस काम के लिए है, लिखें',
        },
        list: {
          noDescription: 'कोई विवरण नहीं',
          itemDescription: '{{description}} • {{type}} • क्रम {{order}}',
        },
        validation: {
          nameRequired: 'विजेट नाम आवश्यक है।',
          orderInvalid: 'क्रम 0 या उससे बड़ा पूर्णांक होना चाहिए।',
        },
        toasts: {
          created: '"{{name}}" विजेट बनाया गया।',
          deleted: '"{{name}}" विजेट हटाया गया।',
          createFailed: 'विजेट बनाना विफल रहा।',
          deleteFailed: 'विजेट हटाना विफल रहा।',
          updated: 'विजेट अपडेट हो गया।',
          updateFailed: 'विजेट अपडेट करना विफल रहा।',
        },
        types: {
          metricTiles: 'मेट्रिक टाइल्स',
          lineChart: 'लाइन चार्ट',
          barChart: 'बार चार्ट',
          csvPreview: 'CSV प्रीव्यू',
          markdownText: 'Markdown टेक्स्ट',
        },
      },
    },
  },
  es: {
    translation: {
      home: {
        widgets: {
          noMarkdownContent: 'Aún no hay contenido Markdown.',
        },
      },
      widgetsManagement: {
        title: 'Widgets',
        pageDescription:
          'Crea y administra definiciones de widgets para tu barra lateral y paneles.',
        searchPlaceholder: 'Buscar widgets...',
        emptyStateTitle: 'Aún no hay widgets',
        emptyStateDescription: 'Crea tu primer widget para empezar.',
        noResultsTitle: 'No se encontraron widgets',
        noResultsDescription: 'Prueba con otra búsqueda.',
        createButtonText: 'Crear widget',
        createDialogTitle: 'Crear widget',
        confirmDelete: '¿Eliminar el widget "{{name}}"?',
        tabs: {
          details: 'Detalles',
        },
        detail: {
          fallbackTitle: 'Widget',
          subtitle: '{{type}} • Orden {{order}}',
          emptyStateTitle: 'Selecciona un widget',
          emptyStateDescription: 'Elige un widget de la lista o crea uno nuevo.',
          sectionTitle: 'Detalles del widget',
          sectionDescription: 'Configura nombre, tipo y orden de visualización.',
          orderHint: 'Los números menores aparecen primero.',
        },
        fields: {
          name: 'Nombre',
          description: 'Descripción',
          widgetType: 'Tipo de widget',
          order: 'Orden',
        },
        placeholders: {
          widgetName: 'Nombre del widget',
          widgetDescription: 'Describe este widget',
          widgetDescriptionDetail: 'Describe para qué sirve este widget',
        },
        list: {
          noDescription: 'Sin descripción',
          itemDescription: '{{description}} • {{type}} • Orden {{order}}',
        },
        validation: {
          nameRequired: 'El nombre del widget es obligatorio.',
          orderInvalid: 'El orden debe ser un número entero mayor o igual que 0.',
        },
        toasts: {
          created: 'Se creó el widget "{{name}}".',
          deleted: 'Se eliminó el widget "{{name}}".',
          createFailed: 'No se pudo crear el widget.',
          deleteFailed: 'No se pudo eliminar el widget.',
          updated: 'Widget actualizado.',
          updateFailed: 'No se pudo actualizar el widget.',
        },
        types: {
          metricTiles: 'Tarjetas de métricas',
          lineChart: 'Gráfico de líneas',
          barChart: 'Gráfico de barras',
          csvPreview: 'Vista previa CSV',
          markdownText: 'Texto Markdown',
        },
      },
    },
  },
  fr: {
    translation: {
      home: {
        widgets: {
          noMarkdownContent: 'Aucun contenu Markdown pour le moment.',
        },
      },
      widgetsManagement: {
        title: 'Widgets',
        pageDescription:
          'Créez et gérez les définitions de widgets pour votre barre latérale et vos tableaux de bord.',
        searchPlaceholder: 'Rechercher des widgets...',
        emptyStateTitle: 'Aucun widget pour le moment',
        emptyStateDescription: 'Créez votre premier widget pour commencer.',
        noResultsTitle: 'Aucun widget trouvé',
        noResultsDescription: 'Essayez une autre recherche.',
        createButtonText: 'Créer un widget',
        createDialogTitle: 'Créer un widget',
        confirmDelete: 'Supprimer le widget "{{name}}" ?',
        tabs: {
          details: 'Détails',
        },
        detail: {
          fallbackTitle: 'Widget',
          subtitle: '{{type}} • Ordre {{order}}',
          emptyStateTitle: 'Sélectionnez un widget',
          emptyStateDescription: 'Choisissez un widget dans la liste ou créez-en un nouveau.',
          sectionTitle: 'Détails du widget',
          sectionDescription: 'Configurez le nom, le type et l’ordre d’affichage du widget.',
          orderHint: 'Les nombres les plus petits apparaissent en premier.',
        },
        fields: {
          name: 'Nom',
          description: 'Description',
          widgetType: 'Type de widget',
          order: 'Ordre',
        },
        placeholders: {
          widgetName: 'Nom du widget',
          widgetDescription: 'Décrivez ce widget',
          widgetDescriptionDetail: 'Décrivez l’usage de ce widget',
        },
        list: {
          noDescription: 'Aucune description',
          itemDescription: '{{description}} • {{type}} • Ordre {{order}}',
        },
        validation: {
          nameRequired: 'Le nom du widget est requis.',
          orderInvalid: 'L’ordre doit être un entier supérieur ou égal à 0.',
        },
        toasts: {
          created: 'Widget "{{name}}" créé.',
          deleted: 'Widget "{{name}}" supprimé.',
          createFailed: 'Échec de la création du widget.',
          deleteFailed: 'Échec de la suppression du widget.',
          updated: 'Widget mis à jour.',
          updateFailed: 'Échec de la mise à jour du widget.',
        },
        types: {
          metricTiles: 'Tuiles de métriques',
          lineChart: 'Graphique en ligne',
          barChart: 'Graphique en barres',
          csvPreview: 'Aperçu CSV',
          markdownText: 'Texte Markdown',
        },
      },
    },
  },
  de: {
    translation: {
      home: {
        widgets: {
          noMarkdownContent: 'Noch kein Markdown-Inhalt vorhanden.',
        },
      },
      widgetsManagement: {
        title: 'Widgets',
        pageDescription:
          'Erstelle und verwalte Widget-Definitionen für deine Seitenleiste und Dashboards.',
        searchPlaceholder: 'Widgets suchen...',
        emptyStateTitle: 'Noch keine Widgets',
        emptyStateDescription: 'Erstelle dein erstes Widget, um zu starten.',
        noResultsTitle: 'Keine Widgets gefunden',
        noResultsDescription: 'Versuche eine andere Suchanfrage.',
        createButtonText: 'Widget erstellen',
        createDialogTitle: 'Widget erstellen',
        confirmDelete: 'Widget "{{name}}" löschen?',
        tabs: {
          details: 'Details',
        },
        detail: {
          fallbackTitle: 'Widget',
          subtitle: '{{type}} • Reihenfolge {{order}}',
          emptyStateTitle: 'Widget auswählen',
          emptyStateDescription: 'Wähle ein Widget aus der Liste oder erstelle ein neues.',
          sectionTitle: 'Widget-Details',
          sectionDescription: 'Name, Typ und Anzeigereihenfolge des Widgets konfigurieren.',
          orderHint: 'Kleinere Zahlen werden zuerst angezeigt.',
        },
        fields: {
          name: 'Name',
          description: 'Beschreibung',
          widgetType: 'Widget-Typ',
          order: 'Reihenfolge',
        },
        placeholders: {
          widgetName: 'Widget-Name',
          widgetDescription: 'Dieses Widget beschreiben',
          widgetDescriptionDetail: 'Beschreibe, wofür dieses Widget ist',
        },
        list: {
          noDescription: 'Keine Beschreibung',
          itemDescription: '{{description}} • {{type}} • Reihenfolge {{order}}',
        },
        validation: {
          nameRequired: 'Widget-Name ist erforderlich.',
          orderInvalid: 'Die Reihenfolge muss eine ganze Zahl ab 0 sein.',
        },
        toasts: {
          created: 'Widget "{{name}}" erstellt.',
          deleted: 'Widget "{{name}}" gelöscht.',
          createFailed: 'Widget konnte nicht erstellt werden.',
          deleteFailed: 'Widget konnte nicht gelöscht werden.',
          updated: 'Widget aktualisiert.',
          updateFailed: 'Widget konnte nicht aktualisiert werden.',
        },
        types: {
          metricTiles: 'Metrik-Kacheln',
          lineChart: 'Liniendiagramm',
          barChart: 'Balkendiagramm',
          csvPreview: 'CSV-Vorschau',
          markdownText: 'Markdown-Text',
        },
      },
    },
  },
  it: {
    translation: {
      home: {
        widgets: {
          noMarkdownContent: 'Nessun contenuto Markdown disponibile.',
        },
      },
      widgetsManagement: {
        title: 'Widget',
        pageDescription:
          'Crea e gestisci le definizioni dei widget per barra laterale e dashboard.',
        searchPlaceholder: 'Cerca widget...',
        emptyStateTitle: 'Nessun widget',
        emptyStateDescription: 'Crea il tuo primo widget per iniziare.',
        noResultsTitle: 'Nessun widget trovato',
        noResultsDescription: 'Prova una ricerca diversa.',
        createButtonText: 'Crea widget',
        createDialogTitle: 'Crea widget',
        confirmDelete: 'Eliminare il widget "{{name}}"?',
        tabs: {
          details: 'Dettagli',
        },
        detail: {
          fallbackTitle: 'Widget',
          subtitle: '{{type}} • Ordine {{order}}',
          emptyStateTitle: 'Seleziona un widget',
          emptyStateDescription: 'Scegli un widget dalla lista o creane uno nuovo.',
          sectionTitle: 'Dettagli widget',
          sectionDescription: 'Configura nome, tipo e ordine di visualizzazione.',
          orderHint: 'I numeri più bassi vengono mostrati prima.',
        },
        fields: {
          name: 'Nome',
          description: 'Descrizione',
          widgetType: 'Tipo di widget',
          order: 'Ordine',
        },
        placeholders: {
          widgetName: 'Nome widget',
          widgetDescription: 'Descrivi questo widget',
          widgetDescriptionDetail: 'Descrivi a cosa serve questo widget',
        },
        list: {
          noDescription: 'Nessuna descrizione',
          itemDescription: '{{description}} • {{type}} • Ordine {{order}}',
        },
        validation: {
          nameRequired: 'Il nome del widget è obbligatorio.',
          orderInvalid: 'L’ordine deve essere un numero intero maggiore o uguale a 0.',
        },
        toasts: {
          created: 'Widget "{{name}}" creato.',
          deleted: 'Widget "{{name}}" eliminato.',
          createFailed: 'Creazione del widget non riuscita.',
          deleteFailed: 'Eliminazione del widget non riuscita.',
          updated: 'Widget aggiornato.',
          updateFailed: 'Aggiornamento del widget non riuscito.',
        },
        types: {
          metricTiles: 'Riquadri metriche',
          lineChart: 'Grafico a linee',
          barChart: 'Grafico a barre',
          csvPreview: 'Anteprima CSV',
          markdownText: 'Testo Markdown',
        },
      },
    },
  },
  pt: {
    translation: {
      home: {
        widgets: {
          noMarkdownContent: 'Ainda não há conteúdo Markdown.',
        },
      },
      widgetsManagement: {
        title: 'Widgets',
        pageDescription:
          'Crie e gerencie definições de widgets para sua barra lateral e dashboards.',
        searchPlaceholder: 'Pesquisar widgets...',
        emptyStateTitle: 'Ainda não há widgets',
        emptyStateDescription: 'Crie seu primeiro widget para começar.',
        noResultsTitle: 'Nenhum widget encontrado',
        noResultsDescription: 'Tente outra busca.',
        createButtonText: 'Criar widget',
        createDialogTitle: 'Criar widget',
        confirmDelete: 'Excluir o widget "{{name}}"?',
        tabs: {
          details: 'Detalhes',
        },
        detail: {
          fallbackTitle: 'Widget',
          subtitle: '{{type}} • Ordem {{order}}',
          emptyStateTitle: 'Selecione um widget',
          emptyStateDescription: 'Escolha um widget na lista ou crie um novo.',
          sectionTitle: 'Detalhes do widget',
          sectionDescription: 'Configure nome, tipo e ordem de exibição.',
          orderHint: 'Números menores aparecem primeiro.',
        },
        fields: {
          name: 'Nome',
          description: 'Descrição',
          widgetType: 'Tipo de widget',
          order: 'Ordem',
        },
        placeholders: {
          widgetName: 'Nome do widget',
          widgetDescription: 'Descreva este widget',
          widgetDescriptionDetail: 'Descreva para que este widget serve',
        },
        list: {
          noDescription: 'Sem descrição',
          itemDescription: '{{description}} • {{type}} • Ordem {{order}}',
        },
        validation: {
          nameRequired: 'O nome do widget é obrigatório.',
          orderInvalid: 'A ordem deve ser um número inteiro maior ou igual a 0.',
        },
        toasts: {
          created: 'Widget "{{name}}" criado.',
          deleted: 'Widget "{{name}}" excluído.',
          createFailed: 'Falha ao criar widget.',
          deleteFailed: 'Falha ao excluir widget.',
          updated: 'Widget atualizado.',
          updateFailed: 'Falha ao atualizar widget.',
        },
        types: {
          metricTiles: 'Blocos de métricas',
          lineChart: 'Gráfico de linha',
          barChart: 'Gráfico de barras',
          csvPreview: 'Prévia CSV',
          markdownText: 'Texto Markdown',
        },
      },
    },
  },
  ru: {
    translation: {
      home: {
        widgets: {
          noMarkdownContent: 'Контент Markdown пока отсутствует.',
        },
      },
      widgetsManagement: {
        title: 'Виджеты',
        pageDescription:
          'Создавайте и управляйте определениями виджетов для боковой панели и дашбордов.',
        searchPlaceholder: 'Поиск виджетов...',
        emptyStateTitle: 'Виджетов пока нет',
        emptyStateDescription: 'Создайте первый виджет, чтобы начать.',
        noResultsTitle: 'Виджеты не найдены',
        noResultsDescription: 'Попробуйте другой поисковый запрос.',
        createButtonText: 'Создать виджет',
        createDialogTitle: 'Создать виджет',
        confirmDelete: 'Удалить виджет "{{name}}"?',
        tabs: {
          details: 'Детали',
        },
        detail: {
          fallbackTitle: 'Виджет',
          subtitle: '{{type}} • Порядок {{order}}',
          emptyStateTitle: 'Выберите виджет',
          emptyStateDescription: 'Выберите виджет из списка или создайте новый.',
          sectionTitle: 'Параметры виджета',
          sectionDescription: 'Настройте название, тип и порядок отображения.',
          orderHint: 'Меньшие числа отображаются раньше.',
        },
        fields: {
          name: 'Название',
          description: 'Описание',
          widgetType: 'Тип виджета',
          order: 'Порядок',
        },
        placeholders: {
          widgetName: 'Название виджета',
          widgetDescription: 'Опишите этот виджет',
          widgetDescriptionDetail: 'Опишите назначение этого виджета',
        },
        list: {
          noDescription: 'Без описания',
          itemDescription: '{{description}} • {{type}} • Порядок {{order}}',
        },
        validation: {
          nameRequired: 'Название виджета обязательно.',
          orderInvalid: 'Порядок должен быть целым числом 0 или больше.',
        },
        toasts: {
          created: 'Виджет "{{name}}" создан.',
          deleted: 'Виджет "{{name}}" удалён.',
          createFailed: 'Не удалось создать виджет.',
          deleteFailed: 'Не удалось удалить виджет.',
          updated: 'Виджет обновлён.',
          updateFailed: 'Не удалось обновить виджет.',
        },
        types: {
          metricTiles: 'Плитки метрик',
          lineChart: 'Линейный график',
          barChart: 'Столбчатый график',
          csvPreview: 'Предпросмотр CSV',
          markdownText: 'Markdown-текст',
        },
      },
    },
  },
  pl: {
    translation: {
      home: {
        widgets: {
          noMarkdownContent: 'Brak treści Markdown.',
        },
      },
      widgetsManagement: {
        title: 'Widżety',
        pageDescription: 'Twórz i zarządzaj definicjami widżetów dla paska bocznego i pulpitów.',
        searchPlaceholder: 'Szukaj widżetów...',
        emptyStateTitle: 'Brak widżetów',
        emptyStateDescription: 'Utwórz pierwszy widżet, aby zacząć.',
        noResultsTitle: 'Nie znaleziono widżetów',
        noResultsDescription: 'Spróbuj innego zapytania.',
        createButtonText: 'Utwórz widżet',
        createDialogTitle: 'Utwórz widżet',
        confirmDelete: 'Usunąć widżet „{{name}}”?',
        tabs: {
          details: 'Szczegóły',
        },
        detail: {
          fallbackTitle: 'Widżet',
          subtitle: '{{type}} • Kolejność {{order}}',
          emptyStateTitle: 'Wybierz widżet',
          emptyStateDescription: 'Wybierz widżet z listy lub utwórz nowy.',
          sectionTitle: 'Szczegóły widżetu',
          sectionDescription: 'Skonfiguruj nazwę, typ i kolejność wyświetlania.',
          orderHint: 'Mniejsze liczby wyświetlają się wcześniej.',
        },
        fields: {
          name: 'Nazwa',
          description: 'Opis',
          widgetType: 'Typ widżetu',
          order: 'Kolejność',
        },
        placeholders: {
          widgetName: 'Nazwa widżetu',
          widgetDescription: 'Opisz ten widżet',
          widgetDescriptionDetail: 'Opisz, do czego służy ten widżet',
        },
        list: {
          noDescription: 'Brak opisu',
          itemDescription: '{{description}} • {{type}} • Kolejność {{order}}',
        },
        validation: {
          nameRequired: 'Nazwa widżetu jest wymagana.',
          orderInvalid: 'Kolejność musi być liczbą całkowitą równą 0 lub większą.',
        },
        toasts: {
          created: 'Utworzono widżet „{{name}}”.',
          deleted: 'Usunięto widżet „{{name}}”.',
          createFailed: 'Nie udało się utworzyć widżetu.',
          deleteFailed: 'Nie udało się usunąć widżetu.',
          updated: 'Widżet zaktualizowany.',
          updateFailed: 'Nie udało się zaktualizować widżetu.',
        },
        types: {
          metricTiles: 'Kafelki metryk',
          lineChart: 'Wykres liniowy',
          barChart: 'Wykres słupkowy',
          csvPreview: 'Podgląd CSV',
          markdownText: 'Tekst Markdown',
        },
      },
    },
  },
  nl: {
    translation: {
      home: {
        widgets: {
          noMarkdownContent: 'Nog geen Markdown-inhoud.',
        },
      },
      widgetsManagement: {
        title: 'Widgets',
        pageDescription: 'Maak en beheer widgetdefinities voor je zijbalk en dashboards.',
        searchPlaceholder: 'Widgets zoeken...',
        emptyStateTitle: 'Nog geen widgets',
        emptyStateDescription: 'Maak je eerste widget om te beginnen.',
        noResultsTitle: 'Geen widgets gevonden',
        noResultsDescription: 'Probeer een andere zoekopdracht.',
        createButtonText: 'Widget maken',
        createDialogTitle: 'Widget maken',
        confirmDelete: 'Widget "{{name}}" verwijderen?',
        tabs: {
          details: 'Details',
        },
        detail: {
          fallbackTitle: 'Widget',
          subtitle: '{{type}} • Volgorde {{order}}',
          emptyStateTitle: 'Selecteer een widget',
          emptyStateDescription: 'Kies een widget uit de lijst of maak een nieuwe.',
          sectionTitle: 'Widgetdetails',
          sectionDescription: 'Configureer naam, type en weergavevolgorde.',
          orderHint: 'Lagere nummers worden eerst weergegeven.',
        },
        fields: {
          name: 'Naam',
          description: 'Beschrijving',
          widgetType: 'Widgettype',
          order: 'Volgorde',
        },
        placeholders: {
          widgetName: 'Widgetnaam',
          widgetDescription: 'Beschrijf deze widget',
          widgetDescriptionDetail: 'Beschrijf waar deze widget voor is',
        },
        list: {
          noDescription: 'Geen beschrijving',
          itemDescription: '{{description}} • {{type}} • Volgorde {{order}}',
        },
        validation: {
          nameRequired: 'Widgetnaam is verplicht.',
          orderInvalid: 'Volgorde moet een geheel getal van 0 of hoger zijn.',
        },
        toasts: {
          created: 'Widget "{{name}}" gemaakt.',
          deleted: 'Widget "{{name}}" verwijderd.',
          createFailed: 'Widget maken mislukt.',
          deleteFailed: 'Widget verwijderen mislukt.',
          updated: 'Widget bijgewerkt.',
          updateFailed: 'Widget bijwerken mislukt.',
        },
        types: {
          metricTiles: 'Metriektegels',
          lineChart: 'Lijngrafiek',
          barChart: 'Staafdiagram',
          csvPreview: 'CSV-voorbeeld',
          markdownText: 'Markdown-tekst',
        },
      },
    },
  },
  yue: {
    translation: {
      home: {
        widgets: {
          noMarkdownContent: '暫時未有 Markdown 內容。',
        },
      },
      widgetsManagement: {
        title: '小工具',
        pageDescription: '建立同管理側欄同儀表板用嘅小工具定義。',
        searchPlaceholder: '搜尋小工具...',
        emptyStateTitle: '未有小工具',
        emptyStateDescription: '建立你第一個小工具開始使用。',
        noResultsTitle: '搵唔到小工具',
        noResultsDescription: '試下其他搜尋字詞。',
        createButtonText: '建立小工具',
        createDialogTitle: '建立小工具',
        confirmDelete: '刪除小工具「{{name}}」？',
        tabs: {
          details: '詳情',
        },
        detail: {
          fallbackTitle: '小工具',
          subtitle: '{{type}} • 排序 {{order}}',
          emptyStateTitle: '揀一個小工具',
          emptyStateDescription: '喺清單揀一個小工具，或者建立新嘅。',
          sectionTitle: '小工具詳情',
          sectionDescription: '設定小工具名稱、類型同顯示排序。',
          orderHint: '數字愈細會排得愈前。',
        },
        fields: {
          name: '名稱',
          description: '描述',
          widgetType: '小工具類型',
          order: '排序',
        },
        placeholders: {
          widgetName: '小工具名稱',
          widgetDescription: '描述呢個小工具',
          widgetDescriptionDetail: '描述呢個小工具用途',
        },
        list: {
          noDescription: '無描述',
          itemDescription: '{{description}} • {{type}} • 排序 {{order}}',
        },
        validation: {
          nameRequired: '必須填寫小工具名稱。',
          orderInvalid: '排序必須係 0 或以上嘅整數。',
        },
        toasts: {
          created: '已建立小工具「{{name}}」。',
          deleted: '已刪除小工具「{{name}}」。',
          createFailed: '建立小工具失敗。',
          deleteFailed: '刪除小工具失敗。',
          updated: '小工具已更新。',
          updateFailed: '更新小工具失敗。',
        },
        types: {
          metricTiles: '指標磚塊',
          lineChart: '折線圖',
          barChart: '長條圖',
          csvPreview: 'CSV 預覽',
          markdownText: 'Markdown 文字',
        },
      },
    },
  },
} as const;
