const statusBadge = document.getElementById('statusBadge');
const scriptsList = document.getElementById('scriptsList');
const scriptsEmpty = document.getElementById('scriptsEmpty');
const scriptsSubtitle = document.getElementById('scriptsSubtitle');
const scriptsHint = document.getElementById('scriptsHint');
const scriptsCreate = document.getElementById('scriptsCreate');
const scriptsToggleAdd = document.getElementById('scriptsToggleAdd');
const scriptsName = document.getElementById('scriptsName');
const scriptsMatches = document.getElementById('scriptsMatches');
const scriptsExclude = document.getElementById('scriptsExclude');
const scriptsRunAt = document.getElementById('scriptsRunAt');
const scriptsEnabled = document.getElementById('scriptsEnabled');
const scriptsObserve = document.getElementById('scriptsObserve');
const scriptsCode = document.getElementById('scriptsCode');
const scriptsAdd = document.getElementById('scriptsAdd');
const scriptsReset = document.getElementById('scriptsReset');
const scriptsAddStatus = document.getElementById('scriptsAddStatus');
const scriptsCreateTitle = document.getElementById('scriptsCreateTitle');
const scriptsPage = document.getElementById('scriptsPage');
const scriptsPrev = document.getElementById('scriptsPrev');
const scriptsNext = document.getElementById('scriptsNext');
const scriptsRefresh = document.getElementById('scriptsRefresh');
const scriptsStartRecording = document.getElementById('scriptsStartRecording');
const recordingPanel = document.getElementById('recordingPanel');
const recordingStatus = document.getElementById('recordingStatus');
const recordingHint = document.getElementById('recordingHint');
const recordingAddNote = document.getElementById('recordingAddNote');
const recordingStop = document.getElementById('recordingStop');
const recordingCompose = document.getElementById('recordingCompose');
const recordingPromptLabel = document.getElementById('recordingPromptLabel');
const recordingPrompt = document.getElementById('recordingPrompt');
const recordingPromptStatus = document.getElementById('recordingPromptStatus');
const recordingSubmit = document.getElementById('recordingSubmit');
const popupSubtitle = document.getElementById('popupSubtitle');
const scriptsTitle = document.getElementById('scriptsTitle');
const scriptsCreateHint = document.getElementById('scriptsCreateHint');
const scriptsNameLabel = document.getElementById('scriptsNameLabel');
const scriptsMatchesLabel = document.getElementById('scriptsMatchesLabel');
const scriptsExcludeLabel = document.getElementById('scriptsExcludeLabel');
const scriptsRunAtLabel = document.getElementById('scriptsRunAtLabel');
const scriptsRunAtIdle = document.getElementById('scriptsRunAtIdle');
const scriptsRunAtStart = document.getElementById('scriptsRunAtStart');
const scriptsEnabledLabel = document.getElementById('scriptsEnabledLabel');
const scriptsObserveLabel = document.getElementById('scriptsObserveLabel');
const scriptsCodeLabel = document.getElementById('scriptsCodeLabel');
const logoImage = document.getElementById('logoImage');

const SCRIPT_PAGE_SIZE = 5;
let scriptItems = [];
let currentPage = 1;
let editingScriptId = null;
let actionRecordingState = {
  active: false,
  recordingId: null,
  count: 0,
  trackedTabIds: [],
};
let stoppedRecordingPayload = null;

const UI_STRINGS = {
  en: {
    popupSubtitle: 'Control tabs, uploads, and page scripts from Aglit AI.',
    statusChecking: 'Checking',
    statusConnected: 'Connected',
    statusDisconnected: 'Disconnected',
    statusError: 'Error',
    scriptsTitle: 'User scripts',
    loading: 'Loading...',
    add: 'Add',
    closeEditor: 'Close Editor',
    edit: 'Edit',
    save: 'Save',
    refresh: 'Refresh',
    createHint: 'One match pattern per line. Use <all_urls> only when you need it.',
    name: 'Name',
    matches: 'Matches',
    excludeMatches: 'Exclude Matches',
    runAt: 'Run at',
    documentIdle: 'Document idle',
    documentStart: 'Document start',
    enabled: 'Enabled',
    disabled: 'Disabled',
    observeDom: 'Observe DOM',
    code: 'Code',
    reset: 'Reset',
    remove: 'Remove',
    scriptsUnavailable: 'Scripts unavailable',
    empty:
      'No scripts yet. Ask Aglit AI to change this page and it can save the result here for reuse.',
    prev: 'Prev',
    next: 'Next',
    record: 'Record',
    addNote: 'Add Note',
    stop: 'Stop',
    recordingActive: 'Aglit is recording your actions.',
    recordingHint: 'This recording can create a custom web tool and a matching custom skill (1:1).',
    recordingPromptLabel: 'Describe what you want this tool and skill to do',
    createWebTool: 'Create Web Tool',
  },
  zh: {
    popupSubtitle: '使用 Aglit AI 控制标签页、上传和页面脚本。',
    statusChecking: '检查中',
    statusConnected: '已连接',
    statusDisconnected: '未连接',
    statusError: '错误',
    scriptsTitle: '用户脚本',
    loading: '加载中...',
    add: '添加',
    closeEditor: '关闭编辑器',
    edit: '编辑',
    save: '保存',
    refresh: '刷新',
    createHint: '每行一个匹配模式。仅在确有需要时使用 <all_urls>。',
    name: '名称',
    matches: '匹配规则',
    excludeMatches: '排除匹配',
    runAt: '运行时机',
    documentIdle: '文档空闲时',
    documentStart: '文档开始时',
    enabled: '已启用',
    disabled: '已禁用',
    observeDom: '观察 DOM',
    code: '代码',
    reset: '重置',
    remove: '移除',
    scriptsUnavailable: '脚本不可用',
    empty: '还没有脚本。让 Aglit AI 修改此页面后，它可以把结果保存在这里以便复用。',
    prev: '上一页',
    next: '下一页',
  },
  ja: {
    popupSubtitle: 'Aglit AI からタブ、アップロード、ページスクリプトを操作します。',
    statusChecking: '確認中',
    statusConnected: '接続済み',
    statusDisconnected: '未接続',
    statusError: 'エラー',
    scriptsTitle: 'ユーザースクリプト',
    loading: '読み込み中...',
    add: '追加',
    closeEditor: 'エディターを閉じる',
    edit: '編集',
    save: '保存',
    refresh: '更新',
    createHint:
      '一致パターンは1行に1つずつ入力します。<all_urls> は必要な場合のみ使用してください。',
    name: '名前',
    matches: '一致パターン',
    excludeMatches: '除外パターン',
    runAt: '実行タイミング',
    documentIdle: 'document idle',
    documentStart: 'document start',
    enabled: '有効',
    disabled: '無効',
    observeDom: 'DOM を監視',
    code: 'コード',
    reset: 'リセット',
    remove: '削除',
    scriptsUnavailable: 'スクリプトを利用できません',
    empty:
      'まだスクリプトはありません。Aglit AI にこのページを変更させると、再利用用にここへ保存できます。',
    prev: '前へ',
    next: '次へ',
  },
  ko: {
    popupSubtitle: 'Aglit AI에서 탭, 업로드 및 페이지 스크립트를 제어합니다.',
    statusChecking: '확인 중',
    statusConnected: '연결됨',
    statusDisconnected: '연결 안 됨',
    statusError: '오류',
    scriptsTitle: '사용자 스크립트',
    loading: '불러오는 중...',
    add: '추가',
    closeEditor: '편집기 닫기',
    edit: '편집',
    save: '저장',
    refresh: '새로고침',
    createHint: '한 줄에 하나의 매치 패턴을 입력하세요. 꼭 필요할 때만 <all_urls>를 사용하세요.',
    name: '이름',
    matches: '매치 패턴',
    excludeMatches: '제외 패턴',
    runAt: '실행 시점',
    documentIdle: '문서 유휴 시',
    documentStart: '문서 시작 시',
    enabled: '사용',
    disabled: '사용 안 함',
    observeDom: 'DOM 관찰',
    code: '코드',
    reset: '재설정',
    remove: '삭제',
    scriptsUnavailable: '스크립트를 사용할 수 없습니다',
    empty:
      '아직 스크립트가 없습니다. Aglit AI에 이 페이지 변경을 요청하면 재사용할 수 있도록 여기에 저장됩니다.',
    prev: '이전',
    next: '다음',
  },
  hi: {
    popupSubtitle: 'Aglit AI से टैब, अपलोड और पेज स्क्रिप्ट नियंत्रित करें।',
    statusChecking: 'जांच हो रही है',
    statusConnected: 'कनेक्टेड',
    statusDisconnected: 'डिस्कनेक्टेड',
    statusError: 'त्रुटि',
    scriptsTitle: 'यूज़र स्क्रिप्ट्स',
    loading: 'लोड हो रहा है...',
    add: 'जोड़ें',
    closeEditor: 'एडिटर बंद करें',
    edit: 'संपादित करें',
    save: 'सहेजें',
    refresh: 'रिफ्रेश',
    createHint:
      'हर पंक्ति में एक मैच पैटर्न लिखें। <all_urls> केवल तभी उपयोग करें जब सच में ज़रूरी हो।',
    name: 'नाम',
    matches: 'मैच पैटर्न',
    excludeMatches: 'बहिष्कृत मैच',
    runAt: 'चलाने का समय',
    documentIdle: 'डॉक्यूमेंट आइडल',
    documentStart: 'डॉक्यूमेंट स्टार्ट',
    enabled: 'सक्षम',
    disabled: 'अक्षम',
    observeDom: 'DOM देखें',
    code: 'कोड',
    reset: 'रीसेट',
    remove: 'हटाएं',
    scriptsUnavailable: 'स्क्रिप्ट उपलब्ध नहीं हैं',
    empty:
      'अभी कोई स्क्रिप्ट नहीं है। Aglit AI से इस पेज को बदलने के लिए कहें, और वह पुन: उपयोग के लिए परिणाम यहां सहेज सकता है।',
    prev: 'पिछला',
    next: 'अगला',
  },
  es: {
    popupSubtitle: 'Controla pestañas, cargas y scripts de página desde Aglit AI.',
    statusChecking: 'Comprobando',
    statusConnected: 'Conectado',
    statusDisconnected: 'Desconectado',
    statusError: 'Error',
    scriptsTitle: 'Scripts de usuario',
    loading: 'Cargando...',
    add: 'Agregar',
    closeEditor: 'Cerrar editor',
    edit: 'Editar',
    save: 'Guardar',
    refresh: 'Actualizar',
    createHint: 'Usa un patrón por línea. Usa <all_urls> solo cuando realmente lo necesites.',
    name: 'Nombre',
    matches: 'Coincidencias',
    excludeMatches: 'Excluir coincidencias',
    runAt: 'Ejecutar en',
    documentIdle: 'Documento inactivo',
    documentStart: 'Inicio del documento',
    enabled: 'Activado',
    disabled: 'Desactivado',
    observeDom: 'Observar DOM',
    code: 'Código',
    reset: 'Restablecer',
    remove: 'Eliminar',
    scriptsUnavailable: 'Scripts no disponibles',
    empty:
      'Todavía no hay scripts. Pídele a Aglit AI que cambie esta página y podrá guardar aquí el resultado para reutilizarlo.',
    prev: 'Anterior',
    next: 'Siguiente',
  },
  fr: {
    popupSubtitle:
      'Contrôlez les onglets, les téléversements et les scripts de page depuis Aglit AI.',
    statusChecking: 'Vérification',
    statusConnected: 'Connecté',
    statusDisconnected: 'Déconnecté',
    statusError: 'Erreur',
    scriptsTitle: 'Scripts utilisateur',
    loading: 'Chargement...',
    add: 'Ajouter',
    closeEditor: 'Fermer l’éditeur',
    edit: 'Modifier',
    save: 'Enregistrer',
    refresh: 'Actualiser',
    createHint:
      'Un motif de correspondance par ligne. Utilisez <all_urls> uniquement si nécessaire.',
    name: 'Nom',
    matches: 'Correspondances',
    excludeMatches: 'Exclure les correspondances',
    runAt: 'Exécuter à',
    documentIdle: 'Document inactif',
    documentStart: 'Début du document',
    enabled: 'Activé',
    disabled: 'Désactivé',
    observeDom: 'Observer le DOM',
    code: 'Code',
    reset: 'Réinitialiser',
    remove: 'Supprimer',
    scriptsUnavailable: 'Scripts indisponibles',
    empty:
      'Aucun script pour le moment. Demandez à Aglit AI de modifier cette page et il pourra enregistrer ici le résultat pour le réutiliser.',
    prev: 'Préc.',
    next: 'Suiv.',
  },
  de: {
    popupSubtitle: 'Steuere Tabs, Uploads und Seitenskripte mit Aglit AI.',
    statusChecking: 'Prüfen',
    statusConnected: 'Verbunden',
    statusDisconnected: 'Getrennt',
    statusError: 'Fehler',
    scriptsTitle: 'Benutzerskripte',
    loading: 'Wird geladen...',
    add: 'Hinzufügen',
    closeEditor: 'Editor schließen',
    edit: 'Bearbeiten',
    save: 'Speichern',
    refresh: 'Aktualisieren',
    createHint: 'Ein Muster pro Zeile. Verwende <all_urls> nur, wenn es wirklich nötig ist.',
    name: 'Name',
    matches: 'Treffer',
    excludeMatches: 'Treffer ausschließen',
    runAt: 'Ausführen bei',
    documentIdle: 'Dokument im Leerlauf',
    documentStart: 'Dokumentstart',
    enabled: 'Aktiviert',
    disabled: 'Deaktiviert',
    observeDom: 'DOM beobachten',
    code: 'Code',
    reset: 'Zurücksetzen',
    remove: 'Entfernen',
    scriptsUnavailable: 'Skripte nicht verfügbar',
    empty:
      'Noch keine Skripte. Bitte Aglit AI, diese Seite zu ändern, dann kann das Ergebnis hier zur Wiederverwendung gespeichert werden.',
    prev: 'Zurück',
    next: 'Weiter',
  },
  it: {
    popupSubtitle: 'Controlla schede, caricamenti e script di pagina da Aglit AI.',
    statusChecking: 'Controllo in corso',
    statusConnected: 'Connesso',
    statusDisconnected: 'Disconnesso',
    statusError: 'Errore',
    scriptsTitle: 'Script utente',
    loading: 'Caricamento...',
    add: 'Aggiungi',
    closeEditor: 'Chiudi editor',
    edit: 'Modifica',
    save: 'Salva',
    refresh: 'Aggiorna',
    createHint: 'Un pattern di corrispondenza per riga. Usa <all_urls> solo quando serve davvero.',
    name: 'Nome',
    matches: 'Corrispondenze',
    excludeMatches: 'Escludi corrispondenze',
    runAt: 'Esegui a',
    documentIdle: 'Documento inattivo',
    documentStart: 'Inizio documento',
    enabled: 'Abilitato',
    disabled: 'Disabilitato',
    observeDom: 'Osserva DOM',
    code: 'Codice',
    reset: 'Reimposta',
    remove: 'Rimuovi',
    scriptsUnavailable: 'Script non disponibili',
    empty:
      'Nessuno script ancora. Chiedi ad Aglit AI di modificare questa pagina e potrà salvare qui il risultato per riutilizzarlo.',
    prev: 'Prec.',
    next: 'Succ.',
  },
  pt: {
    popupSubtitle: 'Controle abas, uploads e scripts da página com o Aglit AI.',
    statusChecking: 'Verificando',
    statusConnected: 'Conectado',
    statusDisconnected: 'Desconectado',
    statusError: 'Erro',
    scriptsTitle: 'Scripts do usuário',
    loading: 'Carregando...',
    add: 'Adicionar',
    closeEditor: 'Fechar editor',
    edit: 'Editar',
    save: 'Salvar',
    refresh: 'Atualizar',
    createHint: 'Use um padrão por linha. Use <all_urls> somente quando realmente precisar.',
    name: 'Nome',
    matches: 'Correspondências',
    excludeMatches: 'Excluir correspondências',
    runAt: 'Executar em',
    documentIdle: 'Documento ocioso',
    documentStart: 'Início do documento',
    enabled: 'Ativado',
    disabled: 'Desativado',
    observeDom: 'Observar DOM',
    code: 'Código',
    reset: 'Redefinir',
    remove: 'Remover',
    scriptsUnavailable: 'Scripts indisponíveis',
    empty:
      'Ainda não há scripts. Peça ao Aglit AI para alterar esta página e ele poderá salvar o resultado aqui para reutilização.',
    prev: 'Anterior',
    next: 'Próxima',
  },
  ru: {
    popupSubtitle: 'Управляйте вкладками, загрузками и скриптами страницы через Aglit AI.',
    statusChecking: 'Проверка',
    statusConnected: 'Подключено',
    statusDisconnected: 'Отключено',
    statusError: 'Ошибка',
    scriptsTitle: 'Пользовательские скрипты',
    loading: 'Загрузка...',
    add: 'Добавить',
    closeEditor: 'Закрыть редактор',
    edit: 'Редактировать',
    save: 'Сохранить',
    refresh: 'Обновить',
    createHint: 'По одному шаблону на строку. Используйте <all_urls> только при необходимости.',
    name: 'Название',
    matches: 'Совпадения',
    excludeMatches: 'Исключить совпадения',
    runAt: 'Выполнять при',
    documentIdle: 'Простой документа',
    documentStart: 'Начало документа',
    enabled: 'Включено',
    disabled: 'Выключено',
    observeDom: 'Наблюдать DOM',
    code: 'Код',
    reset: 'Сбросить',
    remove: 'Удалить',
    scriptsUnavailable: 'Скрипты недоступны',
    empty:
      'Пока нет скриптов. Попросите Aglit AI изменить эту страницу, и результат можно будет сохранить здесь для повторного использования.',
    prev: 'Назад',
    next: 'Далее',
  },
  pl: {
    popupSubtitle: 'Steruj kartami, przesyłaniem plików i skryptami strony z poziomu Aglit AI.',
    statusChecking: 'Sprawdzanie',
    statusConnected: 'Połączono',
    statusDisconnected: 'Rozłączono',
    statusError: 'Błąd',
    scriptsTitle: 'Skrypty użytkownika',
    loading: 'Ładowanie...',
    add: 'Dodaj',
    closeEditor: 'Zamknij edytor',
    edit: 'Edytuj',
    save: 'Zapisz',
    refresh: 'Odśwież',
    createHint:
      'Jeden wzorzec dopasowania na linię. Używaj <all_urls> tylko wtedy, gdy to konieczne.',
    name: 'Nazwa',
    matches: 'Dopasowania',
    excludeMatches: 'Wyklucz dopasowania',
    runAt: 'Uruchom przy',
    documentIdle: 'Bezczynność dokumentu',
    documentStart: 'Start dokumentu',
    enabled: 'Włączone',
    disabled: 'Wyłączone',
    observeDom: 'Obserwuj DOM',
    code: 'Kod',
    reset: 'Resetuj',
    remove: 'Usuń',
    scriptsUnavailable: 'Skrypty niedostępne',
    empty:
      'Nie ma jeszcze skryptów. Poproś Aglit AI o zmianę tej strony, a wynik może zostać zapisany tutaj do ponownego użycia.',
    prev: 'Wstecz',
    next: 'Dalej',
  },
  nl: {
    popupSubtitle: 'Bedien tabbladen, uploads en paginascripts vanuit Aglit AI.',
    statusChecking: 'Controleren',
    statusConnected: 'Verbonden',
    statusDisconnected: 'Niet verbonden',
    statusError: 'Fout',
    scriptsTitle: 'Gebruikersscripts',
    loading: 'Laden...',
    add: 'Toevoegen',
    closeEditor: 'Editor sluiten',
    edit: 'Bewerken',
    save: 'Opslaan',
    refresh: 'Vernieuwen',
    createHint:
      'Gebruik één matchpatroon per regel. Gebruik <all_urls> alleen als het echt nodig is.',
    name: 'Naam',
    matches: 'Matches',
    excludeMatches: 'Matches uitsluiten',
    runAt: 'Uitvoeren op',
    documentIdle: 'Document idle',
    documentStart: 'Document start',
    enabled: 'Ingeschakeld',
    disabled: 'Uitgeschakeld',
    observeDom: 'DOM observeren',
    code: 'Code',
    reset: 'Resetten',
    remove: 'Verwijderen',
    scriptsUnavailable: 'Scripts niet beschikbaar',
    empty:
      'Nog geen scripts. Vraag Aglit AI om deze pagina te wijzigen, dan kan het resultaat hier voor hergebruik worden opgeslagen.',
    prev: 'Vorige',
    next: 'Volgende',
  },
  yue: {
    popupSubtitle: '用 Aglit AI 控制分頁、上傳同頁面腳本。',
    statusChecking: '檢查中',
    statusConnected: '已連線',
    statusDisconnected: '未連線',
    statusError: '錯誤',
    scriptsTitle: '使用者腳本',
    loading: '載入中...',
    add: '新增',
    closeEditor: '關閉編輯器',
    edit: '編輯',
    save: '儲存',
    refresh: '重新整理',
    createHint: '每行一個符合模式。只喺真係需要嗰陣先用 <all_urls>。',
    name: '名稱',
    matches: '符合規則',
    excludeMatches: '排除符合',
    runAt: '執行時機',
    documentIdle: '文件閒置時',
    documentStart: '文件開始時',
    enabled: '已啟用',
    disabled: '已停用',
    observeDom: '觀察 DOM',
    code: '程式碼',
    reset: '重設',
    remove: '移除',
    scriptsUnavailable: '腳本不可用',
    empty: '而家仲未有腳本。叫 Aglit AI 修改呢個頁面，佢可以將結果存喺度方便重用。',
    prev: '上一頁',
    next: '下一頁',
  },
};

function normalizeLanguageCode(code) {
  const lower = String(code || '')
    .trim()
    .toLowerCase();
  const base = lower.split(/[-_]/)[0];
  if (UI_STRINGS[lower]) {
    return lower;
  }
  if (UI_STRINGS[base]) {
    return base;
  }
  return 'en';
}

const currentLanguage = normalizeLanguageCode(
  typeof chrome?.i18n?.getUILanguage === 'function'
    ? chrome.i18n.getUILanguage()
    : navigator.language
);
const strings = UI_STRINGS[currentLanguage] || UI_STRINGS.en;

function t(key) {
  return strings[key] || UI_STRINGS.en[key] || key;
}

function applyStaticTranslations() {
  document.documentElement.lang = currentLanguage;
  if (logoImage) {
    logoImage.alt = 'Aglit AI';
  }
  if (popupSubtitle) popupSubtitle.textContent = t('popupSubtitle');
  if (statusBadge) statusBadge.textContent = t('statusChecking');
  if (scriptsTitle) scriptsTitle.textContent = t('scriptsTitle');
  if (scriptsSubtitle) scriptsSubtitle.textContent = t('loading');
  if (scriptsToggleAdd) scriptsToggleAdd.textContent = t('add');
  if (scriptsStartRecording) scriptsStartRecording.textContent = t('record');
  if (scriptsRefresh) {
    scriptsRefresh.setAttribute('aria-label', t('refresh'));
    scriptsRefresh.setAttribute('title', t('refresh'));
  }
  if (scriptsCreateTitle) scriptsCreateTitle.textContent = t('add');
  if (scriptsCreateHint) scriptsCreateHint.textContent = t('createHint');
  if (scriptsNameLabel) scriptsNameLabel.textContent = t('name');
  if (scriptsMatchesLabel) scriptsMatchesLabel.textContent = t('matches');
  if (scriptsExcludeLabel) scriptsExcludeLabel.textContent = t('excludeMatches');
  if (scriptsRunAtLabel) scriptsRunAtLabel.textContent = t('runAt');
  if (scriptsRunAtIdle) scriptsRunAtIdle.textContent = t('documentIdle');
  if (scriptsRunAtStart) scriptsRunAtStart.textContent = t('documentStart');
  if (scriptsEnabledLabel) scriptsEnabledLabel.textContent = t('enabled');
  if (scriptsObserveLabel) scriptsObserveLabel.textContent = t('observeDom');
  if (scriptsCodeLabel) scriptsCodeLabel.textContent = t('code');
  if (scriptsReset) scriptsReset.textContent = t('reset');
  if (scriptsAdd) scriptsAdd.textContent = t('add');
  if (recordingStatus) recordingStatus.textContent = t('recordingActive');
  if (recordingHint) recordingHint.textContent = t('recordingHint');
  if (recordingAddNote) recordingAddNote.textContent = t('addNote');
  if (recordingStop) recordingStop.textContent = t('stop');
  if (recordingPromptLabel) recordingPromptLabel.textContent = t('recordingPromptLabel');
  if (recordingSubmit) recordingSubmit.textContent = t('createWebTool');
  if (scriptsEmpty) scriptsEmpty.textContent = t('empty');
  if (scriptsPrev) scriptsPrev.textContent = t('prev');
  if (scriptsNext) scriptsNext.textContent = t('next');
}

function sendMessage(message) {
  return new Promise((resolve, reject) => {
    chrome.runtime.sendMessage(message, response => {
      const err = chrome.runtime.lastError;
      if (err) {
        reject(new Error(err.message));
        return;
      }
      resolve(response);
    });
  });
}

function updateStatus(state, text, description) {
  if (statusBadge) {
    statusBadge.classList.remove('connected', 'disconnected', 'error', 'checking');
    statusBadge.classList.add(state || 'checking');
    statusBadge.textContent = text;
  }
}

function setScriptsEmptyVisible(visible) {
  if (!scriptsEmpty || !scriptsList) {
    return;
  }
  scriptsEmpty.style.display = visible ? 'block' : 'none';
  scriptsList.style.display = visible ? 'none' : 'flex';
}

function setScriptsHintVisible(visible) {
  if (!scriptsHint) {
    return;
  }
  scriptsHint.style.display = visible ? 'block' : 'none';
}

function setScriptsAddStatus(message, variant) {
  if (!scriptsAddStatus) {
    return;
  }
  scriptsAddStatus.classList.remove('success', 'error');
  if (variant) {
    scriptsAddStatus.classList.add(variant);
  }
  scriptsAddStatus.textContent = message || '';
}

function setRecordingPromptStatus(message, variant) {
  if (!recordingPromptStatus) {
    return;
  }
  recordingPromptStatus.classList.remove('success', 'error');
  if (variant) {
    recordingPromptStatus.classList.add(variant);
  }
  recordingPromptStatus.textContent = message || '';
}

function setRecordingComposeVisible(visible) {
  if (!recordingCompose) {
    return;
  }
  recordingCompose.classList.toggle('is-visible', visible);
  if (!visible) {
    if (recordingPrompt) {
      recordingPrompt.value = '';
    }
    setRecordingPromptStatus('', null);
  }
}

function updateRecordingPanel() {
  if (!recordingPanel || !recordingStatus) {
    return;
  }
  if (scriptsStartRecording) {
    scriptsStartRecording.disabled = actionRecordingState.active;
    scriptsStartRecording.textContent = actionRecordingState.active ? 'Recording' : t('record');
  }
  const shouldShow = actionRecordingState.active || !!stoppedRecordingPayload;
  recordingPanel.classList.toggle('is-visible', shouldShow);
  if (!shouldShow) {
    setRecordingComposeVisible(false);
    return;
  }

  if (actionRecordingState.active) {
    const tabScope =
      Array.isArray(actionRecordingState.trackedTabIds) &&
      actionRecordingState.trackedTabIds.length > 0
        ? ` (${actionRecordingState.trackedTabIds.length} tab${actionRecordingState.trackedTabIds.length === 1 ? '' : 's'})`
        : '';
    recordingStatus.textContent = `${t('recordingActive')}${tabScope}`;
    if (recordingAddNote) recordingAddNote.disabled = false;
    if (recordingStop) recordingStop.disabled = false;
  } else {
    recordingStatus.textContent =
      'Recording stopped. Add a prompt to create the custom tool and matching skill.';
    if (recordingAddNote) recordingAddNote.disabled = true;
    if (recordingStop) recordingStop.disabled = true;
  }
}

function splitPatterns(value) {
  if (!value) {
    return [];
  }
  return value
    .split(/[\n,]+/)
    .map(entry => entry.trim())
    .filter(Boolean);
}

function resetScriptForm() {
  editingScriptId = null;
  if (scriptsCreateTitle) scriptsCreateTitle.textContent = t('add');
  if (scriptsAdd) scriptsAdd.textContent = t('add');
  if (scriptsName) scriptsName.value = '';
  if (scriptsMatches) {
    scriptsMatches.value = '*://linkedin.com/*\n*://*.linkedin.com/*\n*://linked.com/*';
  }
  if (scriptsExclude) scriptsExclude.value = '';
  if (scriptsRunAt) scriptsRunAt.value = 'document_idle';
  if (scriptsEnabled) scriptsEnabled.checked = true;
  if (scriptsObserve) scriptsObserve.checked = true;
  if (scriptsCode) scriptsCode.value = '';
  setScriptsAddStatus('', null);
}

function setCreateVisible(visible) {
  if (!scriptsCreate) {
    return;
  }
  scriptsCreate.classList.toggle('is-visible', visible);
  if (scriptsToggleAdd) {
    scriptsToggleAdd.textContent = visible ? t('closeEditor') : t('add');
  }
}

function hydrateRecordingStateFromPayload(payload) {
  const active = payload?.actionRecordingActive === true || payload?.recordingActive === true;
  const recordingId =
    typeof payload?.actionRecordingId === 'string'
      ? payload.actionRecordingId
      : typeof payload?.recordingId === 'string'
        ? payload.recordingId
        : null;
  const countCandidate =
    typeof payload?.actionRecordingCount === 'number'
      ? payload.actionRecordingCount
      : typeof payload?.recordedActionCount === 'number'
        ? payload.recordedActionCount
        : 0;
  const trackedTabIds = Array.isArray(payload?.actionRecordingTrackedTabIds)
    ? payload.actionRecordingTrackedTabIds
    : Array.isArray(payload?.trackedTabIds)
      ? payload.trackedTabIds
      : [];

  actionRecordingState = {
    active,
    recordingId,
    count: Number.isFinite(countCandidate) ? Math.max(0, Math.floor(countCandidate)) : 0,
    trackedTabIds: trackedTabIds.filter(tabId => Number.isInteger(tabId)),
  };
  if (active) {
    stoppedRecordingPayload = null;
  }
  updateRecordingPanel();
}

function setEditScript(script) {
  editingScriptId = script?.id || null;
  if (scriptsCreateTitle) {
    scriptsCreateTitle.textContent = editingScriptId ? t('edit') : t('add');
  }
  if (scriptsAdd) {
    scriptsAdd.textContent = editingScriptId ? t('save') : t('add');
  }
}

function populateScriptForm(script) {
  if (!script) {
    return;
  }
  setCreateVisible(true);
  setEditScript(script);
  if (scriptsName) scriptsName.value = script.name || '';
  if (scriptsMatches) {
    const matches = Array.isArray(script.matches) ? script.matches : [];
    scriptsMatches.value = matches.join('\n');
  }
  if (scriptsExclude) {
    const excludes = Array.isArray(script.excludeMatches) ? script.excludeMatches : [];
    scriptsExclude.value = excludes.join('\n');
  }
  if (scriptsRunAt) {
    scriptsRunAt.value = script.runAt === 'document_start' ? 'document_start' : 'document_idle';
  }
  if (scriptsEnabled) scriptsEnabled.checked = script.enabled !== false;
  if (scriptsObserve) scriptsObserve.checked = script.observeDom !== false;
  if (scriptsCode) scriptsCode.value = script.code || '';
  setScriptsAddStatus('', null);
}

function formatMatchSummary(script) {
  const matchCount = Array.isArray(script.matches) ? script.matches.length : 0;
  const excludeCount = Array.isArray(script.excludeMatches) ? script.excludeMatches.length : 0;
  const runAt = script.runAt === 'document_start' ? 'Document start' : 'Document idle';
  const base = `${runAt} | ${matchCount} match${matchCount === 1 ? '' : 'es'}`;
  if (excludeCount > 0) {
    return `${base} | ${excludeCount} exclude${excludeCount === 1 ? '' : 's'}`;
  }
  return base;
}

function formatScriptMetadata(script) {
  const createdAt = typeof script.createdAt === 'number' ? new Date(script.createdAt) : null;
  const createdLabel = createdAt ? createdAt.toLocaleString() : 'Unknown date';
  const agentLabel = script.createdByAgentId || 'unknown';
  const sessionLabel = script.createdBySessionId || 'unknown';
  return `Added ${createdLabel} | Agent ${agentLabel} | Session ${sessionLabel}`;
}

function renderScripts() {
  if (!scriptsList || !scriptsSubtitle || !scriptsPage || !scriptsPrev || !scriptsNext) {
    return;
  }

  const total = scriptItems.length;
  scriptsSubtitle.textContent =
    total === 0
      ? 'Reusable page changes saved from Aglit AI actions will show up here.'
      : `${total} script${total === 1 ? '' : 's'}`;

  const totalPages = Math.max(1, Math.ceil(total / SCRIPT_PAGE_SIZE));
  currentPage = Math.min(Math.max(currentPage, 1), totalPages);

  scriptsPage.textContent = `${currentPage} / ${totalPages}`;
  scriptsPrev.disabled = currentPage <= 1;
  scriptsNext.disabled = currentPage >= totalPages;

  scriptsList.innerHTML = '';

  if (total === 0) {
    setScriptsEmptyVisible(true);
    return;
  }

  setScriptsEmptyVisible(false);

  const startIndex = (currentPage - 1) * SCRIPT_PAGE_SIZE;
  const pageItems = scriptItems.slice(startIndex, startIndex + SCRIPT_PAGE_SIZE);

  pageItems.forEach(script => {
    const item = document.createElement('div');
    item.className = 'script-item';

    const header = document.createElement('div');
    header.className = 'script-row';

    const name = document.createElement('div');
    name.className = 'script-name';
    name.textContent = script.name || 'Untitled Script';

    const actions = document.createElement('div');
    actions.className = 'script-actions';

    const toggle = document.createElement('button');
    toggle.className = `script-toggle${script.enabled ? '' : ' off'}`;
    toggle.textContent = script.enabled ? t('enabled') : t('disabled');
    toggle.addEventListener('click', async () => {
      toggle.disabled = true;
      await toggleScript(script.id, !script.enabled);
      toggle.disabled = false;
    });

    const edit = document.createElement('button');
    edit.className = 'script-edit';
    edit.textContent = t('edit');
    edit.addEventListener('click', () => {
      populateScriptForm(script);
    });

    const remove = document.createElement('button');
    remove.className = 'script-delete';
    remove.textContent = t('remove');
    remove.addEventListener('click', async () => {
      remove.disabled = true;
      await deleteScript(script.id);
      remove.disabled = false;
    });

    actions.appendChild(toggle);
    actions.appendChild(edit);
    actions.appendChild(remove);

    header.appendChild(name);
    header.appendChild(actions);

    const meta = document.createElement('div');
    meta.className = 'script-meta';
    meta.textContent = formatMatchSummary(script);

    const secondary = document.createElement('div');
    secondary.className = 'script-meta-secondary';
    secondary.textContent = formatScriptMetadata(script);

    item.appendChild(header);
    item.appendChild(meta);
    item.appendChild(secondary);

    scriptsList.appendChild(item);
  });
}

async function loadScripts() {
  if (!scriptsSubtitle) {
    return;
  }
  scriptsSubtitle.textContent = t('loading');
  try {
    const response = await sendMessage({ type: 'listScripts' });
    if (!response?.ok) {
      scriptsSubtitle.textContent = t('scriptsUnavailable');
      setScriptsEmptyVisible(true);
      setScriptsHintVisible(false);
      return;
    }

    const scripts = Array.isArray(response.scripts) ? response.scripts : [];

    scriptItems = scripts.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
    hydrateRecordingStateFromPayload(response);
    setScriptsHintVisible(
      response.userScriptsSupported === true && response.userScriptsConfigured === false
    );
    renderScripts();
  } catch {
    scriptsSubtitle.textContent = t('scriptsUnavailable');
    setScriptsEmptyVisible(true);
    setScriptsHintVisible(false);
  }
}

async function toggleScript(scriptId, enabled) {
  try {
    const response = await sendMessage({ type: 'toggleScript', scriptId, enabled });
    if (response?.ok && response.script) {
      const index = scriptItems.findIndex(item => item.id === scriptId);
      if (index >= 0) {
        scriptItems[index] = response.script;
      }
    }
  } catch {
    // Ignore toggle errors for now.
  }
  renderScripts();
}

async function deleteScript(scriptId) {
  try {
    const response = await sendMessage({ type: 'deleteScript', scriptId });
    if (response?.ok) {
      scriptItems = scriptItems.filter(item => item.id !== scriptId);
      if (currentPage > 1 && scriptItems.length <= (currentPage - 1) * SCRIPT_PAGE_SIZE) {
        currentPage -= 1;
      }
    }
  } catch {
    // Ignore delete errors for now.
  }
  renderScripts();
}

async function handleAddScript() {
  if (!scriptsAdd) {
    return;
  }
  const name = scriptsName?.value?.trim() || '';
  const matches = splitPatterns(scriptsMatches?.value || '');
  const excludeMatches = splitPatterns(scriptsExclude?.value || '');
  const runAt = scriptsRunAt?.value === 'document_start' ? 'document_start' : 'document_idle';
  const enabled = scriptsEnabled?.checked !== false;
  const observeDom = scriptsObserve?.checked !== false;
  const code = scriptsCode?.value || '';

  if (!name) {
    setScriptsAddStatus('Name is required.', 'error');
    return;
  }
  if (!code.trim()) {
    setScriptsAddStatus('Code is required.', 'error');
    return;
  }
  if (matches.length === 0) {
    setScriptsAddStatus('At least one match pattern is required.', 'error');
    return;
  }

  scriptsAdd.disabled = true;
  if (scriptsReset) scriptsReset.disabled = true;
  setScriptsAddStatus(editingScriptId ? 'Saving script...' : 'Adding script...', null);

  try {
    const isEditing = !!editingScriptId;
    const response = isEditing
      ? await sendMessage({
          type: 'updateScript',
          scriptId: editingScriptId,
          name,
          code,
          matches,
          excludeMatches,
          runAt,
          enabled,
          observeDom,
        })
      : await sendMessage({
          type: 'addScript',
          name,
          code,
          matches,
          excludeMatches,
          runAt,
          enabled,
          observeDom,
        });

    if (!response?.ok) {
      const fallback = isEditing ? 'Failed to update script.' : 'Failed to add script.';
      setScriptsAddStatus(response?.error || fallback, 'error');
      return;
    }

    resetScriptForm();
    setScriptsAddStatus(isEditing ? 'Script updated.' : 'Script added.', 'success');
    currentPage = 1;
    await loadScripts();
    setCreateVisible(false);
  } catch (error) {
    setScriptsAddStatus(error.message || 'Failed to add script.', 'error');
  } finally {
    scriptsAdd.disabled = false;
    if (scriptsReset) scriptsReset.disabled = false;
  }
}

async function getPopupActiveTabId() {
  return await new Promise(resolve => {
    try {
      chrome.tabs.query({ active: true, currentWindow: true }, tabs => {
        const err = chrome.runtime.lastError;
        if (err) {
          resolve(undefined);
          return;
        }
        const tabId = tabs?.[0]?.id;
        resolve(Number.isInteger(tabId) ? tabId : undefined);
      });
    } catch {
      resolve(undefined);
    }
  });
}

async function handleStartRecording() {
  if (!scriptsStartRecording) {
    return;
  }
  scriptsStartRecording.disabled = true;
  setRecordingPromptStatus('', null);
  try {
    const tabId = await getPopupActiveTabId();
    const response = await sendMessage({
      type: 'startActionRecording',
      ...(Number.isInteger(tabId) ? { tabId } : {}),
    });
    if (!response?.ok) {
      setRecordingPromptStatus(response?.error || 'Failed to start recording.', 'error');
      return;
    }
    stoppedRecordingPayload = null;
    hydrateRecordingStateFromPayload({
      recordingActive: true,
      recordingId: response.recordingId || null,
      trackedTabIds: Array.isArray(response.trackedTabIds) ? response.trackedTabIds : [],
      recordedActionCount: 0,
    });
    setRecordingComposeVisible(false);
    setRecordingPromptStatus('Recording started.', 'success');
  } catch (error) {
    setRecordingPromptStatus(error?.message || 'Failed to start recording.', 'error');
  } finally {
    scriptsStartRecording.disabled = false;
  }
}

async function handleAddRecordingNote() {
  if (!actionRecordingState.active) {
    setRecordingPromptStatus('Start recording first.', 'error');
    return;
  }
  const note = window.prompt('Add note for the automation timeline');
  if (typeof note !== 'string' || note.trim().length === 0) {
    return;
  }
  const tabId = await getPopupActiveTabId();
  const response = await sendMessage({
    type: 'addActionRecordingNote',
    note: note.trim(),
    ...(Number.isInteger(tabId) ? { tabId } : {}),
  });
  if (!response?.ok) {
    setRecordingPromptStatus(response?.error || 'Failed to add note.', 'error');
    return;
  }
  const count =
    typeof response.recordedActionCount === 'number'
      ? response.recordedActionCount
      : actionRecordingState.count;
  hydrateRecordingStateFromPayload({
    recordingActive: true,
    actionRecordingId: actionRecordingState.recordingId,
    actionRecordingCount: count,
    actionRecordingTrackedTabIds: actionRecordingState.trackedTabIds,
  });
  setRecordingPromptStatus('Note added to timeline.', 'success');
}

async function handleStopRecording() {
  if (!recordingStop) {
    return;
  }
  recordingStop.disabled = true;
  setRecordingPromptStatus('', null);
  try {
    const response = await sendMessage({ type: 'stopActionRecording' });
    if (!response?.ok) {
      setRecordingPromptStatus(response?.error || 'Failed to stop recording.', 'error');
      return;
    }
    stoppedRecordingPayload = response;
    hydrateRecordingStateFromPayload({
      recordingActive: false,
      recordingId: response.recordingId || null,
      recordedActionCount: Array.isArray(response.events) ? response.events.length : 0,
      trackedTabIds: Array.isArray(response.trackedTabIds) ? response.trackedTabIds : [],
    });
    setRecordingComposeVisible(true);
    setRecordingPromptStatus(
      `Captured ${Array.isArray(response.events) ? response.events.length : 0} timeline item(s).`,
      'success'
    );
  } catch (error) {
    setRecordingPromptStatus(error?.message || 'Failed to stop recording.', 'error');
  } finally {
    recordingStop.disabled = false;
  }
}

async function handleCreateWebToolFromRecording() {
  if (!recordingSubmit) {
    return;
  }
  if (!stoppedRecordingPayload || !Array.isArray(stoppedRecordingPayload.events)) {
    setRecordingPromptStatus(
      'Stop a recording first so we can build the tool from timeline.',
      'error'
    );
    return;
  }
  const userPrompt = recordingPrompt?.value?.trim() || '';
  if (!userPrompt) {
    setRecordingPromptStatus('Please describe what you want the tool to do.', 'error');
    return;
  }

  recordingSubmit.disabled = true;
  setRecordingPromptStatus('Starting create-web-tool task...', null);
  try {
    const response = await sendMessage({
      type: 'createWebToolTask',
      userPrompt,
      recording: stoppedRecordingPayload,
    });
    if (!response?.ok) {
      setRecordingPromptStatus(response?.error || 'Failed to start create-web-tool task.', 'error');
      return;
    }
    const chatSessionId =
      typeof response.chatSessionId === 'string' ? response.chatSessionId.trim() : '';
    const sessionLabel = chatSessionId ? ` Session ${chatSessionId} opened by desktop.` : '';
    setRecordingPromptStatus(`Create web tool task started.${sessionLabel}`, 'success');
    setRecordingComposeVisible(false);
    stoppedRecordingPayload = null;
    actionRecordingState = {
      active: false,
      recordingId: null,
      count: 0,
      trackedTabIds: [],
    };
    updateRecordingPanel();
  } catch (error) {
    setRecordingPromptStatus(error?.message || 'Failed to start create-web-tool task.', 'error');
  } finally {
    recordingSubmit.disabled = false;
  }
}

async function checkConnection() {
  try {
    const response = await sendMessage({ type: 'status' });

    if (!response || !response.ok) {
      updateStatus(
        'error',
        t('statusError'),
        response?.error || 'Failed to connect to background service'
      );
      return;
    }

    const nativeStatus = await sendMessage({ type: 'getNativeStatus' });

    if (nativeStatus && nativeStatus.ok && nativeStatus.connected) {
      updateStatus(
        'connected',
        t('statusConnected'),
        'Desktop app connected. Agents can control this browser.'
      );
    } else {
      updateStatus(
        'disconnected',
        t('statusDisconnected'),
        'Extension loaded. Open the desktop app to enable live browser control.'
      );
    }

    try {
      const recordingResponse = await sendMessage({ type: 'getActionRecordingStatus' });
      if (recordingResponse?.ok) {
        hydrateRecordingStateFromPayload({
          actionRecordingActive: recordingResponse.recordingActive === true,
          actionRecordingId:
            typeof recordingResponse.recordingId === 'string'
              ? recordingResponse.recordingId
              : null,
          actionRecordingCount:
            typeof recordingResponse.recordedActionCount === 'number'
              ? recordingResponse.recordedActionCount
              : 0,
          actionRecordingTrackedTabIds: Array.isArray(recordingResponse.trackedTabIds)
            ? recordingResponse.trackedTabIds
            : [],
        });
      }
    } catch {
      // Ignore background polling errors for recording status.
    }
  } catch (error) {
    updateStatus(
      'error',
      t('statusError'),
      error.message || 'Unable to communicate with extension'
    );
  }
}

applyStaticTranslations();
checkConnection();
loadScripts();
resetScriptForm();
setCreateVisible(false);

if (scriptsPrev) {
  scriptsPrev.addEventListener('click', () => {
    if (currentPage > 1) {
      currentPage -= 1;
      renderScripts();
    }
  });
}

if (scriptsNext) {
  scriptsNext.addEventListener('click', () => {
    const totalPages = Math.max(1, Math.ceil(scriptItems.length / SCRIPT_PAGE_SIZE));
    if (currentPage < totalPages) {
      currentPage += 1;
      renderScripts();
    }
  });
}

if (scriptsRefresh) {
  scriptsRefresh.addEventListener('click', () => {
    loadScripts();
  });
}

if (scriptsToggleAdd) {
  scriptsToggleAdd.addEventListener('click', () => {
    const visible = scriptsCreate?.classList.contains('is-visible') ?? false;
    setCreateVisible(!visible);
  });
}

if (scriptsAdd) {
  scriptsAdd.addEventListener('click', () => {
    handleAddScript();
  });
}

if (scriptsReset) {
  scriptsReset.addEventListener('click', () => {
    resetScriptForm();
  });
}

if (scriptsStartRecording) {
  scriptsStartRecording.addEventListener('click', () => {
    handleStartRecording();
  });
}

if (recordingAddNote) {
  recordingAddNote.addEventListener('click', () => {
    handleAddRecordingNote();
  });
}

if (recordingStop) {
  recordingStop.addEventListener('click', () => {
    handleStopRecording();
  });
}

if (recordingSubmit) {
  recordingSubmit.addEventListener('click', () => {
    handleCreateWebToolFromRecording();
  });
}

updateRecordingPanel();

setInterval(checkConnection, 5000);
