'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  buildSessions,
  deriveView,
  pendingPermissionIDs,
  pendingAttentionIDs,
  newPendingPermissionIDs,
  resolveExpanded,
  resolvePermissionDismiss,
  viewSignature,
  advanceFinishedNotification,
} = require('../renderer/present');

const NOW = 100_000;

function makeGroup(overrides) {
  return {
    id: 'ses_root',
    title: 'Root task',
    agent: 'build',
    directory: 'C:\\work\\project',
    model: 'provider/model',
    tokens: { input: 10, output: 20, reasoning: 5, cache: { read: 99, write: 99 } },
    tokenTotal: 35,
    active: true,
    rootActive: true,
    rootFinishedAt: null,
    startedAt: NOW - 5_000,
    elapsedMs: 5_000,
    phase: 'thinking',
    toolName: null,
    steps: 2,
    toolCalls: 1,
    preview: '',
    outcome: null,
    error: null,
    finishedAt: null,
    permission: null,
    form: null,
    agents: [],
    ...overrides,
  };
}

function makeAgent(overrides) {
  return {
    id: 'ses_child',
    title: 'Child task',
    agent: 'explore',
    depth: 1,
    active: true,
    startedAt: NOW - 3_000,
    elapsedMs: 3_000,
    phase: 'writing',
    toolName: null,
    toolCalls: 2,
    outcome: null,
    error: null,
    finishedAt: null,
    model: 'provider/child',
    tokens: { input: 1, output: 2, reasoning: 3, cache: { read: 4, write: 5 } },
    tokenTotal: 6,
    permission: null,
    form: null,
    ...overrides,
  };
}

function makeSnapshot(groups, overrides) {
  return {
    connection: 'online',
    error: null,
    runningCount: 0,
    groups,
    ...overrides,
  };
}

function ui(overrides) {
  return {
    now: NOW,
    collapsed: false,
    ackedPermissions: [],
    hadActive: false,
    finishedDeadline: null,
    cycleCleared: false,
    ...overrides,
  };
}

test('idle with no sessions', () => {
  const view = deriveView(makeSnapshot([]), ui({ collapsed: true }));
  assert.equal(view.mode, 'idle');
  assert.equal(view.width, 164);
  assert.equal(view.expanded, false);
  assert.equal(view.pill.label, 'idle');
  assert.equal(view.pill.clickable, false);
  assert.equal(view.header.dot, 'idle');
  assert.equal(view.header.summary, 'idle');
  assert.equal(view.header.timerMs, null);
});

test('one active root becomes active-one', () => {
  const group = makeGroup({ tokenTotal: undefined });
  const view = deriveView(makeSnapshot([group]), ui({ hadActive: true }));

  assert.equal(view.mode, 'active-one');
  assert.equal(view.width, 340);
  assert.equal(view.one.id, 'ses_root');
  assert.equal(view.one.status, 'running');
  assert.equal(view.one.task, 'Root task');
  assert.equal(view.one.modelLabel, 'provider/model');
  assert.equal(view.one.toolCalls, 1);
  assert.equal(view.one.tokenTotal, 35, 'falls back to summing token fields');
  assert.equal(view.one.elapsedMs, 5_000);
  assert.equal(view.rows.length, 0);
  assert.equal(view.footer, null);
  assert.equal(view.header.summary, '1 running');
  assert.equal(view.header.timerMs, 5_000);
  assert.equal(view.header.showClose, true);
});

test('root plus subagent becomes active-many with footer totals', () => {
  const group = makeGroup({ agents: [makeAgent()] });
  const view = deriveView(makeSnapshot([group]), ui({ hadActive: true }));

  assert.equal(view.mode, 'active-many');
  assert.equal(view.rows.length, 2);
  assert.equal(view.rows[0].depth, 0);
  assert.equal(view.rows[1].depth, 1);
  assert.equal(view.activeCount, 2);
  assert.equal(view.agentCount, 1);
  assert.equal(view.footer.agents, 2);
  assert.equal(view.footer.done, 0);
  assert.equal(view.footer.tokens, 41);
  assert.equal(view.tokenTotal, 41);
  assert.equal(view.header.summary, '2 running');
});

test('one active plus one done becomes active-many', () => {
  const active = makeGroup();
  const done = makeGroup({
    id: 'ses_done',
    title: 'Done task',
    active: false,
    rootActive: false,
    rootFinishedAt: NOW - 1_000,
    startedAt: NOW - 8_000,
    finishedAt: NOW - 1_000,
    phase: 'finished',
    outcome: 'succeeded',
    tokenTotal: 12,
  });
  const view = deriveView(makeSnapshot([active, done]), ui({ hadActive: true }));

  assert.equal(view.mode, 'active-many');
  assert.equal(view.one, null);
  assert.equal(view.activeCount, 1);
  assert.equal(view.doneCount, 1);
  assert.equal(view.footer.done, 1);
  assert.equal(view.footer.agents, 2);
});

test('pending permission picks oldest, skips acked and reports others', () => {
  const a = makeGroup({
    id: 'ses_a',
    title: 'A',
    permission: {
      id: 'p-old',
      sessionID: 'ses_a',
      action: 'bash',
      resources: ['old.txt'],
      message: 'Old',
      askedAt: 1_000,
    },
  });
  const b = makeGroup({
    id: 'ses_b',
    title: 'B task',
    agent: 'fixer',
    directory: 'C:\\work\\b',
    permission: {
      id: 'p-mid',
      sessionID: 'ses_b',
      action: 'bash',
      resources: ['src/file.js'],
      message: 'Allow bash?',
      askedAt: 2_000,
    },
  });
  const c = makeGroup({
    id: 'ses_c',
    title: 'C',
    permission: null,
  });

  const view = deriveView(makeSnapshot([a, b, c]), ui({
    ackedPermissions: ['p-old'],
    hadActive: true,
  }));

  assert.equal(view.mode, 'needs-input');
  assert.equal(view.width, 340);
  assert.equal(view.needsInput.permissionID, 'p-mid');
  assert.equal(view.needsInput.sessionID, 'ses_b');
  assert.equal(view.needsInput.title, 'B task');
  assert.equal(view.needsInput.agent, 'fixer');
  assert.equal(view.needsInput.directory, 'C:\\work\\b');
  assert.equal(view.needsInput.othersRunning, 1, 'only active sessions without their own permission');
  assert.equal(view.needsInput.request, 'Allow bash?\nsrc/file.js');
  assert.equal(view.header.dot, 'input');
  assert.equal(view.header.summary, '3 running');
  assert.equal(view.pill.label, 'needs input');
  assert.equal(view.pill.clickable, true);
});

test('finished persists with rows, footer and latest root', () => {
  const done = makeGroup({
    id: 'ses_done',
    title: 'Finished task',
    active: false,
    rootActive: false,
    rootFinishedAt: NOW - 2_000,
    startedAt: NOW - 10_000,
    finishedAt: NOW - 2_000,
    phase: 'finished',
    outcome: 'succeeded',
    agents: [makeAgent({
      id: 'ses_done_child',
      active: false,
      startedAt: NOW - 9_000,
      finishedAt: NOW - 1_000,
      outcome: 'succeeded',
      phase: 'finished',
      title: 'Finished child',
    })],
  });
  const view = deriveView(makeSnapshot([done]), ui());

  assert.equal(view.mode, 'finished');
  assert.equal(view.width, 340);
  assert.equal(view.finished.agents, 2);
  assert.equal(view.finished.durationMs, 9_000);
  assert.equal(view.finished.tokenTotal, 41);
  assert.equal(view.finished.remainingMs, undefined);
  assert.equal(view.finished.latestRoot.id, 'ses_done');
  assert.equal(view.rows.length, 2);
  assert.equal(view.rows[0].familyFinished, true);
  assert.equal(view.footer.agents, 2);
  assert.equal(view.footer.done, 2);
  assert.equal(view.footer.tokens, 41);
  assert.equal(view.header.summary, 'finished');
  assert.equal(view.header.dot, 'done');
  assert.equal(view.header.timerMs, 9_000);
  assert.equal('finishedExpired' in view, false);

  const collapsed = deriveView(makeSnapshot([done]), ui({ collapsed: true }));
  assert.equal(collapsed.width, 164);
  assert.equal(collapsed.expanded, false);
  assert.equal(collapsed.pill.label, 'finished');
  assert.equal(collapsed.pill.clickable, true);
});

test('finished persists regardless of the old deadline flags', () => {
  const done = makeGroup({
    id: 'ses_done',
    active: false,
    rootActive: false,
    rootFinishedAt: NOW - 1_000,
    startedAt: NOW - 5_000,
    finishedAt: NOW - 1_000,
    phase: 'finished',
    outcome: 'succeeded',
  });
  const view = deriveView(makeSnapshot([done]), ui({
    hadActive: false,
    finishedDeadline: NOW - 1,
    cycleCleared: true,
  }));
  assert.equal(view.mode, 'finished');
  assert.equal(view.finished.remainingMs, undefined);
  assert.equal(view.rows.length, 1);
  assert.ok(view.footer);
});

test('idle only when there are no sessions', () => {
  const idle = deriveView(makeSnapshot([]), ui());
  assert.equal(idle.mode, 'idle');
  assert.equal(idle.expanded, true);
  assert.equal(idle.width, 340);
  assert.equal(idle.finished, null);
});

test('idle hover expands to a header-only panel so the volume control is reachable', () => {
  const view = deriveView(makeSnapshot([]), ui({ hovering: true }));
  assert.equal(view.mode, 'idle');
  assert.equal(view.expanded, true);
  assert.equal(view.width, 340);
  assert.equal(view.header.showClose, false);
  assert.equal(view.rows.length, 0);
  assert.equal(view.sessions.length, 0);
});

test('collapsed active pill uses idle width and a clickable running label', () => {
  const view = deriveView(makeSnapshot([makeGroup()]), ui({
    collapsed: true,
    hadActive: true,
  }));
  assert.equal(view.mode, 'active-one');
  assert.equal(view.width, 164);
  assert.equal(view.expanded, false);
  assert.equal(view.pill.label, '1 running');
  assert.equal(view.pill.clickable, true);
  assert.equal(view.header.showClose, false);
});

test('root done while child active keeps root row done', () => {
  const group = makeGroup({
    active: true,
    rootActive: false,
    rootFinishedAt: NOW - 1_000,
    startedAt: NOW - 9_000,
    finishedAt: NOW - 1_000,
    phase: 'finished',
    outcome: 'succeeded',
    agents: [makeAgent({ active: true })],
  });
  const view = deriveView(makeSnapshot([group]), ui({ hadActive: true }));

  assert.equal(view.mode, 'active-many');
  assert.equal(view.sessions[0].isRoot, true);
  assert.equal(view.sessions[0].active, false);
  assert.equal(view.sessions[0].familyFinished, false);
  assert.equal(view.sessions[0].status, 'done');
  assert.equal(view.sessions[0].elapsedMs, 8_000);
  assert.equal(view.sessions[1].active, true);
  assert.equal(view.sessions[1].status, 'running');
  assert.equal(view.activeCount, 1);
});

test('familyFinished is true only for fully inactive families', () => {
  const finished = makeGroup({
    id: 'ses_finished_family',
    active: false,
    rootActive: false,
    rootFinishedAt: NOW - 1_000,
    startedAt: NOW - 5_000,
    finishedAt: NOW - 1_000,
    phase: 'finished',
    outcome: 'succeeded',
  });
  const mixed = makeGroup({
    id: 'ses_mixed_family',
    active: true,
    rootActive: false,
    rootFinishedAt: NOW - 1_000,
    startedAt: NOW - 5_000,
    finishedAt: NOW - 1_000,
    phase: 'finished',
    outcome: 'succeeded',
    agents: [makeAgent({ id: 'ses_live_child', active: true })],
  });

  const rows = buildSessions(makeSnapshot([finished, mixed]), NOW);
  const finishedRoot = rows.find((row) => row.id === 'ses_finished_family');
  const mixedRoot = rows.find((row) => row.id === 'ses_mixed_family');
  assert.equal(finishedRoot.familyFinished, true);
  assert.equal(mixedRoot.familyFinished, false);
});

test('failed and interrupted statuses map to error and stopped', () => {
  const failed = makeGroup({
    id: 'ses_failed',
    active: false,
    rootActive: false,
    rootFinishedAt: NOW - 2_000,
    startedAt: NOW - 6_000,
    finishedAt: NOW - 2_000,
    phase: 'finished',
    outcome: 'failed',
  });
  const stopped = makeGroup({
    id: 'ses_stopped',
    active: false,
    rootActive: false,
    rootFinishedAt: NOW - 1_000,
    startedAt: NOW - 5_000,
    finishedAt: NOW - 1_000,
    phase: 'finished',
    outcome: 'interrupted',
  });

  const view = deriveView(makeSnapshot([failed, stopped]), ui({
    hadActive: true,
    finishedDeadline: NOW + 5_000,
  }));

  assert.equal(view.sessions[0].status, 'error');
  assert.equal(view.sessions[0].statusLabel, 'Failed');
  assert.equal(view.sessions[1].status, 'stopped');
  assert.equal(view.sessions[1].statusLabel, 'Stopped');
  assert.equal(view.header.dot, 'error');
  assert.equal(view.finished.latestRoot.id, 'ses_stopped');
});

test('buildSessions flattens roots before their agents', () => {
  const group = makeGroup({ agents: [makeAgent(), makeAgent({ id: 'ses_grand', depth: 2 })] });
  const rows = buildSessions(makeSnapshot([group]), NOW);
  assert.deepEqual(rows.map((row) => [row.id, row.depth, row.isRoot]), [
    ['ses_root', 0, true],
    ['ses_child', 1, false],
    ['ses_grand', 2, false],
  ]);
});

test('inactive permissions are ignored by needs-input', () => {
  const active = makeGroup();
  const finished = makeGroup({
    id: 'ses_done',
    active: false,
    rootActive: false,
    rootFinishedAt: NOW - 1_000,
    startedAt: NOW - 5_000,
    finishedAt: NOW - 1_000,
    phase: 'finished',
    outcome: 'succeeded',
    permission: {
      id: 'p-stale',
      sessionID: 'ses_done',
      action: 'bash',
      resources: ['stale.txt'],
      message: 'Stale',
      askedAt: 1_000,
    },
  });

  const view = deriveView(makeSnapshot([active, finished]), ui({
    hadActive: true,
    finishedDeadline: NOW + 4_000,
  }));
  assert.notEqual(view.mode, 'needs-input');
  assert.equal(view.needsInput, null);
  assert.equal(view.mode, 'active-many');
  assert.equal(view.header.summary, '1 running');
});

test('pending permission IDs only include active sessions', () => {
  const root = makeGroup({
    permission: {
      id: 'p-root', sessionID: 'ses_root', action: 'bash', resources: [], message: '', askedAt: 1,
    },
    agents: [makeAgent({
      permission: {
        id: 'p-agent', sessionID: 'ses_child', action: 'read', resources: [], message: '', askedAt: 2,
      },
    })],
  });
  const finished = makeGroup({
    id: 'ses_done',
    active: false,
    rootActive: false,
    rootFinishedAt: NOW - 1_000,
    startedAt: NOW - 5_000,
    finishedAt: NOW - 1_000,
    phase: 'finished',
    outcome: 'succeeded',
    permission: {
      id: 'p-done', sessionID: 'ses_done', action: 'edit', resources: [], message: '', askedAt: 3,
    },
  });
  const snapshot = makeSnapshot([root, finished]);

  assert.deepEqual(pendingPermissionIDs(snapshot).sort(), ['p-agent', 'p-root']);
  assert.deepEqual(
    newPendingPermissionIDs(snapshot, new Set(['p-root']), new Set()).sort(),
    ['p-agent'],
  );
  assert.deepEqual(
    newPendingPermissionIDs(snapshot, new Set(['p-root']), new Set(['p-agent'])),
    [],
  );
  assert.deepEqual(
    newPendingPermissionIDs(snapshot, new Set(), new Set()).sort(),
    ['p-agent', 'p-root'],
  );
});

test('offline and connecting pills stay compact and reflect state', () => {
  const offline = deriveView(
    makeSnapshot([makeGroup()], { connection: 'offline', error: 'service down' }),
    ui({ collapsed: true, hadActive: true }),
  );
  assert.equal(offline.mode, 'active-one');
  assert.equal(offline.width, 164);
  assert.equal(offline.expanded, false);
  assert.equal(offline.offline, true);
  assert.equal(offline.header.dot, 'offline');
  assert.equal(offline.header.summary, 'offline');
  assert.equal(offline.pill.label, 'offline');
  assert.equal(offline.pill.dot, 'offline');
  assert.equal(offline.pill.clickable, true);
  assert.equal(offline.error, 'service down');

  const connecting = deriveView(
    makeSnapshot([], { connection: 'connecting' }),
    ui({ collapsed: true }),
  );
  assert.equal(connecting.mode, 'idle');
  assert.equal(connecting.width, 164);
  assert.equal(connecting.connecting, true);
  assert.equal(connecting.header.dot, 'connecting');
  assert.equal(connecting.header.summary, 'connecting');
  assert.equal(connecting.pill.label, 'connecting');
  assert.equal(connecting.pill.dot, 'connecting');
  assert.equal(connecting.pill.clickable, false);
});

test('resolveExpanded combines collapse, hover and focus', () => {
  assert.equal(resolveExpanded({ collapsed: true, hovering: false, focusWithin: false }), false);
  assert.equal(resolveExpanded({ collapsed: true, hovering: true, focusWithin: false }), true);
  assert.equal(resolveExpanded({ collapsed: true, hovering: false, focusWithin: true }), true);
  assert.equal(resolveExpanded({ collapsed: false, hovering: false, focusWithin: false }), true);
});

test('resolvePermissionDismiss keeps the next alert open', () => {
  const twoPending = resolvePermissionDismiss({
    pendingIDs: ['p1', 'p2'],
    ackedPermissions: ['p1'],
    pinned: false,
  });
  assert.deepEqual(twoPending.remaining, ['p2']);
  assert.equal(twoPending.collapsed, false);
  assert.equal(twoPending.permissionAutoOpen, true);

  const onePending = resolvePermissionDismiss({
    pendingIDs: ['p1'],
    ackedPermissions: ['p1'],
    pinned: false,
  });
  assert.deepEqual(onePending.remaining, []);
  assert.equal(onePending.collapsed, true);
  assert.equal(onePending.permissionAutoOpen, false);

  const nonePending = resolvePermissionDismiss({
    pendingIDs: [],
    ackedPermissions: [],
    pinned: false,
  });
  assert.equal(nonePending.collapsed, true);

  const pinned = resolvePermissionDismiss({
    pendingIDs: ['p1'],
    ackedPermissions: ['p1'],
    pinned: true,
  });
  assert.equal(pinned.collapsed, false);
});

test('viewSignature ignores live timers but tracks structure', () => {
  const group = makeGroup({ agents: [makeAgent()] });
  const snapshot = makeSnapshot([group]);
  const base = deriveView(snapshot, ui({ now: NOW }));

  const later = deriveView(snapshot, ui({ now: NOW + 5_000 }));
  assert.notEqual(base.sessions[0].elapsedMs, later.sessions[0].elapsedMs);
  assert.notEqual(base.header.timerMs, later.header.timerMs);
  assert.equal(viewSignature(base), viewSignature(later));

  const collapsed = deriveView(snapshot, ui({ now: NOW, collapsed: true }));
  assert.notEqual(viewSignature(base), viewSignature(collapsed));

  const changedStatus = JSON.parse(JSON.stringify(base));
  changedStatus.rows[0].status = 'error';
  assert.notEqual(viewSignature(base), viewSignature(changedStatus));

  const changedTokens = JSON.parse(JSON.stringify(base));
  changedTokens.rows[0].tokenTotal = 9_999;
  assert.notEqual(viewSignature(base), viewSignature(changedTokens));

  const changedTokenBreakdown = JSON.parse(JSON.stringify(base));
  changedTokenBreakdown.rows[0].tokens.input = 999;
  assert.notEqual(viewSignature(base), viewSignature(changedTokenBreakdown));

  const done = makeGroup({
    id: 'ses_done',
    active: false,
    rootActive: false,
    rootFinishedAt: NOW - 1_000,
    startedAt: NOW - 5_000,
    finishedAt: NOW - 1_000,
    phase: 'finished',
    outcome: 'succeeded',
  });
  const finished = deriveView(makeSnapshot([done]), ui({ now: NOW }));
  assert.notEqual(viewSignature(base), viewSignature(finished));
});

test('advanceFinishedNotification opens once, collapses after 6s and resets', () => {
  const active = advanceFinishedNotification(
    { finishedNotified: false, finishedAutoCollapseAt: null },
    { activeCount: 1, doneCount: 0, visibleCount: 1 },
    1_000,
    6_000,
  );
  assert.equal(active.finishedNotified, false);
  assert.equal(active.finishedAutoCollapseAt, null);
  assert.equal(active.autoOpen, false);

  const opened = advanceFinishedNotification(
    { finishedNotified: false, finishedAutoCollapseAt: null },
    { activeCount: 0, doneCount: 2, visibleCount: 2 },
    2_000,
    6_000,
  );
  assert.equal(opened.finishedNotified, true);
  assert.equal(opened.finishedAutoCollapseAt, 8_000);
  assert.equal(opened.autoOpen, true);
  assert.equal(opened.autoCollapse, false);

  const waiting = advanceFinishedNotification(opened, {
    activeCount: 0, doneCount: 2, visibleCount: 2,
  }, 3_000, 6_000);
  assert.equal(waiting.autoOpen, false);
  assert.equal(waiting.autoCollapse, false);
  assert.equal(waiting.finishedAutoCollapseAt, 8_000);

  const collapsed = advanceFinishedNotification(opened, {
    activeCount: 0, doneCount: 2, visibleCount: 2,
  }, 8_000, 6_000);
  assert.equal(collapsed.autoCollapse, true);
  assert.equal(collapsed.finishedAutoCollapseAt, null);
  assert.equal(collapsed.finishedNotified, true);

  const again = advanceFinishedNotification(collapsed, {
    activeCount: 0, doneCount: 2, visibleCount: 2,
  }, 9_000, 6_000);
  assert.equal(again.autoOpen, false);
  assert.equal(again.autoCollapse, false);

  const resetActive = advanceFinishedNotification(collapsed, {
    activeCount: 1, doneCount: 0, visibleCount: 1,
  }, 9_000, 6_000);
  assert.equal(resetActive.finishedNotified, false);
  assert.equal(resetActive.finishedAutoCollapseAt, null);

  const resetEmpty = advanceFinishedNotification(
    { finishedNotified: true, finishedAutoCollapseAt: 9_000 },
    { activeCount: 0, doneCount: 0, visibleCount: 0 },
    9_000,
    6_000,
  );
  assert.equal(resetEmpty.finishedNotified, false);
  assert.equal(resetEmpty.finishedAutoCollapseAt, null);
});

test('active form becomes needs-input with kind form', () => {
  const group = makeGroup({
    form: {
      id: 'f1',
      sessionID: 'ses_root',
      title: 'Pick a mode',
      fields: 3,
      askedAt: 5_000,
    },
  });

  const view = deriveView(makeSnapshot([group]), ui({ hadActive: true }));
  assert.equal(view.mode, 'needs-input');
  assert.equal(view.needsInput.kind, 'form');
  assert.equal(view.needsInput.formID, 'f1');
  assert.equal(view.needsInput.sessionID, 'ses_root');
  assert.equal(view.needsInput.question, 'Pick a mode');
  assert.equal(view.needsInput.fields, 3);
  assert.equal(view.needsInput.permissionID, undefined);
  assert.equal(view.needsInput.request, undefined);
  assert.equal(view.header.dot, 'input');
});

test('finished forms are ignored by needs-input', () => {
  const done = makeGroup({
    id: 'ses_done',
    active: false,
    rootActive: false,
    rootFinishedAt: NOW - 1_000,
    startedAt: NOW - 5_000,
    finishedAt: NOW - 1_000,
    phase: 'finished',
    outcome: 'succeeded',
    form: {
      id: 'f-done',
      sessionID: 'ses_done',
      title: 'Stale question',
      fields: 1,
      askedAt: 1_000,
    },
  });

  const view = deriveView(makeSnapshot([done]), ui({ hadActive: true }));
  assert.notEqual(view.mode, 'needs-input');
  assert.equal(view.needsInput, null);
});

test('acked forms are skipped by needs-input', () => {
  const group = makeGroup({
    form: {
      id: 'f1',
      sessionID: 'ses_root',
      title: 'Pick a mode',
      fields: 1,
      askedAt: 5_000,
    },
  });

  const view = deriveView(makeSnapshot([group]), ui({
    hadActive: true,
    ackedForms: ['f1'],
  }));
  assert.notEqual(view.mode, 'needs-input');
  assert.equal(view.needsInput, null);
});

test('pending attention IDs only include active sessions', () => {
  const root = makeGroup({
    permission: {
      id: 'p-root', sessionID: 'ses_root', action: 'bash', resources: [], message: '', askedAt: 1,
    },
    form: {
      id: 'f-root', sessionID: 'ses_root', title: 'Root question', fields: 1, askedAt: 2,
    },
    agents: [makeAgent({
      permission: {
        id: 'p-agent', sessionID: 'ses_child', action: 'read', resources: [], message: '', askedAt: 3,
      },
      form: {
        id: 'f-agent', sessionID: 'ses_child', title: 'Agent question', fields: 1, askedAt: 4,
      },
    })],
  });
  const finished = makeGroup({
    id: 'ses_done',
    active: false,
    rootActive: false,
    rootFinishedAt: NOW - 1_000,
    startedAt: NOW - 5_000,
    finishedAt: NOW - 1_000,
    phase: 'finished',
    outcome: 'succeeded',
    permission: {
      id: 'p-done', sessionID: 'ses_done', action: 'edit', resources: [], message: '', askedAt: 5,
    },
    form: {
      id: 'f-done', sessionID: 'ses_done', title: 'Done question', fields: 1, askedAt: 6,
    },
  });

  assert.deepEqual(pendingAttentionIDs(makeSnapshot([root, finished])), [
    { kind: 'permission', id: 'p-root' },
    { kind: 'form', id: 'f-root' },
    { kind: 'permission', id: 'p-agent' },
    { kind: 'form', id: 'f-agent' },
  ]);
});

test('viewSignature tracks form title changes', () => {
  const group = makeGroup({
    form: { id: 'f1', sessionID: 'ses_root', title: 'First', fields: 1, askedAt: 1_000 },
  });
  const base = deriveView(makeSnapshot([group]), ui());
  const changed = JSON.parse(JSON.stringify(base));
  changed.rows[0].form.title = 'Second';
  assert.notEqual(viewSignature(base), viewSignature(changed));
});

test('form othersRunning excludes sessions that have their own form', () => {
  const asking = makeGroup({
    id: 'ses_form',
    form: { id: 'f1', sessionID: 'ses_form', title: 'Question', fields: 1, askedAt: 1_000 },
  });
  const alsoAsking = makeGroup({
    id: 'ses_form2',
    form: { id: 'f2', sessionID: 'ses_form2', title: 'Other question', fields: 1, askedAt: 2_000 },
  });
  const running = makeGroup({ id: 'ses_running' });

  const view = deriveView(makeSnapshot([asking, alsoAsking, running]), ui({ hadActive: true }));
  assert.equal(view.needsInput.kind, 'form');
  assert.equal(view.needsInput.othersRunning, 1);
});

test('oldest attention wins between a permission and a form', () => {
  const olderForm = makeGroup({
    id: 'ses_form',
    title: 'Form task',
    form: {
      id: 'f1', sessionID: 'ses_form', title: 'Form question', fields: 2, askedAt: 1_000,
    },
  });
  const newerPermission = makeGroup({
    id: 'ses_perm',
    title: 'Perm task',
    permission: {
      id: 'p1', sessionID: 'ses_perm', action: 'bash', resources: [], message: 'Allow?', askedAt: 2_000,
    },
  });

  let view = deriveView(makeSnapshot([newerPermission, olderForm]), ui({ hadActive: true }));
  assert.equal(view.mode, 'needs-input');
  assert.equal(view.needsInput.kind, 'form');
  assert.equal(view.needsInput.formID, 'f1');

  const olderPermission = makeGroup({
    id: 'ses_perm',
    title: 'Perm task',
    permission: {
      id: 'p1', sessionID: 'ses_perm', action: 'bash', resources: [], message: 'Allow?', askedAt: 500,
    },
  });
  view = deriveView(makeSnapshot([olderPermission, olderForm]), ui({ hadActive: true }));
  assert.equal(view.needsInput.kind, 'permission');
  assert.equal(view.needsInput.permissionID, 'p1');
});
