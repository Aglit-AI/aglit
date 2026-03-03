/**
 * Manual locale additions for home widgets UI batch 1.
 */

const enHomeUiBatch1 = {
  translation: {
    home: {
      widgets: {
        title: 'Widgets',
        subtitle: 'Package-managed snapshots populated by recent tasks.',
        loading: 'Loading widgets...',
        loadError: 'Failed to load widgets.',
        noChartData: 'No chart data yet.',
        noMetricData: 'No metric data yet.',
        noTablePreview: 'No table preview yet.',
        mediaFallback: 'Media',
        tooltip: {
          valueLabel: 'y',
          xLabel: 'x: {{label}}',
        },
        aria: {
          selectWidget: 'Select widget',
          deselectWidget: 'Deselect widget',
        },
        delete: {
          single: 'Delete widget',
          multiple: 'Delete {{count}} widgets',
        },
        detail: {
          closeAriaLabel: 'Close',
          updatedAt: 'Updated {{value}}',
          noDataYet: 'No data yet',
          noTableData: 'No table data.',
          pageOf: 'Page {{page}} of {{total}}',
          previous: 'Previous',
          next: 'Next',
        },
      },
    },
  },
} as const;

export const manualLocalizationHomeUiBatch1 = {
  'en-us': enHomeUiBatch1,
  'en-gb': enHomeUiBatch1,
  zh: {
    translation: {
      home: {
        widgets: {
          title: '组件',
          subtitle: '由最近任务填充的包管理快照。',
          loading: '正在加载组件...',
          loadError: '加载组件失败。',
          noChartData: '暂无图表数据。',
          noMetricData: '暂无指标数据。',
          noTablePreview: '暂无表格预览。',
          mediaFallback: '媒体',
          tooltip: {
            valueLabel: 'y',
            xLabel: 'x：{{label}}',
          },
          aria: {
            selectWidget: '选择组件',
            deselectWidget: '取消选择组件',
          },
          delete: {
            single: '删除组件',
            multiple: '删除 {{count}} 个组件',
          },
          detail: {
            closeAriaLabel: '关闭',
            updatedAt: '更新于 {{value}}',
            noDataYet: '暂无数据',
            noTableData: '暂无表格数据。',
            pageOf: '第 {{page}} 页，共 {{total}} 页',
            previous: '上一页',
            next: '下一页',
          },
        },
      },
    },
  },
  ja: {
    translation: {
      home: {
        widgets: {
          title: 'ウィジェット',
          subtitle: '最近のタスクで更新されたパッケージ管理スナップショットです。',
          loading: 'ウィジェットを読み込み中...',
          loadError: 'ウィジェットの読み込みに失敗しました。',
          noChartData: 'チャートデータがまだありません。',
          noMetricData: 'メトリクスデータがまだありません。',
          noTablePreview: 'テーブルプレビューがまだありません。',
          mediaFallback: 'メディア',
          tooltip: {
            valueLabel: 'y',
            xLabel: 'x: {{label}}',
          },
          aria: {
            selectWidget: 'ウィジェットを選択',
            deselectWidget: 'ウィジェットの選択を解除',
          },
          delete: {
            single: 'ウィジェットを削除',
            multiple: '{{count}} 件のウィジェットを削除',
          },
          detail: {
            closeAriaLabel: '閉じる',
            updatedAt: '更新日時: {{value}}',
            noDataYet: 'データがまだありません',
            noTableData: 'テーブルデータがありません。',
            pageOf: '{{page}} / {{total}} ページ',
            previous: '前へ',
            next: '次へ',
          },
        },
      },
    },
  },
  ko: {
    translation: {
      home: {
        widgets: {
          title: '위젯',
          subtitle: '최근 작업으로 채워진 패키지 관리 스냅샷입니다.',
          loading: '위젯을 불러오는 중...',
          loadError: '위젯을 불러오지 못했습니다.',
          noChartData: '차트 데이터가 아직 없습니다.',
          noMetricData: '지표 데이터가 아직 없습니다.',
          noTablePreview: '표 미리보기가 아직 없습니다.',
          mediaFallback: '미디어',
          tooltip: {
            valueLabel: 'y',
            xLabel: 'x: {{label}}',
          },
          aria: {
            selectWidget: '위젯 선택',
            deselectWidget: '위젯 선택 해제',
          },
          delete: {
            single: '위젯 삭제',
            multiple: '위젯 {{count}}개 삭제',
          },
          detail: {
            closeAriaLabel: '닫기',
            updatedAt: '업데이트됨: {{value}}',
            noDataYet: '데이터가 아직 없습니다',
            noTableData: '표 데이터가 없습니다.',
            pageOf: '{{page}} / {{total}} 페이지',
            previous: '이전',
            next: '다음',
          },
        },
      },
    },
  },
  hi: {
    translation: {
      home: {
        widgets: {
          title: 'विजेट',
          subtitle: 'हाल के टास्क से भरे पैकेज-मैनेज्ड स्नैपशॉट।',
          loading: 'विजेट लोड हो रहे हैं...',
          loadError: 'विजेट लोड नहीं हो सके।',
          noChartData: 'अभी कोई चार्ट डेटा नहीं है।',
          noMetricData: 'अभी कोई मेट्रिक डेटा नहीं है।',
          noTablePreview: 'अभी कोई टेबल प्रीव्यू नहीं है।',
          mediaFallback: 'मीडिया',
          tooltip: {
            valueLabel: 'y',
            xLabel: 'x: {{label}}',
          },
          aria: {
            selectWidget: 'विजेट चुनें',
            deselectWidget: 'विजेट चयन हटाएँ',
          },
          delete: {
            single: 'विजेट हटाएँ',
            multiple: '{{count}} विजेट हटाएँ',
          },
          detail: {
            closeAriaLabel: 'बंद करें',
            updatedAt: 'अपडेट किया गया: {{value}}',
            noDataYet: 'अभी कोई डेटा नहीं है',
            noTableData: 'कोई टेबल डेटा नहीं है।',
            pageOf: 'पृष्ठ {{page}} / {{total}}',
            previous: 'पिछला',
            next: 'अगला',
          },
        },
      },
    },
  },
  es: {
    translation: {
      home: {
        widgets: {
          title: 'Widgets',
          subtitle: 'Instantáneas gestionadas por paquetes, pobladas por tareas recientes.',
          loading: 'Cargando widgets...',
          loadError: 'No se pudieron cargar los widgets.',
          noChartData: 'Aún no hay datos de gráfico.',
          noMetricData: 'Aún no hay datos de métricas.',
          noTablePreview: 'Aún no hay vista previa de tabla.',
          mediaFallback: 'Medios',
          tooltip: {
            valueLabel: 'y',
            xLabel: 'x: {{label}}',
          },
          aria: {
            selectWidget: 'Seleccionar widget',
            deselectWidget: 'Deseleccionar widget',
          },
          delete: {
            single: 'Eliminar widget',
            multiple: 'Eliminar {{count}} widgets',
          },
          detail: {
            closeAriaLabel: 'Cerrar',
            updatedAt: 'Actualizado {{value}}',
            noDataYet: 'Aún no hay datos',
            noTableData: 'No hay datos de tabla.',
            pageOf: 'Página {{page}} de {{total}}',
            previous: 'Anterior',
            next: 'Siguiente',
          },
        },
      },
    },
  },
  fr: {
    translation: {
      home: {
        widgets: {
          title: 'Widgets',
          subtitle: 'Instantanés gérés par paquet, alimentés par les tâches récentes.',
          loading: 'Chargement des widgets...',
          loadError: 'Impossible de charger les widgets.',
          noChartData: 'Aucune donnée de graphique pour le moment.',
          noMetricData: 'Aucune donnée métrique pour le moment.',
          noTablePreview: 'Aucun aperçu de tableau pour le moment.',
          mediaFallback: 'Média',
          tooltip: {
            valueLabel: 'y',
            xLabel: 'x : {{label}}',
          },
          aria: {
            selectWidget: 'Sélectionner le widget',
            deselectWidget: 'Désélectionner le widget',
          },
          delete: {
            single: 'Supprimer le widget',
            multiple: 'Supprimer {{count}} widgets',
          },
          detail: {
            closeAriaLabel: 'Fermer',
            updatedAt: 'Mis à jour {{value}}',
            noDataYet: 'Pas encore de données',
            noTableData: 'Aucune donnée de tableau.',
            pageOf: 'Page {{page}} sur {{total}}',
            previous: 'Précédent',
            next: 'Suivant',
          },
        },
      },
    },
  },
  de: {
    translation: {
      home: {
        widgets: {
          title: 'Widgets',
          subtitle: 'Paketverwaltete Snapshots, befüllt durch aktuelle Aufgaben.',
          loading: 'Widgets werden geladen...',
          loadError: 'Widgets konnten nicht geladen werden.',
          noChartData: 'Noch keine Diagrammdaten.',
          noMetricData: 'Noch keine Messdaten.',
          noTablePreview: 'Noch keine Tabellenvorschau.',
          mediaFallback: 'Medien',
          tooltip: {
            valueLabel: 'y',
            xLabel: 'x: {{label}}',
          },
          aria: {
            selectWidget: 'Widget auswählen',
            deselectWidget: 'Widget abwählen',
          },
          delete: {
            single: 'Widget löschen',
            multiple: '{{count}} Widgets löschen',
          },
          detail: {
            closeAriaLabel: 'Schließen',
            updatedAt: 'Aktualisiert {{value}}',
            noDataYet: 'Noch keine Daten',
            noTableData: 'Keine Tabellendaten.',
            pageOf: 'Seite {{page}} von {{total}}',
            previous: 'Zurück',
            next: 'Weiter',
          },
        },
      },
    },
  },
  it: {
    translation: {
      home: {
        widgets: {
          title: 'Widget',
          subtitle: 'Snapshot gestiti dal pacchetto, popolati dai task recenti.',
          loading: 'Caricamento widget...',
          loadError: 'Impossibile caricare i widget.',
          noChartData: 'Nessun dato del grafico al momento.',
          noMetricData: 'Nessun dato metrica al momento.',
          noTablePreview: 'Nessuna anteprima tabella al momento.',
          mediaFallback: 'Media',
          tooltip: {
            valueLabel: 'y',
            xLabel: 'x: {{label}}',
          },
          aria: {
            selectWidget: 'Seleziona widget',
            deselectWidget: 'Deseleziona widget',
          },
          delete: {
            single: 'Elimina widget',
            multiple: 'Elimina {{count}} widget',
          },
          detail: {
            closeAriaLabel: 'Chiudi',
            updatedAt: 'Aggiornato {{value}}',
            noDataYet: 'Nessun dato ancora',
            noTableData: 'Nessun dato tabellare.',
            pageOf: 'Pagina {{page}} di {{total}}',
            previous: 'Precedente',
            next: 'Successivo',
          },
        },
      },
    },
  },
  pt: {
    translation: {
      home: {
        widgets: {
          title: 'Widgets',
          subtitle: 'Snapshots gerenciados por pacote, preenchidos por tarefas recentes.',
          loading: 'Carregando widgets...',
          loadError: 'Falha ao carregar os widgets.',
          noChartData: 'Ainda não há dados de gráfico.',
          noMetricData: 'Ainda não há dados de métricas.',
          noTablePreview: 'Ainda não há prévia de tabela.',
          mediaFallback: 'Mídia',
          tooltip: {
            valueLabel: 'y',
            xLabel: 'x: {{label}}',
          },
          aria: {
            selectWidget: 'Selecionar widget',
            deselectWidget: 'Desmarcar widget',
          },
          delete: {
            single: 'Excluir widget',
            multiple: 'Excluir {{count}} widgets',
          },
          detail: {
            closeAriaLabel: 'Fechar',
            updatedAt: 'Atualizado {{value}}',
            noDataYet: 'Ainda sem dados',
            noTableData: 'Sem dados de tabela.',
            pageOf: 'Página {{page}} de {{total}}',
            previous: 'Anterior',
            next: 'Próxima',
          },
        },
      },
    },
  },
  ru: {
    translation: {
      home: {
        widgets: {
          title: 'Виджеты',
          subtitle: 'Снимки, управляемые пакетами и заполненные недавними задачами.',
          loading: 'Загрузка виджетов...',
          loadError: 'Не удалось загрузить виджеты.',
          noChartData: 'Пока нет данных для графика.',
          noMetricData: 'Пока нет метрик.',
          noTablePreview: 'Пока нет предпросмотра таблицы.',
          mediaFallback: 'Медиа',
          tooltip: {
            valueLabel: 'y',
            xLabel: 'x: {{label}}',
          },
          aria: {
            selectWidget: 'Выбрать виджет',
            deselectWidget: 'Снять выбор виджета',
          },
          delete: {
            single: 'Удалить виджет',
            multiple: 'Удалить виджетов: {{count}}',
          },
          detail: {
            closeAriaLabel: 'Закрыть',
            updatedAt: 'Обновлено {{value}}',
            noDataYet: 'Пока нет данных',
            noTableData: 'Нет табличных данных.',
            pageOf: 'Страница {{page}} из {{total}}',
            previous: 'Назад',
            next: 'Далее',
          },
        },
      },
    },
  },
  pl: {
    translation: {
      home: {
        widgets: {
          title: 'Widżety',
          subtitle: 'Migawki zarządzane przez pakiet, wypełnione przez ostatnie zadania.',
          loading: 'Ładowanie widżetów...',
          loadError: 'Nie udało się załadować widżetów.',
          noChartData: 'Brak danych wykresu.',
          noMetricData: 'Brak danych metryk.',
          noTablePreview: 'Brak podglądu tabeli.',
          mediaFallback: 'Media',
          tooltip: {
            valueLabel: 'y',
            xLabel: 'x: {{label}}',
          },
          aria: {
            selectWidget: 'Wybierz widżet',
            deselectWidget: 'Odznacz widżet',
          },
          delete: {
            single: 'Usuń widżet',
            multiple: 'Usuń {{count}} widżetów',
          },
          detail: {
            closeAriaLabel: 'Zamknij',
            updatedAt: 'Zaktualizowano {{value}}',
            noDataYet: 'Brak danych',
            noTableData: 'Brak danych tabeli.',
            pageOf: 'Strona {{page}} z {{total}}',
            previous: 'Poprzednia',
            next: 'Następna',
          },
        },
      },
    },
  },
  nl: {
    translation: {
      home: {
        widgets: {
          title: 'Widgets',
          subtitle: 'Door pakketten beheerde snapshots, gevuld met recente taken.',
          loading: 'Widgets laden...',
          loadError: 'Widgets konden niet worden geladen.',
          noChartData: 'Nog geen grafiekgegevens.',
          noMetricData: 'Nog geen metriekgegevens.',
          noTablePreview: 'Nog geen tabelvoorbeeld.',
          mediaFallback: 'Media',
          tooltip: {
            valueLabel: 'y',
            xLabel: 'x: {{label}}',
          },
          aria: {
            selectWidget: 'Widget selecteren',
            deselectWidget: 'Widget deselecteren',
          },
          delete: {
            single: 'Widget verwijderen',
            multiple: '{{count}} widgets verwijderen',
          },
          detail: {
            closeAriaLabel: 'Sluiten',
            updatedAt: 'Bijgewerkt {{value}}',
            noDataYet: 'Nog geen gegevens',
            noTableData: 'Geen tabelgegevens.',
            pageOf: 'Pagina {{page}} van {{total}}',
            previous: 'Vorige',
            next: 'Volgende',
          },
        },
      },
    },
  },
  yue: {
    translation: {
      home: {
        widgets: {
          title: '小工具',
          subtitle: '由近期任務填充嘅套件管理快照。',
          loading: '載入小工具中...',
          loadError: '載入小工具失敗。',
          noChartData: '暫時未有圖表數據。',
          noMetricData: '暫時未有指標數據。',
          noTablePreview: '暫時未有表格預覽。',
          mediaFallback: '媒體',
          tooltip: {
            valueLabel: 'y',
            xLabel: 'x：{{label}}',
          },
          aria: {
            selectWidget: '選擇小工具',
            deselectWidget: '取消選擇小工具',
          },
          delete: {
            single: '刪除小工具',
            multiple: '刪除 {{count}} 個小工具',
          },
          detail: {
            closeAriaLabel: '關閉',
            updatedAt: '更新時間：{{value}}',
            noDataYet: '暫時未有數據',
            noTableData: '未有表格數據。',
            pageOf: '第 {{page}} 頁，共 {{total}} 頁',
            previous: '上一頁',
            next: '下一頁',
          },
        },
      },
    },
  },
} as const;
