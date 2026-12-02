'use strict';

// Pure session state: a reducer over OpenCode events plus a snapshot builder.
// No I/O and no timers; callers pass `now` in milliseconds.

const PREVIEW_MAX = 240;
const PREVIEW_BUFFER = 4_000;

function positive(value) {
  return Number.isFinite(value) && value > 0;
}

function createState() {
  return { sessions: new Map(), dismissed: new Set(), connection: 'connecting', error: null };
}

function ensure(state, id, now) {
  let rec = state.sessions.get(id);
  if (rec) return rec;
  rec = {
    id,
    parentID: null,
    title: id,
    agent: null,
    directory: '',
    model: null,
    tokens: null,
    permission: null,
    form: null,
    createdAt: now,
    updatedAt: now,
    busyAt: null,
    active: false,
    phase: 'finished',
    startedAt: null,
    finishedAt: null,
    outcome: null,
    error: null,
    toolName: null,
    toolStartedAt: null,
    steps: 0,
    toolCalls: 0,
    preview: '',
    lastEventAt: 0,
    lastFinishAt: 0,
    previewAt: 0,
    previewMessageID: null,
  };
  state.sessions.set(id, rec);
  return rec;
}

function inheritDismissedParent(state, rec) {
  if (rec.parentID && state.dismissed.has(rec.parentID)) state.dismissed.add(rec.id);
}

function startRun(state, rec, now) {  state.dismissed.delete(rec.id);
  if (rec.active) return;
  rec.active = true;
  rec.phase = 'starting';
  rec.startedAt = now;
  rec.finishedAt = null;
  rec.outcome = null;
  rec.error = null;
  rec.toolName = null;
  rec.toolStartedAt = null;
  rec.steps = 0;
  rec.toolCalls = 0;
  rec.preview = '';
  rec.previewAt = 0;
  rec.previewMessageID = null;
  rec.updatedAt = now;
}

function finish(rec, now, outcome, error) {
  if (outcome) rec.outcome = outcome;
  if (error) rec.error = error;
  if (rec.active) {
    rec.active = false;
    rec.phase = 'finished';
    rec.finishedAt = now;
    rec.toolName = null;
    rec.toolStartedAt = null;
  } else if (rec.finishedAt == null) {
    rec.finishedAt = now;
  }
  rec.phase = 'finished';
  rec.permission = null;
  rec.form = null;
  rec.updatedAt = now;
}

function errorMessage(err) {
  if (err == null) return null;
  if (typeof err === 'string') return err;
  if (typeof err.message === 'string') return err.message;
  if (err.data && typeof err.data.message === 'string') return err.data.message;
  return null;
}

// Applies one event. Returns true when the event was understood.
function reduceInner(state, event, now) {
  const type = event && event.type;
  const data = (event && event.data) || {};
  const id = data.sessionID ?? data.form?.sessionID ?? null;

  if (type === 'session.deleted') {
    if (!id) return false;
    state.dismissed.delete(id);
    state.sessions.delete(id);
    return true;
  }
  if (!id) return false;

  const existing = state.sessions.get(id);
  const rec = () => existing || ensure(state, id, now);

  switch (type) {
    case 'session.execution.started': {
      startRun(state, rec(), now);
      return true;
    }
    case 'session.status': {
      const status = data.status || {};
      if (status.type === 'busy') {
        startRun(state, rec(), now);
        return true;
      }
      if (!existing) return false;
      if (status.type === 'retry') {
        if (existing.active) {
          existing.phase = 'retrying';
          if (typeof status.message === 'string') existing.error = status.message;
          existing.updatedAt = now;
        }
        return true;
      }
      if (status.type === 'idle') {
        finish(existing, now);
        return true;
      }
      return false;
    }
    case 'session.idle': {
      if (!existing) return false;
      finish(existing, now);
      return true;
    }
    case 'session.execution.succeeded': {
      if (!existing) return false;
      finish(existing, now, 'succeeded');
      return true;
    }
    case 'session.execution.failed': {
      if (!existing) return false;
      finish(existing, now, 'failed', errorMessage(data.error));
      return true;
    }
    case 'session.execution.interrupted': {
      if (!existing) return false;
      finish(existing, now, 'interrupted', errorMessage(data.error));
      return true;
    }
    case 'session.step.started': {
      if (!existing || !existing.active) return false;
      existing.steps += 1;
      existing.phase = 'thinking';
      existing.updatedAt = now;
      if (data.agent) existing.agent = data.agent;
      if (positive(data.started) && (existing.startedAt == null || data.started < existing.startedAt)) {
        existing.startedAt = data.started;
      }
      return true;
    }
    case 'session.step.first-token':
    case 'session.step.ended': {
      if (!existing || !existing.active) return false;
      existing.phase = 'thinking';
      existing.updatedAt = now;
      return true;
    }
    case 'session.text.started': {
      if (!existing || !existing.active) return false;
      existing.preview = '';
      existing.previewMessageID = data.assistantMessageID || existing.previewMessageID;
      existing.phase = 'writing';
      existing.updatedAt = now;
      return true;
    }
    case 'session.text.delta': {
      if (!existing || !existing.active) return false;
      if (typeof data.delta === 'string') {
        existing.preview = (existing.preview + data.delta).slice(-PREVIEW_BUFFER);
      }
      existing.previewMessageID = data.assistantMessageID || existing.previewMessageID;
      existing.previewAt = now;
      existing.phase = 'writing';
      existing.updatedAt = now;
      return true;
    }
    case 'session.text.ended': {
      if (!existing || !existing.active) return false;
      existing.phase = 'writing';
      existing.updatedAt = now;
      return true;
    }
    case 'session.reasoning.started':
    case 'session.reasoning.delta':
    case 'session.reasoning.ended': {
      if (!existing || !existing.active) return false;
      // Reasoning text is deliberately never stored.
      existing.phase = 'thinking';
      existing.updatedAt = now;
      return true;
    }
    case 'session.tool.input.started': {
      if (!existing || !existing.active) return false;
      existing.phase = 'tool';
      existing.toolName = typeof data.name === 'string' ? data.name : null;
      existing.toolStartedAt = now;
      existing.updatedAt = now;
      return true;
    }
    case 'session.tool.called':
    case 'session.tool.progress': {
      if (!existing || !existing.active) return false;
      existing.phase = 'tool';
      if (typeof data.name === 'string') existing.toolName = data.name;
      existing.updatedAt = now;
      return true;
    }
    case 'session.tool.success': {
      if (!existing || !existing.active) return false;
      existing.toolCalls += 1;
      existing.toolName = null;
      existing.toolStartedAt = null;
      existing.phase = 'thinking';
      existing.error = null;
      existing.updatedAt = now;
      return true;
    }
    case 'session.tool.failed': {
      if (!existing || !existing.active) return false;
      existing.toolCalls += 1;
      existing.toolName = null;
      existing.toolStartedAt = null;
      existing.phase = 'thinking';
      existing.error = errorMessage(data.error);
      existing.updatedAt = now;
      return true;
    }
    case 'session.retry.scheduled': {
      if (!existing || !existing.active) return false;
      existing.phase = 'retrying';
      existing.updatedAt = now;
      return true;
    }
    case 'permission.asked': {
      if (!existing) return false;
      existing.permission = {
        id: typeof data.id === 'string' ? data.id : null,
        sessionID: id,
        action: typeof data.action === 'string' ? data.action : null,
        resources: Array.isArray(data.resources)
          ? data.resources.filter((resource) => typeof resource === 'string')
          : [],
        message: typeof data.message === 'string' ? data.message : null,
        askedAt: now,
      };
      if (existing.active) existing.phase = 'approval';
      existing.updatedAt = now;
      return true;
    }
    case 'permission.replied': {
      if (!existing) return false;
      const requestID = data.requestID || data.id || null;
      const matches = !requestID || !existing.permission || existing.permission.id === requestID;
      if (matches) {
        existing.permission = null;
        if (existing.active) existing.phase = 'thinking';
      }
      existing.updatedAt = now;
      return true;
    }
    case 'form.created': {
      if (!existing) return false;
      const form = data.form;
      if (!form || typeof form !== 'object') return false;
      if (typeof form.id !== 'string' || !form.id) return false;
      if (typeof form.title !== 'string') return false;
      existing.form = {
        id: form.id,
        sessionID: typeof form.sessionID === 'string' ? form.sessionID : id,
        title: form.title,
        fields: Array.isArray(form.fields) ? form.fields.length : 0,
        askedAt: now,
      };
      if (existing.active) existing.phase = 'question';
      existing.updatedAt = now;
      return true;
    }
    case 'form.replied':
    case 'form.cancelled': {
      if (!existing) return false;
      const formID = data.formID ?? data.id ?? data.form?.id ?? null;
      const matches = !formID || !existing.form || existing.form.id === formID;
      if (matches) {
        existing.form = null;
        if (existing.active && existing.phase === 'question') existing.phase = 'thinking';
      }
      existing.updatedAt = now;
      return true;
    }
    case 'session.compaction.started':
    case 'session.compacted.started': {
      if (!existing || !existing.active) return false;
      existing.phase = 'compacting';
      existing.updatedAt = now;
      return true;
    }
    case 'session.compaction.ended':
    case 'session.compacted.ended': {
      if (!existing || !existing.active) return false;
      existing.phase = 'thinking';
      existing.updatedAt = now;
      return true;
    }
    case 'session.compaction.failed':
    case 'session.compacted.failed': {
      if (!existing || !existing.active) return false;
      existing.phase = 'thinking';
      existing.error = errorMessage(data.error);
      existing.updatedAt = now;
      return true;
    }
    case 'session.created': {
      const r = rec();
      if (data.parentID !== undefined) r.parentID = data.parentID ?? null;
      inheritDismissedParent(state, r);
      if (typeof data.title === 'string') r.title = data.title;
      if (data.agent) r.agent = data.agent;
      if (data.location && typeof data.location.directory === 'string') r.directory = data.location.directory;
      r.updatedAt = now;
      return true;
    }
    case 'session.renamed': {
      if (!existing) return false;
      if (typeof data.title === 'string') existing.title = data.title;
      existing.updatedAt = now;
      return true;
    }
    case 'session.moved': {
      if (!existing) return false;
      if (data.parentID !== undefined) existing.parentID = data.parentID ?? null;
      if (data.location && typeof data.location.directory === 'string') existing.directory = data.location.directory;
      inheritDismissedParent(state, existing);
      existing.updatedAt = now;
      return true;
    }
    default:
      return false;
  }
}

function reduce(state, event, now) {
  const handled = reduceInner(state, event, now);
  if (handled && event && event.data && event.data.sessionID) {
    const rec = state.sessions.get(event.data.sessionID);
    if (rec) {
      rec.lastEventAt = Math.max(rec.lastEventAt, now);
      const status = event.data.status;
      const finished = event.type === 'session.idle'
        || event.type === 'session.execution.succeeded'
        || event.type === 'session.execution.failed'
        || event.type === 'session.execution.interrupted'
        || (event.type === 'session.status' && status && status.type === 'idle');
      if (finished) rec.lastFinishAt = Math.max(rec.lastFinishAt, now);
    }
  }
  return handled;
}

function normalizeTokens(tokens) {
  if (!tokens || typeof tokens !== 'object') return null;
  const cache = tokens.cache && typeof tokens.cache === 'object' ? tokens.cache : {};
  const count = (value) => (Number.isFinite(value) ? value : 0);
  return {
    input: count(tokens.input),
    output: count(tokens.output),
    reasoning: count(tokens.reasoning),
    cache: { read: count(cache.read), write: count(cache.write) },
  };
}

function tokenTotal(tokens) {
  if (!tokens) return 0;
  const count = (value) => (Number.isFinite(value) ? value : 0);
  return count(tokens.input) + count(tokens.output) + count(tokens.reasoning);
}

function permissionView(permission) {
  if (!permission) return null;
  return {
    id: permission.id,
    sessionID: permission.sessionID,
    action: permission.action,
    resources: Array.isArray(permission.resources) ? permission.resources.slice() : [],
    message: permission.message ?? null,
    askedAt: permission.askedAt ?? null,
  };
}

function formView(form) {
  if (!form) return null;
  return {
    id: form.id,
    sessionID: form.sessionID,
    title: form.title,
    fields: form.fields,
    askedAt: form.askedAt ?? null,
  };
}

function requestPermission(request, now, previous) {
  if (!request || typeof request !== 'object') return null;
  if (typeof request.id !== 'string' || !request.id) return null;
  if (typeof request.sessionID !== 'string' || !request.sessionID) return null;
  return {
    id: request.id,
    sessionID: request.sessionID,
    action: typeof request.action === 'string' ? request.action : null,
    resources: Array.isArray(request.resources)
      ? request.resources.filter((resource) => typeof resource === 'string')
      : [],
    message: typeof request.message === 'string' ? request.message : null,
    askedAt: previous && previous.id === request.id && positive(previous.askedAt)
      ? previous.askedAt
      : now,
  };
}

// Reconciles against the global pending-permission list. Sessions absent from
// the list lose their permission so approvals do not linger after replies.
function applyPermissions(state, requests, now) {
  if (!Array.isArray(requests)) return;

  const pending = new Map();
  let malformed = false;
  for (const request of requests) {
    const existing = request && typeof request.sessionID === 'string'
      ? state.sessions.get(request.sessionID)
      : null;
    const permission = requestPermission(request, now, existing ? existing.permission : null);
    if (permission) pending.set(permission.sessionID, permission);
    else malformed = true;
  }

  for (const rec of state.sessions.values()) {
    const next = pending.get(rec.id);
    if (next) {
      rec.permission = next;
      if (rec.active) rec.phase = 'approval';
    } else if (rec.permission && !malformed) {
      rec.permission = null;
      if (rec.active && rec.phase === 'approval') rec.phase = 'thinking';
    }
  }
}

function requestForm(form, now, previous) {
  if (!form || typeof form !== 'object') return null;
  if (typeof form.id !== 'string' || !form.id) return null;
  if (typeof form.sessionID !== 'string' || !form.sessionID) return null;
  return {
    id: form.id,
    sessionID: form.sessionID,
    title: typeof form.title === 'string' && form.title ? form.title : 'Question',
    fields: Array.isArray(form.fields) ? form.fields.length : 0,
    askedAt: previous && previous.id === form.id && positive(previous.askedAt)
      ? previous.askedAt
      : now,
  };
}

// Reconciles against the global pending-form list. Sessions absent from the
// list lose their form so questions do not linger after replies.
function applyForms(state, forms, now) {
  if (!Array.isArray(forms)) return;

  const pending = new Map();
  let malformed = false;
  for (const form of forms) {
    const existing = form && typeof form.sessionID === 'string'
      ? state.sessions.get(form.sessionID)
      : null;
    const next = requestForm(form, now, existing ? existing.form : null);
    if (next && !pending.has(next.sessionID)) pending.set(next.sessionID, next);
    else if (!next) malformed = true;
  }

  for (const rec of state.sessions.values()) {
    const next = pending.get(rec.id);
    if (next) {
      rec.form = next;
      if (rec.active) rec.phase = 'question';
    } else if (rec.form && !malformed) {
      rec.form = null;
      if (rec.active && rec.phase === 'question') rec.phase = 'thinking';
    }
  }
}

// Merges a SessionInfo. `active` is only provided when the caller knows it
// (sync's active list); undefined leaves the current activity untouched.
function applyInfo(state, info, now, active) {
  if (!info || typeof info.id !== 'string') return null;
  const rec = ensure(state, info.id, now);

  if (info.parentID !== undefined) rec.parentID = info.parentID ?? null;
  inheritDismissedParent(state, rec);
  if (typeof info.title === 'string') rec.title = info.title;
  if (info.agent) rec.agent = info.agent;
  if (info.location && typeof info.location.directory === 'string') rec.directory = info.location.directory;
  if (info.model && typeof info.model.id === 'string') rec.model = info.model.id;
  if (info.tokens) {
    const tokens = normalizeTokens(info.tokens);
    if (tokens) rec.tokens = tokens;
  }

  const time = info.time || {};
  if (positive(time.created)) rec.createdAt = time.created;
  if (positive(time.busy)) {
    rec.busyAt = time.busy;
    if (!rec.active) rec.startedAt = time.busy;
  }
  if (info.outcome) rec.outcome = info.outcome;

  if (active === true) {
    if (!rec.active) {
      startRun(state, rec, positive(time.busy) ? time.busy : now);
    }
    if (rec.startedAt == null) {
      rec.startedAt = positive(time.busy) ? time.busy : now;
    }
  } else if (active === false) {
    if (rec.active) finish(rec, now, info.outcome);
    const stamp = positive(time.idle)
      ? time.idle
      : positive(time.updated) ? time.updated : now;
    if (!positive(rec.finishedAt) || stamp < rec.finishedAt) rec.finishedAt = stamp;
    rec.phase = 'finished';
    if (info.outcome) rec.outcome = info.outcome;
  } else if (!rec.active && positive(time.idle)
    && (!positive(rec.finishedAt) || time.idle < rec.finishedAt)) {
    rec.finishedAt = time.idle;
    rec.phase = 'finished';
  }

  rec.updatedAt = now;
  return rec;
}

function applyMessage(state, id, message, now) {
  const rec = state.sessions.get(id);
  if (!rec || !message) return;
  if (message.type && message.type !== 'assistant') return;
  const content = Array.isArray(message.content) ? message.content : [];

  const created = message.time && positive(message.time.created) ? message.time.created : null;
  // session.text.delta carries assistantMessageID; that is what seeds previewMessageID.
  const sameLive = (!!message.id && rec.previewMessageID === message.id)
    || (!rec.previewMessageID && created != null && positive(rec.startedAt)
      && created >= rec.startedAt && rec.active);
  if (created != null) {
    if (!sameLive && created < rec.previewAt) return;
    if (positive(rec.startedAt) && created < rec.startedAt) return;
  }

  let appliedText = false;
  for (let i = content.length - 1; i >= 0; i -= 1) {
    const part = content[i];
    if (part && part.type === 'text' && typeof part.text === 'string') {
      rec.preview = part.text;
      appliedText = true;
      break;
    }
  }

  // Seed the live phase only for active sessions, so opening mid-run shows
  // what the model/tool is actually doing. Reasoning text is never stored.
  if (rec.active && (!created || rec.lastEventAt <= created)) {
    let runningTool = null;
    for (let i = content.length - 1; i >= 0; i -= 1) {
      const part = content[i];
      if (part && part.type === 'tool' && part.state
        && (part.state.status === 'running' || part.state.status === 'streaming')) {
        runningTool = part;
        break;
      }
    }
    const last = content.length ? content[content.length - 1] : null;
    const completed = !!(message.time && message.time.completed != null);

    if (runningTool) {
      rec.phase = 'tool';
      rec.toolName = typeof runningTool.name === 'string' ? runningTool.name : null;
      const ran = runningTool.time ? (runningTool.time.ran ?? runningTool.time.created) : undefined;
      rec.toolStartedAt = ran ?? now;
    } else if (!completed && last && last.type === 'text') {
      rec.phase = 'writing';
    } else if (!completed && last && last.type === 'reasoning') {
      rec.phase = 'thinking';
    } else if (completed) {
      rec.phase = 'thinking';
    }
  }

  if (appliedText) {
    rec.previewAt = created || now;
    rec.previewMessageID = message.id || rec.previewMessageID;
  }
  rec.updatedAt = now;
}

function markFinished(state, id, now, outcome) {
  const rec = state.sessions.get(id);
  if (!rec) return;
  finish(rec, now, outcome);
}

function elapsed(rec, now, endOverride) {
  if (rec.startedAt == null) return 0;
  const stop = rec.active ? now : (endOverride ?? rec.finishedAt ?? now);
  return Math.max(0, stop - rec.startedAt);
}

function depthOf(rec, byId, rootId) {
  let depth = 0;
  let current = rec;
  while (current.parentID && depth < 50) {
    depth += 1;
    if (current.parentID === rootId) break;
    const parent = byId.get(current.parentID);
    if (!parent) break;
    current = parent;
  }
  return depth;
}

function normalizePreview(text) {
  return String(text || '').replace(/\s+/g, ' ').trim().slice(0, PREVIEW_MAX);
}

function snapshot(state, now) {
  const all = [...state.sessions.values()];
  const byId = new Map(all.map((rec) => [rec.id, rec]));
  const rootCache = new Map();

  const rootOf = (rec) => {
    if (rootCache.has(rec.id)) return rootCache.get(rec.id);
    let current = rec;
    let guard = 0;
    while (current.parentID && byId.has(current.parentID) && guard < 50) {
      current = byId.get(current.parentID);
      guard += 1;
    }
    rootCache.set(rec.id, current);
    return current;
  };

  const grouped = new Map();
  for (const rec of all) {
    const root = rootOf(rec);
    let group = grouped.get(root.id);
    if (!group) {
      group = { root, members: [] };
      grouped.set(root.id, group);
    }
    group.members.push(rec);
  }

  const groups = [];
  for (const group of grouped.values()) {
    const root = group.root;
    const rootVisible = root.active || !state.dismissed.has(root.id);
    const rootStart = positive(root.busyAt)
      ? root.busyAt
      : positive(root.startedAt) ? root.startedAt : null;
    const descendants = group.members.filter((rec) =>
      rec.id !== root.id
      && (rec.active || !state.dismissed.has(rec.id))
      && (rec.active || rootStart == null || rec.createdAt >= rootStart));
    if (!rootVisible && !descendants.length) continue;

    const members = [root, ...descendants];
    const activeCount = members.filter((rec) => rec.active).length;
    const active = activeCount > 0;
    const finishedTimes = members.filter((rec) => !rec.active && rec.finishedAt != null).map((rec) => rec.finishedAt);
    const lastFinished = finishedTimes.length ? Math.max(...finishedTimes) : null;

    const agents = members
      .filter((rec) => rec.id !== root.id)
      .map((rec) => ({
        id: rec.id,
        title: rec.title,
        agent: rec.agent,
        model: rec.model,
        tokens: rec.tokens,
        tokenTotal: tokenTotal(rec.tokens),
        depth: depthOf(rec, byId, root.id),
        active: rec.active,
        phase: rec.phase,
        toolName: rec.toolName,
        toolCalls: rec.toolCalls,
        startedAt: rec.startedAt,
        elapsedMs: elapsed(rec, now),
        finishedAt: rec.active ? null : rec.finishedAt,
        outcome: rec.outcome,
        error: rec.error,
        permission: permissionView(rec.permission),
        form: formView(rec.form),
      }))
      .sort((a, b) => {
        if (a.active !== b.active) return a.active ? -1 : 1;
        if (a.active) return (a.startedAt ?? Infinity) - (b.startedAt ?? Infinity);
        return (b.finishedAt ?? 0) - (a.finishedAt ?? 0);
      });

    groups.push({
      active,
      activeCount,
      lastFinished,
      view: {
        id: root.id,
        title: root.title,
        agent: root.agent,
        directory: root.directory,
        model: root.model,
        tokens: root.tokens,
        tokenTotal: tokenTotal(root.tokens),
        active,
        rootActive: root.active,
        rootFinishedAt: root.finishedAt,
        startedAt: root.startedAt,
        elapsedMs: active ? (root.startedAt == null ? 0 : Math.max(0, now - root.startedAt)) : elapsed(root, now, lastFinished),
        phase: root.phase,
        toolName: root.toolName,
        steps: root.steps,
        toolCalls: root.toolCalls,
        preview: normalizePreview(root.preview),
        outcome: root.outcome,
        error: root.error,
        finishedAt: active ? null : lastFinished,
        permission: permissionView(root.permission),
        form: formView(root.form),
        agents,
      },
    });
  }

  groups.sort((a, b) => {
    if (a.active !== b.active) return a.active ? -1 : 1;
    if (a.active) return (a.view.startedAt ?? Infinity) - (b.view.startedAt ?? Infinity);
    return (b.lastFinished ?? 0) - (a.lastFinished ?? 0);
  });

  return {
    connection: state.connection,
    error: state.error,
    runningCount: groups.reduce((total, group) => total + group.activeCount, 0),
    groups: groups.map((group) => group.view),
  };
}

function prune(state) {
  const keep = new Set();
  for (const rec of state.sessions.values()) {
    if (rec.active || !state.dismissed.has(rec.id)) keep.add(rec.id);
  }

  // Keep ancestors of every kept record so visible/active descendants never
  // lose their parent chain.
  for (const id of [...keep]) {
    let rec = state.sessions.get(id);
    let guard = 0;
    while (rec && rec.parentID && guard < 50) {
      if (keep.has(rec.parentID)) break;
      keep.add(rec.parentID);
      rec = state.sessions.get(rec.parentID);
      guard += 1;
    }
  }

  for (const rec of [...state.sessions.values()]) {
    if (!keep.has(rec.id)) state.sessions.delete(rec.id);
  }
}

function dismissFinished(state) {
  for (const rec of state.sessions.values()) {
    if (!rec.active) state.dismissed.add(rec.id);
  }
  prune(state);
}

function dismissSession(state, id) {
  const rec = state.sessions.get(id);
  if (!rec || rec.active) return false;
  state.dismissed.add(id);
  prune(state);
  return true;
}

function dismissFamily(state, rootId) {
  const root = state.sessions.get(rootId);
  if (!root) return false;

  const children = new Map();
  for (const rec of state.sessions.values()) {
    if (!rec.parentID) continue;
    if (!children.has(rec.parentID)) children.set(rec.parentID, []);
    children.get(rec.parentID).push(rec.id);
  }

  const ids = [];
  const seen = new Set();
  const stack = [rootId];
  while (stack.length) {
    const id = stack.pop();
    if (seen.has(id)) continue;
    seen.add(id);
    const rec = state.sessions.get(id);
    if (!rec) continue;
    ids.push(id);
    for (const childId of children.get(id) || []) stack.push(childId);
  }

  if (ids.some((id) => state.sessions.get(id).active)) return false;
  for (const id of ids) state.dismissed.add(id);
  prune(state);
  return true;
}

module.exports = {
  createState,
  reduce,
  applyInfo,
  applyMessage,
  applyPermissions,
  applyForms,
  tokenTotal,
  markFinished,
  snapshot,
  prune,
  dismissFinished,
  dismissSession,
  dismissFamily,
};
