/**
 * Todo List 網頁應用主程式（純 ES6+ JavaScript）
 * 功能涵蓋：新增待辦（支援未完成／辦理中／已完成初始狀態）、狀態切換、刪除、
 * 全部/未完成/辦理中/已完成篩選、localStorage 資料持久化，
 * 以及單次授權連續聆聽之 Web Speech API 語音新增／刪除
 */
(() => {
  'use strict';

  /** localStorage 儲存鍵名 */
  const STORAGE_KEY = 'todo_list_app_v1';

  /** 支援的三種待辦事項狀態與顯示標籤 */
  const STATUS_OPTIONS = [
    { value: 'pending', label: '未完成' },
    { value: 'in-progress', label: '辦理中' },
    { value: 'completed', label: '已完成' },
  ];

  const STATUS_LABELS = {
    pending: '未完成',
    'in-progress': '辦理中',
    completed: '已完成',
  };

  const VALID_STATUSES = new Set(STATUS_OPTIONS.map(({ value }) => value));

  /** 語音辨識錯誤代碼對應之繁體中文提示 */
  const VOICE_ERROR_MESSAGES = {
    'not-allowed': '未取得麥克風使用權限，請在瀏覽器設定中允許存取麥克風。',
    'service-not-allowed': '瀏覽器拒絕了語音辨識服務，請檢查隱私與麥克風權限設定。',
    'no-speech': '一段時間未偵測到語音，語音模式已自動關閉。',
    'audio-capture': '找不到可用的麥克風裝置，請確認音訊輸入設定。',
    network: '語音辨識服務連線失敗，請確認網路狀態或使用 Chrome／Safari 後再試。',
    'language-not-supported': '目前瀏覽器不支援繁體中文（zh-TW）語音辨識。',
    'bad-grammar': '語音辨識語法設定異常，請重新啟動語音模式。',
    aborted: '',
  };

  /** 各篩選模式對應的空狀態提示文案 */
  const EMPTY_MESSAGES = {
    all: {
      title: '目前還沒有待辦事項',
      desc: '在上方輸入框寫下今天想完成的事情吧！',
    },
    pending: {
      title: '目前沒有未完成的事項',
      desc: '所有事項都已進入辦理中或完成狀態。',
    },
    'in-progress': {
      title: '目前沒有辦理中的事項',
      desc: '新增事項時可選擇「辦理中」，或直接切換既有項目的狀態。',
    },
    completed: {
      title: '目前還沒有已完成的事項',
      desc: '完成待辦事項並打勾或選為「已完成」後，就會顯示在這裡。',
    },
  };

  /** 應用程式單一資料來源狀態 */
  const state = {
    todos: [],
    filter: 'all', // 'all' | 'pending' | 'in-progress' | 'completed'
    voiceActive: false, // 是否處於連續語音指令模式
  };

  /** 重複使用的單一 SpeechRecognition 實例與去重索引 */
  let recognitionInstance = null;
  let lastProcessedResultIndex = -1;

  /** 快取常用 DOM 元素參照 */
  const elements = {
    currentDate: document.getElementById('current-date'),
    headerSummary: document.getElementById('header-summary'),
    form: document.getElementById('todo-form'),
    input: document.getElementById('todo-input'),
    statusRadios: document.querySelectorAll('input[name="todo-status"]'),
    voiceToggleBtn: document.getElementById('voice-toggle-btn'),
    voiceBtnLabel: document.getElementById('voice-btn-label'),
    voiceOriginTip: document.getElementById('voice-origin-tip'),
    voiceStatus: document.getElementById('voice-status'),
    voiceStatusText: document.getElementById('voice-status-text'),
    feedback: document.getElementById('form-feedback'),
    filterButtons: document.querySelectorAll('.filter-btn'),
    countAll: document.getElementById('count-all'),
    countPending: document.getElementById('count-pending'),
    countInProgress: document.getElementById('count-in-progress'),
    countCompleted: document.getElementById('count-completed'),
    list: document.getElementById('todo-list'),
    emptyState: document.getElementById('empty-state'),
    emptyTitle: document.getElementById('empty-state-title'),
    emptyDesc: document.getElementById('empty-state-desc'),
    remainingCount: document.getElementById('remaining-count'),
    clearCompletedBtn: document.getElementById('clear-completed-btn'),
  };

  /**
   * 取得瀏覽器原生的 SpeechRecognition 建構函式（相容 webkit 前綴）
   * @returns {typeof SpeechRecognition | null}
   */
  const getSpeechRecognitionAPI = () =>
    window.SpeechRecognition || window.webkitSpeechRecognition || null;

  /**
   * 產生唯一識別碼（優先使用現代 crypto.randomUUID，並提供降級方案）
   * @returns {string}
   */
  const createId = () => {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return crypto.randomUUID();
    }
    return `todo-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
  };

  /**
   * 正規化單筆狀態值（向下相容僅有 completed 布林值的舊資料）
   * @param {string | undefined} rawStatus
   * @param {boolean | undefined} rawCompleted
   * @returns {'pending' | 'in-progress' | 'completed'}
   */
  const resolveStatus = (rawStatus, rawCompleted = false) => {
    if (VALID_STATUSES.has(rawStatus)) {
      return rawStatus;
    }
    return rawCompleted ? 'completed' : 'pending';
  };

  /**
   * 取得新增表單目前選取的初始狀態
   * @returns {'pending' | 'in-progress' | 'completed'}
   */
  const getSelectedNewStatus = () => {
    for (const radio of elements.statusRadios) {
      if (radio.checked && VALID_STATUSES.has(radio.value)) {
        return radio.value;
      }
    }
    return 'pending';
  };

  /**
   * 設定新增表單的初始狀態選項（支援語音切換表單狀態）
   * @param {'pending' | 'in-progress' | 'completed'} nextStatus
   */
  const setSelectedNewStatus = (nextStatus) => {
    if (!VALID_STATUSES.has(nextStatus)) return;
    elements.statusRadios.forEach((radio) => {
      radio.checked = radio.value === nextStatus;
    });
  };

  /**
   * 從 localStorage 讀取並驗證待辦事項資料（自動相容舊版格式）
   * @returns {Array<{id: string, text: string, status: string, completed: boolean, createdAt: number}>}
   */
  const loadTodos = () => {
    try {
      const raw = window.localStorage.getItem(STORAGE_KEY);
      if (!raw) return [];

      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) return [];

      return parsed
        .filter((item) => item && typeof item.text === 'string' && item.text.trim().length > 0)
        .map((item) => {
          const status = resolveStatus(item.status, Boolean(item.completed));
          return {
            id: typeof item.id === 'string' ? item.id : createId(),
            text: item.text.trim(),
            status,
            completed: status === 'completed',
            createdAt: typeof item.createdAt === 'number' ? item.createdAt : Date.now(),
          };
        });
    } catch (error) {
      console.warn('讀取 localStorage 失敗，將以空清單啟動：', error);
      return [];
    }
  };

  /**
   * 將目前待辦事項陣列寫入 localStorage
   * @param {Array} todos
   */
  const saveTodos = (todos) => {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(todos));
    } catch (error) {
      console.warn('寫入 localStorage 失敗：', error);
      showFeedback('無法儲存至瀏覽器本機空間，請檢查儲存設定。', 'error');
    }
  };

  /**
   * 顯示或清除表單與操作回饋訊息
   * @param {string} message 回饋文案（傳入空字串即清除）
   * @param {'error' | 'success'} [type='error'] 提示類型
   */
  const showFeedback = (message = '', type = 'error') => {
    elements.feedback.textContent = message;
    elements.feedback.classList.toggle('is-success', Boolean(message) && type === 'success');
    elements.input.classList.toggle('is-invalid', Boolean(message) && type === 'error');
  };

  /**
   * 依目前篩選條件回傳對應的待辦事項清單
   * @returns {Array}
   */
  const getFilteredTodos = () => {
    if (state.filter === 'all') {
      return state.todos;
    }
    return state.todos.filter(({ status }) => status === state.filter);
  };

  /**
   * 新增一筆待辦事項（支援指定未完成／辦理中／已完成初始狀態）
   * @param {string} rawText 使用者輸入或語音辨識的原始文字
   * @param {{ fromVoice?: boolean, status?: 'pending' | 'in-progress' | 'completed' }} [options]
   * @returns {boolean} 是否新增成功
   */
  const addTodo = (rawText, { fromVoice = false, status } = {}) => {
    const text = rawText.trim();
    if (!text) {
      showFeedback('請輸入待辦事項內容後再新增。', 'error');
      if (!fromVoice) {
        elements.input.focus();
      }
      return false;
    }

    const resolvedStatus = resolveStatus(status ?? getSelectedNewStatus());
    const newTodo = {
      id: createId(),
      text,
      status: resolvedStatus,
      completed: resolvedStatus === 'completed',
      createdAt: Date.now(),
    };

    // 新增項目排在最上方，方便使用者立即確認
    state.todos = [newTodo, ...state.todos];
    saveTodos(state.todos);

    // 若目前篩選分頁不包含剛新增的狀態，自動切回「全部」避免找不到項目
    if (state.filter !== 'all' && state.filter !== resolvedStatus) {
      state.filter = 'all';
    }

    elements.input.value = '';
    if (fromVoice) {
      const statusLabel = STATUS_LABELS[resolvedStatus];
      showFeedback(`已透過語音新增（${statusLabel}）：「${text}」`, 'success');
    } else {
      showFeedback('', 'error');
    }

    render();
    if (!fromVoice) {
      elements.input.focus();
    }
    return true;
  };

  /**
   * 更新指定待辦事項的狀態（未完成／辦理中／已完成）
   * @param {string} id
   * @param {'pending' | 'in-progress' | 'completed'} nextStatus
   */
  const updateTodoStatus = (id, nextStatus) => {
    if (!VALID_STATUSES.has(nextStatus)) return;

    state.todos = state.todos.map((todo) =>
      todo.id === id
        ? { ...todo, status: nextStatus, completed: nextStatus === 'completed' }
        : todo
    );
    saveTodos(state.todos);
    render();
  };

  /**
   * 切換指定待辦事項的完成／未完成狀態（勾選框快速操作）
   * @param {string} id
   */
  const toggleTodo = (id) => {
    const target = state.todos.find((todo) => todo.id === id);
    if (!target) return;

    const nextStatus = target.status === 'completed' ? 'pending' : 'completed';
    updateTodoStatus(id, nextStatus);
  };

  /**
   * 刪除指定待辦事項
   * @param {string} id
   */
  const deleteTodo = (id) => {
    state.todos = state.todos.filter((todo) => todo.id !== id);
    saveTodos(state.todos);
    render();
  };

  /**
   * 切換清單篩選條件
   * @param {'all' | 'pending' | 'in-progress' | 'completed'} nextFilter
   */
  const setFilter = (nextFilter) => {
    if (!['all', 'pending', 'in-progress', 'completed'].includes(nextFilter)) return;
    if (state.filter === nextFilter) return;

    state.filter = nextFilter;
    render();
  };

  /**
   * 一鍵清除所有已完成項目
   * @returns {number} 實際清除的筆數
   */
  const clearCompleted = () => {
    const completedCount = state.todos.filter(({ status }) => status === 'completed').length;
    if (completedCount === 0) return 0;

    state.todos = state.todos.filter(({ status }) => status !== 'completed');
    saveTodos(state.todos);
    render();
    return completedCount;
  };

  /* ========================================================================
     單次授權連續語音指令模組（Web Speech API - continuous 模式）
     ======================================================================== */

  /**
   * 清理語音辨識結果前後空白與常見句尾標點
   * @param {string} text
   * @returns {string}
   */
  const normalizeSpeechText = (text) =>
    text.trim().replace(/[。！？.!?，,、]+$/u, '').trim();

  /**
   * 正規化比對用字串（移除空白與標點並轉小寫，提升語音比對寬容度）
   * @param {string} text
   * @returns {string}
   */
  const normalizeForMatch = (text) =>
    text
      .toLowerCase()
      .replace(/[\s「」『』"'.,!?，。！？、：:；;（）()\-_]/gu, '');

  /**
   * 將語音中的中文或阿拉伯序號（例如「第一項」、「第 2 筆」、「第十二個」）轉換為 1-based 整數
   * @param {string} text
   * @returns {number | null}
   */
  const parseOrdinalIndex = (text) => {
    const arabicMatch = text.match(/^第?\s*(\d+)\s*(?:項|筆|個|條)?$/u);
    if (arabicMatch) {
      const value = Number.parseInt(arabicMatch[1], 10);
      return value > 0 ? value : null;
    }

    const chineseMatch = text.match(/^第\s*([一二兩三四五六七八九十]+)\s*(?:項|筆|個|條)?$/u);
    if (!chineseMatch) return null;

    const digitMap = {
      一: 1,
      二: 2,
      兩: 2,
      三: 3,
      四: 4,
      五: 5,
      六: 6,
      七: 7,
      八: 8,
      九: 9,
    };

    const rawNum = chineseMatch[1];
    if (rawNum === '十') return 10;

    if (rawNum.includes('十')) {
      const [tensPart, onesPart] = rawNum.split('十');
      const tens = tensPart ? digitMap[tensPart] : 1;
      const ones = onesPart ? digitMap[onesPart] : 0;
      if (tens === undefined || ones === undefined) return null;
      return tens * 10 + ones;
    }

    return digitMap[rawNum] ?? null;
  };

  /**
   * 判斷是否為「清空全部已完成事項」的自然口語指令
   * @param {string} text
   * @returns {boolean}
   */
  const isClearCompletedCommand = (text) => {
    const verbFirstPattern =
      /^(?:請幫我|幫我|請)?(?:刪除|刪掉|移除|清除|清空|清掉|清理|去掉)[\s，,：:]*(?:全部|所有)?(?:的)?\s*(?:(?:已經?)?完成|做完|已?打勾)(?:了)?(?:的)?(?:全部|所有)?(?:待辦事項|待辦|事項|項目|任務|東西)?$/u;

    const baPattern =
      /^(?:請幫我|幫我|請)?(?:把|將)\s*(?:全部|所有)?(?:的)?\s*(?:(?:已經?)?完成|做完|已?打勾)(?:了)?(?:的)?(?:全部|所有)?(?:待辦事項|待辦|事項|項目|任務|東西)?(?:都|全部|通通)?\s*(?:刪除|刪掉|移除|清除|清空|清掉|清理|去掉)$/u;

    return verbFirstPattern.test(text) || baPattern.test(text);
  };

  /**
   * 將語音狀態關鍵字（含常見同義詞）轉換為內部狀態代碼
   * @param {string} rawKeyword
   * @returns {'all' | 'pending' | 'in-progress' | 'completed' | null}
   */
  const mapVoiceStatusKeyword = (rawKeyword) => {
    const keyword = rawKeyword.trim();
    if (['全部', '所有'].includes(keyword)) return 'all';
    if (['未完成', '取消完成', '待辦'].includes(keyword)) return 'pending';
    if (['辦理中', '處理中', '進行中'].includes(keyword)) return 'in-progress';
    if (['已完成', '完成', '做完', '打勾'].includes(keyword)) return 'completed';
    return null;
  };

  /**
   * 依序號或關鍵字在清單中尋找目標待辦事項（供語音刪除與語音切換狀態共用）
   * @param {string} target 目標描述（序號或項目關鍵字）
   * @param {{ onlyCompleted?: boolean }} [options]
   * @returns {{ todo: object | null, ordinal: number | null, errorMessage: string }}
   */
  const findTodoByVoiceTarget = (target, { onlyCompleted = false } = {}) => {
    const primaryList = onlyCompleted
      ? state.todos.filter(({ status }) => status === 'completed')
      : getFilteredTodos();
    const fallbackList = onlyCompleted ? primaryList : state.todos;

    if (fallbackList.length === 0) {
      return {
        todo: null,
        ordinal: null,
        errorMessage: onlyCompleted
          ? '目前沒有已完成的事項可操作。'
          : '目前清單中沒有可操作的待辦事項。',
      };
    }

    const ordinal = parseOrdinalIndex(target);
    if (ordinal !== null) {
      const targetTodo = primaryList[ordinal - 1] ?? null;
      return {
        todo: targetTodo,
        ordinal,
        errorMessage: targetTodo
          ? ''
          : onlyCompleted
            ? `已完成清單中沒有第 ${ordinal} 項待辦事項。`
            : `目前畫面中沒有第 ${ordinal} 項待辦事項。`,
      };
    }

    const query = normalizeForMatch(target);
    if (!query) {
      return {
        todo: null,
        ordinal: null,
        errorMessage: '無法辨識目標項目名稱，請再試一次。',
      };
    }

    const findMatch = (list) =>
      list.find((todo) => normalizeForMatch(todo.text) === query) ||
      list.find((todo) => {
        const candidate = normalizeForMatch(todo.text);
        return candidate.includes(query) || query.includes(candidate);
      });

    const matchedTodo = findMatch(primaryList) || findMatch(fallbackList) || null;
    return {
      todo: matchedTodo,
      ordinal: null,
      errorMessage: matchedTodo
        ? ''
        : onlyCompleted
          ? `在已完成清單中找不到符合「${target}」的待辦事項。`
          : `找不到符合「${target}」的待辦事項。`,
    };
  };

  /**
   * 依目標字串在指定清單中刪除單一項目（支援序號與關鍵字比對）
   * @param {string} target 目標項目描述
   * @param {{ onlyCompleted?: boolean }} [options] 是否僅限於已完成清單中尋找
   */
  const deleteTodoByVoiceTarget = (target, { onlyCompleted = false } = {}) => {
    const { todo, ordinal, errorMessage } = findTodoByVoiceTarget(target, { onlyCompleted });
    if (!todo) {
      showFeedback(errorMessage, 'error');
      return;
    }

    deleteTodo(todo.id);
    if (ordinal !== null) {
      showFeedback(
        onlyCompleted
          ? `已透過語音刪除已完成第 ${ordinal} 項：「${todo.text}」`
          : `已透過語音刪除第 ${ordinal} 項：「${todo.text}」`,
        'success'
      );
      return;
    }
    showFeedback(`已透過語音刪除：「${todo.text}」`, 'success');
  };

  /**
   * 透過語音將指定待辦事項更新為「未完成／辦理中／已完成」
   * @param {string} target 目標項目名稱或序號
   * @param {'pending' | 'in-progress' | 'completed'} nextStatus 目標狀態
   * @returns {boolean} 是否成功找到並更新
   */
  const updateTodoStatusByVoice = (target, nextStatus) => {
    const { todo, ordinal, errorMessage } = findTodoByVoiceTarget(target);
    if (!todo) {
      showFeedback(errorMessage, 'error');
      return false;
    }

    updateTodoStatus(todo.id, nextStatus);
    const statusLabel = STATUS_LABELS[nextStatus];
    if (ordinal !== null) {
      showFeedback(
        `已透過語音將第 ${ordinal} 項「${todo.text}」改為「${statusLabel}」。`,
        'success'
      );
      return true;
    }

    showFeedback(`已透過語音將「${todo.text}」改為「${statusLabel}」。`, 'success');
    return true;
  };

  /**
   * 透過語音切換篩選分頁（全部／未完成／辦理中／已完成）
   * @param {'all' | 'pending' | 'in-progress' | 'completed'} nextFilter
   */
  const applyVoiceFilter = (nextFilter) => {
    const labels = {
      all: '全部',
      ...STATUS_LABELS,
    };
    state.filter = nextFilter;
    render();
    const visibleCount = getFilteredTodos().length;
    showFeedback(`已透過語音切換顯示：「${labels[nextFilter]}」（共 ${visibleCount} 項）。`, 'success');
  };

  /**
   * 執行語音刪除目標解析與移除（支援關鍵字、序號與清除已完成）
   * @param {string} target 已去除刪除前綴後的目標描述
   */
  const executeVoiceDelete = (target) => {
    if (!target) {
      showFeedback('請說出要刪除的項目名稱或編號，例如「刪除 買牛奶」或「刪除已完成的事項」。', 'error');
      return;
    }

    if (isClearCompletedCommand(`刪除${target}`)) {
      const removedCount = clearCompleted();
      if (removedCount > 0) {
        showFeedback(`已透過語音刪除 ${removedCount} 項已完成事項。`, 'success');
      } else {
        showFeedback('目前沒有已完成的事項可刪除。', 'error');
      }
      return;
    }

    const specificCompletedMatch = target.match(
      /^(?:(?:已經?)?完成|做完|已?打勾)(?:了)?的\s*(.+)$/u
    );
    if (specificCompletedMatch) {
      deleteTodoByVoiceTarget(specificCompletedMatch[1].trim(), { onlyCompleted: true });
      return;
    }

    deleteTodoByVoiceTarget(target);
  };

  /**
   * 從語音新增文字中解析是否明確指定「辦理中／已完成／未完成」前綴
   * @param {string} content
   * @returns {{ text: string, status?: 'pending' | 'in-progress' | 'completed' }}
   */
  const parseVoiceAddStatus = (content) => {
    const statusPrefixMatch = content.match(
      /^(辦理中|處理中|進行中|已完成|未完成)(?:的)?(?:待辦事項|待辦|事項)?[\s，,：:]+(.+)$/u
    );
    if (!statusPrefixMatch) {
      return { text: content };
    }

    const mapped = mapVoiceStatusKeyword(statusPrefixMatch[1]);
    return {
      status: VALID_STATUSES.has(mapped) ? mapped : undefined,
      text: statusPrefixMatch[2].trim(),
    };
  };

  /**
   * 解析語音「變更既有待辦狀態」指令（支援把字句、動賓句與前後順序）
   * @param {string} cleaned
   * @returns {{ target: string, status: 'pending' | 'in-progress' | 'completed', fallbackToAdd?: boolean } | null}
   */
  const parseVoiceStatusChange = (cleaned) => {
    // 1. 「把／將 X 改為／設為／標記為／移到／變成 Y」
    const baExplicitMatch = cleaned.match(
      /^(?:請幫我|幫我|請)?(?:把|將)\s*(.+?)\s*(?:的狀態)?(?:改為|改成|改回|設為|設成|標記為|標示為|標為|移到|移至|切換為|切換成|切到|變成|變為|列為|歸類為)\s*(未完成|辦理中|處理中|進行中|已完成|完成)$/u
    );
    if (baExplicitMatch) {
      const status = mapVoiceStatusKeyword(baExplicitMatch[2]);
      if (VALID_STATUSES.has(status)) {
        return { target: baExplicitMatch[1].trim(), status };
      }
    }

    // 2. 「把／將 X 完成／做完／打勾／取消完成／未完成／辦理中」
    const baShortMatch = cleaned.match(
      /^(?:請幫我|幫我|請)?(?:把|將)\s*(.+?)\s*(?:標記|標示|設)?(?:為)?\s*(已完成|完成|做完|打勾|取消完成|未完成|辦理中|處理中|進行中)$/u
    );
    if (baShortMatch) {
      const status = mapVoiceStatusKeyword(baShortMatch[2]);
      if (VALID_STATUSES.has(status)) {
        return { target: baShortMatch[1].trim(), status };
      }
    }

    // 3. 「標記／設定／修改 X 為 Y」
    const verbAssignMatch = cleaned.match(
      /^(?:請幫我|幫我|請)?(?:標記|標示|設定|設置|修改|變更|更改)\s*(.+?)\s*(?:的狀態)?(?:為|成|到)\s*(未完成|辦理中|處理中|進行中|已完成|完成)$/u
    );
    if (verbAssignMatch) {
      const status = mapVoiceStatusKeyword(verbAssignMatch[2]);
      if (VALID_STATUSES.has(status)) {
        return { target: verbAssignMatch[1].trim(), status };
      }
    }

    // 4. 快捷動作前綴：「開始辦理 X」、「改為辦理中 X」、「取消完成 X」、「改回未完成 X」
    const quickActionMatch = cleaned.match(
      /^(?:請幫我|幫我|請)?(開始辦理|改為辦理中|設為辦理中|取消完成|改回未完成|標記完成|標記為已完成)[\s，,：:]*(.+)$/u
    );
    if (quickActionMatch) {
      const action = quickActionMatch[1];
      const status = action.includes('辦理')
        ? 'in-progress'
        : action.includes('取消') || action.includes('未完成')
          ? 'pending'
          : 'completed';
      return { target: quickActionMatch[2].trim(), status };
    }

    // 5. 項目在前、狀態在後：「寫報告改為辦理中」、「買牛奶 辦理中」、「第一項已完成」
    const suffixExplicitMatch = cleaned.match(
      /^(.+?)\s*(?:的狀態)?(?:改為|改成|改回|設為|設成|標記為|標示為|標為|移到|移至|切換為|切換成|切到|變成|變為)\s*(未完成|辦理中|處理中|進行中|已完成|完成)$/u
    );
    if (suffixExplicitMatch) {
      const status = mapVoiceStatusKeyword(suffixExplicitMatch[2]);
      if (VALID_STATUSES.has(status)) {
        return { target: suffixExplicitMatch[1].trim(), status };
      }
    }

    const suffixSpaceMatch = cleaned.match(
      /^(.+?)[\s，,：:]+(未完成|辦理中|處理中|進行中|已完成)$/u
    );
    if (suffixSpaceMatch) {
      const status = mapVoiceStatusKeyword(suffixSpaceMatch[2]);
      if (VALID_STATUSES.has(status)) {
        return { target: suffixSpaceMatch[1].trim(), status };
      }
    }

    const ordinalSuffixMatch = cleaned.match(
      /^(第?\s*(?:\d+|[一二兩三四五六七八九十]+)\s*(?:項|筆|個|條))\s*(未完成|辦理中|處理中|進行中|已完成|完成)$/u
    );
    if (ordinalSuffixMatch) {
      const status = mapVoiceStatusKeyword(ordinalSuffixMatch[2]);
      if (VALID_STATUSES.has(status)) {
        return { target: ordinalSuffixMatch[1].trim(), status };
      }
    }

    // 6. 「完成 X」：僅在 X 對應清單中既有項目時改為已完成，否則回退為新增（避免誤攔「完成專案報告」）
    const completePrefixMatch = cleaned.match(/^(?:請幫我|幫我|請)?(?:完成|做完|打勾)[\s，,：:]*(.+)$/u);
    if (completePrefixMatch) {
      return {
        target: completePrefixMatch[1].trim(),
        status: 'completed',
        fallbackToAdd: true,
      };
    }

    return null;
  };

  /**
   * 統一解析單次語音語句並分派至停止、新增、刪除、篩選或狀態切換（執行後維持連續聆聽）
   * @param {string} rawTranscript
   */
  const handleVoiceCommand = (rawTranscript) => {
    const cleaned = normalizeSpeechText(rawTranscript);
    if (!cleaned) return;

    // 1. 免手動關閉語音指令
    if (/^(?:請)?(?:停止|關閉|結束)(?:語音|聆聽|錄音|語音模式)$/u.test(cleaned)) {
      stopVoiceMode('已透過語音關閉語音模式。', 'success');
      return;
    }

    // 2. 明確新增前綴（優先於刪除與狀態判斷，例如「新增 刪除舊資料」、「新增 辦理中 寫報告」）
    const explicitAddMatch =
      cleaned.match(/^(?:請幫我|幫我)?(?:新增|加入|建立|記下|提醒我)(?:待辦(?:事項)?)?[\s，,：:]+(.+)$/u) ||
      cleaned.match(/^(?:請幫我|幫我)(?:新增|加入|建立|記下)(?:待辦(?:事項)?)?(.+)$/u);
    if (explicitAddMatch) {
      const { text, status } = parseVoiceAddStatus(explicitAddMatch[1].trim());
      addTodo(text, { fromVoice: true, status });
      return;
    }

    // 3. 清空全部已完成事項（支援多種自然口語）
    if (isClearCompletedCommand(cleaned)) {
      executeVoiceDelete('已完成');
      return;
    }

    // 4. 刪除指令（例如「刪除 買牛奶」、「刪掉第一項」、「移除已完成的買牛奶」）
    const deleteMatch = cleaned.match(
      /^(?:請幫我|幫我|請)?(?:刪除|刪掉|移除|清除|清掉|去掉|取消)[\s，,：:]*(.*)$/u
    );
    if (deleteMatch && !/^(?:請幫我|幫我|請)?取消完成/u.test(cleaned)) {
      executeVoiceDelete(deleteMatch[1].trim());
      return;
    }

    // 5. 「把 X 刪掉／刪除」句型
    const baDeleteMatch = cleaned.match(
      /^(?:請幫我|幫我|請)?(?:把|將)\s*(.+?)\s*(?:刪除|刪掉|移除|清除|清掉|去掉)$/u
    );
    if (baDeleteMatch) {
      executeVoiceDelete(baDeleteMatch[1].trim());
      return;
    }

    // 6. 切換新增表單的預設狀態選項（例如「狀態選辦理中」、「新增狀態設為已完成」）
    const formStatusMatch = cleaned.match(
      /^(?:請幫我|幫我|請)?(?:新增狀態|狀態選項|預設狀態|狀態)(?:選項)?(?:選|選擇|改為|改成|設為|設成|切換為|切到)\s*(未完成|辦理中|處理中|進行中|已完成)$/u
    );
    if (formStatusMatch) {
      const nextStatus = mapVoiceStatusKeyword(formStatusMatch[1]);
      if (VALID_STATUSES.has(nextStatus)) {
        setSelectedNewStatus(nextStatus);
        showFeedback(`已透過語音將新增狀態選項設為「${STATUS_LABELS[nextStatus]}」。`, 'success');
        return;
      }
    }

    // 7. 切換篩選分頁（例如「辦理中」、「顯示未完成」、「切換到已完成」、「查看全部」）
    const filterCommandMatch =
      cleaned.match(
        /^(?:請幫我|幫我|請)?(?:顯示|查看|看|篩選|過濾|切換到|切換至|切到|轉到)\s*(全部|所有|未完成|辦理中|處理中|進行中|已完成)(?:的)?(?:待辦事項|待辦|事項|項目|清單)?$/u
      ) ||
      cleaned.match(/^(全部|未完成|辦理中|處理中|進行中|已完成)$/u);
    if (filterCommandMatch) {
      const nextFilter = mapVoiceStatusKeyword(filterCommandMatch[1]);
      if (nextFilter) {
        applyVoiceFilter(nextFilter);
        return;
      }
    }

    // 8. 變更既有待辦事項的狀態（未完成／辦理中／已完成）
    const statusChange = parseVoiceStatusChange(cleaned);
    if (statusChange) {
      if (statusChange.fallbackToAdd) {
        const { todo } = findTodoByVoiceTarget(statusChange.target);
        if (todo) {
          updateTodoStatusByVoice(statusChange.target, statusChange.status);
          return;
        }
      } else {
        updateTodoStatusByVoice(statusChange.target, statusChange.status);
        return;
      }
    }

    // 9. 「辦理中 寫報告」／「已完成 買牛奶」：若已有對應項目則更新其狀態，否則直接新增該狀態事項
    const { text, status } = parseVoiceAddStatus(cleaned);
    if (status) {
      const isOrdinal = parseOrdinalIndex(text) !== null;
      const { todo } = findTodoByVoiceTarget(text);
      if (isOrdinal || todo) {
        updateTodoStatusByVoice(text, status);
        return;
      }
    }

    // 10. 無特定指令前綴時，預設直接新增待辦事項
    addTodo(text, { fromVoice: true, status });
  };

  /**
   * 更新單一連續語音按鈕、本機協議提示與即時聆聽狀態列
   * @param {string} [interimText=''] 說話過程中的即時辨識文字
   */
  const renderVoiceUI = (interimText = '') => {
    const isSupported = Boolean(getSpeechRecognitionAPI());
    const isListening = state.voiceActive;

    elements.voiceToggleBtn.disabled = !isSupported;
    elements.voiceToggleBtn.classList.toggle('is-listening', isListening);
    elements.voiceToggleBtn.setAttribute('aria-pressed', String(isListening));
    elements.voiceBtnLabel.textContent = isListening
      ? '停止語音模式（持續聆聽中）'
      : '開啟語音模式（連續新增／刪除）';

    if (!isSupported) {
      elements.voiceToggleBtn.title = '此瀏覽器不支援語音辨識功能';
    }

    if (elements.voiceOriginTip) {
      elements.voiceOriginTip.hidden = window.location?.protocol !== 'file:';
    }

    if (!isListening) {
      elements.voiceStatus.hidden = true;
      elements.voiceStatusText.textContent = '';
      return;
    }

    elements.voiceStatus.hidden = false;
    elements.voiceStatusText.textContent = interimText
      ? `辨識中：「${interimText}」`
      : '持續聆聽中…可直接連續說出新增或「刪除 …」指令';
  };

  /**
   * 停止連續語音模式並釋放麥克風
   * @param {string} [feedbackMessage=''] 停止後顯示的提示訊息
   * @param {'error' | 'success'} [feedbackType='error'] 提示類型
   */
  const stopVoiceMode = (feedbackMessage = '', feedbackType = 'error') => {
    state.voiceActive = false;
    lastProcessedResultIndex = -1;

    if (recognitionInstance) {
      try {
        recognitionInstance.stop();
      } catch {
        // 忽略尚未啟動或已停止時的例外
      }
    }

    renderVoiceUI();
    if (feedbackMessage) {
      showFeedback(feedbackMessage, feedbackType);
    }
  };

  /**
   * 初始化並回傳重複使用的單一 SpeechRecognition 實例（啟用 continuous 連續聆聽，不自動重啟以避免麥克風閃爍）
   * @returns {SpeechRecognition | null}
   */
  const ensureRecognitionInstance = () => {
    if (recognitionInstance) return recognitionInstance;

    const SpeechRecognitionAPI = getSpeechRecognitionAPI();
    if (!SpeechRecognitionAPI) return null;

    const recognition = new SpeechRecognitionAPI();
    recognition.lang = 'zh-TW';
    recognition.continuous = true;
    recognition.interimResults = true;
    recognition.maxAlternatives = 1;

    recognition.onstart = () => {
      lastProcessedResultIndex = -1;
      if (state.voiceActive) {
        renderVoiceUI();
      }
    };

    recognition.onresult = (event) => {
      if (!state.voiceActive) return;

      let interimTranscript = '';
      const finalTranscripts = [];

      for (let i = event.resultIndex; i < event.results.length; i += 1) {
        const result = event.results[i];
        const transcript = result[0]?.transcript ?? '';
        if (result.isFinal) {
          if (i > lastProcessedResultIndex) {
            lastProcessedResultIndex = i;
            finalTranscripts.push(transcript);
          }
        } else {
          interimTranscript += transcript;
        }
      }

      if (finalTranscripts.length > 0) {
        finalTranscripts.forEach((utterance) => {
          if (state.voiceActive) {
            handleVoiceCommand(utterance);
          }
        });
      }

      if (state.voiceActive) {
        renderVoiceUI(interimTranscript.trim());
      }
    };

    recognition.onerror = (event) => {
      if (!state.voiceActive) return;

      const message =
        VOICE_ERROR_MESSAGES[event.error] ?? `語音辨識發生錯誤（${event.error}），請稍後再試。`;

      stopVoiceMode(message, 'error');
    };

    recognition.onend = () => {
      if (!state.voiceActive) return;

      state.voiceActive = false;
      lastProcessedResultIndex = -1;
      renderVoiceUI();
      if (!elements.feedback.textContent) {
        showFeedback('語音模式已自動關閉，點擊「開啟語音模式」即可再次使用。', 'error');
      }
    };

    recognitionInstance = recognition;
    return recognitionInstance;
  };

  /**
   * 切換單一連續語音模式的開啟與關閉
   */
  const toggleVoiceMode = () => {
    const recognition = ensureRecognitionInstance();
    if (!recognition) {
      showFeedback('此瀏覽器不支援語音輸入功能，建議使用 Chrome、Edge 或 Safari。', 'error');
      return;
    }

    if (state.voiceActive) {
      stopVoiceMode();
      return;
    }

    state.voiceActive = true;
    lastProcessedResultIndex = -1;
    showFeedback('');
    renderVoiceUI();

    try {
      recognition.start();
    } catch (error) {
      console.warn('無法啟動語音辨識：', error);
      stopVoiceMode('無法啟動麥克風語音辨識，請確認瀏覽器權限後再試。', 'error');
    }
  };

  /**
   * 建立單筆待辦事項的 DOM 元素（含快速完成核取方塊、三狀態下拉選單與刪除按鈕）
   * @param {{id: string, text: string, status: 'pending' | 'in-progress' | 'completed'}} todo
   * @returns {HTMLLIElement}
   */
  const createTodoElement = ({ id, text, status }) => {
    const isCompleted = status === 'completed';
    const li = document.createElement('li');
    li.className = `todo-item${status === 'in-progress' ? ' is-in-progress' : ''}${isCompleted ? ' is-completed' : ''}`;
    li.dataset.id = id;

    // 勾選區（點擊勾選框或文字都能快速切換完成／未完成）
    const label = document.createElement('label');
    label.className = 'todo-toggle-label';

    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.className = 'todo-checkbox';
    checkbox.checked = isCompleted;
    checkbox.setAttribute('aria-label', `標記「${text}」為${isCompleted ? '未完成' : '已完成'}`);

    const textSpan = document.createElement('span');
    textSpan.className = 'todo-text';
    textSpan.textContent = text;

    label.append(checkbox, textSpan);

    // 右側操作區：三狀態切換選單（未完成／辦理中／已完成）＋ 刪除按鈕
    const actions = document.createElement('div');
    actions.className = 'todo-actions';

    const statusSelect = document.createElement('select');
    statusSelect.className = 'todo-status-select';
    statusSelect.dataset.status = status;
    statusSelect.setAttribute('aria-label', `變更「${text}」的狀態`);

    STATUS_OPTIONS.forEach(({ value, label: optionLabel }) => {
      const option = document.createElement('option');
      option.value = value;
      option.textContent = optionLabel;
      option.selected = value === status;
      statusSelect.appendChild(option);
    });

    const deleteBtn = document.createElement('button');
    deleteBtn.type = 'button';
    deleteBtn.className = 'todo-delete-btn';
    deleteBtn.setAttribute('aria-label', `刪除「${text}」`);
    deleteBtn.title = '刪除此項目';
    deleteBtn.innerHTML = `
      <svg viewBox="0 0 20 20" fill="none" aria-hidden="true">
        <path d="M5.5 6.5H14.5M8 6.5V5.25C8 4.83579 8.33579 4.5 8.75 4.5H11.25C11.6642 4.5 12 4.83579 12 5.25V6.5M6.75 6.5L7.35 14.6C7.39 15.11 7.82 15.5 8.33 15.5H11.67C12.18 15.5 12.61 15.11 12.65 14.6L13.25 6.5" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" />
      </svg>
    `;

    actions.append(statusSelect, deleteBtn);
    li.append(label, actions);
    return li;
  };

  /**
   * 根據目前狀態重新渲染整個畫面（篩選列、清單、空狀態與統計資訊）
   */
  const render = () => {
    const totalCount = state.todos.length;
    const pendingCount = state.todos.filter(({ status }) => status === 'pending').length;
    const inProgressCount = state.todos.filter(({ status }) => status === 'in-progress').length;
    const completedCount = state.todos.filter(({ status }) => status === 'completed').length;

    // 1. 更新各篩選按鈕狀態與計數徽章
    elements.countAll.textContent = String(totalCount);
    elements.countPending.textContent = String(pendingCount);
    elements.countInProgress.textContent = String(inProgressCount);
    elements.countCompleted.textContent = String(completedCount);

    elements.filterButtons.forEach((btn) => {
      const isActive = btn.dataset.filter === state.filter;
      btn.classList.toggle('is-active', isActive);
      btn.setAttribute('aria-pressed', String(isActive));
    });

    // 2. 渲染篩選後的待辦清單
    const visibleTodos = getFilteredTodos();
    elements.list.textContent = '';

    if (visibleTodos.length === 0) {
      const { title, desc } = EMPTY_MESSAGES[state.filter];
      elements.emptyTitle.textContent = title;
      elements.emptyDesc.textContent = desc;
      elements.emptyState.hidden = false;
    } else {
      elements.emptyState.hidden = true;
      const fragment = document.createDocumentFragment();
      visibleTodos.forEach((todo) => {
        fragment.appendChild(createTodoElement(todo));
      });
      elements.list.appendChild(fragment);
    }

    // 3. 更新頁首進度摘要與頁尾統計列
    if (totalCount === 0) {
      elements.headerSummary.textContent = '尚無任務';
    } else {
      elements.headerSummary.textContent = `已完成 ${completedCount} / ${totalCount}`;
    }

    elements.remainingCount.textContent = `未完成 ${pendingCount} 項・辦理中 ${inProgressCount} 項`;
    elements.clearCompletedBtn.hidden = completedCount === 0;
  };

  /**
   * 顯示今日中文日期於頁首
   */
  const renderTodayDate = () => {
    const formatter = new Intl.DateTimeFormat('zh-TW', {
      year: 'numeric',
      month: 'long',
      day: 'numeric',
      weekday: 'long',
    });
    elements.currentDate.textContent = formatter.format(new Date());
  };

  /**
   * 綁定所有使用者互動事件
   */
  const bindEvents = () => {
    // 表單送出（按 Enter 或點擊「新增」按鈕皆會觸發，套用目前所選狀態選項）
    elements.form.addEventListener('submit', (event) => {
      event.preventDefault();
      addTodo(elements.input.value);
    });

    // 使用者重新輸入時即時清除舊提示
    elements.input.addEventListener('input', () => {
      if (elements.feedback.textContent) {
        showFeedback('');
      }
    });

    // 單一連續語音模式切換按鈕
    elements.voiceToggleBtn.addEventListener('click', toggleVoiceMode);

    // 篩選按鈕切換
    elements.filterButtons.forEach((btn) => {
      btn.addEventListener('click', () => {
        setFilter(btn.dataset.filter);
      });
    });

    // 使用事件委派處理清單內的「快速勾選完成」與「三狀態下拉切換」
    elements.list.addEventListener('change', (event) => {
      const checkbox = event.target.closest('.todo-checkbox');
      if (checkbox) {
        const item = checkbox.closest('.todo-item');
        if (item?.dataset.id) {
          toggleTodo(item.dataset.id);
        }
        return;
      }

      const statusSelect = event.target.closest('.todo-status-select');
      if (statusSelect) {
        const item = statusSelect.closest('.todo-item');
        if (item?.dataset.id) {
          updateTodoStatus(item.dataset.id, statusSelect.value);
        }
      }
    });

    // 使用事件委派處理清單內的「刪除」
    elements.list.addEventListener('click', (event) => {
      const deleteBtn = event.target.closest('.todo-delete-btn');
      if (!deleteBtn) return;

      const item = deleteBtn.closest('.todo-item');
      if (item?.dataset.id) {
        deleteTodo(item.dataset.id);
      }
    });

    // 清除已完成按鈕
    elements.clearCompletedBtn.addEventListener('click', clearCompleted);

    // 離開或隱藏分頁時自動關閉語音模式，立即釋放系統麥克風
    window.addEventListener?.('pagehide', () => {
      if (state.voiceActive) {
        stopVoiceMode();
      }
    });
  };

  /**
   * 初始化應用程式
   */
  const init = () => {
    state.todos = loadTodos();
    renderTodayDate();
    bindEvents();
    renderVoiceUI();
    render();
  };

  init();
})();
