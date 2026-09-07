(() => {
  'use strict';

  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => Array.from(root.querySelectorAll(selector));
  const DEFAULT_API_ACCOUNT_MODEL = 'gpt-6-astra';
  const state = {
    csrfToken: '',
    username: '',
    status: null,
    config: null,
    savedConfig: null,
    tasks: [],
    taskRevision: 0,
    historyOffset: 0,
    historyLimit: 20,
    historyTotal: 0,
    historyItems: [],
    historyView: 'active',
    historySelection: new Set(),
    historySelectionScope: '',
    historySelectionRequestId: 0,
    historySelectionLoading: false,
    historySelectionProgress: 0,
    historySelectionAll: false,
    historyRequestId: 0,
    detailHistoryItems: [],
    logText: '',
    logEntries: [],
    logFiles: [],
    accounts: [],
    accountSettings: null,
    accountGlobalUsage: null,
    accountCli: null,
    accountStream: null,
    accountTimer: null,
    selectedAccountId: null,
    accountDetailOpen: false,
    accountDetailTab: 'overview',
    legacyAccount: null,
    accountLogText: '',
    accountLogFiles: [],
    accountLimitsDirty: false,
    statusTimer: null,
    statusStream: null,
    activePage: 'overview'
  };

  const pageMeta = {
    overview: ['服务状态', '运行概览'],
    schedule: ['运行规则', '计划参数'],
    tasks: ['内容编排', '任务类型'],
    'api-accounts': ['认证与隔离', 'API 账户'],
    history: ['生成结果', '生成记录'],
    logs: ['诊断信息', '运行日志'],
    account: ['访问安全', '账号设置']
  };

  const phaseLabels = {
    stopped: '已停止',
    starting: '正在启动',
    waiting_window: '等待时间窗',
    waiting_interval: '等待下一轮',
    generating: '正在生成',
    primary_probe: '单进程探测',
    recovery_pool: '并发恢复中',
    recovery_pause: '批次计数重置',
    error_pause: '错误暂停',
    rate_limit_wait: '限流等待',
    rate_limit_pause: '限流暂停',
    winner_pending: '结果待提交',
    client_blocked: '客户端拒绝，继续重试',
    auth_failure: '认证错误，继续重试',
    retry_wait: '继续重试',
    error_wait: '继续重试',
    circuit_open: '认证错误，继续重试',
    policy_stopped: '错误重试中',
    pool_running: '账户池运行中',
    pool_recovering: '账户池恢复中',
    pool_degraded: '部分账户异常',
    pool_error: '账户池异常',
    error: '运行异常',
    running: '运行中'
  };

  const errorPauseFields = [
    ['networkErrorPauseEnabled', 'networkErrorPauseSeconds'],
    ['timeoutErrorPauseEnabled', 'timeoutErrorPauseSeconds'],
    ['serverErrorPauseEnabled', 'serverErrorPauseSeconds'],
    ['invalidContentPauseEnabled', 'invalidContentPauseSeconds'],
    ['duplicateContentPauseEnabled', 'duplicateContentPauseSeconds'],
    ['unknownErrorPauseEnabled', 'unknownErrorPauseSeconds'],
    ['rateLimitErrorPauseEnabled', 'rateLimitErrorPauseSeconds'],
    ['clientForbiddenErrorPauseEnabled', 'clientForbiddenErrorPauseSeconds'],
    ['authErrorPauseEnabled', 'authErrorPauseSeconds'],
    ['localErrorPauseEnabled', 'localErrorPauseSeconds']
  ];

  function refreshIcons() {
    if (window.lucide && typeof window.lucide.createIcons === 'function') {
      window.lucide.createIcons();
    }
  }

  async function api(path, options = {}) {
    const method = options.method || 'GET';
    const headers = { Accept: 'application/json', ...(options.headers || {}) };
    const request = { method, credentials: 'same-origin', headers };
    if (options.body !== undefined) {
      headers['Content-Type'] = 'application/json';
      request.body = JSON.stringify(options.body);
    }
    if (method !== 'GET' && method !== 'HEAD' && state.csrfToken) {
      headers['X-CSRF-Token'] = state.csrfToken;
    }
    let response;
    try {
      response = await fetch(path, request);
    } catch {
      setConnection(false);
      throw new Error('无法连接到管理服务，请检查网络后重试');
    }
    const contentType = response.headers.get('content-type') || '';
    const payload = contentType.includes('application/json') ? await response.json() : await response.text();
    if (!response.ok) {
      if (response.status === 401 && path !== '/api/login') showLogin();
      const message = payload && typeof payload === 'object' ? (payload.message || payload.error) : payload;
      const error = new Error(message || `请求失败 (${response.status})`);
      error.status = response.status;
      error.payload = payload;
      throw error;
    }
    setConnection(true);
    return payload;
  }

  function setConnection(online) {
    const indicator = $('#connection-indicator');
    indicator.classList.toggle('online', online);
    indicator.classList.toggle('offline', !online);
    indicator.lastChild.textContent = online ? '连接正常' : '连接中断';
  }

  function setBusy(button, busy, label = '') {
    if (!button) return;
    if (busy) {
      button.dataset.previousDisabled = button.disabled ? 'true' : 'false';
      button.disabled = true;
      button.classList.add('is-busy');
      if (label) {
        const span = $('span', button);
        if (span) {
          span.dataset.previousText = span.textContent;
          span.textContent = label;
        }
      }
    } else {
      button.disabled = button.dataset.previousDisabled === 'true';
      button.classList.remove('is-busy');
      const span = $('span', button);
      if (span && span.dataset.previousText) {
        span.textContent = span.dataset.previousText;
        delete span.dataset.previousText;
      }
      delete button.dataset.previousDisabled;
    }
  }

  function toast(title, message = '', type = 'success') {
    const item = document.createElement('div');
    item.className = `toast ${type}`;
    item.setAttribute('role', type === 'error' ? 'alert' : 'status');
    const icon = document.createElement('i');
    icon.dataset.lucide = type === 'error' ? 'circle-alert' : type === 'warning' ? 'triangle-alert' : 'circle-check';
    const content = document.createElement('div');
    content.className = 'toast-content';
    const strong = document.createElement('strong');
    strong.textContent = title;
    const detail = document.createElement('span');
    detail.textContent = message;
    content.append(strong);
    if (message) content.append(detail);
    const close = document.createElement('button');
    close.className = 'toast-close';
    close.type = 'button';
    close.setAttribute('aria-label', '关闭通知');
    const closeIcon = document.createElement('i');
    closeIcon.dataset.lucide = 'x';
    close.append(closeIcon);
    close.addEventListener('click', () => item.remove());
    item.append(icon, content, close);
    $('#toast-region').append(item);
    refreshIcons(item);
    window.setTimeout(() => item.remove(), type === 'error' ? 7000 : 4500);
  }

  function formatError(error, fallback = '操作失败，请稍后重试') {
    const known = {
      'invalid credentials': '账号或密码错误',
      'too many login attempts': '尝试次数过多，请 15 分钟后再试',
      'current password is incorrect': '当前密码不正确',
      'invalid CSRF token': '会话已失效，请重新登录',
      'authentication required': '请先登录'
    };
    return known[error && error.message] || (error && error.message) || fallback;
  }

  function formatDateTime(value, empty = '--') {
    if (value === null || value === undefined || value === '') return empty;
    let date;
    if (typeof value === 'number') date = new Date(value < 1e12 ? value * 1000 : value);
    else date = new Date(value);
    if (Number.isNaN(date.getTime())) return String(value);
    return new Intl.DateTimeFormat('zh-CN', {
      timeZone: 'Asia/Shanghai', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false
    }).format(date);
  }

  function formatFullDateTime(value, empty = '--') {
    if (value === null || value === undefined || value === '') return empty;
    const normalized = typeof value === 'number' && value < 1e12 ? value * 1000 : value;
    const date = new Date(normalized);
    if (Number.isNaN(date.getTime())) return String(value);
    // Keep history timestamps identical to the log viewer: YYYY-MM-DD HH:mm:ss in Beijing time.
    return formatShanghaiLogTimestamp(date) || String(value);
  }

  function formatShanghaiLogTimestamp(value) {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return null;
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23'
    }).formatToParts(date);
    const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
    return `${values.year}-${values.month}-${values.day} ${values.hour}:${values.minute}:${values.second}`;
  }

  function splitLogLine(line) {
    const timestamp = '(?<timestamp>\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}(?:\\.\\d{1,9})?(?:Z|[+-]\\d{2}:?\\d{2}))';
    const recovery = new RegExp(`^\\[(?<source>[^\\]\\r\\n]+?)\\s+${timestamp}\\]\\s*(?<message>.*)$`, 'u').exec(line);
    const bracketed = recovery ? null : new RegExp(`^\\[${timestamp}\\]\\s*(?<message>.*)$`, 'u').exec(line);
    const plain = recovery || bracketed ? null : new RegExp(`^${timestamp}\\s*(?<message>.*)$`, 'u').exec(line);
    const matched = recovery || bracketed || plain;
    if (matched) {
      const rawTimestamp = matched.groups.timestamp;
      return {
        timestamp: formatShanghaiLogTimestamp(rawTimestamp) || rawTimestamp,
        rawTimestamp,
        message: `${recovery ? `[${matched.groups.source}] ` : ''}${matched.groups.message}`.trim()
      };
    }
    const firstSpace = line.indexOf(' ');
    return {
      timestamp: firstSpace > 0 ? line.slice(0, firstSpace) : '',
      rawTimestamp: '',
      message: firstSpace > 0 ? line.slice(firstSpace + 1) : line
    };
  }

  function formatRelative(value) {
    if (!value) return '';
    const date = new Date(typeof value === 'number' && value < 1e12 ? value * 1000 : value);
    if (Number.isNaN(date.getTime())) return '';
    const seconds = Math.round((date.getTime() - Date.now()) / 1000);
    const abs = Math.abs(seconds);
    if (abs < 60) return seconds >= 0 ? `${abs} 秒后` : `${abs} 秒前`;
    if (abs < 3600) return seconds >= 0 ? `${Math.ceil(abs / 60)} 分钟后` : `${Math.floor(abs / 60)} 分钟前`;
    if (abs < 86400) return seconds >= 0 ? `${Math.ceil(abs / 3600)} 小时后` : `${Math.floor(abs / 3600)} 小时前`;
    return formatDateTime(date);
  }

  function showLogin() {
    window.clearInterval(state.statusTimer);
    state.statusTimer = null;
    state.statusStream?.close();
    state.statusStream = null;
    window.clearInterval(state.accountTimer);
    state.accountTimer = null;
    state.accountStream?.close();
    state.accountStream = null;
    state.csrfToken = '';
    $('#api-account-key').value = '';
    $('#replacement-api-key').value = '';
    $('#app-view').hidden = true;
    $('#login-view').hidden = false;
    $('#login-password').value = '';
    window.setTimeout(() => $('#login-username').focus(), 0);
    refreshIcons($('#login-view'));
  }

  async function showApp(session) {
    state.csrfToken = session.csrfToken || '';
    state.username = session.username || 'admin';
    $('#account-name').textContent = state.username;
    $('#login-view').hidden = true;
    $('#app-view').hidden = false;
    refreshIcons($('#app-view'));
    applyLocationRoute();
    await Promise.allSettled([loadConfig(), loadStatus(), loadAccounts(), loadLegacyAccount()]);
    startStatusStream();
    startAccountsStream();
    window.clearInterval(state.statusTimer);
    state.statusTimer = window.setInterval(loadStatus, 15000);
    window.clearInterval(state.accountTimer);
    state.accountTimer = window.setInterval(loadAccounts, 15000);
  }

  function startStatusStream() {
    state.statusStream?.close();
    if (!window.EventSource) return;
    const stream = new EventSource('/api/status/stream');
    state.statusStream = stream;
    stream.addEventListener('status', (event) => {
      try {
        state.status = normalizeStatus(JSON.parse(event.data));
        renderStatus();
        setConnection(true);
      } catch {
        setConnection(false);
      }
    });
    stream.addEventListener('status-error', () => setConnection(false));
    stream.onerror = () => setConnection(false);
  }

  function startAccountsStream() {
    state.accountStream?.close();
    if (!window.EventSource) return;
    const stream = new EventSource('/api/accounts/stream');
    state.accountStream = stream;
    stream.addEventListener('accounts', (event) => {
      try {
        applyAccountsPayload(JSON.parse(event.data));
        setConnection(true);
      } catch {
        setConnection(false);
      }
    });
    stream.addEventListener('accounts-error', () => setConnection(false));
    stream.onerror = () => setConnection(false);
  }

  async function initializeSession() {
    try {
      const session = await api('/api/session');
      if (session.authenticated) await showApp(session);
      else showLogin();
    } catch (error) {
      showLogin();
      $('#login-error').hidden = false;
      $('#login-error').textContent = formatError(error, '管理服务暂时不可用');
    }
  }

  function routeAccountId() {
    const match = /^#api-accounts\/([0-9a-f-]{36})$/iu.exec(window.location.hash);
    return match ? match[1] : null;
  }

  function applyLocationRoute() {
    const accountId = routeAccountId();
    if (accountId) {
      state.selectedAccountId = accountId;
      state.accountDetailOpen = true;
      navigate('api-accounts', { updateUrl: false });
      return;
    }
    const page = window.location.hash.slice(1);
    state.accountDetailOpen = false;
    navigate(pageMeta[page] ? page : 'overview', { updateUrl: false });
  }

  function navigate(page, { updateUrl = true } = {}) {
    if (!pageMeta[page]) return;
    if (page !== 'api-accounts' || updateUrl) state.accountDetailOpen = false;
    state.activePage = page;
    $$('.page').forEach((item) => item.classList.toggle('active', item.id === `page-${page}`));
    $$('[data-page]').forEach((item) => item.classList.toggle('active', item.dataset.page === page));
    $('#page-eyebrow').textContent = pageMeta[page][0];
    $('#page-title').textContent = pageMeta[page][1];
    if (updateUrl) window.history.pushState(null, '', `#${page}`);
    window.scrollTo({ top: 0, behavior: 'smooth' });
    if (page === 'tasks') loadTasks();
    if (page === 'api-accounts') Promise.allSettled([loadAccounts(), loadLegacyAccount()]);
    if (page === 'history') loadHistory(true);
    if (page === 'logs') loadLogs();
  }

  async function handleLogin(event) {
    event.preventDefault();
    clearErrors($('#login-form'));
    $('#login-error').hidden = true;
    const username = $('#login-username').value.trim();
    const password = $('#login-password').value;
    let valid = true;
    if (!username) { fieldError('username', '请输入账号', $('#login-form')); valid = false; }
    if (!password) { fieldError('password', '请输入密码', $('#login-form')); valid = false; }
    if (!valid) return;
    const button = $('#login-submit');
    setBusy(button, true, '登录中');
    try {
      const session = await api('/api/login', { method: 'POST', body: { username, password } });
      await showApp(session);
    } catch (error) {
      $('#login-error').hidden = false;
      $('#login-error').textContent = formatError(error, '登录失败');
    } finally {
      setBusy(button, false);
    }
  }

  async function logout() {
    const button = $('#logout-button');
    setBusy(button, true);
    try {
      await api('/api/logout', { method: 'POST', body: {} });
      showLogin();
    } catch (error) {
      toast('退出登录失败', formatError(error, '当前会话仍然有效，请稍后重试'), 'error');
    } finally {
      setBusy(button, false);
    }
  }

  function phaseFromStatus(data) {
    const active = data.ActiveState === 'active';
    const daemonPhase = data.daemon && (data.daemon.phase || data.daemon.state);
    if (daemonPhase === 'pool_error') return daemonPhase;
    if (!active) return data.ActiveState === 'failed' ? 'error' : 'stopped';
    return daemonPhase || 'running';
  }

  function normalizeStatus(data) {
    const daemon = data.daemon || {};
    const latest = data.latestRecord || null;
    const currentTaskValue = daemon.currentTask || daemon.taskName || '';
    return {
      activeState: data.ActiveState || 'unknown',
      subState: data.SubState || '',
      enabled: Boolean(data.enabled),
      pid: Number(data.MainPID || daemon.pid || 0),
      result: data.Result || '',
      mode: data.mode || 'legacy',
      pool: data.pool && typeof data.pool === 'object' ? data.pool : null,
      phase: phaseFromStatus(data),
      activeWindow: daemon.activeWindow || daemon.currentWindow || null,
      nextAction: daemon.nextAction || daemon.nextActionType || '',
      nextActionAt: daemon.nextActionAt || daemon.nextRunAt || daemon.wakeAt || null,
      lastSuccessAt: daemon.lastSuccessAt || daemon.lastGeneratedAt || (latest && latest.timestamp) || null,
      todayCount: data.todayCount ?? daemon.todayCount ?? daemon.generatedToday ?? null,
      lastError: data.lastError || daemon.lastError || daemon.last_error || '',
      lastErrorAt: daemon.lastErrorAt || null,
      currentTask: typeof currentTaskValue === 'object' && currentTaskValue ? (currentTaskValue.name || currentTaskValue.id || '') : currentTaskValue,
      updatedAt: daemon.updatedAt || daemon.timestamp || null,
      revision: Number(daemon.revision || 0),
      recovery: daemon.recovery && typeof daemon.recovery === 'object' ? daemon.recovery : null
    };
  }

  async function loadStatus() {
    try {
      const raw = await api('/api/status');
      state.status = normalizeStatus(raw);
      renderStatus();
    } catch (error) {
      setConnection(false);
      if (state.activePage === 'overview') {
        $('#service-description').textContent = formatError(error, '无法读取账户池状态');
      }
    }
  }

  function renderStatus() {
    const data = state.status;
    if (!data) return;
    const poolMode = data.mode === 'account-pool';
    const pool = data.pool || {};
    const active = data.activeState === 'active';
    const failed = Number(pool.failedCount || 0) > 0 || data.activeState === 'failed' || ['error', 'pool_error'].includes(data.phase);
    const warning = !failed && (Number(pool.warningCount || 0) > 0 || ['retry_wait', 'error_wait', 'recovery_pause', 'error_pause', 'rate_limit_wait', 'rate_limit_pause', 'pool_recovering', 'pool_degraded', 'circuit_open', 'policy_stopped', 'client_blocked', 'auth_failure'].includes(data.phase));
    const phaseLabel = phaseLabels[data.phase] || (active ? '运行中' : '已停止');
    $('#service-title').textContent = phaseLabel;
    $('#service-badge').textContent = failed ? '需要处理' : warning ? '自动恢复中' : active ? '运行中' : poolMode ? '已停止' : '待导入';
    $('#service-badge').className = `badge ${failed ? 'danger' : warning ? 'warning' : active ? 'success' : 'neutral'}`;
    const icon = $('#service-icon');
    icon.className = `service-icon ${failed ? 'failed' : warning ? 'warning' : active ? 'running' : ''}`;
    const iconNode = document.createElement('i');
    iconNode.dataset.lucide = failed ? 'triangle-alert' : warning ? 'circle-alert' : active ? 'activity' : 'pause';
    icon.replaceChildren(iconNode);
    refreshIcons(icon);
    let description;
    if (poolMode) {
      description = `${Number(pool.runningCount || 0)} / ${Number(pool.accountCount || 0)} 个账户正在按共享计划独立运行，启停和自启均由各账户单独控制。`;
      if (failed) description = data.lastError || `${Number(pool.failedCount || 0)} 个账户需要处理，其他账户不受影响。`;
      else if (warning) description = `${Number(pool.warningCount || 0)} 个账户正在自动恢复，固定槽位和任务会继续保留。`;
      else if (!active) description = '账户池当前没有运行中的调度，请进入 API 账户启用或启动对应账户。';
    } else {
      description = active
        ? '服务器原账号仍由旧调度兼容运行；导入账户池后可在面板中独立控制。'
        : '尚未将服务器原账号纳入账户池，请进入 API 账户完成导入或添加新账户。';
    }
    $('#service-description').textContent = description;
    const fallbackAccounts = state.accounts || [];
    $('#pool-account-count').textContent = poolMode ? `${Number(pool.accountCount || 0)} 个` : `${fallbackAccounts.length} 个`;
    $('#pool-running-count').textContent = poolMode ? `${Number(pool.runningCount || 0)} 个` : '兼容模式';
    $('#pool-enabled-count').textContent = poolMode ? `${Number(pool.enabledCount || 0)} 个` : (data.enabled ? '旧服务已启用' : '旧服务未启用');
    $('#pool-failed-count').textContent = poolMode ? `${Number(pool.failedCount || 0)} 个` : '--';
    $('#pool-start-rate').textContent = poolMode ? `${Number(pool.startsLastMinute || 0)} / ${Number(pool.maxStartsPerMinute || 0)}` : '--';
    $('#phase-value').textContent = phaseLabel;
    renderRecoveryRuntime(data);
    $('#revision-value').textContent = data.revision > 0 ? `#${data.revision}` : '当前已应用';
    $('#status-updated').textContent = formatDateTime(data.updatedAt, '刚刚查询');

    const actionNames = { generate: '开始生成', retry: '再次尝试', wake: '进入运行时段', sleep: '继续检查' };
    $('#next-action').textContent = actionNames[data.nextAction] || (data.nextActionAt ? '下一次检查' : active ? '等待账户调度' : '暂无运行账户');
    $('#next-action-time').textContent = data.nextActionAt ? `${formatRelative(data.nextActionAt)} · ${formatDateTime(data.nextActionAt)}` : active ? '等待账户状态更新' : '启动账户后恢复共享计划';
    $('#last-success').textContent = formatDateTime(data.lastSuccessAt, '暂无记录');
    $('#today-count').textContent = data.todayCount === null ? '今日数量待同步' : `今日 ${data.todayCount} 条`;
    $('#last-error').textContent = data.lastError || '暂无异常';
    $('#last-error-time').textContent = data.lastError ? formatDateTime(data.lastErrorAt, '请查看运行日志') : '服务状态正常';
    renderOverviewWindows();
  }

  function renderRecoveryRuntime(data) {
    const runtime = data.recovery;
    const configured = state.config && state.config.recoveryEnabled;
    $('#execution-mode-value').textContent = runtime || configured ? '真实 TUI + 固定槽位恢复' : '串行生成';
    $('#worker-count-value').textContent = data.pool
      ? `${Number(data.pool.activeTui || 0)} / ${Number(data.pool.maxActiveTui || 0)}`
      : runtime ? `${Number(runtime.activeWorkers || 0)} / ${Number(runtime.concurrencyLimit || 0)}`
        : configured ? `0 / ${state.config.recoveryConcurrency}` : '--';
    $('#recovery-progress-value').textContent = runtime
      ? `${Number(runtime.launched || 0)} / ${Number(runtime.maxLaunches || 0)}`
      : '--';
    const monitor = $('#recovery-monitor');
    const list = $('#recovery-workers');
    const workers = runtime && Array.isArray(runtime.slots)
      ? runtime.slots
      : runtime && Array.isArray(runtime.workers) ? runtime.workers : [];
    list.replaceChildren();
    monitor.hidden = workers.length === 0;
    $('#recovery-generation').textContent = runtime?.generationId || '--';
    const statusNames = { waiting: '等待启动', running: '运行中', success: '已成功', cancelled: '已取消' };
    workers.forEach((worker) => {
      const row = document.createElement('div');
      row.className = 'recovery-table recovery-worker';
      const id = document.createElement('span');
      id.className = 'slot-id';
      id.textContent = worker.id || 'worker';
      const task = document.createElement('strong');
      task.textContent = worker.taskName || `任务 #${worker.taskId || '--'}`;
      task.title = task.textContent;
      const workerStatus = document.createElement('span');
      workerStatus.className = `slot-status ${worker.status || ''}`;
      workerStatus.textContent = worker.globalWait === 'capacity' ? '等待全局容量' : worker.globalWait === 'rate' ? '等待启动速率' : (statusNames[worker.status] || worker.status || '--');
      const session = document.createElement('span');
      session.className = 'slot-session';
      session.textContent = worker.sessionId || '尚未创建';
      session.title = worker.sessionId || '';
      const pid = document.createElement('span');
      pid.className = 'slot-pid';
      pid.textContent = worker.pid > 0 ? String(worker.pid) : '--';
      const counts = document.createElement('span');
      counts.className = 'slot-counts';
      counts.textContent = `${Number(worker.launchCount || 0)} / ${Number(worker.restartCount || 0)} / ${Number(worker.sessionRotationCount || 0)}`;
      counts.title = `启动 ${Number(worker.launchCount || 0)} 次，重启 ${Number(worker.restartCount || 0)} 次，换会话 ${Number(worker.sessionRotationCount || 0)} 次`;
      const elapsed = document.createElement('small');
      elapsed.className = 'slot-elapsed';
      elapsed.dataset.startedAt = worker.startedAt || '';
      elapsed.dataset.running = worker.status === 'running' ? '1' : '0';
      const error = document.createElement('span');
      error.className = 'slot-error';
      error.textContent = worker.lastError || '--';
      error.title = worker.lastError || '';
      row.append(id, task, workerStatus, session, pid, counts, elapsed, error);
      list.append(row);
    });
    updateRuntimeClocks();
  }

  function updateRuntimeClocks() {
    $$('.slot-elapsed').forEach((node) => {
      const started = Date.parse(node.dataset.startedAt || '');
      if (node.dataset.running !== '1' || Number.isNaN(started)) {
        node.textContent = '--';
        return;
      }
      node.textContent = `${Math.max(0, Math.floor((Date.now() - started) / 1000))} 秒`;
    });
    if (state.status?.nextActionAt) {
      $('#next-action-time').textContent = `${formatRelative(state.status.nextActionAt)} · ${formatDateTime(state.status.nextActionAt)}`;
    }
  }

  function normalizeApiAccount(account) {
    const service = account.service || {};
    return {
      ...account,
      runtime: normalizeStatus({
        ...service,
        daemon: account.daemon,
        todayCount: account.todayCount,
        latestRecord: account.latestRecord,
        lastError: account.lastError
      })
    };
  }

  function applyAccountsPayload(payload) {
    state.accounts = Array.isArray(payload.accounts) ? payload.accounts.map(normalizeApiAccount) : [];
    state.accountSettings = payload.settings || state.accountSettings;
    state.accountGlobalUsage = payload.globalUsage || state.accountGlobalUsage;
    state.accountCli = payload.cli || state.accountCli;
    if (state.selectedAccountId && !state.accounts.some((account) => account.id === state.selectedAccountId)) {
      state.selectedAccountId = null;
      state.accountDetailOpen = false;
      state.accountLogText = '';
      if (routeAccountId()) window.history.replaceState(null, '', '#api-accounts');
    }
    syncAccountSelectors();
    renderApiAccounts();
  }

  function syncAccountSelect(select, { includeAll = true } = {}) {
    if (!select) return;
    const previous = select.value;
    const fragment = document.createDocumentFragment();
    if (includeAll) {
      const option = document.createElement('option');
      option.value = 'all';
      option.textContent = '全部账户';
      fragment.append(option);
    }
    state.accounts.forEach((account) => {
      const option = document.createElement('option');
      option.value = account.id;
      option.textContent = `${account.name} · ${account.id.slice(0, 8)}`;
      fragment.append(option);
    });
    select.replaceChildren(fragment);
    const fallback = includeAll ? 'all' : (state.accounts[0]?.id || '');
    select.value = [...select.options].some((option) => option.value === previous) ? previous : fallback;
  }

  function syncAccountSelectors() {
    syncAccountSelect($('#history-account'));
    syncAccountSelect($('#log-account'));
  }

  async function loadAccounts() {
    try {
      applyAccountsPayload(await api('/api/accounts'));
    } catch (error) {
      if (state.activePage === 'api-accounts') toast('API 账户读取失败', formatError(error), 'error');
    }
  }

  async function loadLegacyAccount() {
    try {
      state.legacyAccount = await api('/api/legacy-account');
      renderLegacyAccount();
    } catch (error) {
      state.legacyAccount = null;
      $('#legacy-account-banner').hidden = true;
      $('#import-legacy-account').hidden = true;
      if (state.activePage === 'api-accounts') toast('服务器原账号检查失败', formatError(error), 'error');
    }
  }

  function renderLegacyAccount() {
    const legacy = state.legacyAccount;
    const banner = $('#legacy-account-banner');
    const importButton = $('#import-legacy-account');
    if (!legacy || (!legacy.available && !legacy.imported)) {
      banner.hidden = true;
      importButton.hidden = true;
      return;
    }
    banner.hidden = false;
    importButton.hidden = Boolean(legacy.imported) || !legacy.available;
    $('#legacy-account-title').textContent = legacy.imported ? '服务器原账号已纳入账户池' : (legacy.name || '服务器原账号');
    $('#legacy-account-summary').textContent = legacy.imported
      ? `已复制为隔离账户 ${legacy.importedAccountId}，/root/.codex 原身份保持不变`
      : `${legacy.model || '未知模型'} · ${legacy.baseUrl || '未知地址'} · 密钥指纹 ${legacy.keyFingerprint || '--'}`;
    const action = $('#legacy-account-action');
    action.hidden = !legacy.importedAccountId;
    if (!action.hidden) $('span', action).textContent = '查看详情';
  }

  async function importLegacyAccount(button) {
    const legacy = state.legacyAccount;
    if (!legacy?.available || legacy.imported) return;
    const confirmed = await confirmAction({
      title: '导入并接管服务器原账号？',
      message: '系统会复制 /root/.codex 的配置和认证到独立账户，完成真实 Codex TUI 测试后关闭旧调度并启用新账户；交互式 Codex 配置和会话不会被移动或删除。',
      confirmText: '验证并导入', danger: false
    });
    if (!confirmed) return;
    setBusy(button, true, '真实测试中');
    try {
      const result = await api('/api/legacy-account/import', { method: 'POST', body: { name: '服务器原账号', activate: true } });
      state.selectedAccountId = result.account.id;
      toast('服务器原账号已导入', '旧调度已关闭，新隔离账户已启用；原交互式 Codex 身份保持不变');
      await Promise.all([loadAccounts(), loadLegacyAccount()]);
      openApiAccountDetail(result.account.id);
    } catch (error) {
      toast('服务器原账号导入失败', `${formatError(error)}；旧调度已自动恢复`, 'error');
    } finally { setBusy(button, false); }
  }

  function accountPhase(account) {
    const runtime = account.runtime;
    const active = runtime.activeState === 'active';
    const failed = runtime.activeState === 'failed' || ['error', 'pool_error'].includes(runtime.phase);
    const warning = !failed && ['retry_wait', 'error_wait', 'recovery_pause', 'error_pause', 'rate_limit_wait', 'rate_limit_pause', 'circuit_open', 'policy_stopped', 'client_blocked', 'auth_failure'].includes(runtime.phase);
    return {
      active,
      failed,
      warning,
      label: phaseLabels[runtime.phase] || (active ? '运行中' : '已停止'),
      badgeClass: failed ? 'danger' : warning ? 'warning' : active ? 'success' : 'neutral'
    };
  }

  function createIcon(name) {
    const icon = document.createElement('i');
    icon.dataset.lucide = name;
    return icon;
  }

  function createAccountButton({ label, icon, title = label, className = 'secondary', action, disabled = false }) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = `button compact ${className}`;
    button.title = title;
    button.disabled = disabled;
    button.append(createIcon(icon));
    const text = document.createElement('span');
    text.textContent = label;
    button.append(text);
    button.addEventListener('click', () => action(button));
    return button;
  }

  function renderApiAccounts() {
    const usage = state.accountGlobalUsage || {};
    const cli = state.accountCli || {};
    $('#api-account-count').textContent = `${state.accounts.length} 个账户`;
    $('#account-cli-version').textContent = cli.available ? `v${cli.version || '未知'}` : '不可用';
    $('#account-cli-version').className = cli.available ? '' : 'error-text';
    $('#account-cli-path').textContent = cli.path || '--';
    $('#account-cli-path').title = cli.path || '';
    $('#global-active-tui').textContent = `${Number(usage.active || 0)} / ${Number(usage.maxActive || state.accountSettings?.globalMaxActiveTui || 0)}`;
    $('#global-start-rate').textContent = `${Number(usage.startsLastMinute || 0)} / ${Number(usage.maxStartsPerMinute || state.accountSettings?.globalMaxStartsPerMinute || 0)}`;
    $('#running-account-count').textContent = String(state.accounts.filter((account) => account.runtime.activeState === 'active').length);
    $('#add-api-account').disabled = !cli.available;
    renderLegacyAccount();
    const limitsForm = $('#account-limits-form');
    if (state.accountSettings && !state.accountLimitsDirty && !limitsForm.contains(document.activeElement)) {
      limitsForm.elements.globalMaxActiveTui.value = state.accountSettings.globalMaxActiveTui;
      limitsForm.elements.globalMaxStartsPerMinute.value = state.accountSettings.globalMaxStartsPerMinute;
    }

    const list = $('#api-accounts-list');
    list.replaceChildren();
    if (!state.accounts.length) {
      const empty = document.createElement('p');
      empty.className = 'empty-state';
      empty.textContent = cli.available ? '尚未添加隔离 API 账户' : '固定 Codex CLI 尚未安装，暂时不能添加账户';
      list.append(empty);
      $('#api-account-runtime').hidden = true;
      $('#api-account-detail').hidden = true;
      $('#api-accounts-index').hidden = false;
      return;
    }

    state.accounts.forEach((account) => {
      const phase = accountPhase(account);
      const card = document.createElement('article');
      card.className = `api-account-card${account.id === state.selectedAccountId ? ' selected' : ''}`;
      card.dataset.accountId = account.id;

      const top = document.createElement('div');
      top.className = 'api-account-card-top';
      const identity = document.createElement('div');
      identity.className = 'api-account-identity';
      const mark = document.createElement('span');
      mark.className = 'api-account-icon';
      mark.append(createIcon('key-round'));
      const identityText = document.createElement('div');
      const title = document.createElement('div');
      title.className = 'api-account-title';
      const heading = document.createElement('h2');
      heading.textContent = account.name;
      const badge = document.createElement('span');
      badge.className = `badge ${phase.badgeClass}`;
      badge.textContent = phase.label;
      title.append(heading, badge);
      const endpoint = document.createElement('p');
      endpoint.className = 'api-account-endpoint';
      endpoint.textContent = account.baseUrl;
      endpoint.title = account.baseUrl;
      identityText.append(title, endpoint);
      identity.append(mark, identityText);

      const enabledLabel = document.createElement('label');
      enabledLabel.className = 'switch api-account-switch';
      const enabled = document.createElement('input');
      enabled.type = 'checkbox';
      enabled.checked = Boolean(account.enabled);
      const switchTrack = document.createElement('span');
      const enabledText = document.createElement('em');
      enabledText.textContent = account.enabled ? '启用' : '停用';
      enabled.addEventListener('change', () => setApiAccountEnabled(account, enabled.checked, enabled));
      enabledLabel.append(enabled, switchTrack, enabledText);
      top.append(identity, enabledLabel);

      const meta = document.createElement('div');
      meta.className = 'api-account-meta';
      const metaItems = [
        ['模型', account.model],
        ['密钥指纹', account.keyFingerprint ? `SHA-256 ${account.keyFingerprint}` : '未配置'],
        ['今日成功', `${Number(account.todayCount || 0)} 条`],
        ['最近状态', account.lastError || formatDateTime(account.runtime.lastSuccessAt, '暂无成功记录')]
      ];
      metaItems.forEach(([label, value], index) => {
        const item = document.createElement('div');
        const caption = document.createElement('span');
        caption.textContent = label;
        const strong = document.createElement('strong');
        strong.textContent = value;
        strong.title = value;
        if (index === 3 && account.lastError) strong.className = 'error-text';
        item.append(caption, strong);
        meta.append(item);
      });

      const actions = document.createElement('div');
      actions.className = 'api-account-actions';
      actions.append(
        createAccountButton({ label: '详情', icon: 'arrow-right', className: 'primary', action: () => openApiAccountDetail(account.id) }),
        createAccountButton({ label: phase.active ? '停止' : '启动', icon: phase.active ? 'square' : 'play', className: phase.active ? 'danger-quiet' : 'secondary', action: (button) => runApiAccountService(account, phase.active ? 'stop' : 'start', button) }),
        createAccountButton({ label: '重启', icon: 'rotate-cw', action: (button) => runApiAccountService(account, 'restart', button), disabled: !phase.active }),
        createAccountButton({ label: '真实测试', icon: 'flask-conical', action: (button) => testApiAccount(account, button) }),
        createAccountButton({ label: '编辑', icon: 'pencil', action: () => openApiAccountDialog(account) }),
        createAccountButton({ label: '换钥', icon: 'key', action: () => openApiKeyDialog(account) }),
        createAccountButton({ label: '归档', icon: 'archive', className: 'danger-quiet account-delete', action: (button) => archiveApiAccount(account, button) })
      );
      card.append(top, meta, actions);
      list.append(card);
    });
    renderApiAccountDetail();
    refreshIcons($('#page-api-accounts'));
  }

  function openApiAccountDetail(id, { updateUrl = true } = {}) {
    state.selectedAccountId = id;
    state.accountDetailOpen = true;
    state.accountDetailTab = 'overview';
    state.accountLogText = '';
    if (updateUrl) window.history.pushState(null, '', `#api-accounts/${id}`);
    renderApiAccounts();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  function closeApiAccountDetail() {
    state.accountDetailOpen = false;
    window.history.pushState(null, '', '#api-accounts');
    renderApiAccounts();
  }

  function appendDefinition(list, label, value) {
    const row = document.createElement('div');
    const term = document.createElement('dt');
    term.textContent = label;
    const detail = document.createElement('dd');
    detail.textContent = value || '--';
    detail.title = value || '';
    row.append(term, detail);
    list.append(row);
  }

  function renderApiAccountDetail() {
    const account = state.accounts.find((item) => item.id === state.selectedAccountId);
    const index = $('#api-accounts-index');
    const detail = $('#api-account-detail');
    const visible = Boolean(state.accountDetailOpen && account);
    index.hidden = visible;
    detail.hidden = !visible;
    $('#add-api-account').hidden = visible;
    $('#import-legacy-account').hidden = visible || !state.legacyAccount?.available || Boolean(state.legacyAccount?.imported);
    if (!visible) return;

    const phase = accountPhase(account);
    $('#detail-account-name').textContent = account.name;
    const badge = $('#detail-account-badge');
    badge.className = `badge ${phase.badgeClass}`;
    badge.textContent = phase.label;
    $('#detail-account-id').textContent = account.id;
    $('#detail-account-id').title = account.id;

    const headerActions = $('#detail-account-actions');
    headerActions.replaceChildren(
      createAccountButton({ label: phase.active ? '停止' : '启动', icon: phase.active ? 'square' : 'play', className: phase.active ? 'danger-quiet' : 'primary', action: (button) => runApiAccountService(account, phase.active ? 'stop' : 'start', button) }),
      createAccountButton({ label: '重启', icon: 'rotate-cw', action: (button) => runApiAccountService(account, 'restart', button), disabled: !phase.active }),
      createAccountButton({ label: '真实测试', icon: 'flask-conical', action: (button) => testApiAccount(account, button) })
    );

    const recovery = account.runtime.recovery;
    const metrics = [
      ['调度状态', phase.label, account.enabled ? '已启用开机调度' : '未启用开机调度'],
      ['活动 TUI', `${Number(recovery?.activeWorkers || 0)} 个`, recovery ? `本批已启动 ${Number(recovery.launched || 0)} 个` : '当前无恢复批次'],
      ['今日成功', `${Number(account.todayCount || 0)} 条`, formatDateTime(account.runtime.lastSuccessAt, '暂无成功记录')],
      ['固定 CLI', `v${state.accountCli?.version || account.cliVersion || '未知'}`, account.model]
    ];
    const metricsRoot = $('#detail-account-metrics');
    metricsRoot.replaceChildren();
    metrics.forEach(([label, value, note]) => {
      const item = document.createElement('div');
      item.className = 'account-detail-metric';
      const caption = document.createElement('span'); caption.textContent = label;
      const strong = document.createElement('strong'); strong.textContent = value; strong.title = value;
      const small = document.createElement('small'); small.textContent = note; small.title = note;
      item.append(caption, strong, small); metricsRoot.append(item);
    });
    $('#detail-account-summary').textContent = account.lastError || account.latestRecord?.content || (phase.active ? '账户正在按共享计划独立运行' : '账户服务当前未运行');

    const overview = $('#detail-account-overview');
    overview.replaceChildren();
    [
      ['Responses API', account.baseUrl], ['模型', account.model],
      ['密钥指纹', account.keyFingerprint ? `SHA-256 ${account.keyFingerprint}` : '未配置'],
      ['账户来源', account.origin === 'legacy-import' ? '服务器原账号迁移副本' : '面板添加'],
      ['运行计划', '使用账户池共享计划与错误策略'],
      ['任务库', '使用账户池共享任务库'],
      ['创建时间', formatFullDateTime(account.createdAt)], ['最近更新', formatFullDateTime(account.updatedAt)]
    ].forEach(([label, value]) => appendDefinition(overview, label, value));

    const settings = $('#detail-account-settings');
    settings.replaceChildren();
    [['账户 UUID', account.id], ['账户名称', account.name], ['API 地址', account.baseUrl], ['模型', account.model], ['导入时间', formatFullDateTime(account.importedAt)]].forEach(([label, value]) => appendDefinition(settings, label, value));
    const settingsActions = $('#detail-settings-actions');
    settingsActions.replaceChildren();
    const enabledLabel = document.createElement('label');
    enabledLabel.className = 'switch';
    const enabled = document.createElement('input'); enabled.type = 'checkbox'; enabled.checked = Boolean(account.enabled);
    const track = document.createElement('span');
    const enabledText = document.createElement('em'); enabledText.textContent = account.enabled ? '启用' : '停用';
    enabled.addEventListener('change', () => setApiAccountEnabled(account, enabled.checked, enabled));
    enabledLabel.append(enabled, track, enabledText);
    settingsActions.append(
      enabledLabel,
      createAccountButton({ label: '共享计划', icon: 'calendar-clock', action: () => navigate('schedule') }),
      createAccountButton({ label: '共享任务', icon: 'list-checks', action: () => navigate('tasks') }),
      createAccountButton({ label: '编辑配置', icon: 'pencil', action: () => openApiAccountDialog(account) }),
      createAccountButton({ label: '更换密钥', icon: 'key', action: () => openApiKeyDialog(account) }),
      createAccountButton({ label: '归档账户', icon: 'archive', className: 'danger-quiet account-delete', action: (button) => archiveApiAccount(account, button) })
    );

    $$('[data-account-tab]').forEach((button) => button.classList.toggle('active', button.dataset.accountTab === state.accountDetailTab));
    $$('.account-tab').forEach((tab) => tab.classList.toggle('active', tab.id === `account-tab-${state.accountDetailTab}`));
    renderApiAccountRuntime();
    refreshIcons(detail);
  }

  function setAccountDetailTab(tab) {
    if (!['overview', 'runtime', 'history', 'logs', 'settings'].includes(tab)) return;
    state.accountDetailTab = tab;
    renderApiAccountDetail();
    if (tab === 'history') loadDetailHistory();
    if (tab === 'logs') loadApiAccountLogs();
  }

  function renderApiAccountRuntime() {
    const account = state.accounts.find((item) => item.id === state.selectedAccountId);
    const section = $('#api-account-runtime');
    if (!account) { section.hidden = true; return; }
    section.hidden = false;
    const phase = accountPhase(account);
    const recovery = account.runtime.recovery;
    $('#account-runtime-title').textContent = `${account.name} · ${phase.label}`;
    $('#account-runtime-summary').textContent = recovery
      ? `${Number(recovery.activeWorkers || 0)} 个活动进程，单批启动 ${Number(recovery.launched || 0)} / ${Number(recovery.maxLaunches || 0)}`
      : (phase.active ? '当前没有活动恢复槽位' : '服务已停止');
    $('#account-runtime-generation').textContent = recovery?.generationId || account.id;
    $('#account-runtime-generation').title = recovery?.generationId || account.id;
    const workers = recovery && Array.isArray(recovery.slots) ? recovery.slots : recovery && Array.isArray(recovery.workers) ? recovery.workers : [];
    const list = $('#account-runtime-workers');
    list.replaceChildren();
    if (!workers.length) {
      const empty = document.createElement('p');
      empty.className = 'empty-state';
      empty.textContent = '当前没有已建立的 TUI 槽位';
      list.append(empty);
      return;
    }
    const statusNames = { waiting: '等待启动', running: '运行中', success: '已成功', cancelled: '已取消' };
    workers.forEach((worker) => {
      const row = document.createElement('div');
      row.className = 'recovery-table recovery-worker';
      const id = document.createElement('span');
      id.className = 'slot-id';
      id.textContent = worker.id || 'worker';
      const task = document.createElement('strong');
      task.textContent = worker.taskName || `任务 #${worker.taskId || '--'}`;
      task.title = task.textContent;
      const workerStatus = document.createElement('span');
      workerStatus.className = `slot-status ${worker.status || ''}`;
      workerStatus.textContent = worker.globalWait === 'capacity' ? '等待全局容量' : worker.globalWait === 'rate' ? '等待启动速率' : (statusNames[worker.status] || worker.status || '--');
      const session = document.createElement('span');
      session.className = 'slot-session';
      session.textContent = worker.sessionId || '尚未创建';
      session.title = worker.sessionId || '';
      const pid = document.createElement('span');
      pid.className = 'slot-pid';
      pid.textContent = worker.pid > 0 ? String(worker.pid) : '--';
      const counts = document.createElement('span');
      counts.className = 'slot-counts';
      counts.textContent = `${Number(worker.launchCount || 0)} / ${Number(worker.restartCount || 0)} / ${Number(worker.sessionRotationCount || 0)}`;
      counts.title = `启动 ${Number(worker.launchCount || 0)} 次，重启 ${Number(worker.restartCount || 0)} 次，换会话 ${Number(worker.sessionRotationCount || 0)} 次`;
      const elapsed = document.createElement('small');
      elapsed.className = 'slot-elapsed';
      elapsed.dataset.startedAt = worker.startedAt || '';
      elapsed.dataset.running = worker.status === 'running' ? '1' : '0';
      const error = document.createElement('span');
      error.className = 'slot-error';
      error.textContent = worker.lastError || '--';
      error.title = worker.lastError || '';
      row.append(id, task, workerStatus, session, pid, counts, elapsed, error);
      list.append(row);
    });
    updateRuntimeClocks();
  }

  async function runApiAccountService(account, action, button) {
    if (action === 'stop') {
      const ok = await confirmAction({ title: `停止 ${account.name}？`, message: '只停止这个隔离账户，其他 API 账户和当前交互式 Codex 不受影响。', confirmText: '停止账户', danger: true });
      if (!ok) return;
    }
    if (action === 'restart') {
      const ok = await confirmAction({ title: `重启 ${account.name}？`, message: '当前 TUI 进程会结束，已保存的固定槽位和会话将在服务恢复后继续。', confirmText: '重启账户', danger: false });
      if (!ok) return;
    }
    setBusy(button, true, action === 'stop' ? '停止中' : action === 'restart' ? '重启中' : '启动中');
    try {
      await api(`/api/accounts/${account.id}/service/${action}`, { method: 'POST', body: {} });
      toast(`${account.name} 命令已执行`, '状态会自动刷新');
      window.setTimeout(loadAccounts, 500);
    } catch (error) {
      toast('账户服务操作失败', formatError(error), 'error');
    } finally { setBusy(button, false); }
  }

  async function setApiAccountEnabled(account, enabled, toggle) {
    if (!enabled) {
      const ok = await confirmAction({ title: `停用 ${account.name}？`, message: '该账户会立即停止并取消开机自启，认证文件和历史记录保留。', confirmText: '停用账户', danger: true });
      if (!ok) { toggle.checked = true; return; }
    }
    toggle.disabled = true;
    try {
      await api(`/api/accounts/${account.id}/enabled`, { method: 'PUT', body: { enabled } });
      toast(enabled ? '账户已启用' : '账户已停用', enabled ? '服务已启动并设置为开机自启' : '只影响这个隔离账户');
      await loadAccounts();
    } catch (error) {
      toggle.checked = !enabled;
      toast('账户启用状态修改失败', formatError(error), 'error');
    } finally { toggle.disabled = false; }
  }

  async function testApiAccount(account, button) {
    setBusy(button, true, '测试中');
    try {
      const result = await api(`/api/accounts/${account.id}/test`, { method: 'POST', body: {} });
      toast('真实 Codex TUI 测试成功', `${account.name} · ${result.client || 'codex-tui'} · v${result.cliVersion || '未知'}`);
      await loadAccounts();
    } catch (error) {
      toast('账户测试失败', formatError(error), 'error');
    } finally { setBusy(button, false); }
  }

  function openApiAccountDialog(account = null) {
    const form = $('#api-account-form');
    form.reset();
    clearErrors(form);
    $('#api-account-form-message').hidden = true;
    $('#api-account-id').value = account?.id || '';
    $('#api-account-dialog-title').textContent = account ? '编辑账户' : '添加账户';
    $('#api-account-name').value = account?.name || '';
    $('#api-account-base-url').value = account?.baseUrl || '';
    $('#api-account-model').value = account?.model || DEFAULT_API_ACCOUNT_MODEL;
    $('#api-account-key-field').hidden = Boolean(account);
    $('#api-account-key').required = !account;
    $('#api-account-key').value = '';
    $('#save-api-account span').textContent = account ? '保存账户' : '创建账户';
    $('#api-account-dialog').showModal();
    window.setTimeout(() => $('#api-account-name').focus(), 0);
  }

  function validateApiAccountForm(editing) {
    const form = $('#api-account-form');
    clearErrors(form);
    let valid = true;
    const name = $('#api-account-name').value.trim();
    const baseUrl = $('#api-account-base-url').value.trim();
    const model = $('#api-account-model').value.trim();
    const apiKey = $('#api-account-key').value.trim();
    if (!name || name.length > 80) { fieldError('apiAccountName', '账户名称不能为空且不能超过 80 个字符', form); valid = false; }
    try {
      const parsed = new URL(baseUrl);
      const loopback = ['localhost', '127.0.0.1', '::1'].includes(parsed.hostname);
      if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && loopback)) throw new Error();
      if (parsed.username || parsed.password || parsed.search || parsed.hash) throw new Error();
    } catch { fieldError('apiAccountBaseUrl', '请输入不含认证、查询参数的 HTTPS 地址', form); valid = false; }
    if (!/^[a-zA-Z0-9._:/-]{1,200}$/.test(model)) { fieldError('apiAccountModel', '模型名称格式无效', form); valid = false; }
    if (!editing && (apiKey.length < 8 || /[\r\n]/.test(apiKey))) { fieldError('apiAccountKey', 'API Key 至少需要 8 个字符且不能包含换行', form); valid = false; }
    return valid ? { name, baseUrl, model, ...(editing ? {} : { apiKey }) } : null;
  }

  async function saveApiAccount(event) {
    event.preventDefault();
    const id = $('#api-account-id').value;
    const input = validateApiAccountForm(Boolean(id));
    if (!input) return;
    const button = $('#save-api-account');
    setBusy(button, true, id ? '保存中' : '登录中');
    try {
      const account = await api(id ? `/api/accounts/${id}` : '/api/accounts', { method: id ? 'PUT' : 'POST', body: input });
      $('#api-account-key').value = '';
      $('#api-account-dialog').close();
      state.selectedAccountId = account.id;
      toast(id ? '账户配置已更新' : '隔离账户已创建', id ? '运行中的账户已使用新配置恢复' : '账户默认停用，完成真实测试后再启用');
      await loadAccounts();
    } catch (error) {
      $('#api-account-form-message').hidden = false;
      $('#api-account-form-message').textContent = formatError(error, '账户保存失败');
    } finally { setBusy(button, false); }
  }

  function openApiKeyDialog(account) {
    const form = $('#api-key-form');
    form.reset();
    clearErrors(form);
    $('#api-key-form-message').hidden = true;
    $('#api-key-account-id').value = account.id;
    $('#api-key-dialog-title').textContent = `更换 ${account.name} 的 API Key`;
    $('#api-key-dialog').showModal();
    window.setTimeout(() => $('#replacement-api-key').focus(), 0);
  }

  async function replaceApiKey(event) {
    event.preventDefault();
    const id = $('#api-key-account-id').value;
    const account = state.accounts.find((item) => item.id === id);
    const apiKey = $('#replacement-api-key').value.trim();
    clearErrors($('#api-key-form'));
    if (apiKey.length < 8 || /[\r\n]/.test(apiKey)) { fieldError('replacementApiKey', 'API Key 至少需要 8 个字符且不能包含换行', $('#api-key-form')); return; }
    const ok = await confirmAction({ title: `更换 ${account?.name || '账户'} 的密钥？`, message: '新密钥会先在临时隔离目录中通过 Codex CLI 登录；验证失败时继续保留旧密钥。', confirmText: '验证并更换', danger: false });
    if (!ok) return;
    const button = $('#replace-api-key');
    setBusy(button, true, '验证中');
    try {
      await api(`/api/accounts/${id}/key`, { method: 'POST', body: { apiKey } });
      $('#replacement-api-key').value = '';
      $('#api-key-dialog').close();
      toast('API Key 已更换', '旧恢复会话已仅在该账户内清理');
      await loadAccounts();
    } catch (error) {
      $('#api-key-form-message').hidden = false;
      $('#api-key-form-message').textContent = formatError(error, 'API Key 更换失败');
    } finally { setBusy(button, false); }
  }

  async function archiveApiAccount(account, button) {
    const ok = await confirmAction({ title: `归档 ${account.name}？`, message: '账户会停止并从面板移除，完整认证、历史和状态目录会移动到 root 专用归档目录，可人工恢复。', confirmText: '归档账户', danger: true });
    if (!ok) return;
    setBusy(button, true, '归档中');
    try {
      await api(`/api/accounts/${account.id}`, { method: 'DELETE', body: {} });
      if (state.selectedAccountId === account.id) {
        state.selectedAccountId = null;
        state.accountDetailOpen = false;
        window.history.replaceState(null, '', '#api-accounts');
      }
      state.accountLogText = '';
      toast('账户已归档', '未执行不可恢复删除');
      await loadAccounts();
    } catch (error) {
      toast('账户归档失败', formatError(error), 'error');
    } finally { setBusy(button, false); }
  }

  async function saveAccountLimits(event) {
    event.preventDefault();
    const form = $('#account-limits-form');
    clearErrors(form);
    const input = {
      globalMaxActiveTui: Number(form.elements.globalMaxActiveTui.value),
      globalMaxStartsPerMinute: Number(form.elements.globalMaxStartsPerMinute.value)
    };
    let valid = true;
    if (!Number.isInteger(input.globalMaxActiveTui) || input.globalMaxActiveTui < 1 || input.globalMaxActiveTui > 200) { fieldError('globalMaxActiveTui', '请输入 1 至 200 的整数', form); valid = false; }
    if (!Number.isInteger(input.globalMaxStartsPerMinute) || input.globalMaxStartsPerMinute < 1 || input.globalMaxStartsPerMinute > 2000) { fieldError('globalMaxStartsPerMinute', '请输入 1 至 2000 的整数', form); valid = false; }
    if (!valid) return;
    const button = $('#save-account-limits');
    setBusy(button, true, '保存中');
    try {
      state.accountSettings = await api('/api/accounts/settings', { method: 'PUT', body: input });
      state.accountLimitsDirty = false;
      toast('全局资源上限已更新', '等待中的账户会按新上限继续启动');
      await loadAccounts();
    } catch (error) {
      toast('全局上限保存失败', formatError(error), 'error');
    } finally { setBusy(button, false); }
  }

  async function loadApiAccountLogs() {
    const account = state.accounts.find((item) => item.id === state.selectedAccountId);
    if (!account) return;
    const button = $('#refresh-account-logs');
    setBusy(button, true);
    try {
      const fileData = await api(`/api/accounts/${account.id}/logs/files`);
      state.accountLogFiles = Array.isArray(fileData.files) ? fileData.files : [];
      populateLogFiles($('#detail-log-file'), state.accountLogFiles);
      const fileId = $('#detail-log-file').value || 'runtime.log';
      const result = await api(`/api/accounts/${account.id}/logs?limit=500&file=${encodeURIComponent(fileId)}`);
      state.accountLogText = String(result.logs || '');
      renderApiAccountLogs();
    } catch (error) {
      state.accountLogText = '';
      const empty = document.createElement('p');
      empty.className = 'log-empty';
      empty.textContent = formatError(error, '账户日志读取失败');
      $('#account-log-viewer').replaceChildren(empty);
    } finally { setBusy(button, false); }
  }

  function renderApiAccountLogs() {
    renderLogEntries($('#account-log-viewer'), state.accountLogText.split(/\r?\n/u).filter(Boolean).map((line) => ({ line })), { empty: '暂无账户日志' });
  }

  function populateLogFiles(select, files) {
    const previous = select.value;
    const values = files.length ? files : [{ id: 'runtime.log', size: 0, active: true }];
    select.replaceChildren(...values.map((file) => {
      const option = document.createElement('option');
      option.value = file.id;
      option.textContent = `${file.id} · ${formatBytes(file.size)}`;
      return option;
    }));
    select.value = values.some((file) => file.id === previous) ? previous : values[0].id;
  }

  function formatBytes(value) {
    const bytes = Number(value || 0);
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  }

  function downloadAccountLog(accountId, fileId) {
    if (!accountId || accountId === 'all') return;
    window.location.assign(`/api/accounts/${accountId}/logs/download?file=${encodeURIComponent(fileId || 'runtime.log')}`);
  }

  async function clearAccountLogs(accountId, input, { title, message, success }) {
    const confirmed = await confirmAction({ title, message, confirmText: title, danger: true });
    if (!confirmed) return;
    try {
      const result = await api(`/api/accounts/${accountId}/logs`, { method: 'DELETE', body: input });
      toast(success, `处理 ${result.clearedFiles} 个文件，${formatBytes(result.clearedBytes)}`);
      if (state.activePage === 'logs') await loadLogs();
      if (state.accountDetailOpen && state.accountDetailTab === 'logs') await loadApiAccountLogs();
    } catch (error) { toast('日志清理失败', formatError(error), 'error'); }
  }

  function clone(value) {
    return JSON.parse(JSON.stringify(value));
  }

  function secondsToMinutes(seconds) {
    return Number((Number(seconds) / 60).toFixed(4));
  }

  async function loadConfig() {
    try {
      const config = await api('/api/config');
      state.config = clone(config);
      state.savedConfig = clone(config);
      renderConfig();
      renderOverviewWindows();
      if (!state.status?.revision) $('#revision-value').textContent = '当前已应用';
    } catch (error) {
      $('#revision-value').textContent = '读取失败';
      toast('配置读取失败', formatError(error), 'error');
    }
  }

  function syncErrorPauseControls() {
    const form = $('#config-form');
    errorPauseFields.forEach(([enabledName, secondsName]) => {
      const enabled = form.elements[enabledName];
      const seconds = form.elements[secondsName];
      const label = document.querySelector(`[data-pause-label="${enabledName}"]`);
      if (!enabled || !seconds) return;
      seconds.disabled = !enabled.checked;
      if (label) label.textContent = enabled.checked ? '开启' : '关闭';
    });
  }

  function syncRecoveryControls() {
    const form = $('#config-form');
    const enabled = form.elements.recoveryEnabled.checked;
    $('#recovery-fields').disabled = !enabled;
    $('#recovery-enabled-label').textContent = enabled ? '开启' : '关闭';
    $('#avoid-today-label').textContent = form.elements.avoidTodaySuccessfulTasks.checked ? '开启' : '关闭';
    syncErrorPauseControls();
  }

  function renderConfig() {
    if (!state.config) return;
    const form = $('#config-form');
    form.elements.minWaitMinutes.value = secondsToMinutes(state.config.minWaitSeconds);
    form.elements.maxWaitMinutes.value = secondsToMinutes(state.config.maxWaitSeconds);
    form.elements.startJitterMinutes.value = secondsToMinutes(state.config.startJitterMaxSeconds);
    form.elements.maxAttempts.value = state.config.maxGenerationAttempts;
    form.elements.timeoutSeconds.value = state.config.codexTimeoutSeconds;
    form.elements.dedupCount.value = state.config.recentDedupCount;
    form.elements.maxOutputChars.value = state.config.maxOutputChars;
    form.elements.recoveryEnabled.checked = state.config.recoveryEnabled;
    form.elements.recoveryConcurrency.value = state.config.recoveryConcurrency;
    form.elements.recoveryMaxLaunches.value = state.config.recoveryMaxLaunches;
    form.elements.recoveryMaxSeconds.value = state.config.recoveryMaxSeconds;
    form.elements.workerStaggerMinSeconds.value = state.config.workerStaggerMinSeconds;
    form.elements.workerStaggerMaxSeconds.value = state.config.workerStaggerMaxSeconds;
    form.elements.maxWorkerStartsPerMinute.value = state.config.maxWorkerStartsPerMinute;
    form.elements.sessionRotationSeconds.value = state.config.sessionRotationSeconds;
    form.elements.recoveryTaskMode.value = state.config.recoveryTaskMode;
    form.elements.avoidTodaySuccessfulTasks.checked = state.config.avoidTodaySuccessfulTasks;
    errorPauseFields.forEach(([enabledName, secondsName]) => {
      form.elements[enabledName].checked = Boolean(state.config[enabledName]);
      form.elements[secondsName].value = Number(state.config[secondsName] || 0);
    });
    syncRecoveryControls();
    renderWindowsEditor();
    updateConfigDirty();
    clearErrors(form);
    if (state.status) renderStatus();
  }

  function renderWindowsEditor() {
    const editor = $('#windows-editor');
    editor.replaceChildren();
    const windows = state.config ? state.config.windows : [];
    windows.forEach((windowItem, index) => {
      const row = document.createElement('div');
      row.className = 'window-row';
      const number = document.createElement('span');
      number.className = 'window-number';
      number.textContent = String(index + 1);
      const start = createTimeField('开始', windowItem.start, index, 'start');
      const separator = document.createElement('span');
      separator.className = 'window-separator';
      separator.textContent = '至';
      const end = createTimeField('结束', windowItem.end, index, 'end');
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'icon-button';
      remove.title = '删除时段';
      remove.setAttribute('aria-label', `删除第 ${index + 1} 个时段`);
      remove.disabled = windows.length <= 1;
      const icon = document.createElement('i');
      icon.dataset.lucide = 'trash-2';
      remove.append(icon);
      remove.addEventListener('click', () => {
        readConfigForm();
        state.config.windows.splice(index, 1);
        renderWindowsEditor();
        updateConfigDirty();
      });
      row.append(number, start, separator, end, remove);
      editor.append(row);
    });
    refreshIcons(editor);
  }

  function createTimeField(labelText, value, index, key) {
    const label = document.createElement('label');
    label.className = 'field';
    const text = document.createElement('span');
    text.textContent = labelText;
    const input = document.createElement('input');
    input.type = key === 'end' ? 'text' : 'time';
    if (key === 'end') {
      input.inputMode = 'numeric';
      input.placeholder = 'HH:mm';
      input.pattern = '([01]\\d|2[0-3]):[0-5]\\d|24:00';
    }
    input.required = true;
    input.value = value;
    input.dataset.windowIndex = String(index);
    input.dataset.windowKey = key;
    input.addEventListener('input', () => {
      state.config.windows[index][key] = input.value;
      updateConfigDirty();
    });
    label.append(text, input);
    return label;
  }

  function readConfigForm() {
    if (!state.config) return null;
    const form = $('#config-form');
    const toSeconds = (name) => Math.round(Number(form.elements[name].value) * 60);
    state.config.minWaitSeconds = toSeconds('minWaitMinutes');
    state.config.maxWaitSeconds = toSeconds('maxWaitMinutes');
    state.config.startJitterMaxSeconds = toSeconds('startJitterMinutes');
    state.config.maxGenerationAttempts = Number(form.elements.maxAttempts.value);
    state.config.codexTimeoutSeconds = Number(form.elements.timeoutSeconds.value);
    state.config.recentDedupCount = Number(form.elements.dedupCount.value);
    state.config.maxOutputChars = Number(form.elements.maxOutputChars.value);
    state.config.recoveryEnabled = form.elements.recoveryEnabled.checked;
    state.config.recoveryConcurrency = Number(form.elements.recoveryConcurrency.value);
    state.config.recoveryMaxLaunches = Number(form.elements.recoveryMaxLaunches.value);
    state.config.recoveryMaxSeconds = Number(form.elements.recoveryMaxSeconds.value);
    state.config.workerStaggerMinSeconds = Number(form.elements.workerStaggerMinSeconds.value);
    state.config.workerStaggerMaxSeconds = Number(form.elements.workerStaggerMaxSeconds.value);
    state.config.maxWorkerStartsPerMinute = Number(form.elements.maxWorkerStartsPerMinute.value);
    state.config.sessionRotationSeconds = Number(form.elements.sessionRotationSeconds.value);
    state.config.recoveryTaskMode = form.elements.recoveryTaskMode.value;
    state.config.avoidTodaySuccessfulTasks = form.elements.avoidTodaySuccessfulTasks.checked;
    errorPauseFields.forEach(([enabledName, secondsName]) => {
      state.config[enabledName] = form.elements[enabledName].checked;
      state.config[secondsName] = Number(form.elements[secondsName].value);
    });
    $$('[data-window-index]', form).forEach((input) => {
      const index = Number(input.dataset.windowIndex);
      if (state.config.windows[index]) state.config.windows[index][input.dataset.windowKey] = input.value;
    });
    return state.config;
  }

  function canonicalConfig(config) {
    if (!config) return '';
    return JSON.stringify({
      minWaitSeconds: config.minWaitSeconds,
      maxWaitSeconds: config.maxWaitSeconds,
      startJitterMaxSeconds: config.startJitterMaxSeconds,
      maxGenerationAttempts: config.maxGenerationAttempts,
      codexTimeoutSeconds: config.codexTimeoutSeconds,
      recentDedupCount: config.recentDedupCount,
      maxOutputChars: config.maxOutputChars,
      recoveryEnabled: config.recoveryEnabled,
      recoveryConcurrency: config.recoveryConcurrency,
      recoveryMaxLaunches: config.recoveryMaxLaunches,
      recoveryMaxSeconds: config.recoveryMaxSeconds,
      workerStaggerMinSeconds: config.workerStaggerMinSeconds,
      workerStaggerMaxSeconds: config.workerStaggerMaxSeconds,
      maxWorkerStartsPerMinute: config.maxWorkerStartsPerMinute,
      sessionRotationSeconds: config.sessionRotationSeconds,
      recoveryTaskMode: config.recoveryTaskMode,
      avoidTodaySuccessfulTasks: config.avoidTodaySuccessfulTasks,
      ...Object.fromEntries(errorPauseFields.flatMap(([enabledName, secondsName]) => [
        [enabledName, config[enabledName]], [secondsName, config[secondsName]]
      ])),
      windows: config.windows
    });
  }

  function updateConfigDirty() {
    if (!state.config || !state.savedConfig) return;
    readConfigForm();
    const dirty = canonicalConfig(state.config) !== canonicalConfig(state.savedConfig);
    $('#save-config').disabled = !dirty;
    $('#discard-config').disabled = !dirty;
    $('#dirty-dot').hidden = !dirty;
    const label = $('#config-state');
    label.classList.toggle('dirty', dirty);
    label.classList.remove('error');
    label.lastChild.textContent = dirty ? '有尚未保存的修改' : '配置已同步';
    const icon = $('svg, i', label);
    if (icon && icon.tagName.toLowerCase() === 'svg') {
      const replacement = document.createElement('i');
      replacement.dataset.lucide = dirty ? 'circle-dot-dashed' : 'circle-check';
      icon.replaceWith(replacement);
      refreshIcons(label);
    }
  }

  function timeMinutes(value, allowEndOfDay = false) {
    if (allowEndOfDay && value === '24:00') return 1440;
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(value || '')) return NaN;
    const [hours, minutes] = value.split(':').map(Number);
    return hours * 60 + minutes;
  }

  function validateConfigForm(config) {
    clearErrors($('#config-form'));
    let valid = true;
    const integer = (field, value, min, max, message) => {
      if (!Number.isInteger(value) || value < min || value > max) {
        fieldError(field, message, $('#config-form'));
        valid = false;
      }
    };
    integer('minWaitMinutes', config.minWaitSeconds, 1, 86400, '请输入 1 秒至 24 小时之间的时长');
    integer('maxWaitMinutes', config.maxWaitSeconds, 1, 86400, '请输入 1 秒至 24 小时之间的时长');
    if (config.minWaitSeconds > config.maxWaitSeconds) {
      fieldError('maxWaitMinutes', '最长等待不能短于最短等待', $('#config-form'));
      valid = false;
    }
    integer('startJitterMinutes', config.startJitterMaxSeconds, 0, 86400, '请输入 0 至 24 小时之间的时长');
    integer('maxAttempts', config.maxGenerationAttempts, 1, 20, '请输入 1 至 20 的整数');
    integer('timeoutSeconds', config.codexTimeoutSeconds, 1, 3600, '请输入 1 至 3600 的整数');
    integer('dedupCount', config.recentDedupCount, 1, 10000, '请输入 1 至 10000 的整数');
    integer('maxOutputChars', config.maxOutputChars, 1, 10000, '请输入 1 至 10000 的整数');
    integer('recoveryConcurrency', config.recoveryConcurrency, 1, 10, '请输入 1 至 10 的整数');
    integer('recoveryMaxLaunches', config.recoveryMaxLaunches, 1, 100, '请输入 1 至 100 的整数');
    integer('recoveryMaxSeconds', config.recoveryMaxSeconds, 30, 3600, '请输入 30 至 3600 的整数');
    integer('workerStaggerMinSeconds', config.workerStaggerMinSeconds, 0, 60, '请输入 0 至 60 的整数');
    integer('workerStaggerMaxSeconds', config.workerStaggerMaxSeconds, 0, 60, '请输入 0 至 60 的整数');
    integer('maxWorkerStartsPerMinute', config.maxWorkerStartsPerMinute, 1, 600, '请输入 1 至 600 的整数');
    integer('sessionRotationSeconds', config.sessionRotationSeconds, 0, 86400, '请输入 0 至 86400 的整数');
    if (config.workerStaggerMinSeconds > config.workerStaggerMaxSeconds) {
      fieldError('workerStaggerMaxSeconds', '启动错峰上限不能短于下限', $('#config-form'));
      valid = false;
    }
    if (config.recoveryEnabled) {
      if (config.recoveryMaxLaunches < config.recoveryConcurrency) {
        fieldError('recoveryMaxLaunches', '必须至少容纳一组完整并发槽位', $('#config-form'));
        valid = false;
      }
      if (config.recoveryMaxSeconds < config.codexTimeoutSeconds) {
        fieldError('recoveryMaxSeconds', '恢复最长时间不能短于单次调用超时', $('#config-form'));
        valid = false;
      }
      if (config.maxWorkerStartsPerMinute < config.recoveryConcurrency) {
        fieldError('maxWorkerStartsPerMinute', '每分钟启动上限不能低于恢复并发数', $('#config-form'));
        valid = false;
      }
    }
    errorPauseFields.forEach(([enabledName, secondsName]) => {
      if (typeof config[enabledName] !== 'boolean') valid = false;
      integer(secondsName, config[secondsName], 0, 86400, '请输入 0 至 86400 的整数');
    });
    if (!['distinct', 'same'].includes(config.recoveryTaskMode)) valid = false;

    if (!Array.isArray(config.windows) || config.windows.length < 1 || config.windows.length > 8) {
      $('[data-error-for="windows"]').textContent = '时间段数量必须为 1 至 8 个';
      valid = false;
    } else {
      let previousEnd = -1;
      let shortest = Infinity;
      for (const windowItem of config.windows) {
        const start = timeMinutes(windowItem.start);
        const end = timeMinutes(windowItem.end, true);
        if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) {
          $('[data-error-for="windows"]').textContent = '每个时段的结束时间必须晚于开始时间';
          valid = false;
          break;
        }
        if (start < previousEnd) {
          $('[data-error-for="windows"]').textContent = '时间段必须按顺序排列且不能重叠';
          valid = false;
          break;
        }
        shortest = Math.min(shortest, end - start);
        previousEnd = end;
      }
      if (valid && config.startJitterMaxSeconds >= shortest * 60) {
        fieldError('startJitterMinutes', '随机延迟必须短于最短的运行时间段', $('#config-form'));
        valid = false;
      }
    }
    return valid;
  }

  async function saveConfig(event) {
    event.preventDefault();
    const config = clone(readConfigForm());
    if (!validateConfigForm(config)) return;
    const runningAccounts = Number(state.status?.pool?.runningCount || 0);
    const legacyRunning = state.status?.mode !== 'account-pool' && state.status?.activeState === 'active';
    const confirmed = await confirmAction({
      title: '保存并应用配置？',
      message: runningAccounts > 0
        ? `共享配置会应用到全部账户，并逐个重启当前运行的 ${runningAccounts} 个账户；正在执行的请求可能会中断。`
        : legacyRunning ? '服务器原账号的旧调度会自动重启；正在执行的请求可能会中断。' : '共享配置会立即写入，账户下次启动时使用。',
      confirmText: '保存并应用',
      danger: false
    });
    if (!confirmed) return;
    const button = $('#save-config');
    setBusy(button, true, '应用中');
    let saved = false;
    try {
      const result = await api('/api/config', { method: 'PUT', body: config });
      state.config = clone(result);
      state.savedConfig = clone(result);
      renderConfig();
      renderOverviewWindows();
      saved = true;
      toast('共享配置已应用', runningAccounts > 0 ? `${runningAccounts} 个运行账户已逐个重新加载` : '全部账户将在下次运行时使用新配置');
      window.setTimeout(loadStatus, 900);
    } catch (error) {
      const label = $('#config-state');
      label.classList.add('error');
      const message = formatError(error, '配置应用失败，请检查服务日志');
      label.lastChild.textContent = message;
      toast('配置保存失败', message, 'error');
    } finally {
      setBusy(button, false);
      if (saved) updateConfigDirty();
    }
  }

  function renderOverviewWindows() {
    const list = $('#overview-windows');
    if (!state.config) return;
    list.replaceChildren();
    const current = state.status && state.status.activeWindow;
    state.config.windows.forEach((windowItem, index) => {
      const item = document.createElement('div');
      item.className = 'timeline-item';
      const label = `${windowItem.start}-${windowItem.end}`;
      const active = current && ((typeof current === 'string' && current.includes(windowItem.start)) || current.start === windowItem.start);
      if (active) item.classList.add('active');
      const dot = document.createElement('span');
      dot.className = 'timeline-state';
      const time = document.createElement('strong');
      time.textContent = `${windowItem.start} - ${windowItem.end}`;
      const description = document.createElement('span');
      description.textContent = active ? '当前运行时间段' : `第 ${index + 1} 个运行时间段`;
      item.append(dot, time, description);
      list.append(item);
    });
  }

  async function loadTasks(force = false) {
    if (state.tasks.length && !force) { renderTasks(); return; }
    const body = $('#tasks-body');
    body.replaceChildren(createTableMessage('正在加载任务'));
    try {
      const data = await api('/api/tasks');
      state.tasks = Array.isArray(data.tasks) ? data.tasks.map((task) => ({ id: Number(task.id), name: String(task.name), hint: String(task.hint) })) : [];
      state.taskRevision += 1;
      renderTasks();
    } catch (error) {
      body.replaceChildren(createTableMessage(formatError(error, '任务加载失败')));
      toast('任务加载失败', formatError(error), 'error');
    }
  }

  function createTableMessage(message) {
    const row = document.createElement('tr');
    const cell = document.createElement('td');
    cell.colSpan = 4;
    cell.className = 'table-empty';
    cell.textContent = message;
    row.append(cell);
    return row;
  }

  function filteredTasks() {
    const query = $('#task-search').value.trim().toLocaleLowerCase('zh-CN');
    if (!query) return state.tasks;
    return state.tasks.filter((task) => `${task.id} ${task.name} ${task.hint}`.toLocaleLowerCase('zh-CN').includes(query));
  }

  function renderTasks() {
    const tasks = filteredTasks();
    $('#task-count').textContent = `${state.tasks.length} 个任务${tasks.length !== state.tasks.length ? ` · 显示 ${tasks.length} 个` : ''}`;
    const body = $('#tasks-body');
    const mobile = $('#tasks-mobile');
    body.replaceChildren();
    mobile.replaceChildren();
    if (!tasks.length) {
      body.append(createTableMessage('没有找到匹配的任务'));
      const empty = document.createElement('p');
      empty.className = 'empty-state';
      empty.textContent = '没有找到匹配的任务';
      mobile.append(empty);
      return;
    }
    tasks.forEach((task) => {
      const row = document.createElement('tr');
      const id = document.createElement('td');
      id.textContent = String(task.id);
      const name = document.createElement('td');
      name.textContent = task.name;
      const hint = document.createElement('td');
      hint.textContent = task.hint;
      const actions = document.createElement('td');
      actions.className = 'actions-column';
      actions.append(createTaskActions(task));
      row.append(id, name, hint, actions);
      body.append(row);

      const card = document.createElement('article');
      card.className = 'mobile-task';
      const head = document.createElement('div');
      head.className = 'mobile-task-head';
      const title = document.createElement('div');
      title.className = 'mobile-task-title';
      const number = document.createElement('span');
      number.textContent = `#${task.id}`;
      const strong = document.createElement('strong');
      strong.textContent = task.name;
      title.append(number, strong);
      head.append(title, createTaskActions(task));
      const text = document.createElement('p');
      text.textContent = task.hint;
      card.append(head, text);
      mobile.append(card);
    });
    refreshIcons($('#page-tasks'));
  }

  function createTaskActions(task) {
    const actions = document.createElement('div');
    actions.className = 'table-actions';
    const edit = document.createElement('button');
    edit.type = 'button';
    edit.className = 'table-action';
    edit.title = '编辑任务';
    edit.setAttribute('aria-label', `编辑任务 ${task.name}`);
    const editIcon = document.createElement('i');
    editIcon.dataset.lucide = 'pencil';
    edit.append(editIcon);
    edit.addEventListener('click', () => openTaskDialog(task));
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'table-action delete';
    remove.title = '删除任务';
    remove.setAttribute('aria-label', `删除任务 ${task.name}`);
    const removeIcon = document.createElement('i');
    removeIcon.dataset.lucide = 'trash-2';
    remove.append(removeIcon);
    remove.disabled = state.tasks.length <= 1;
    remove.addEventListener('click', () => deleteTask(task));
    actions.append(edit, remove);
    return actions;
  }

  function nextTaskId() {
    return state.tasks.reduce((max, task) => Math.max(max, task.id), 0) + 1;
  }

  function openTaskDialog(task = null) {
    clearErrors($('#task-form'));
    $('#task-form-message').hidden = true;
    $('#task-dialog-title').textContent = task ? '编辑任务' : '添加任务';
    $('#task-original-id').value = task ? String(task.id) : '';
    $('#task-id').value = task ? String(task.id) : String(nextTaskId());
    $('#task-name').value = task ? task.name : '';
    $('#task-hint').value = task ? task.hint : '';
    $('#task-dialog').showModal();
    window.setTimeout(() => $('#task-name').focus(), 0);
  }

  function validateTask(task, originalId) {
    clearErrors($('#task-form'));
    let valid = true;
    if (!Number.isInteger(task.id) || task.id < 1 || task.id > 1000000) { fieldError('taskId', '编号必须是 1 至 1000000 的整数', $('#task-form')); valid = false; }
    if (state.tasks.some((item) => item.id === task.id && item.id !== originalId)) { fieldError('taskId', '该编号已被其他任务使用', $('#task-form')); valid = false; }
    if (!task.name || task.name.length > 200 || /[\r\n\t|]/.test(task.name)) { fieldError('taskName', '名称不能为空，且不能包含换行、制表符或 |', $('#task-form')); valid = false; }
    if (!task.hint || task.hint.length > 2000 || /[\r\n\t|]/.test(task.hint)) { fieldError('taskHint', '说明不能为空，且不能包含换行、制表符或 |', $('#task-form')); valid = false; }
    return valid;
  }

  async function saveTask(event) {
    event.preventDefault();
    const originalValue = $('#task-original-id').value;
    const originalId = originalValue ? Number(originalValue) : null;
    const task = { id: Number($('#task-id').value), name: $('#task-name').value.trim(), hint: $('#task-hint').value.trim() };
    if (!validateTask(task, originalId)) return;
    const next = state.tasks.map((item) => ({ ...item }));
    if (originalId === null) next.push(task);
    else {
      const index = next.findIndex((item) => item.id === originalId);
      if (index < 0) return;
      next[index] = task;
    }
    next.sort((a, b) => a.id - b.id);
    const button = $('#save-task');
    setBusy(button, true, '保存中');
    try {
      const result = await api('/api/tasks', { method: 'PUT', body: { tasks: next } });
      state.tasks = result.tasks;
      $('#task-dialog').close();
      renderTasks();
      toast(originalId === null ? '任务已添加' : '任务已更新', '新任务列表将在下一轮生成时生效');
    } catch (error) {
      $('#task-form-message').hidden = false;
      $('#task-form-message').textContent = formatError(error, '任务保存失败');
    } finally {
      setBusy(button, false);
    }
  }

  async function deleteTask(task) {
    const confirmed = await confirmAction({ title: '删除这个任务？', message: `任务“${task.name}”将从随机任务池中移除，已有历史记录不会删除。`, confirmText: '删除任务', danger: true });
    if (!confirmed) return;
    const next = state.tasks.filter((item) => item.id !== task.id);
    try {
      const result = await api('/api/tasks', { method: 'PUT', body: { tasks: next } });
      state.tasks = result.tasks;
      renderTasks();
      toast('任务已删除', '任务池已更新');
    } catch (error) {
      toast('删除任务失败', formatError(error), 'error');
    }
  }

  function historyFilterScope() {
    return JSON.stringify({
      view: state.historyView,
      accountId: $('#history-account').value || 'all',
      date: $('#history-date').value || '',
      task: $('#history-query').value.trim()
    });
  }

  function historyRequest({ offset = state.historyOffset, limit = state.historyLimit } = {}) {
    const accountId = $('#history-account').value || 'all';
    const params = new URLSearchParams({ offset: String(offset), limit: String(limit) });
    const date = $('#history-date').value;
    const task = $('#history-query').value.trim();
    if (date) params.set('date', date);
    if (task) params.set('task', task);
    if (state.historyView === 'trash') {
      if (accountId === 'all') throw new Error('请先选择一个账户再查看回收站');
      return { endpoint: `/api/accounts/${accountId}/history-trash?${params.toString()}`, scope: historyFilterScope() };
    }
    params.set('accountId', accountId);
    return { endpoint: `/api/history?${params.toString()}`, scope: historyFilterScope() };
  }

  function clearHistorySelection(scope = '') {
    state.historySelection.clear();
    state.historySelectionScope = scope;
    state.historySelectionAll = false;
    state.historySelectionLoading = false;
    state.historySelectionProgress = 0;
    state.historySelectionRequestId += 1;
  }

  function ensureHistorySelectionScope(scope) {
    if (state.historySelectionScope !== scope) clearHistorySelection(scope);
  }

  async function loadHistory(reset = false) {
    if (reset) state.historyOffset = 0;
    const requestId = ++state.historyRequestId;
    const list = $('#history-list');
    let request;
    try {
      request = historyRequest();
      const scopeChanged = state.historySelectionScope !== request.scope;
      ensureHistorySelectionScope(request.scope);
      if (scopeChanged) state.historyTotal = 0;
    } catch (error) {
      state.historyTotal = 0;
      state.historyItems = [];
      updateHistorySelectionBar();
      const empty = document.createElement('p');
      empty.className = 'empty-state';
      empty.textContent = formatError(error, '记录加载失败');
      list.replaceChildren(empty);
      toast('记录加载失败', formatError(error), 'error');
      return;
    }
    state.historyItems = [];
    updateHistorySelectionBar();
    const loading = document.createElement('p');
    loading.className = 'empty-state';
    loading.textContent = '正在加载生成记录';
    list.replaceChildren(loading);
    try {
      const data = await api(request.endpoint);
      if (requestId !== state.historyRequestId || request.scope !== historyFilterScope()) return;
      state.historyTotal = Number(data.total || 0);
      state.historyItems = Array.isArray(data.items) ? data.items : [];
      renderHistory(state.historyItems);
    } catch (error) {
      if (requestId !== state.historyRequestId || request.scope !== historyFilterScope()) return;
      state.historyTotal = 0;
      state.historyOffset = 0;
      state.historyItems = [];
      clearHistorySelection(request.scope);
      updateHistorySelectionBar();
      const empty = document.createElement('p');
      empty.className = 'empty-state';
      empty.textContent = formatError(error, '记录加载失败');
      list.replaceChildren(empty);
      $('#history-total').textContent = '0 条记录';
      $('#history-page').textContent = '第 1 / 1 页';
      $('#history-prev').disabled = true;
      $('#history-next').disabled = true;
      toast('记录加载失败', formatError(error), 'error');
    }
  }

  function renderHistory(items) {
    const list = $('#history-list');
    list.replaceChildren();
    if (!items.length) {
      const empty = document.createElement('p');
      empty.className = 'empty-state';
      empty.textContent = '当前条件下没有生成记录';
      list.append(empty);
    } else {
      items.forEach((item) => list.append(createHistoryRow(item, { trash: state.historyView === 'trash', selectable: true })));
    }
    const page = Math.floor(state.historyOffset / state.historyLimit) + 1;
    const pages = Math.max(1, Math.ceil(state.historyTotal / state.historyLimit));
    $('#history-total').textContent = `${state.historyTotal} 条记录`;
    $('#history-page').textContent = `第 ${page} / ${pages} 页`;
    $('#history-prev').disabled = state.historyOffset <= 0;
    $('#history-next').disabled = state.historyOffset + state.historyLimit >= state.historyTotal;
    updateHistorySelectionBar();
    refreshIcons(list);
  }

  function historySelectionKey(item) {
    return `${item.accountId || 'legacy'}:${item.id || ''}`;
  }

  function historyRecordEditable(item) {
    return Boolean(item?.id && item?.accountId && item.accountId !== 'legacy');
  }

  function selectedHistoryItems() {
    return [...state.historySelection].map((key) => {
      const separator = key.indexOf(':');
      if (separator <= 0) return null;
      const accountId = key.slice(0, separator);
      const id = key.slice(separator + 1);
      return accountId && accountId !== 'legacy' && id ? { accountId, id } : null;
    }).filter(Boolean);
  }

  function selectedHistoryCount() {
    return state.historySelectionAll ? state.historyTotal : selectedHistoryItems().length;
  }

  function historyFilterBody() {
    return {
      date: $('#history-date').value || '',
      query: $('#history-query').value.trim()
    };
  }

  function updateVisibleHistorySelection() {
    $$('.history-select', $('#history-list')).forEach((checkbox) => {
      const key = checkbox.dataset.historySelectionKey;
      checkbox.checked = Boolean(key && (state.historySelectionAll || state.historySelection.has(key)));
      checkbox.disabled = state.historySelectionLoading;
    });
  }

  function historyAction(icon, title, action, danger = false) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = `table-action${danger ? ' delete' : ''}`;
    button.title = title;
    button.setAttribute('aria-label', title);
    button.append(createIcon(icon));
    button.addEventListener('click', () => action(button));
    return button;
  }

  function createHistoryRow(item, { trash = false, selectable = false, detail = false } = {}) {
    const editable = historyRecordEditable(item);
    const row = document.createElement('article');
    row.className = `history-item${!selectable || !editable ? ' without-select' : ''}`;
    if (selectable && editable) {
      const checkbox = document.createElement('input');
      checkbox.type = 'checkbox';
      checkbox.className = 'history-select';
      const key = historySelectionKey(item);
      checkbox.dataset.historySelectionKey = key;
      checkbox.checked = state.historySelection.has(key);
      checkbox.disabled = state.historySelectionLoading;
      checkbox.setAttribute('aria-label', `选择 ${item.taskName || `任务 ${item.taskId}`}`);
      checkbox.addEventListener('change', () => {
        ensureHistorySelectionScope(historyFilterScope());
        if (state.historySelectionAll) {
          state.historySelectionAll = false;
          state.historySelection.clear();
          state.historyItems.filter(historyRecordEditable).forEach((record) => state.historySelection.add(historySelectionKey(record)));
        }
        if (checkbox.checked) state.historySelection.add(key); else state.historySelection.delete(key);
        updateVisibleHistorySelection();
        updateHistorySelectionBar();
      });
      row.append(checkbox);
    }
    const meta = document.createElement('div');
    meta.className = 'history-record-meta';
    const time = document.createElement('time');
    time.className = 'history-time';
    const timestamp = item.createdAt || item.timestamp;
    time.textContent = formatFullDateTime(timestamp);
    const sourceDate = new Date(typeof timestamp === 'number' && timestamp < 1e12 ? timestamp * 1000 : timestamp);
    if (!Number.isNaN(sourceDate.getTime())) {
      time.dateTime = sourceDate.toISOString();
      time.title = `原始时间：${sourceDate.toISOString()}（UTC）；面板按北京时间 UTC+8 显示`;
    }
    const chip = document.createElement('span');
    chip.className = 'account-chip';
    chip.title = item.accountId || 'legacy';
    chip.append(createIcon('key-round'));
    const chipText = document.createElement('span');
    chipText.textContent = item.accountName || (item.accountId === 'legacy' ? '旧服务记录' : '未知账户');
    chip.append(chipText);
    meta.append(time, chip);
    const task = document.createElement('div');
    task.className = 'history-record-task';
    const taskName = document.createElement('span');
    taskName.className = 'history-task';
    taskName.textContent = item.taskName || `任务 #${item.taskId}`;
    const taskId = document.createElement('span');
    taskId.className = 'history-task-id';
    taskId.textContent = `任务 #${item.taskId || '--'}${item.edited ? ' · 已编辑' : ''}`;
    task.append(taskName, taskId);
    const content = document.createElement('p');
    content.className = 'history-content';
    content.textContent = item.content || '';
    const actions = document.createElement('div');
    actions.className = 'history-actions';
    if (editable && trash) {
      actions.append(
        historyAction('rotate-ccw', '恢复记录', (button) => restoreHistoryRecord(item, button)),
        historyAction('trash-2', '永久删除', (button) => purgeHistoryRecord(item, button), true)
      );
    } else if (editable) {
      actions.append(
        historyAction('pencil', '编辑记录', () => openHistoryEditDialog(item)),
        historyAction('trash-2', '移入回收站', (button) => deleteHistoryRecord(item, button), true)
      );
    }
    row.append(meta, task, content, actions);
    if (detail) row.dataset.detailHistory = 'true';
    return row;
  }

  function updateHistorySelectionBar() {
    const bar = $('#history-selection-bar');
    const count = selectedHistoryCount();
    const master = $('#history-select-all');
    const allSelected = state.historySelectionAll || (state.historyTotal > 0 && count === state.historyTotal);
    master.checked = allSelected;
    master.indeterminate = !allSelected && count > 0;
    master.disabled = state.historyTotal === 0;
    $('#history-select-all-label').textContent = `选择全部结果（${state.historyTotal} 条）`;
    bar.hidden = state.historyTotal === 0;
    $('#history-selection-count').textContent = state.historySelectionAll ? `已选择全部 ${count} 条` : `已选择 ${count} 条`;
    $('#delete-selected-history').hidden = state.historyView !== 'active';
    $('#restore-selected-history').hidden = state.historyView !== 'trash';
    $('#purge-selected-history').hidden = state.historyView !== 'trash';
    $('#delete-selected-history').disabled = count === 0 || state.historySelectionLoading;
    $('#restore-selected-history').disabled = count === 0 || state.historySelectionLoading;
    $('#purge-selected-history').disabled = count === 0 || state.historySelectionLoading;
    $('span', $('#delete-selected-history')).textContent = state.historySelectionAll ? '全部移入回收站' : '移入回收站';
    $('span', $('#restore-selected-history')).textContent = state.historySelectionAll ? '全部恢复' : '批量恢复';
    $('span', $('#purge-selected-history')).textContent = state.historySelectionAll ? '全部永久删除' : '批量永久删除';
  }

  function selectAllHistoryResults(checked) {
    const scope = historyFilterScope();
    state.historySelection.clear();
    state.historySelectionScope = scope;
    state.historySelectionAll = Boolean(checked && state.historyTotal > 0);
    state.historySelectionLoading = false;
    state.historySelectionProgress = 0;
    state.historySelectionRequestId += 1;
    updateVisibleHistorySelection();
    updateHistorySelectionBar();
  }

  function setHistoryView(view) {
    if (!['active', 'trash'].includes(view)) return;
    if (view === 'trash' && $('#history-account').value === 'all') {
      if (!state.accounts.length) { toast('暂无可查看的账户', '', 'warning'); return; }
      $('#history-account').value = state.accounts[0].id;
      toast('回收站按账户隔离', `已切换到 ${state.accounts[0].name}`);
    }
    state.historyView = view;
    clearHistorySelection();
    $$('[data-history-view]').forEach((button) => button.classList.toggle('active', button.dataset.historyView === view));
    loadHistory(true);
  }

  function openHistoryEditDialog(item) {
    const form = $('#history-edit-form');
    form.reset();
    clearErrors(form);
    $('#history-edit-message').hidden = true;
    $('#history-edit-account-id').value = item.accountId;
    $('#history-edit-record-id').value = item.id;
    $('#history-edit-revision').value = String(item.revision || 1);
    $('#history-edit-task-id').value = String(item.taskId || '');
    $('#history-edit-task-name').value = item.taskName || '';
    $('#history-edit-content').value = item.content || '';
    $('#history-edit-dialog').showModal();
    window.setTimeout(() => $('#history-edit-task-name').focus(), 0);
  }

  async function saveHistoryRecord(event) {
    event.preventDefault();
    const form = $('#history-edit-form');
    clearErrors(form);
    $('#history-edit-message').hidden = true;
    const input = {
      taskId: Number($('#history-edit-task-id').value),
      taskName: $('#history-edit-task-name').value.trim(),
      content: $('#history-edit-content').value.trim(),
      revision: Number($('#history-edit-revision').value)
    };
    let valid = true;
    if (!Number.isSafeInteger(input.taskId) || input.taskId < 1) { fieldError('historyTaskId', '请输入有效的正整数任务编号', form); valid = false; }
    if (!input.taskName || input.taskName.length > 200) { fieldError('historyTaskName', '任务名称不能为空且不能超过 200 个字符', form); valid = false; }
    if (!input.content || input.content.length > 10000) { fieldError('historyContent', '内容不能为空且不能超过 10000 个字符', form); valid = false; }
    if (!valid) return;
    const accountId = $('#history-edit-account-id').value;
    const recordId = $('#history-edit-record-id').value;
    const button = $('#save-history-record');
    setBusy(button, true, '保存中');
    try {
      await api(`/api/accounts/${accountId}/history/${recordId}`, { method: 'PATCH', body: input });
      $('#history-edit-dialog').close();
      toast('生成记录已更新', '兼容历史文件与每日输出已同步重建');
      await refreshHistoryViews();
    } catch (error) {
      $('#history-edit-message').hidden = false;
      $('#history-edit-message').textContent = formatError(error, '记录保存失败');
    } finally { setBusy(button, false); }
  }

  async function deleteHistoryRecord(item, button) {
    const confirmed = await confirmAction({ title: '将记录移入回收站？', message: `“${item.taskName}”会从去重历史和每日输出中移除，30 天内可以恢复。`, confirmText: '移入回收站', danger: true });
    if (!confirmed) return;
    setBusy(button, true);
    try {
      await api(`/api/accounts/${item.accountId}/history/${item.id}`, { method: 'DELETE' });
      clearHistorySelection(historyFilterScope());
      toast('记录已移入回收站', '该内容现在可能被调度器再次生成');
      await refreshHistoryViews();
    } catch (error) { toast('删除记录失败', formatError(error), 'error'); }
    finally { setBusy(button, false); }
  }

  async function restoreHistoryRecord(item, button) {
    setBusy(button, true);
    try {
      await api(`/api/accounts/${item.accountId}/history/${item.id}/restore`, { method: 'POST', body: {} });
      clearHistorySelection(historyFilterScope());
      toast('记录已恢复', '去重历史与每日输出已重新同步');
      await refreshHistoryViews();
    } catch (error) { toast('恢复记录失败', formatError(error), 'error'); }
    finally { setBusy(button, false); }
  }

  async function purgeHistoryRecord(item, button) {
    const confirmed = await confirmAction({ title: '永久删除这条记录？', message: '此操作无法从面板恢复，但审计日志会保留操作事件。', confirmText: '永久删除', danger: true });
    if (!confirmed) return;
    setBusy(button, true);
    try {
      await api(`/api/accounts/${item.accountId}/history/${item.id}/purge`, { method: 'DELETE' });
      clearHistorySelection(historyFilterScope());
      toast('回收站记录已永久删除');
      await refreshHistoryViews();
    } catch (error) { toast('永久删除失败', formatError(error), 'error'); }
    finally { setBusy(button, false); }
  }

  async function deleteSelectedHistory() {
    const selected = selectedHistoryItems();
    const all = state.historySelectionAll;
    const count = selectedHistoryCount();
    if (!count) return;
    const confirmed = await confirmAction({ title: all ? `将全部 ${count} 条记录移入回收站？` : `将 ${count} 条记录移入回收站？`, message: all ? '当前筛选条件下的全部记录都会移入回收站，不受分页数量限制。' : '这些记录会从各自账户的去重历史和每日输出中移除。', confirmText: all ? '全部移入回收站' : '批量移除', danger: true });
    if (!confirmed) return;
    const button = $('#delete-selected-history');
    setBusy(button, true, '处理中');
    try {
      if (all) {
        const accountId = $('#history-account').value || 'all';
        const result = await api('/api/history/delete-all', { method: 'POST', body: { accountId, ...historyFilterBody() } });
        if (result.failures?.length) throw new Error(`已处理 ${result.count} 条，${result.failures.length} 个账户未完成：${result.failures[0].accountName} ${result.failures[0].message}`);
        toast('全部记录已移入回收站', `服务端共处理 ${result.count} 条记录`);
      } else {
        const batches = historyOperationBatches(selected);
        const results = await executeHistoryBatches(batches, 'batch-delete', 'POST');
        const failed = results.filter((result) => result.status === 'rejected');
        const succeeded = selected.length - failed.reduce((total, result) => total + result.ids.length, 0);
        if (failed.length) throw new Error(`已处理 ${succeeded} 条，${failed.length} 个批次未完成：${formatError(failed[0].reason)}`);
        toast('选中记录已移入回收站', `共处理 ${selected.length} 条记录`);
      }
    } catch (error) { toast('批量删除未完全成功', formatError(error), 'error'); }
    finally {
      setBusy(button, false);
      clearHistorySelection(historyFilterScope());
      await refreshHistoryViews();
    }
  }

  function groupHistoryRecordsByAccount(items) {
    const groups = new Map();
    items.forEach((item) => {
      if (!groups.has(item.accountId)) groups.set(item.accountId, []);
      groups.get(item.accountId).push(item.id);
    });
    return groups;
  }

  function historyOperationBatches(items) {
    return [...groupHistoryRecordsByAccount(items)].flatMap(([accountId, ids]) => {
      const batches = [];
      for (let offset = 0; offset < ids.length; offset += 500) batches.push({ accountId, ids: ids.slice(offset, offset + 500) });
      return batches;
    });
  }

  async function executeHistoryBatches(batches, endpoint, method) {
    const results = [];
    for (const batch of batches) {
      try {
        await api(`/api/accounts/${batch.accountId}/history/${endpoint}`, { method, body: { ids: batch.ids } });
        results.push({ ...batch, status: 'fulfilled' });
      } catch (reason) {
        results.push({ ...batch, status: 'rejected', reason });
      }
    }
    return results;
  }

  async function runSelectedHistoryAction({ endpoint, allEndpoint, method, title, message, confirmText, successTitle, successMessage, buttonId }) {
    const selected = selectedHistoryItems();
    const all = state.historySelectionAll;
    const count = selectedHistoryCount();
    if (!count) return;
    const confirmed = await confirmAction({ title: all ? `${title}当前筛选的全部 ${count} 条记录？` : `${title} ${count} 条记录？`, message: all ? `${message} 当前筛选条件下的全部记录都会处理，不受分页数量限制。` : message, confirmText: all ? `全部${confirmText.replace(/^批量/u, '')}` : confirmText, danger: true });
    if (!confirmed) return;
    const button = $(buttonId);
    setBusy(button, true, '处理中');
    try {
      let processed = selected.length;
      if (all) {
        const accountId = $('#history-account').value;
        const result = await api(`/api/accounts/${accountId}/history/${allEndpoint}`, { method, body: historyFilterBody() });
        processed = Number(result.count || 0);
      } else {
        const batches = historyOperationBatches(selected);
        const results = await executeHistoryBatches(batches, endpoint, method);
        const failed = results.filter((result) => result.status === 'rejected');
        const failedCount = failed.reduce((total, result) => total + result.ids.length, 0);
        if (failed.length) throw new Error(`已处理 ${selected.length - failedCount} 条，${failed.length} 个批次未完成：${formatError(failed[0].reason)}`);
      }
      toast(successTitle, all ? `服务端共处理 ${processed} 条记录` : (successMessage || `共处理 ${processed} 条记录`));
    } catch (error) {
      toast(`${title}未完全成功`, formatError(error), 'error');
    } finally {
      setBusy(button, false);
      clearHistorySelection(historyFilterScope());
      await refreshHistoryViews();
    }
  }

  async function restoreSelectedHistory() {
    return runSelectedHistoryAction({
      endpoint: 'batch-restore', allEndpoint: 'restore-all', method: 'POST', title: '恢复',
      message: '这些记录会重新加入去重历史和每日输出。', confirmText: '批量恢复',
      successTitle: '选中记录已恢复', successMessage: '去重历史与每日输出已重新同步', buttonId: '#restore-selected-history'
    });
  }

  async function purgeSelectedHistory() {
    return runSelectedHistoryAction({
      endpoint: 'batch-purge', allEndpoint: 'purge-all', method: 'DELETE', title: '永久删除',
      message: '此操作无法从面板恢复，但审计日志会保留操作事件。', confirmText: '批量永久删除',
      successTitle: '选中回收站记录已永久删除', buttonId: '#purge-selected-history'
    });
  }

  async function loadDetailHistory() {
    const account = state.accounts.find((item) => item.id === state.selectedAccountId);
    if (!account) return;
    const list = $('#detail-history-list');
    try {
      const data = await api(`/api/accounts/${account.id}/history?limit=20&offset=0`);
      state.detailHistoryItems = Array.isArray(data.items) ? data.items : [];
      $('#detail-history-total').textContent = `${Number(data.total || 0)} 条记录，显示最近 ${state.detailHistoryItems.length} 条`;
      list.replaceChildren();
      if (!state.detailHistoryItems.length) {
        const empty = document.createElement('p'); empty.className = 'empty-state'; empty.textContent = '该账户暂无生成记录'; list.append(empty);
      } else state.detailHistoryItems.forEach((item) => list.append(createHistoryRow(item, { detail: true })));
      refreshIcons(list);
    } catch (error) {
      const empty = document.createElement('p'); empty.className = 'empty-state'; empty.textContent = formatError(error, '账户记录读取失败'); list.replaceChildren(empty);
    }
  }

  async function refreshHistoryViews() {
    const jobs = [loadAccounts()];
    if (state.activePage === 'history') jobs.push(loadHistory());
    if (state.accountDetailOpen && state.accountDetailTab === 'history') jobs.push(loadDetailHistory());
    await Promise.allSettled(jobs);
  }

  async function loadLogs() {
    const button = $('#refresh-logs');
    setBusy(button, true, '刷新中');
    try {
      const limit = Number($('#log-limit').value || 200);
      const accountId = $('#log-account').value || 'all';
      const fileSelect = $('#log-file');
      let data;
      if (accountId === 'all') {
        data = await api(`/api/logs?accountId=all&limit=${limit}`);
        state.logEntries = Array.isArray(data.items) ? data.items : String(data.logs || '').split(/\r?\n/u).filter(Boolean).map((line) => ({ line }));
        state.logFiles = [];
        fileSelect.disabled = true;
        $('#log-actions').hidden = true;
      } else {
        const files = await api(`/api/accounts/${accountId}/logs/files`);
        state.logFiles = Array.isArray(files.files) ? files.files : [];
        populateLogFiles(fileSelect, state.logFiles);
        fileSelect.disabled = false;
        const fileId = fileSelect.value || 'runtime.log';
        data = await api(`/api/accounts/${accountId}/logs?limit=${limit}&file=${encodeURIComponent(fileId)}`);
        state.logEntries = String(data.logs || '').split(/\r?\n/u).filter(Boolean).map((line) => ({ accountId, accountName: data.account?.name || '', line }));
        $('#log-actions').hidden = false;
      }
      state.logText = state.logEntries.map((item) => item.line).join('\n');
      renderLogs();
      $('#logs-updated').textContent = `刷新于 ${new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }).format(new Date())}`;
    } catch (error) {
      const empty = document.createElement('p');
      empty.className = 'log-empty';
      empty.textContent = formatError(error, '日志读取失败');
      $('#log-viewer').replaceChildren(empty);
      toast('日志读取失败', formatError(error), 'error');
    } finally {
      setBusy(button, false);
    }
  }

  function renderLogs() {
    const query = $('#log-search').value.trim().toLocaleLowerCase('zh-CN');
    const entries = state.logEntries.filter((item) => !query || `${item.accountName || ''}\n${item.line}`.toLocaleLowerCase('zh-CN').includes(query));
    renderLogEntries($('#log-viewer'), entries, { showAccount: ($('#log-account').value || 'all') === 'all', empty: query ? '没有匹配的日志' : '暂无日志' });
  }

  function renderLogEntries(viewer, entries, { showAccount = false, empty: emptyMessage = '暂无日志' } = {}) {
    viewer.replaceChildren();
    if (!entries.length) {
      const emptyNode = document.createElement('p');
      emptyNode.className = 'log-empty';
      emptyNode.textContent = emptyMessage;
      viewer.append(emptyNode);
      return;
    }
    entries.forEach((entry) => {
      const line = String(entry.line || '');
      const row = document.createElement('div');
      const lowered = line.toLowerCase();
      const level = /error|failed|invalid|timeout|forbidden/.test(lowered) ? 'error' : /warning|retry|discard|pause/.test(lowered) ? 'warning' : 'info';
      row.className = `log-line ${level}${showAccount ? '' : ' without-account'}`;
      const parsed = splitLogLine(line);
      const time = document.createElement('span');
      time.className = 'log-time';
      time.textContent = parsed.timestamp;
      if (parsed.rawTimestamp) time.title = `原始时间：${parsed.rawTimestamp}（UTC）；面板按北京时间 UTC+8 显示`;
      const levelNode = document.createElement('span');
      levelNode.className = 'log-level';
      levelNode.textContent = level;
      const account = document.createElement('span');
      account.className = 'log-account';
      account.textContent = entry.accountName || '未知账户';
      account.title = entry.accountId || '';
      const text = document.createElement('span');
      text.className = 'log-message';
      text.textContent = parsed.message;
      row.append(time, levelNode);
      if (showAccount) row.append(account);
      row.append(text);
      viewer.append(row);
    });
    viewer.scrollTop = viewer.scrollHeight;
  }

  async function changePassword(event) {
    event.preventDefault();
    const form = $('#password-form');
    clearErrors(form);
    $('#password-message').hidden = true;
    const currentPassword = form.elements.currentPassword.value;
    const newPassword = form.elements.newPassword.value;
    const confirmPassword = form.elements.confirmPassword.value;
    let valid = true;
    if (!currentPassword) { fieldError('currentPassword', '请输入当前密码', form); valid = false; }
    if (newPassword.length < 12 || newPassword.length > 256) { fieldError('newPassword', '新密码长度必须为 12 至 256 位', form); valid = false; }
    if (newPassword !== confirmPassword) { fieldError('confirmPassword', '两次输入的新密码不一致', form); valid = false; }
    if (!valid) return;
    const confirmed = await confirmAction({ title: '更新登录密码？', message: '密码更新后当前会话将退出，需要使用新密码重新登录。', confirmText: '更新密码', danger: false });
    if (!confirmed) return;
    const button = $('#change-password');
    setBusy(button, true, '更新中');
    try {
      await api('/api/password', { method: 'POST', body: { currentPassword, newPassword } });
      form.reset();
      toast('密码已更新', '请使用新密码重新登录');
      window.setTimeout(showLogin, 700);
    } catch (error) {
      $('#password-message').hidden = false;
      $('#password-message').className = 'form-message error';
      $('#password-message').textContent = formatError(error, '密码更新失败');
    } finally {
      setBusy(button, false);
    }
  }

  function clearErrors(root) {
    $$('.field-error, .section-error', root).forEach((item) => { item.textContent = ''; });
    $$('[aria-invalid="true"]', root).forEach((item) => item.removeAttribute('aria-invalid'));
  }

  function fieldError(name, message, root = document) {
    const error = $(`[data-error-for="${name}"]`, root);
    if (error) error.textContent = message;
    const field = root.querySelector(`[name="${name}"], #${name}`);
    if (field) field.setAttribute('aria-invalid', 'true');
  }

  function confirmAction({ title, message, confirmText = '确认', danger = true }) {
    const dialog = $('#confirm-dialog');
    dialog.returnValue = 'cancel';
    $('#confirm-title').textContent = title;
    $('#confirm-message').textContent = message;
    const button = $('#confirm-action');
    button.textContent = confirmText;
    button.className = `button ${danger ? 'danger' : 'primary'}`;
    dialog.showModal();
    return new Promise((resolve) => {
      dialog.addEventListener('close', () => resolve(dialog.returnValue === 'confirm'), { once: true });
    });
  }

  function togglePassword(button) {
    const idOrName = button.dataset.togglePassword;
    const input = document.getElementById(idOrName) || document.querySelector(`[name="${idOrName}"]`);
    if (!input) return;
    const visible = input.type === 'text';
    input.type = visible ? 'password' : 'text';
    button.title = visible ? '显示密码' : '隐藏密码';
    button.setAttribute('aria-label', button.title);
    const current = $('svg, i', button);
    const icon = document.createElement('i');
    icon.dataset.lucide = visible ? 'eye' : 'eye-off';
    current.replaceWith(icon);
    refreshIcons(button);
  }

  function bindEvents() {
    $('#login-form').addEventListener('submit', handleLogin);
    $('#logout-button').addEventListener('click', logout);
    $$('[data-page]').forEach((button) => button.addEventListener('click', () => navigate(button.dataset.page)));
    $$('[data-page-link]').forEach((button) => button.addEventListener('click', () => navigate(button.dataset.pageLink)));
    $$('[data-toggle-password]').forEach((button) => button.addEventListener('click', () => togglePassword(button)));

    $('#manage-accounts').addEventListener('click', () => navigate('api-accounts'));

    $('#config-form').addEventListener('input', () => { syncRecoveryControls(); updateConfigDirty(); });
    $('#config-form').addEventListener('submit', saveConfig);
    $('#discard-config').addEventListener('click', () => { state.config = clone(state.savedConfig); renderConfig(); });
    $('#add-window').addEventListener('click', () => {
      readConfigForm();
      if (state.config.windows.length >= 8) { toast('最多设置 8 个时间段', '', 'warning'); return; }
      const ranges = state.config.windows.map((item) => ({ start: timeMinutes(item.start), end: timeMinutes(item.end, true) })).sort((a, b) => a.start - b.start);
      let cursor = 0;
      let slot = null;
      for (const range of ranges) {
        if (range.start - cursor >= 60) { slot = { start: cursor, end: cursor + 60 }; break; }
        cursor = Math.max(cursor, range.end);
      }
      if (!slot && 1440 - cursor >= 60) slot = { start: cursor, end: cursor + 60 };
      if (!slot) { toast('没有足够的空闲时间', '请先调整现有时间段，再添加新的时段', 'warning'); return; }
      const clock = (minutes) => `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
      state.config.windows.push({ start: clock(slot.start), end: clock(slot.end) });
      state.config.windows.sort((a, b) => timeMinutes(a.start) - timeMinutes(b.start));
      renderWindowsEditor();
      updateConfigDirty();
    });

    $('#add-task').addEventListener('click', () => openTaskDialog());
    $('#refresh-tasks').addEventListener('click', () => loadTasks(true));
    $('#task-search').addEventListener('input', renderTasks);
    $('#task-form').addEventListener('submit', saveTask);
    $$('[data-close-task-dialog]').forEach((button) => button.addEventListener('click', () => $('#task-dialog').close()));

    $('#history-filters').addEventListener('submit', (event) => { event.preventDefault(); loadHistory(true); });
    $('#reset-history').addEventListener('click', () => { $('#history-date').value = ''; $('#history-query').value = ''; $('#history-account').value = 'all'; setHistoryView('active'); });
    $('#history-account').addEventListener('change', () => {
      if (state.historyView === 'trash' && $('#history-account').value === 'all') setHistoryView('active');
      else loadHistory(true);
    });
    $$('[data-history-view]').forEach((button) => button.addEventListener('click', () => setHistoryView(button.dataset.historyView)));
    $('#history-select-all').addEventListener('change', (event) => selectAllHistoryResults(event.currentTarget.checked));
    $('#delete-selected-history').addEventListener('click', deleteSelectedHistory);
    $('#restore-selected-history').addEventListener('click', restoreSelectedHistory);
    $('#purge-selected-history').addEventListener('click', purgeSelectedHistory);
    $('#history-prev').addEventListener('click', () => { state.historyOffset = Math.max(0, state.historyOffset - state.historyLimit); loadHistory(); });
    $('#history-next').addEventListener('click', () => { state.historyOffset += state.historyLimit; loadHistory(); });
    $('#history-edit-form').addEventListener('submit', saveHistoryRecord);
    $$('[data-close-history-dialog]').forEach((button) => button.addEventListener('click', () => $('#history-edit-dialog').close()));

    $('#refresh-logs').addEventListener('click', loadLogs);
    $('#log-limit').addEventListener('change', loadLogs);
    $('#log-account').addEventListener('change', loadLogs);
    $('#log-file').addEventListener('change', loadLogs);
    $('#log-search').addEventListener('input', renderLogs);
    $('#download-log').addEventListener('click', () => downloadAccountLog($('#log-account').value, $('#log-file').value));
    $('#clear-log-file').addEventListener('click', () => {
      const account = state.accounts.find((item) => item.id === $('#log-account').value);
      if (account) clearAccountLogs(account.id, { scope: 'file', fileId: $('#log-file').value }, { title: '清空当前日志文件', message: `将清空 ${account.name} 的 ${$('#log-file').value}，操作不可撤销。`, success: '当前日志文件已清空' });
    });
    $('#clear-old-logs').addEventListener('click', () => {
      const account = state.accounts.find((item) => item.id === $('#log-account').value);
      const date = $('#log-clear-before').value;
      if (!date) { toast('请选择截止日期', '', 'warning'); return; }
      if (account) clearAccountLogs(account.id, { scope: 'before', before: `${date}T00:00:00.000Z` }, { title: '删除旧轮转日志', message: `将删除 ${account.name} 在 ${date} 之前的轮转日志，活动日志不受影响。`, success: '旧轮转日志已删除' });
    });
    $('#clear-all-logs').addEventListener('click', () => {
      const account = state.accounts.find((item) => item.id === $('#log-account').value);
      if (account) clearAccountLogs(account.id, { scope: 'all' }, { title: '清空该账户全部日志', message: `将清空 ${account.name} 的活动日志并删除全部轮转文件，操作不可撤销。`, success: '账户日志已全部清空' });
    });
    $('#password-form').addEventListener('submit', changePassword);

    $('#add-api-account').addEventListener('click', () => openApiAccountDialog());
    $('#import-legacy-account').addEventListener('click', (event) => importLegacyAccount(event.currentTarget));
    $('#legacy-account-action').addEventListener('click', () => { if (state.legacyAccount?.importedAccountId) openApiAccountDetail(state.legacyAccount.importedAccountId); });
    $('#back-to-api-accounts').addEventListener('click', closeApiAccountDetail);
    $$('[data-account-tab]').forEach((button) => button.addEventListener('click', () => setAccountDetailTab(button.dataset.accountTab)));
    $('#refresh-detail-history').addEventListener('click', loadDetailHistory);
    $('#manage-account-history').addEventListener('click', () => {
      $('#history-account').value = state.selectedAccountId || 'all';
      state.historyView = 'active';
      $$('[data-history-view]').forEach((button) => button.classList.toggle('active', button.dataset.historyView === 'active'));
      navigate('history');
    });
    $('#account-limits-form').addEventListener('input', () => { state.accountLimitsDirty = true; });
    $('#account-limits-form').addEventListener('submit', saveAccountLimits);
    $('#api-account-form').addEventListener('submit', saveApiAccount);
    $('#api-key-form').addEventListener('submit', replaceApiKey);
    $('#refresh-account-logs').addEventListener('click', loadApiAccountLogs);
    $('#detail-log-file').addEventListener('change', loadApiAccountLogs);
    $('#download-detail-log').addEventListener('click', () => downloadAccountLog(state.selectedAccountId, $('#detail-log-file').value));
    $('#clear-detail-log').addEventListener('click', () => {
      const account = state.accounts.find((item) => item.id === state.selectedAccountId);
      if (account) clearAccountLogs(account.id, { scope: 'file', fileId: $('#detail-log-file').value }, { title: '清空当前日志文件', message: `将清空 ${account.name} 的 ${$('#detail-log-file').value}，操作不可撤销。`, success: '当前日志文件已清空' });
    });
    $$('[data-close-api-account-dialog]').forEach((button) => button.addEventListener('click', () => { $('#api-account-key').value = ''; $('#api-account-dialog').close(); }));
    $$('[data-close-api-key-dialog]').forEach((button) => button.addEventListener('click', () => { $('#replacement-api-key').value = ''; $('#api-key-dialog').close(); }));
    $('#api-account-dialog').addEventListener('close', () => { $('#api-account-key').value = ''; });
    $('#api-key-dialog').addEventListener('close', () => { $('#replacement-api-key').value = ''; });
    window.addEventListener('popstate', applyLocationRoute);
  }

  function startClock() {
    const clock = $('#server-clock');
    const formatter = new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
    const update = () => { clock.textContent = formatter.format(new Date()); updateRuntimeClocks(); };
    update();
    window.setInterval(update, 1000);
  }

  document.addEventListener('DOMContentLoaded', () => {
    refreshIcons();
    bindEvents();
    startClock();
    initializeSession();
  });
})();
