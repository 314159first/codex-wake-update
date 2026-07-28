(() => {
  'use strict';

  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => Array.from(root.querySelectorAll(selector));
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
    logText: '',
    statusTimer: null,
    statusStream: null,
    activePage: 'overview'
  };

  const pageMeta = {
    overview: ['服务状态', '运行概览'],
    schedule: ['运行规则', '计划参数'],
    tasks: ['内容编排', '任务类型'],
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
    recovery_pause: '随机暂停',
    rate_limit_wait: '限流等待',
    rate_limit_pause: '限流暂停',
    winner_pending: '结果待提交',
    client_blocked: '客户端被拒绝',
    auth_failure: '认证失败',
    retry_wait: '等待重试',
    error_wait: '异常退避',
    circuit_open: '认证已熔断',
    policy_stopped: '策略已停止',
    error: '运行异常',
    running: '运行中'
  };

  const errorActionOptions = [
    ['refill', '补位'],
    ['pause', '暂停'],
    ['stop', '停止']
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
    const date = new Date(typeof value === 'number' && value < 1e12 ? value * 1000 : value);
    if (Number.isNaN(date.getTime())) return String(value);
    return new Intl.DateTimeFormat('zh-CN', {
      timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false
    }).format(date);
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
    state.csrfToken = '';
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
    await Promise.allSettled([loadConfig(), loadStatus()]);
    startStatusStream();
    window.clearInterval(state.statusTimer);
    state.statusTimer = window.setInterval(loadStatus, 15000);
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

  function navigate(page) {
    if (!pageMeta[page]) return;
    state.activePage = page;
    $$('.page').forEach((item) => item.classList.toggle('active', item.id === `page-${page}`));
    $$('[data-page]').forEach((item) => item.classList.toggle('active', item.dataset.page === page));
    $('#page-eyebrow').textContent = pageMeta[page][0];
    $('#page-title').textContent = pageMeta[page][1];
    window.scrollTo({ top: 0, behavior: 'smooth' });
    if (page === 'tasks') loadTasks();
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
    if (['circuit_open', 'policy_stopped', 'client_blocked'].includes(daemonPhase)) return daemonPhase;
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
        $('#service-description').textContent = formatError(error, '无法读取服务状态');
      }
    }
  }

  function renderStatus() {
    const data = state.status;
    if (!data) return;
    const active = data.activeState === 'active';
    const failed = data.activeState === 'failed' || ['error', 'circuit_open', 'policy_stopped', 'client_blocked'].includes(data.phase);
    const warning = !failed && ['retry_wait', 'error_wait', 'recovery_pause', 'rate_limit_wait', 'rate_limit_pause'].includes(data.phase);
    const phaseLabel = phaseLabels[data.phase] || (active ? '运行中' : '已停止');
    $('#service-title').textContent = phaseLabel;
    $('#service-badge').textContent = failed ? (data.phase === 'circuit_open' ? '需要处理' : '异常') : warning ? '自动恢复中' : active ? '运行中' : '已停止';
    $('#service-badge').className = `badge ${failed ? 'danger' : warning ? 'warning' : active ? 'success' : 'neutral'}`;
    const icon = $('#service-icon');
    icon.className = `service-icon ${failed ? 'failed' : warning ? 'warning' : active ? 'running' : ''}`;
    const iconNode = document.createElement('i');
    iconNode.dataset.lucide = failed ? 'triangle-alert' : warning ? 'circle-alert' : active ? 'activity' : 'pause';
    icon.replaceChildren(iconNode);
    refreshIcons(icon);
    let description = active ? '服务已由 systemd 托管并持续检查运行计划。' : '服务当前不会发起新的 Codex 请求。';
    if (data.phase === 'waiting_window') description = '当前不在允许时间段内，服务会等待下一个时间窗。';
    if (data.phase === 'waiting_interval') description = '上一轮已结束，正在等待下一次生成。';
    if (data.phase === 'generating') description = data.currentTask ? `正在生成：${data.currentTask}` : 'Codex 请求正在执行。';
    if (data.phase === 'primary_probe') description = data.currentTask ? `正在用单个进程探测：${data.currentTask}` : '正在启动单进程探测。';
    if (data.phase === 'recovery_pool') description = '单进程未成功，正在使用不同任务并发恢复。';
    if (data.phase === 'recovery_pause') description = '本批恢复达到限制，随机暂停后继续原有槽位、任务和会话。';
    if (data.phase === 'rate_limit_wait' || data.phase === 'rate_limit_pause') description = '检测到请求限流，已暂停全部槽位并延长等待。';
    if (data.phase === 'winner_pending') description = '已有一个有效结果，正在停止其他会话并提交记录。';
    if (data.phase === 'retry_wait') description = data.lastError ? `本次尝试失败：${data.lastError}` : '本次请求未成功，服务将在短暂等待后自动重试。';
    if (data.phase === 'error_wait') description = data.lastError ? `连续生成失败：${data.lastError}` : '本轮生成失败，服务正在按退避策略等待。';
    if (data.phase === 'circuit_open') description = data.lastError || 'Codex 认证连续失败，服务已停止自动重启，请检查登录状态。';
    if (data.phase === 'policy_stopped') description = data.lastError || '错误处理策略已停止定时服务，请检查运行日志。';
    if (data.phase === 'client_blocked') description = data.lastError || '中转站拒绝了真实 codex-tui 客户端，服务已停止。';
    if (failed) description = data.lastError || '服务报告运行异常，请查看日志。';
    $('#service-description').textContent = description;
    $('#start-service').disabled = active;
    $('#stop-service').disabled = !active;
    $('#restart-service').disabled = !active;
    $('#autostart-toggle').checked = data.enabled;
    $('#autostart-toggle').nextElementSibling.nextElementSibling.textContent = data.enabled ? '开启' : '关闭';
    $('#phase-value').textContent = phaseLabel;
    renderRecoveryRuntime(data);
    $('#pid-value').textContent = data.pid > 0 ? String(data.pid) : '--';
    $('#revision-value').textContent = data.revision > 0 ? `#${data.revision}` : '当前已应用';
    $('#status-updated').textContent = formatDateTime(data.updatedAt, '刚刚查询');

    const actionNames = { generate: '开始生成', retry: '再次尝试', wake: '进入运行时段', sleep: '继续检查' };
    $('#next-action').textContent = actionNames[data.nextAction] || (data.nextActionAt ? '下一次检查' : active ? '等待调度' : '服务已停止');
    $('#next-action-time').textContent = data.nextActionAt ? `${formatRelative(data.nextActionAt)} · ${formatDateTime(data.nextActionAt)}` : active ? '等待 daemon 更新状态' : '启动后恢复计划';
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
    $('#worker-count-value').textContent = runtime
      ? `${Number(runtime.activeWorkers || 0)} / ${Number(runtime.concurrencyLimit || 0)}`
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
      workerStatus.textContent = statusNames[worker.status] || worker.status || '--';
      const session = document.createElement('span');
      session.className = 'slot-session';
      session.textContent = worker.sessionId || '尚未创建';
      session.title = worker.sessionId || '';
      const pid = document.createElement('span');
      pid.className = 'slot-pid';
      pid.textContent = worker.pid > 0 ? String(worker.pid) : '--';
      const counts = document.createElement('span');
      counts.className = 'slot-counts';
      counts.textContent = `${Number(worker.launchCount || 0)} / ${Number(worker.restartCount || 0)}`;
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

  async function serviceAction(action) {
    const labels = { start: '启动', stop: '停止', restart: '重启' };
    const target = action === 'start' ? $('#start-service') : action === 'stop' ? $('#stop-service') : $('#restart-service');
    setBusy(target, true, `${labels[action]}中`);
    try {
      await api(`/api/service/${action}`, { method: 'POST', body: {} });
      toast(`服务${labels[action]}命令已执行`, '状态将在几秒内刷新');
      window.setTimeout(loadStatus, 800);
    } catch (error) {
      toast(`${labels[action]}失败`, formatError(error), 'error');
    } finally {
      setBusy(target, false);
    }
  }

  async function setAutostart(enabled) {
    const toggle = $('#autostart-toggle');
    toggle.disabled = true;
    try {
      await api('/api/autostart', { method: 'PUT', body: { enabled } });
      if (state.status) state.status.enabled = enabled;
      renderStatus();
      toast(enabled ? '已开启开机自启' : '已关闭开机自启', enabled ? '服务器重启后会自动启动服务' : '当前运行状态不会改变');
    } catch (error) {
      toggle.checked = !enabled;
      toast('自启设置失败', formatError(error), 'error');
    } finally {
      toggle.disabled = false;
    }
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

  function renderPolicyControls() {
    $$('[data-action-group]').forEach((group) => {
      if (group.childElementCount) return;
      const name = group.dataset.actionGroup;
      errorActionOptions.forEach(([value, labelText]) => {
        const label = document.createElement('label');
        const input = document.createElement('input');
        input.type = 'radio';
        input.name = name;
        input.value = value;
        const text = document.createElement('span');
        text.textContent = labelText;
        label.append(input, text);
        group.append(label);
      });
    });
  }

  function syncRecoveryControls() {
    const form = $('#config-form');
    const enabled = form.elements.recoveryEnabled.checked;
    $('#recovery-fields').disabled = !enabled;
    $('#recovery-enabled-label').textContent = enabled ? '开启' : '关闭';
    $('#avoid-today-label').textContent = form.elements.avoidTodaySuccessfulTasks.checked ? '开启' : '关闭';
  }

  function renderConfig() {
    if (!state.config) return;
    const form = $('#config-form');
    renderPolicyControls();
    form.elements.minWaitMinutes.value = secondsToMinutes(state.config.minWaitSeconds);
    form.elements.maxWaitMinutes.value = secondsToMinutes(state.config.maxWaitSeconds);
    form.elements.startJitterMinutes.value = secondsToMinutes(state.config.startJitterMaxSeconds);
    form.elements.errorWaitSeconds.value = state.config.errorWaitSeconds;
    form.elements.maxAttempts.value = state.config.maxGenerationAttempts;
    form.elements.timeoutSeconds.value = state.config.codexTimeoutSeconds;
    form.elements.dedupCount.value = state.config.recentDedupCount;
    form.elements.maxOutputChars.value = state.config.maxOutputChars;
    form.elements.recoveryEnabled.checked = state.config.recoveryEnabled;
    form.elements.recoveryConcurrency.value = state.config.recoveryConcurrency;
    form.elements.recoveryMaxLaunches.value = state.config.recoveryMaxLaunches;
    form.elements.recoveryMaxSeconds.value = state.config.recoveryMaxSeconds;
    form.elements.recoveryPauseMinSeconds.value = state.config.recoveryPauseMinSeconds;
    form.elements.recoveryPauseMaxSeconds.value = state.config.recoveryPauseMaxSeconds;
    form.elements.workerStaggerMinSeconds.value = state.config.workerStaggerMinSeconds;
    form.elements.workerStaggerMaxSeconds.value = state.config.workerStaggerMaxSeconds;
    form.elements.maxWorkerStartsPerMinute.value = state.config.maxWorkerStartsPerMinute;
    form.elements.recoveryTaskMode.value = state.config.recoveryTaskMode;
    form.elements.avoidTodaySuccessfulTasks.checked = state.config.avoidTodaySuccessfulTasks;
    form.elements.networkErrorAction.value = state.config.networkErrorAction;
    form.elements.timeoutErrorAction.value = state.config.timeoutErrorAction;
    form.elements.serverErrorAction.value = state.config.serverErrorAction;
    form.elements.invalidContentAction.value = state.config.invalidContentAction;
    form.elements.duplicateContentAction.value = state.config.duplicateContentAction;
    form.elements.unknownErrorAction.value = state.config.unknownErrorAction;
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
    state.config.errorWaitSeconds = Number(form.elements.errorWaitSeconds.value);
    state.config.maxGenerationAttempts = Number(form.elements.maxAttempts.value);
    state.config.codexTimeoutSeconds = Number(form.elements.timeoutSeconds.value);
    state.config.recentDedupCount = Number(form.elements.dedupCount.value);
    state.config.maxOutputChars = Number(form.elements.maxOutputChars.value);
    state.config.recoveryEnabled = form.elements.recoveryEnabled.checked;
    state.config.recoveryConcurrency = Number(form.elements.recoveryConcurrency.value);
    state.config.recoveryMaxLaunches = Number(form.elements.recoveryMaxLaunches.value);
    state.config.recoveryMaxSeconds = Number(form.elements.recoveryMaxSeconds.value);
    state.config.recoveryPauseMinSeconds = Number(form.elements.recoveryPauseMinSeconds.value);
    state.config.recoveryPauseMaxSeconds = Number(form.elements.recoveryPauseMaxSeconds.value);
    state.config.workerStaggerMinSeconds = Number(form.elements.workerStaggerMinSeconds.value);
    state.config.workerStaggerMaxSeconds = Number(form.elements.workerStaggerMaxSeconds.value);
    state.config.maxWorkerStartsPerMinute = Number(form.elements.maxWorkerStartsPerMinute.value);
    state.config.recoveryTaskMode = form.elements.recoveryTaskMode.value;
    state.config.avoidTodaySuccessfulTasks = form.elements.avoidTodaySuccessfulTasks.checked;
    state.config.networkErrorAction = form.elements.networkErrorAction.value;
    state.config.timeoutErrorAction = form.elements.timeoutErrorAction.value;
    state.config.serverErrorAction = form.elements.serverErrorAction.value;
    state.config.invalidContentAction = form.elements.invalidContentAction.value;
    state.config.duplicateContentAction = form.elements.duplicateContentAction.value;
    state.config.unknownErrorAction = form.elements.unknownErrorAction.value;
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
      errorWaitSeconds: config.errorWaitSeconds,
      maxGenerationAttempts: config.maxGenerationAttempts,
      codexTimeoutSeconds: config.codexTimeoutSeconds,
      recentDedupCount: config.recentDedupCount,
      maxOutputChars: config.maxOutputChars,
      recoveryEnabled: config.recoveryEnabled,
      recoveryConcurrency: config.recoveryConcurrency,
      recoveryMaxLaunches: config.recoveryMaxLaunches,
      recoveryMaxSeconds: config.recoveryMaxSeconds,
      recoveryPauseMinSeconds: config.recoveryPauseMinSeconds,
      recoveryPauseMaxSeconds: config.recoveryPauseMaxSeconds,
      workerStaggerMinSeconds: config.workerStaggerMinSeconds,
      workerStaggerMaxSeconds: config.workerStaggerMaxSeconds,
      maxWorkerStartsPerMinute: config.maxWorkerStartsPerMinute,
      recoveryTaskMode: config.recoveryTaskMode,
      avoidTodaySuccessfulTasks: config.avoidTodaySuccessfulTasks,
      networkErrorAction: config.networkErrorAction,
      timeoutErrorAction: config.timeoutErrorAction,
      serverErrorAction: config.serverErrorAction,
      invalidContentAction: config.invalidContentAction,
      duplicateContentAction: config.duplicateContentAction,
      unknownErrorAction: config.unknownErrorAction,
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
    integer('errorWaitSeconds', config.errorWaitSeconds, 1, 3600, '请输入 1 至 3600 的整数');
    integer('maxAttempts', config.maxGenerationAttempts, 1, 20, '请输入 1 至 20 的整数');
    integer('timeoutSeconds', config.codexTimeoutSeconds, 1, 3600, '请输入 1 至 3600 的整数');
    integer('dedupCount', config.recentDedupCount, 1, 10000, '请输入 1 至 10000 的整数');
    integer('maxOutputChars', config.maxOutputChars, 1, 10000, '请输入 1 至 10000 的整数');
    integer('recoveryConcurrency', config.recoveryConcurrency, 1, 10, '请输入 1 至 10 的整数');
    integer('recoveryMaxLaunches', config.recoveryMaxLaunches, 1, 100, '请输入 1 至 100 的整数');
    integer('recoveryMaxSeconds', config.recoveryMaxSeconds, 30, 3600, '请输入 30 至 3600 的整数');
    integer('recoveryPauseMinSeconds', config.recoveryPauseMinSeconds, 1, 3600, '请输入 1 至 3600 的整数');
    integer('recoveryPauseMaxSeconds', config.recoveryPauseMaxSeconds, 1, 3600, '请输入 1 至 3600 的整数');
    integer('workerStaggerMinSeconds', config.workerStaggerMinSeconds, 0, 60, '请输入 0 至 60 的整数');
    integer('workerStaggerMaxSeconds', config.workerStaggerMaxSeconds, 0, 60, '请输入 0 至 60 的整数');
    integer('maxWorkerStartsPerMinute', config.maxWorkerStartsPerMinute, 1, 600, '请输入 1 至 600 的整数');
    if (config.recoveryPauseMinSeconds > config.recoveryPauseMaxSeconds) {
      fieldError('recoveryPauseMaxSeconds', '随机暂停上限不能短于下限', $('#config-form'));
      valid = false;
    }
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
    const actionValues = ['refill', 'pause', 'stop'];
    const actionFields = ['networkErrorAction', 'timeoutErrorAction', 'serverErrorAction', 'invalidContentAction', 'duplicateContentAction', 'unknownErrorAction'];
    if (!['distinct', 'same'].includes(config.recoveryTaskMode) || actionFields.some((key) => !actionValues.includes(config[key]))) valid = false;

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
    const confirmed = await confirmAction({
      title: '保存并应用配置？',
      message: state.status && state.status.activeState === 'active' ? '服务将自动重启，当前正在执行的生成请求可能会中断。' : '配置会立即写入，下次启动服务时使用。',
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
      toast('配置已应用', '服务已使用新的运行计划');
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

  async function loadHistory(reset = false) {
    if (reset) state.historyOffset = 0;
    const list = $('#history-list');
    const loading = document.createElement('p');
    loading.className = 'empty-state';
    loading.textContent = '正在加载生成记录';
    list.replaceChildren(loading);
    const params = new URLSearchParams({ offset: String(state.historyOffset), limit: String(state.historyLimit) });
    const date = $('#history-date').value;
    const task = $('#history-query').value.trim();
    if (date) params.set('date', date);
    if (task) params.set('task', task);
    try {
      const data = await api(`/api/history?${params.toString()}`);
      state.historyTotal = Number(data.total || 0);
      renderHistory(Array.isArray(data.items) ? data.items : []);
    } catch (error) {
      const empty = document.createElement('p');
      empty.className = 'empty-state';
      empty.textContent = formatError(error, '记录加载失败');
      list.replaceChildren(empty);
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
      items.forEach((item) => {
        const row = document.createElement('article');
        row.className = 'history-item';
        const time = document.createElement('time');
        time.className = 'history-time';
        time.textContent = formatFullDateTime(item.timestamp);
        const task = document.createElement('span');
        task.className = 'history-task';
        task.textContent = item.taskName || `任务 #${item.taskId}`;
        const content = document.createElement('p');
        content.className = 'history-content';
        content.textContent = item.content || '';
        row.append(time, task, content);
        list.append(row);
      });
    }
    const page = Math.floor(state.historyOffset / state.historyLimit) + 1;
    const pages = Math.max(1, Math.ceil(state.historyTotal / state.historyLimit));
    $('#history-total').textContent = `${state.historyTotal} 条记录`;
    $('#history-page').textContent = `第 ${page} / ${pages} 页`;
    $('#history-prev').disabled = state.historyOffset <= 0;
    $('#history-next').disabled = state.historyOffset + state.historyLimit >= state.historyTotal;
  }

  async function loadLogs() {
    const button = $('#refresh-logs');
    setBusy(button, true, '刷新中');
    try {
      const limit = Number($('#log-limit').value || 200);
      const data = await api(`/api/logs?limit=${limit}`);
      state.logText = String(data.logs || '');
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
    const viewer = $('#log-viewer');
    viewer.replaceChildren();
    const query = $('#log-search').value.trim().toLocaleLowerCase('zh-CN');
    const lines = state.logText.split(/\r?\n/).filter(Boolean).filter((line) => !query || line.toLocaleLowerCase('zh-CN').includes(query));
    if (!lines.length) {
      const empty = document.createElement('p');
      empty.className = 'log-empty';
      empty.textContent = query ? '没有匹配的日志' : '暂无日志';
      viewer.append(empty);
      return;
    }
    lines.forEach((line) => {
      const row = document.createElement('div');
      const lowered = line.toLowerCase();
      const level = /error|failed|invalid|timeout/.test(lowered) ? 'error' : /warning|retry|discard/.test(lowered) ? 'warning' : 'info';
      row.className = `log-line ${level}`;
      const firstSpace = line.indexOf(' ');
      const timestamp = firstSpace > 0 ? line.slice(0, firstSpace) : '';
      const message = firstSpace > 0 ? line.slice(firstSpace + 1) : line;
      const time = document.createElement('span');
      time.className = 'log-time';
      time.textContent = timestamp;
      const levelNode = document.createElement('span');
      levelNode.className = 'log-level';
      levelNode.textContent = level;
      const text = document.createElement('span');
      text.className = 'log-message';
      text.textContent = message;
      row.append(time, levelNode, text);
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

    $('#start-service').addEventListener('click', () => serviceAction('start'));
    $('#stop-service').addEventListener('click', async () => {
      const ok = await confirmAction({ title: '停止定时服务？', message: '停止后不会再发起 Codex 请求；已生成的内容与计划配置不会删除。', confirmText: '停止服务', danger: true });
      if (ok) serviceAction('stop');
    });
    $('#restart-service').addEventListener('click', async () => {
      const ok = await confirmAction({ title: '重启定时服务？', message: '当前正在执行的生成请求可能会中断，服务随后会按现有计划恢复。', confirmText: '重启服务', danger: false });
      if (ok) serviceAction('restart');
    });
    $('#autostart-toggle').addEventListener('change', async (event) => {
      const enabled = event.target.checked;
      if (!enabled) {
        const ok = await confirmAction({ title: '关闭开机自动启动？', message: '这不会停止当前服务，但服务器下次重启后需要手动启动。', confirmText: '关闭自启', danger: true });
        if (!ok) { event.target.checked = true; return; }
      }
      setAutostart(enabled);
    });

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
    $('#reset-history').addEventListener('click', () => { $('#history-date').value = ''; $('#history-query').value = ''; loadHistory(true); });
    $('#history-prev').addEventListener('click', () => { state.historyOffset = Math.max(0, state.historyOffset - state.historyLimit); loadHistory(); });
    $('#history-next').addEventListener('click', () => { state.historyOffset += state.historyLimit; loadHistory(); });

    $('#refresh-logs').addEventListener('click', loadLogs);
    $('#log-limit').addEventListener('change', loadLogs);
    $('#log-search').addEventListener('input', renderLogs);
    $('#password-form').addEventListener('submit', changePassword);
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
