// Dependency-free view model for the OpenCode session widget.
// UMD: window.OpenCodePresent in the renderer, module.exports in Node tests.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.OpenCodePresent = factory();
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const IDLE_WIDTH = 164;
  const ACTIVE_WIDTH = 340;
  const MAX_HEIGHT = 420;

  function count(value) {
    return Number.isFinite(value) ? value : 0;
  }

  function sumTokens(tokens) {
    if (!tokens || typeof tokens !== 'object') return 0;
    return count(tokens.input) + count(tokens.output) + count(tokens.reasoning);
  }

  function clonePermission(permission) {
    if (!permission) return null;
    return {
      id: permission.id ?? null,
      sessionID: permission.sessionID ?? null,
      action: permission.action ?? null,
      resources: Array.isArray(permission.resources) ? permission.resources.slice() : [],
      message: permission.message ?? null,
      askedAt: permission.askedAt ?? null,
    };
  }

  function cloneForm(form) {
    if (!form) return null;
    return {
      id: form.id ?? null,
      sessionID: form.sessionID ?? null,
      title: form.title ?? null,
      fields: form.fields ?? 0,
      askedAt: form.askedAt ?? null,
    };
  }

  function permissionRequest(permission) {
    const lines = [];
    if (permission.message) lines.push(String(permission.message));
    if (Array.isArray(permission.resources)) {
      for (const resource of permission.resources) lines.push(String(resource));
    }
    return lines.length ? lines.join('\n') : 'Permission required';
  }

  function statusOf(active, permission, form, outcome) {
    if (active) return (permission || form) ? 'needs' : 'running';
    if (outcome === 'failed') return 'error';
    if (outcome === 'interrupted') return 'stopped';
    return 'done';
  }

  const STATUS_LABELS = {
    needs: 'Needs input',
    running: 'Running',
    done: 'Done',
    error: 'Failed',
    stopped: 'Stopped',
  };

  function makeRow(source, group, depth, isRoot, now) {
    const active = !!source.active;
    const startedAt = Number.isFinite(source.startedAt) ? source.startedAt : null;
    const finishedAt = Number.isFinite(source.finishedAt) ? source.finishedAt : null;
    const permission = clonePermission(source.permission);
    const form = cloneForm(source.form);
    const tokens = source.tokens ?? null;
    const tokenTotal = Number.isFinite(source.tokenTotal) ? source.tokenTotal : sumTokens(tokens);
    const elapsedMs = startedAt == null
      ? 0
      : active
        ? Math.max(0, now - startedAt)
        : Math.max(0, (finishedAt ?? startedAt) - startedAt);
    const status = statusOf(active, permission, form, source.outcome);

    return {
      id: source.id,
      title: source.title ?? null,
      task: source.title ?? null,
      agent: source.agent ?? null,
      directory: source.directory ?? group.directory ?? null,
      model: source.model ?? null,
      modelLabel: source.model ?? null,
      depth,
      isRoot,
      active,
      startedAt,
      finishedAt,
      elapsedMs,
      phase: source.phase ?? null,
      toolName: source.toolName ?? null,
      outcome: source.outcome ?? null,
      error: source.error ?? null,
      tokens,
      tokenTotal,
      toolCalls: count(source.toolCalls),
      steps: count(source.steps),
      preview: source.preview ?? '',
      permission,
      form,
      status,
      statusLabel: STATUS_LABELS[status],
    };
  }

  function buildSessions(snapshot, at) {
    const rows = [];
    const groups = snapshot && Array.isArray(snapshot.groups) ? snapshot.groups : [];
    const now = Number.isFinite(at) ? at : Date.now();

    for (const group of groups) {
      const rootActive = typeof group.rootActive === 'boolean' ? group.rootActive : !!group.active;
      const rootFinishedAt = group.rootFinishedAt !== undefined
        ? group.rootFinishedAt
        : (rootActive ? null : group.finishedAt);
      const rootRow = makeRow({
        id: group.id,
        title: group.title,
        agent: group.agent,
        directory: group.directory,
        model: group.model,
        tokens: group.tokens,
        tokenTotal: group.tokenTotal,
        active: rootActive,
        startedAt: group.startedAt,
        finishedAt: rootFinishedAt,
        phase: group.phase,
        toolName: group.toolName,
        toolCalls: group.toolCalls,
        steps: group.steps,
        preview: group.preview,
        outcome: group.outcome,
        error: group.error,
        permission: group.permission,
        form: group.form,
      }, group, 0, true, now);
      rootRow.familyFinished = !group.active;
      rows.push(rootRow);

      const agents = Array.isArray(group.agents) ? group.agents : [];
      for (const agent of agents) {
        rows.push(makeRow(agent, group, count(agent.depth), false, now));
      }
    }

    return rows;
  }

  function toAckedSet(value) {
    if (value instanceof Set) return value;
    if (Array.isArray(value)) return new Set(value);
    return new Set();
  }

  function oldestAttention(sessions, ackedPermissions, ackedForms) {
    const perms = toAckedSet(ackedPermissions);
    const forms = toAckedSet(ackedForms);
    const candidates = [];
    for (const session of sessions) {
      if (session.status !== 'needs') continue;
      if (session.permission && !perms.has(session.permission.id)) {
        candidates.push({ session, kind: 'permission', item: session.permission });
      }
      if (session.form && !forms.has(session.form.id)) {
        candidates.push({ session, kind: 'form', item: session.form });
      }
    }
    candidates.sort((a, b) => {
      const aTime = a.item.askedAt ?? Infinity;
      const bTime = b.item.askedAt ?? Infinity;
      if (aTime !== bTime) return aTime - bTime;
      return String(a.item.id ?? '').localeCompare(String(b.item.id ?? ''));
    });
    return candidates.length ? candidates[0] : null;
  }

  function pendingPermissionIDs(snapshot) {
    const ids = new Set();
    const groups = snapshot && Array.isArray(snapshot.groups) ? snapshot.groups : [];
    for (const group of groups) {
      const rootActive = typeof group.rootActive === 'boolean' ? group.rootActive : !!group.active;
      if (rootActive && group.permission && group.permission.id) ids.add(group.permission.id);
      const agents = Array.isArray(group.agents) ? group.agents : [];
      for (const agent of agents) {
        if (agent.active && agent.permission && agent.permission.id) ids.add(agent.permission.id);
      }
    }
    return [...ids];
  }

  function pendingAttentionIDs(snapshot) {
    const out = [];
    const groups = snapshot && Array.isArray(snapshot.groups) ? snapshot.groups : [];
    for (const group of groups) {
      const rootActive = typeof group.rootActive === 'boolean' ? group.rootActive : !!group.active;
      if (rootActive) {
        if (group.permission && group.permission.id) {
          out.push({ kind: 'permission', id: group.permission.id });
        }
        if (group.form && group.form.id) {
          out.push({ kind: 'form', id: group.form.id });
        }
      }
      const agents = Array.isArray(group.agents) ? group.agents : [];
      for (const agent of agents) {
        if (!agent.active) continue;
        if (agent.permission && agent.permission.id) {
          out.push({ kind: 'permission', id: agent.permission.id });
        }
        if (agent.form && agent.form.id) {
          out.push({ kind: 'form', id: agent.form.id });
        }
      }
    }
    return out;
  }

  function newPendingPermissionIDs(snapshot, seen, acked) {
    const seenSet = toAckedSet(seen);
    const ackedSet = toAckedSet(acked);
    return pendingPermissionIDs(snapshot)
      .filter((id) => !seenSet.has(id) && !ackedSet.has(id));
  }

  function resolveExpanded(state) {
    if (!state) return false;
    return !(!!state.collapsed && !state.hovering && !state.focusWithin);
  }

  function resolvePermissionDismiss(state) {
    const pending = Array.isArray(state.pendingIDs)
      ? state.pendingIDs
      : state.pendingIDs instanceof Set ? [...state.pendingIDs] : [];
    const acked = toAckedSet(state.ackedPermissions);
    const remaining = pending.filter((id) => !acked.has(id));
    return {
      remaining,
      collapsed: remaining.length === 0 && !state.pinned,
      permissionAutoOpen: remaining.length > 0,
    };
  }

  function rowSignature(row) {
    return {
      id: row.id,
      title: row.title,
      agent: row.agent,
      directory: row.directory,
      depth: row.depth,
      isRoot: row.isRoot,
      active: row.active,
      status: row.status,
      statusLabel: row.statusLabel,
      outcome: row.outcome,
      error: row.error,
      model: row.model,
      familyFinished: !!row.familyFinished,
      permission: row.permission ? {
        id: row.permission.id,
        sessionID: row.permission.sessionID,
        action: row.permission.action,
        resources: row.permission.resources,
        message: row.permission.message,
        askedAt: row.permission.askedAt,
      } : null,
      form: row.form ? {
        id: row.form.id,
        title: row.form.title,
        fields: row.form.fields,
        askedAt: row.form.askedAt,
      } : null,
      tokens: row.tokens,
      tokenTotal: row.tokenTotal,
      toolCalls: row.toolCalls,
      steps: row.steps,
    };
  }

  function viewSignature(view) {
    if (!view) return '';
    return JSON.stringify({
      mode: view.mode,
      collapsed: view.collapsed,
      expanded: view.expanded,
      width: view.width,
      maxHeight: view.maxHeight,
      offline: view.offline,
      connecting: view.connecting,
      error: view.error,
      header: {
        dot: view.header.dot,
        summary: view.header.summary,
        showClose: view.header.showClose,
      },
      pill: view.pill,
      activeCount: view.activeCount,
      doneCount: view.doneCount,
      agentCount: view.agentCount,
      tokenTotal: view.tokenTotal,
      one: view.one ? rowSignature(view.one) : null,
      rows: view.rows.map(rowSignature),
      footer: view.footer,
      needsInput: view.needsInput,
      finished: view.finished,
    });
  }

  function advanceFinishedNotification(state, counts, now, durationMs) {
    const activeCount = count(counts.activeCount);
    const doneCount = count(counts.doneCount);
    const visibleCount = count(counts.visibleCount);
    let finishedNotified = !!state.finishedNotified;
    let finishedAutoCollapseAt = Number.isFinite(state.finishedAutoCollapseAt)
      ? state.finishedAutoCollapseAt
      : null;
    let autoOpen = false;
    let autoCollapse = false;

    if (activeCount > 0 || visibleCount === 0) {
      finishedNotified = false;
      finishedAutoCollapseAt = null;
    } else if (doneCount > 0 && !finishedNotified) {
      finishedNotified = true;
      finishedAutoCollapseAt = now + durationMs;
      autoOpen = true;
    } else if (finishedNotified && finishedAutoCollapseAt != null && now >= finishedAutoCollapseAt) {
      finishedAutoCollapseAt = null;
      autoCollapse = true;
    }

    return { finishedNotified, finishedAutoCollapseAt, autoOpen, autoCollapse };
  }

  function deriveView(snapshot, ui) {
    const state = snapshot || {};
    const options = ui || {};
    const now = Number.isFinite(options.now) ? options.now : Date.now();
    const collapsed = !!options.collapsed;
    const acked = toAckedSet(options.ackedPermissions);
    const ackedForms = toAckedSet(options.ackedForms);

    const sessions = buildSessions(state, now);
    const activeSessions = sessions.filter((session) => session.active);
    const activeCount = activeSessions.length;
    const doneCount = sessions.filter((session) => !session.active).length;
    const agentCount = sessions.filter((session) => !session.isRoot).length;
    const tokenTotal = sessions.reduce((sum, session) => sum + session.tokenTotal, 0);

    const chosen = oldestAttention(sessions, acked, ackedForms);
    const anyError = sessions.some((session) =>
      session.status === 'error' || session.status === 'stopped');

    let mode;
    if (chosen) mode = 'needs-input';
    else if (activeCount > 0) {
      mode = sessions.length === 1 && sessions[0].active ? 'active-one' : 'active-many';
    } else if (doneCount > 0) {
      mode = 'finished';
    } else {
      mode = 'idle';
    }

    const activeStarts = activeSessions
      .filter((session) => Number.isFinite(session.startedAt))
      .map((session) => session.startedAt);
    const runningTimer = activeStarts.length
      ? Math.max(0, now - Math.min(...activeStarts))
      : null;

    const finishedSessions = sessions.filter((session) => !session.active);
    const starts = finishedSessions.map((session) => session.startedAt).filter(Number.isFinite);
    const ends = finishedSessions.map((session) => session.finishedAt).filter(Number.isFinite);
    const durationMs = starts.length && ends.length
      ? Math.max(0, Math.max(...ends) - Math.min(...starts))
      : 0;

    let latestRoot = null;
    if (mode === 'finished') {
      const finishedRoots = finishedSessions
        .filter((session) => session.isRoot)
        .sort((a, b) => (b.finishedAt ?? 0) - (a.finishedAt ?? 0));
      if (finishedRoots.length) {
        const root = finishedRoots[0];
        latestRoot = { id: root.id, title: root.title, directory: root.directory };
      }
    }

    const expanded = !collapsed;
    const offline = state.connection === 'offline';
    const connecting = state.connection === 'connecting';

    let headerDot;
    let summary;
    let timerMs;
    if (mode === 'needs-input' || activeCount > 0) {
      headerDot = mode === 'needs-input' ? 'input' : 'running';
      summary = `${activeCount} running`;
      timerMs = runningTimer;
    } else if (mode === 'finished') {
      headerDot = anyError ? 'error' : 'done';
      summary = 'finished';
      timerMs = durationMs;
    } else {
      headerDot = 'idle';
      summary = 'idle';
      timerMs = null;
    }
    if (offline) {
      headerDot = 'offline';
      summary = 'offline';
    } else if (connecting) {
      headerDot = 'connecting';
      summary = 'connecting';
    }

    let pill;
    if (mode === 'idle') {
      pill = { label: 'idle', dot: 'idle', clickable: false };
    } else if (mode === 'needs-input') {
      pill = { label: 'needs input', dot: 'input', clickable: true };
    } else if (activeCount > 0) {
      pill = { label: `${activeCount} running`, dot: 'running', clickable: collapsed };
    } else {
      pill = { label: 'finished', dot: 'done', clickable: true };
    }
    if (offline) pill = { label: 'offline', dot: 'offline', clickable: collapsed && mode !== 'idle' };
    else if (connecting) {
      pill = { label: 'connecting', dot: 'connecting', clickable: collapsed && mode !== 'idle' };
    }

    const one = mode === 'active-one' ? sessions[0] : null;
    const showRows = mode === 'active-many' || mode === 'needs-input' || mode === 'finished';
    const rows = showRows ? sessions : [];
    const footer = showRows
      ? { agents: sessions.length, done: doneCount, tokens: tokenTotal }
      : null;

    let needsInput = null;
    if (chosen) {
      if (chosen.kind === 'form') {
        needsInput = {
          kind: 'form',
          formID: chosen.item.id,
          sessionID: chosen.item.sessionID ?? chosen.session.id,
          title: chosen.session.title,
          agent: chosen.session.agent,
          question: chosen.item.title,
          fields: chosen.item.fields,
          othersRunning: activeSessions.filter((session) =>
            session.id !== chosen.session.id && !session.form).length,
          directory: chosen.session.directory,
        };
      } else {
        needsInput = {
          kind: 'permission',
          permissionID: chosen.item.id,
          sessionID: chosen.item.sessionID ?? chosen.session.id,
          title: chosen.session.title,
          agent: chosen.session.agent,
          request: permissionRequest(chosen.item),
          othersRunning: activeSessions.filter((session) =>
            session.id !== chosen.session.id && !session.permission).length,
          directory: chosen.session.directory,
        };
      }
    }

    let finished = null;
    if (mode === 'finished') {
      finished = {
        agents: sessions.length,
        durationMs,
        tokenTotal,
        latestRoot,
      };
    }

    return {
      mode,
      collapsed,
      expanded,
      width: expanded ? ACTIVE_WIDTH : IDLE_WIDTH,
      maxHeight: MAX_HEIGHT,
      offline,
      connecting,
      header: {
        dot: headerDot,
        summary,
        timerMs,
        showClose: expanded && mode !== 'idle',
      },
      pill,
      sessions,
      activeCount,
      doneCount,
      agentCount,
      tokenTotal,
      one,
      rows,
      footer,
      needsInput,
      finished,
      error: offline ? (state.error ?? null) : null,
    };
  }

  return {
    buildSessions,
    deriveView,
    pendingPermissionIDs,
    pendingAttentionIDs,
    newPendingPermissionIDs,
    resolveExpanded,
    resolvePermissionDismiss,
    viewSignature,
    advanceFinishedNotification,
  };
}));
