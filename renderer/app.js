'use strict';

(function () {
  const bridge = window.widget;
  const present = window.OpenCodePresent;
  const app = document.getElementById('app');
  const toast = document.getElementById('toast');

  const FINISHED_MS = 6000;
  const HOVER_LEAVE_MS = 500;
  const HOVER_SETTLE_MS = 600;
  const COLLAPSED_HEIGHT = 38;
  const MAX_HEIGHT = 420;

  function loadVolume() {
    try {
      const raw = localStorage.getItem('widget.chimeVolume');
      if (raw === null || raw.trim() === '') return 0.5;
      const v = Number(raw);
      return Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 0.5;
    } catch {
      return 0.5;
    }
  }

  const ui = {
    now: Date.now(),
    collapsed: true,
    hovering: false,
    focusWithin: false,
    pinned: false,
    suppressFocusUntilLeave: false,
    suppressHoverUntilLeave: false,
    suppressHoverUntil: 0,
    hoverSettleUntil: 0,
    permissionAutoOpen: false,
    finishedNotified: false,
    finishedAutoCollapseAt: null,
    ackedPermissions: new Set(),
    ackedForms: new Set(),
    volumeDragging: false,
    volume: loadVolume(),
  };

  let latestSnapshot = { connection: 'connecting', error: null, runningCount: 0, groups: [] };
  let currentView = null;
  let currentSignature = null;
  const seenAttention = new Set();
  let firstAttention = true;
  let readySent = false;
  let resizeFrame = null;
  let resizeForce = false;
  let lastResizeKey = null;
  let hoverLeaveTimer = null;
  let toastTimer = null;
  let toneCtx = null;
  let firstSnapshot = true;
  let volumePreviewTimer = 0;

  // Persist + preview once movement settles (also prevents keyboard-arrow chime spam).
  function saveVolumeSoon() {
    clearTimeout(volumePreviewTimer);
    volumePreviewTimer = setTimeout(() => {
      try { localStorage.setItem('widget.chimeVolume', String(ui.volume)); } catch { /* ignore */ }
      playFinishedTone();
    }, 250);
  }

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function focusByKey(key) {
    if (!key) return null;
    try {
      return app.querySelector(`[data-focus="${CSS.escape(key)}"]`);
    } catch {
      return null;
    }
  }

  function formatClock(ms) {
    const total = Math.max(0, Math.floor(ms / 1000));
    const hours = Math.floor(total / 3600);
    const minutes = Math.floor((total % 3600) / 60);
    const seconds = total % 60;
    if (hours > 0) {
      return hours + ':' + String(minutes).padStart(2, '0') + ':' + String(seconds).padStart(2, '0');
    }
    return minutes + ':' + String(seconds).padStart(2, '0');
  }

  function formatNumber(value) {
    return Number.isFinite(value) ? value.toLocaleString('en-US') : '0';
  }

  function plural(count, singular, pluralForm) {
    return `${count} ${count === 1 ? singular : pluralForm}`;
  }

  function prefersReducedMotion() {
    return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  }

  function statusIcon(kind) {
    if (kind === 'running' || kind === 'connecting') {
      const spinner = el('span', 'spinner' + (kind === 'connecting' ? ' connecting' : ''));
      spinner.setAttribute('aria-hidden', 'true');
      return spinner;
    }
    if (kind === 'done') {
      const node = el('span', 'status-icon done', '✓');
      node.setAttribute('aria-hidden', 'true');
      return node;
    }
    if (kind === 'input') {
      const node = el('span', 'status-icon input', '!');
      node.setAttribute('aria-hidden', 'true');
      return node;
    }
    if (kind === 'error' || kind === 'offline') {
      const node = el('span', 'status-icon ' + (kind === 'offline' ? 'offline' : 'error'), '!');
      node.setAttribute('aria-hidden', 'true');
      return node;
    }
    const wrapper = el('span', 'status-icon');
    wrapper.setAttribute('aria-hidden', 'true');
    wrapper.append(el('span', 'hollow' + (kind === 'stopped' ? ' muted' : '')));
    return wrapper;
  }

  function rowStatusKind(row) {
    if (row.status === 'needs') return 'input';
    if (row.status === 'error') return 'error';
    if (row.status === 'stopped') return 'stopped';
    if (row.status === 'done') return 'done';
    return 'running';
  }

  function rowDuration(row, now) {
    if (!Number.isFinite(row.startedAt)) return row.elapsedMs || 0;
    if (row.active) return Math.max(0, now - row.startedAt);
    if (Number.isFinite(row.finishedAt)) return Math.max(0, row.finishedAt - row.startedAt);
    return row.elapsedMs || 0;
  }

  function makeRowTimer(row, className) {
    const node = el('span', (className || 'time') + ' mono', formatClock(rowDuration(row, Date.now())));
    node.dataset.rowTimer = '1';
    node.dataset.active = row.active ? '1' : '0';
    node.dataset.elapsed = String(row.elapsedMs || 0);
    if (Number.isFinite(row.startedAt)) node.dataset.startAt = String(row.startedAt);
    if (!row.active && Number.isFinite(row.finishedAt)) node.dataset.endAt = String(row.finishedAt);
    return node;
  }

  function headerTimer(view) {
    if (view.header.timerMs == null) return null;
    const node = el('span', 'header-timer mono', formatClock(view.header.timerMs));
    node.dataset.headerTimer = '1';
    if (view.mode === 'finished') {
      node.dataset.kind = 'finished';
      return node;
    }
    const starts = view.sessions
      .filter((session) => session.active && Number.isFinite(session.startedAt))
      .map((session) => session.startedAt);
    if (starts.length) {
      node.dataset.kind = 'active';
      node.dataset.start = String(Math.min(...starts));
    }
    return node;
  }

  function headerSummary(view) {
    return view.header.summary;
  }

  function buildHeader(view) {
    const header = el('header', 'header');
    header.append(statusIcon(view.header.dot));
    header.append(el('span', 'brand', 'OpenCode'));
    header.append(el('span', 'header-summary', headerSummary(view)));
    const timer = headerTimer(view);
    if (timer) header.append(timer);

    const volume = el('input', 'volume');
    volume.type = 'range';
    volume.min = '0';
    volume.max = '1';
    volume.step = '0.05';
    volume.value = ui.volume;
    volume.title = 'Chime volume';
    volume.setAttribute('aria-label', 'Chime volume');
    volume.dataset.focus = 'volume';
    volume.addEventListener('input', () => { ui.volume = Number(volume.value); saveVolumeSoon(); });
    volume.addEventListener('pointerdown', (event) => { if (event.button === 0) ui.volumeDragging = true; });
    header.append(volume);

    const close = el('button', 'icon-btn', '×');
    close.type = 'button';
    close.title = 'Collapse';
    close.dataset.focus = 'close';
    close.setAttribute('aria-label', 'Collapse widget');
    close.addEventListener('click', () => closePanel());
    header.append(close);
    return header;
  }

  function buildPill(view) {
    if (view.pill.clickable) {
      const button = el('button', 'pill-button');
      button.type = 'button';
      button.dataset.focus = 'pill';
      button.setAttribute('aria-label', `OpenCode — ${view.pill.label}`);
      button.append(statusIcon(view.pill.dot));
      button.append(el('span', 'pill-brand', 'OpenCode'));
      button.append(el('span', 'pill-state', view.pill.label));
      button.addEventListener('click', () => pinOpen());
      app.append(button);
      return;
    }

    const idleOnline = view.mode === 'idle' && !view.offline && !view.connecting;
    const content = el('div', 'pill-content' + (idleOnline ? '' : ' compact'));
    content.append(statusIcon(view.pill.dot));
    if (idleOnline) {
      content.append(el('span', 'pill-brand', 'OpenCode'));
      content.append(el('span', 'pill-state', view.pill.label));
    } else {
      content.append(el('span', 'pill-label', view.pill.label));
    }
    app.append(content);
  }

  function buildBanner(view) {
    if (!view.offline && !view.connecting) return null;
    const banner = el('div', 'banner' + (view.offline ? ' offline' : ''),
      view.offline ? 'OpenCode is offline — showing last known sessions' : 'Connecting to OpenCode…');
    banner.title = view.error || '';
    return banner;
  }

  function buildOne(view) {
    const row = view.one;
    const wrap = el('div', 'one');
    const top = el('div', 'one-top');
    top.append(statusIcon(rowStatusKind(row)));
    top.append(el('span', 'one-agent', row.agent || 'agent'));
    if (row.modelLabel) top.append(el('span', 'chip', row.modelLabel));
    top.append(el('span', 'status-text ' + row.status, row.statusLabel));
    top.append(makeRowTimer(row, 'one-time'));
    wrap.append(top);

    const task = el('div', 'task-line', row.title || 'Untitled session');
    task.title = row.title || '';
    wrap.append(task);

    const progress = el('div', 'progress');
    progress.setAttribute('aria-hidden', 'true');
    progress.append(el('span'));
    wrap.append(progress);

    wrap.append(el('div', 'one-meta', `${formatNumber(row.tokenTotal)} tokens · ${row.toolCalls} tool calls`));
    return wrap;
  }

  function buildRows(view) {
    const container = el('div', 'rows');
    for (const row of view.rows) {
      const node = el('div', 'row'
        + (row.isRoot ? ' root' : '')
        + (row.status === 'error' ? ' failed' : ''));
      node.style.setProperty('--depth', String(Math.min(row.depth, 3)));
      node.dataset.sessionId = row.id;

      node.append(statusIcon(row.status === 'needs' ? 'input' : row.status));
      node.append(el('span', 'agent-name', row.agent || 'agent'));
      const task = el('span', 'task', row.title || 'Untitled session');
      task.title = row.title || '';
      node.append(task);
      node.append(el('span', 'status-text ' + row.status, row.statusLabel));
      node.append(makeRowTimer(row));

      const canDismiss = !row.active && (!row.isRoot || row.familyFinished);
      if (canDismiss) {
        const family = row.isRoot;
        node.classList.add('dismissable');
        const dismiss = el('button', 'dismiss', '×');
        dismiss.type = 'button';
        dismiss.title = 'Dismiss';
        dismiss.dataset.focus = (family ? 'dismiss-family:' : 'dismiss:') + row.id;
        dismiss.setAttribute('aria-label', family
          ? `Dismiss ${row.title || 'session'} family`
          : `Dismiss ${row.agent || 'agent'} notification`);
        dismiss.addEventListener('click', (event) => {
          event.stopPropagation();
          if (family) {
            if (bridge && typeof bridge.dismissFamily === 'function') bridge.dismissFamily(row.id);
          } else if (bridge && typeof bridge.dismiss === 'function') {
            bridge.dismiss(row.id);
          }
        });
        node.append(dismiss);
      }

      node.title = row.error || row.statusLabel;
      container.append(node);
    }
    return container;
  }

  function buildFooter(view) {
    const footer = el('footer', 'footer');
    footer.append(el('span', 'footer-counts',
      `${plural(view.footer.agents, 'agent', 'agents')} · ${view.footer.done} done`));
    footer.append(el('span', 'tokens', `${formatNumber(view.footer.tokens)} tokens`));
    return footer;
  }

  function othersRunningText(count) {
    if (!count) return 'No other agents running';
    return `${count} other${count === 1 ? '' : 's'} running`;
  }

  function buildNeeds(view) {
    const needs = view.needsInput;

    if (needs.kind === 'form') {
      const formWrap = el('div', 'needs');

      const formTitle = el('div', 'needs-title');
      formTitle.append(statusIcon('input'));
      formTitle.append(el('span', 'needs-agent', needs.agent || 'Agent'));
      formTitle.append(document.createTextNode(' needs your input'));
      formWrap.append(formTitle);

      formWrap.append(el('div', 'task-line', needs.question));
      formWrap.append(el('div', 'one-meta', plural(needs.fields, 'question', 'questions')));
      formWrap.append(el('div', 'needs-meta', othersRunningText(needs.othersRunning)));

      const formActions = el('div', 'needs-actions');
      const openForm = el('button', 'btn primary', 'Open session');
      openForm.type = 'button';
      openForm.dataset.focus = 'open-session';
      openForm.addEventListener('click', () => openSession(needs.sessionID, needs.directory));
      const dismissForm = el('button', 'btn ghost', 'Dismiss');
      dismissForm.type = 'button';
      dismissForm.dataset.focus = 'dismiss-form';
      dismissForm.addEventListener('click', () => {
        ui.ackedForms.add(needs.formID);
        const pending = present && typeof present.pendingAttentionIDs === 'function'
          ? present.pendingAttentionIDs(latestSnapshot)
          : [];
        const hasPending = pending.some((entry) => (entry.kind === 'form'
          ? !ui.ackedForms.has(entry.id)
          : !ui.ackedPermissions.has(entry.id)));
        if (hasPending) {
          ui.permissionAutoOpen = true;
        } else {
          ui.permissionAutoOpen = false;
          if (!ui.pinned) ui.collapsed = true;
        }
        renderCurrent();
      });
      formActions.append(openForm, dismissForm);
      formWrap.append(formActions);
      return formWrap;
    }

    const wrap = el('div', 'needs');

    const title = el('div', 'needs-title');
    title.append(statusIcon('input'));
    title.append(el('span', 'needs-agent', needs.agent || 'Agent'));
    title.append(document.createTextNode(' needs your input'));
    wrap.append(title);

    wrap.append(el('div', 'request mono', needs.request));
    wrap.append(el('div', 'needs-meta', othersRunningText(needs.othersRunning)));

    const actions = el('div', 'needs-actions');
    const open = el('button', 'btn primary', 'Open session');
    open.type = 'button';
    open.dataset.focus = 'open-session';
    open.addEventListener('click', () => openSession(needs.sessionID, needs.directory));
    const dismiss = el('button', 'btn ghost', 'Dismiss');
    dismiss.type = 'button';
    dismiss.dataset.focus = 'dismiss-permission';
    dismiss.addEventListener('click', () => {
      ui.ackedPermissions.add(needs.permissionID);
      const pendingIDs = present && typeof present.pendingPermissionIDs === 'function'
        ? present.pendingPermissionIDs(latestSnapshot)
        : [];
      const next = present && typeof present.resolvePermissionDismiss === 'function'
        ? present.resolvePermissionDismiss({
          pendingIDs,
          ackedPermissions: ui.ackedPermissions,
          pinned: ui.pinned,
        })
        : {
          collapsed: pendingIDs.every((id) => ui.ackedPermissions.has(id)) && !ui.pinned,
          permissionAutoOpen: pendingIDs.some((id) => !ui.ackedPermissions.has(id)),
        };
      ui.collapsed = next.collapsed;
      ui.permissionAutoOpen = next.permissionAutoOpen;
      renderCurrent();
    });
    actions.append(open, dismiss);
    wrap.append(actions);
    return wrap;
  }

  function buildFinished(view) {
    const finished = view.finished;
    const hasError = view.sessions.some((session) => session.status === 'error');
    const hasStopped = view.sessions.some((session) => session.status === 'stopped');
    const kind = hasError ? 'error' : hasStopped ? 'stopped' : 'done';
    const title = hasError ? 'Finished with errors' : hasStopped ? 'Stopped' : 'All agents finished';

    const wrap = el('div', 'finished');
    const icon = el('div', 'finished-icon');
    icon.append(statusIcon(kind));
    wrap.append(icon);
    wrap.append(el('div', 'finished-title', title));
    wrap.append(el('div', 'finished-summary mono',
      `${plural(finished.agents, 'agent', 'agents')} · ${formatClock(finished.durationMs)} · ${formatNumber(finished.tokenTotal)} tokens`));

    const actions = el('div', 'finished-actions');
    const viewButton = el('button', 'btn primary', 'View');
    viewButton.type = 'button';
    viewButton.dataset.focus = 'view';
    if (finished.latestRoot) {
      viewButton.addEventListener('click', () => {
        openSession(finished.latestRoot.id, finished.latestRoot.directory);
      });
    } else {
      viewButton.disabled = true;
    }
    actions.append(viewButton);
    wrap.append(actions);
    return wrap;
  }

  function buildDrain() {
    if (ui.finishedAutoCollapseAt == null) return null;
    const drain = el('div', 'drain');
    const fill = el('span');
    fill.dataset.drain = '1';
    if (!prefersReducedMotion()) {
      fill.style.transform = `scaleX(${Math.min(1, Math.max(0,
        (ui.finishedAutoCollapseAt - Date.now()) / FINISHED_MS))})`;
    }
    drain.append(fill);
    return drain;
  }

  function render(view) {
    currentView = view;
    if (ui.volumeDragging) { currentSignature = null; return; }
    const signature = present && typeof present.viewSignature === 'function'
      ? present.viewSignature(view)
      : null;
    if (signature !== null && signature === currentSignature) return;
    currentSignature = signature;

    const activeElement = document.activeElement;
    const focusKey = activeElement && activeElement.dataset ? activeElement.dataset.focus : null;
    const previousScroll = app.querySelector('.scroll');
    const scrollTop = previousScroll ? previousScroll.scrollTop : 0;

    const classes = ['shell'];
    classes.push(view.expanded ? 'expanded' : 'pill');
    if (view.mode === 'idle') classes.push('idle');
    if (view.mode === 'needs-input') classes.push('needs-input');
    if (view.mode === 'finished') classes.push('finished');
    if (view.offline) classes.push('offline');
    if (view.connecting) classes.push('connecting');
    const nextClass = classes.join(' ');
    if (app.className !== nextClass) app.className = nextClass;

    app.replaceChildren();

    if (!view.expanded) {
      buildPill(view);
    } else {
      app.append(buildHeader(view));
      const banner = buildBanner(view);
      if (banner) app.append(banner);

      if (view.mode === 'active-one') {
        const scroll = el('main', 'scroll');
        scroll.tabIndex = 0;
        scroll.dataset.focus = 'scroll';
        scroll.setAttribute('aria-label', 'Session');
        scroll.append(buildOne(view));
        app.append(scroll);
      } else if (view.mode === 'active-many') {
        const scroll = el('main', 'scroll');
        scroll.tabIndex = 0;
        scroll.dataset.focus = 'scroll';
        scroll.setAttribute('aria-label', 'Sessions');
        scroll.append(buildRows(view));
        app.append(scroll);
        if (view.footer) app.append(buildFooter(view));
      } else if (view.mode === 'needs-input') {
        const scroll = el('main', 'scroll');
        scroll.tabIndex = 0;
        scroll.dataset.focus = 'scroll';
        scroll.setAttribute('aria-label', 'Permission request');
        scroll.append(buildNeeds(view));
        app.append(scroll);
      } else if (view.mode === 'finished') {
        const scroll = el('main', 'scroll');
        scroll.tabIndex = 0;
        scroll.dataset.focus = 'scroll';
        scroll.setAttribute('aria-label', 'Finished');
        scroll.append(buildFinished(view));
        scroll.append(buildRows(view));
        app.append(scroll);
        if (view.footer) app.append(buildFooter(view));
        const drain = buildDrain();
        if (drain) app.append(drain);
      }
    }

    const nextScroll = app.querySelector('.scroll');
    if (nextScroll) nextScroll.scrollTop = scrollTop;

    if (focusKey) {
      const target = focusByKey(focusKey);
      const fallback = app.querySelector('[data-focus="close"]')
        || app.querySelector('[data-focus="pill"]')
        || app;
      const node = target || fallback;
      if (node && typeof node.focus === 'function') node.focus({ preventScroll: true });
    }

    if (!readySent) {
      readySent = true;
      sendResize(true);
      if (bridge && typeof bridge.ready === 'function') bridge.ready();
    } else {
      scheduleResize();
    }
  }

  function derive() {
    if (!present || typeof present.deriveView !== 'function') return null;
    const expanded = typeof present.resolveExpanded === 'function'
      ? present.resolveExpanded({
        collapsed: ui.collapsed,
        hovering: ui.hovering,
        focusWithin: ui.focusWithin,
      })
      : !(ui.collapsed && !ui.hovering && !ui.focusWithin);
    return present.deriveView(latestSnapshot, {
      now: ui.now,
      collapsed: !expanded,
      ackedPermissions: ui.ackedPermissions,
      ackedForms: ui.ackedForms,
    });
  }

  // Soft two-note chime on a new finished transition; shared lazy AudioContext.
  function playNotes(notes) {
    try {
      toneCtx ??= new AudioContext();
      if (toneCtx.state !== 'running') toneCtx.resume().catch(() => {});
      const t0 = toneCtx.currentTime + 0.02;
      notes.forEach(([freq, delay]) => {
        const osc = toneCtx.createOscillator();
        const gain = toneCtx.createGain();
        osc.type = 'sine';
        osc.frequency.value = freq;
        gain.gain.setValueAtTime(0.0001, t0 + delay);
        gain.gain.exponentialRampToValueAtTime(0.2 * ui.volume, t0 + delay + 0.03);
        gain.gain.exponentialRampToValueAtTime(0.0001, t0 + delay + 0.6);
        osc.connect(gain).connect(toneCtx.destination);
        osc.start(t0 + delay);
        osc.stop(t0 + delay + 0.65);
      });
    } catch { /* audio must never break state rendering */ }
  }

  function playFinishedTone() {
    if (ui.volume <= 0) return;
    playNotes([[523.25, 0], [783.99, 0.16]]);
  }

  function playAttentionTone() {
    if (ui.volume <= 0) return;
    playNotes([[880, 0], [659.25, 0.14]]);
  }

  function updateFinishedNotification(snapshot, now) {
    const isFirst = firstSnapshot;
    firstSnapshot = false;
    if (!present || typeof present.buildSessions !== 'function'
      || typeof present.advanceFinishedNotification !== 'function') {
      return null;
    }
    const rows = present.buildSessions(snapshot, now);
    const previousAutoAt = ui.finishedAutoCollapseAt;
    const wasAutoOpen = ui.finishedAutoCollapseAt != null;
    const next = present.advanceFinishedNotification(ui, {
      activeCount: rows.filter((row) => row.active).length,
      doneCount: rows.filter((row) => !row.active).length,
      visibleCount: rows.length,
    }, now, FINISHED_MS);

    ui.finishedNotified = next.finishedNotified;
    ui.finishedAutoCollapseAt = next.finishedAutoCollapseAt;
    if (previousAutoAt !== next.finishedAutoCollapseAt) currentSignature = null;
    if (next.autoOpen) ui.collapsed = false;
    if (next.autoOpen && !isFirst) playFinishedTone();
    if ((next.autoCollapse || (wasAutoOpen && next.finishedAutoCollapseAt == null))
      && !ui.pinned) {
      ui.collapsed = true;
    }
    return next;
  }

  function applySnapshot(snapshot) {
    if (!snapshot || typeof snapshot !== 'object') return;
    latestSnapshot = snapshot;
    const now = Date.now();
    ui.now = now;

    const notification = updateFinishedNotification(snapshot, now);

    const attention = present && typeof present.pendingAttentionIDs === 'function'
      ? present.pendingAttentionIDs(snapshot)
      : [];
    const isAcked = (entry) => (entry.kind === 'form'
      ? ui.ackedForms.has(entry.id)
      : ui.ackedPermissions.has(entry.id));
    const fresh = attention.filter((entry) =>
      !seenAttention.has(entry.kind + ':' + entry.id) && !isAcked(entry));
    const isFirstAttention = firstAttention;
    if (snapshot.groups.length) firstAttention = false;
    if (fresh.length) {
      ui.collapsed = false;
      ui.permissionAutoOpen = true;
    }
    if (fresh.length && !isFirstAttention) playAttentionTone();
    for (const entry of attention) seenAttention.add(entry.kind + ':' + entry.id);

    const hasPending = attention.some((entry) => !isAcked(entry));
    if (ui.permissionAutoOpen && !hasPending) {
      ui.permissionAutoOpen = false;
      if (!ui.pinned && !(notification && notification.autoOpen)) ui.collapsed = true;
    }

    const view = derive();
    if (!view) return;
    render(view);
  }

  function renderCurrent() {
    ui.now = Date.now();
    const view = derive();
    if (!view) return;
    render(view);
  }

  function pinOpen() {
    ui.collapsed = false;
    ui.pinned = true;
    ui.permissionAutoOpen = false;
    renderCurrent();
  }

  function closePanel() {
    ui.collapsed = true;
    ui.pinned = false;
    ui.hovering = false;
    ui.focusWithin = false;
    ui.permissionAutoOpen = false;
    ui.finishedAutoCollapseAt = null;
    ui.suppressFocusUntilLeave = true;
    ui.suppressHoverUntilLeave = true;
    ui.suppressHoverUntil = Date.now() + 500;
    ui.hoverSettleUntil = 0;
    cancelHoverLeave();
    // Keep focus on the persistent panel so removing the close button cannot
    // bounce focus back into the pill and immediately re-expand.
    if (typeof app.focus === 'function') app.focus({ preventScroll: true });
    renderCurrent();
  }

  async function openSession(sessionID, directory) {
    if (!bridge || typeof bridge.openSession !== 'function') return;
    try {
      const result = await bridge.openSession({ sessionID, directory });
      if (!result || !result.ok) {
        showToast(result && result.error ? result.error : 'Could not open session');
      }
    } catch {
      showToast('Could not open session');
    }
  }

  function showToast(message) {
    if (!toast) return;
    toast.textContent = message;
    toast.hidden = false;
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      toast.hidden = true;
      toast.textContent = '';
      toastTimer = null;
    }, 4000);
  }

  function updateRowTimer(node, now) {
    const active = node.dataset.active === '1';
    const start = node.dataset.startAt ? Number(node.dataset.startAt) : null;
    const end = node.dataset.endAt ? Number(node.dataset.endAt) : null;
    const base = Number(node.dataset.elapsed) || 0;
    let ms;
    if (Number.isFinite(start)) {
      if (active) ms = Math.max(0, now - start);
      else if (Number.isFinite(end)) ms = Math.max(0, end - start);
      else ms = base;
    } else {
      ms = base;
    }
    node.textContent = formatClock(ms);
  }

  function tick() {
    const now = Date.now();
    ui.now = now;

    document.querySelectorAll('[data-row-timer]').forEach((node) => updateRowTimer(node, now));

    const header = document.querySelector('[data-header-timer]');
    if (header && header.dataset.kind === 'active' && header.dataset.start) {
      header.textContent = formatClock(now - Number(header.dataset.start));
    }

    const fill = document.querySelector('[data-drain]');
    if (fill && !prefersReducedMotion() && ui.finishedAutoCollapseAt != null) {
      const remaining = Math.max(0, ui.finishedAutoCollapseAt - now);
      fill.style.transform = `scaleX(${Math.min(1, remaining / FINISHED_MS)})`;
    }

    if (ui.finishedAutoCollapseAt != null && now >= ui.finishedAutoCollapseAt) {
      ui.finishedAutoCollapseAt = null;
      if (!ui.pinned) ui.collapsed = true;
      currentSignature = null;
      renderCurrent();
    }
  }

  function scheduleResize(force) {
    if (force) resizeForce = true;
    if (resizeFrame) return;
    resizeFrame = requestAnimationFrame(() => {
      resizeFrame = null;
      const forced = resizeForce;
      resizeForce = false;
      sendResize(forced);
    });
  }

  function measureExpandedHeight() {
    const clone = app.cloneNode(true);
    clone.removeAttribute('id');
    clone.removeAttribute('tabindex');
    clone.classList.add('measure-clone');
    document.body.append(clone);
    const height = Math.ceil(clone.getBoundingClientRect().height);
    clone.remove();
    return height;
  }

  function sendResize(force) {
    if (!currentView || !bridge || typeof bridge.resize !== 'function') return;
    const width = currentView.width;
    let height = COLLAPSED_HEIGHT;

    if (currentView.expanded) {
      height = Math.min(MAX_HEIGHT, Math.max(COLLAPSED_HEIGHT, measureExpandedHeight()));
    }

    // Intentional override: always animate the one-shot window expansion.
    // Continuous motion (spinner, glow, progress, drain) still honors reduced motion.
    const payload = { width, height, reducedMotion: false };
    const key = JSON.stringify(payload);
    if (!force && key === lastResizeKey) return;
    lastResizeKey = key;
    bridge.resize(payload);
  }

  function onFontsReady() {
    scheduleResize(true);
  }

  function isEffectivelyCollapsed() {
    return ui.collapsed && !ui.hovering && !ui.focusWithin;
  }

  function cancelHoverLeave() {
    if (!hoverLeaveTimer) return;
    clearTimeout(hoverLeaveTimer);
    hoverLeaveTimer = null;
  }

  function scheduleHoverLeave(delay) {
    cancelHoverLeave();
    hoverLeaveTimer = setTimeout(() => {
      hoverLeaveTimer = null;
      const before = isEffectivelyCollapsed();
      ui.hovering = false;
      if (before !== isEffectivelyCollapsed()) renderCurrent();
    }, delay);
  }

  app.addEventListener('mouseenter', () => {
    cancelHoverLeave();
    const now = Date.now();
    if (now < ui.suppressHoverUntil) return;
    if (ui.suppressHoverUntilLeave) {
      ui.suppressHoverUntilLeave = false;
      ui.suppressHoverUntil = 0;
    }
    if (ui.hovering) return;
    const before = isEffectivelyCollapsed();
    ui.hovering = true;
    if (before !== isEffectivelyCollapsed()) {
      ui.hoverSettleUntil = Date.now() + HOVER_SETTLE_MS;
      renderCurrent();
    }
  });
  app.addEventListener('mouseleave', () => {
    const now = Date.now();
    // Ignore transient leaves while the close-driven shrink is settling.
    if (now < ui.suppressHoverUntil) return;
    ui.suppressHoverUntilLeave = false;
    ui.suppressHoverUntil = 0;
    ui.suppressFocusUntilLeave = false;
    if (!ui.hovering) return;
    // Ignore leave events caused by the window resizing under the pointer,
    // then allow the normal grace period after the animation settles.
    const remainingSettle = Math.max(0, (ui.hoverSettleUntil || 0) - Date.now());
    scheduleHoverLeave(Math.max(HOVER_LEAVE_MS, remainingSettle + HOVER_LEAVE_MS));
  });
  app.addEventListener('focusin', () => {
    if (ui.suppressFocusUntilLeave) return;
    if (ui.focusWithin) return;
    const before = isEffectivelyCollapsed();
    ui.focusWithin = true;
    if (before !== isEffectivelyCollapsed()) renderCurrent();
  });
  app.addEventListener('focusout', (event) => {
    const next = event.relatedTarget;
    if (next && app.contains(next)) return;
    // Clear the one-shot close suppression even when focusWithin was already
    // false, otherwise keyboard focus expansion stays dead after leaving.
    ui.suppressFocusUntilLeave = false;
    if (!ui.focusWithin) return;
    const before = isEffectivelyCollapsed();
    ui.focusWithin = false;
    if (before !== isEffectivelyCollapsed()) renderCurrent();
  });

  function endVolumeDrag() {
    if (!ui.volumeDragging) return;
    ui.volumeDragging = false;
    renderCurrent();
  }
  window.addEventListener('pointerup', endVolumeDrag);
  window.addEventListener('pointercancel', endVolumeDrag);
  window.addEventListener('blur', endVolumeDrag);
  window.addEventListener('contextmenu', endVolumeDrag);

  if (present) {
    applySnapshot(latestSnapshot);
  } else if (app) {
    app.className = 'shell pill idle';
    app.append(el('div', 'pill-content', 'OpenCode'));
    if (bridge && typeof bridge.ready === 'function') bridge.ready();
  }

  if (bridge && typeof bridge.onState === 'function') bridge.onState(applySnapshot);
  if (bridge && typeof bridge.onExpand === 'function') {
    bridge.onExpand(() => pinOpen());
  }

  setInterval(tick, 200);

  if (document.fonts && document.fonts.ready) {
    document.fonts.ready.then(onFontsReady, onFontsReady);
  } else {
    onFontsReady();
  }
  setTimeout(onFontsReady, 1500);

  if (window.matchMedia) {
    const motion = window.matchMedia('(prefers-reduced-motion: reduce)');
    if (motion.addEventListener) motion.addEventListener('change', onFontsReady);
  }
}());
