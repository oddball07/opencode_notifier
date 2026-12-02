'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { createState, reduce, snapshot, applyInfo, applyMessage, applyPermissions, applyForms, prune, dismissFinished, dismissSession, dismissFamily, markFinished } = require('../electron/state');

const T = 1_000_000;
const ev = (type, data) => ({ type, data });

test('execution lifecycle drives phase, steps, tool calls and outcome', () => {
  const state = createState();
  let now = T;

  reduce(state, ev('session.execution.started', { sessionID: 'root' }), now);
  let view = snapshot(state, now);
  assert.equal(view.groups.length, 1);
  assert.equal(view.groups[0].active, true);
  assert.equal(view.groups[0].phase, 'starting');
  assert.equal(view.groups[0].steps, 0);
  assert.equal(view.groups[0].toolCalls, 0);
  assert.equal(view.runningCount, 1);

  now = T + 10;
  assert.equal(reduce(state, ev('session.step.started', { sessionID: 'root', agent: 'build' }), now), true);
  view = snapshot(state, now);
  assert.equal(view.groups[0].phase, 'thinking');
  assert.equal(view.groups[0].steps, 1);
  assert.equal(view.groups[0].agent, 'build');

  now = T + 20;
  reduce(state, ev('session.tool.input.started', { sessionID: 'root', name: 'bash' }), now);
  view = snapshot(state, now);
  assert.equal(view.groups[0].phase, 'tool');
  assert.equal(view.groups[0].toolName, 'bash');

  now = T + 30;
  reduce(state, ev('session.text.delta', { sessionID: 'root', delta: 'hello' }), now);
  view = snapshot(state, now);
  assert.equal(view.groups[0].phase, 'writing');
  assert.equal(view.groups[0].preview, 'hello');

  now = T + 40;
  reduce(state, ev('session.tool.success', { sessionID: 'root' }), now);
  view = snapshot(state, now);
  assert.equal(view.groups[0].phase, 'thinking');
  assert.equal(view.groups[0].toolCalls, 1);
  assert.equal(view.groups[0].toolName, null);

  now = T + 50;
  reduce(state, ev('session.execution.succeeded', { sessionID: 'root' }), now);
  view = snapshot(state, now);
  assert.equal(view.runningCount, 0);
  assert.equal(view.groups.length, 1, 'finished group lingers for 60s');
  const group = view.groups[0];
  assert.equal(group.active, false);
  assert.equal(group.phase, 'finished');
  assert.equal(group.outcome, 'succeeded');
  assert.equal(group.startedAt, T);
  assert.equal(group.finishedAt, T + 50);
  assert.equal(group.elapsedMs, 50);
  assert.doesNotThrow(() => JSON.stringify(view));
});

test('preview keeps text only, never reasoning', () => {
  const state = createState();
  reduce(state, ev('session.execution.started', { sessionID: 's' }), T);
  reduce(state, ev('session.text.delta', { sessionID: 's', delta: 'Hello   world' }), T + 1);
  reduce(state, ev('session.reasoning.started', { sessionID: 's' }), T + 2);
  reduce(state, ev('session.reasoning.delta', { sessionID: 's', delta: 'SECRET reasoning' }), T + 3);
  reduce(state, ev('session.text.delta', { sessionID: 's', delta: ' again' }), T + 4);

  const view = snapshot(state, T + 4);
  const group = view.groups[0];
  assert.equal(group.preview, 'Hello world again');
  assert.equal(group.preview.includes('SECRET'), false);
  assert.equal(group.phase, 'writing');
});

test('groups by root and flattens current-run descendants', () => {
  const state = createState();

  applyInfo(state, {
    id: 'root',
    title: 'Root',
    agent: 'build',
    location: { directory: 'C:\\project' },
    time: { created: T, busy: T },
  }, T, true);

  applyInfo(state, {
    id: 'child',
    parentID: 'root',
    title: 'Child',
    time: { created: T + 10 },
  }, T + 10, false);
  reduce(state, ev('session.execution.started', { sessionID: 'child' }), T + 10);
  reduce(state, ev('session.execution.succeeded', { sessionID: 'child' }), T + 20);

  applyInfo(state, {
    id: 'old',
    parentID: 'root',
    title: 'Previous run child',
    time: { created: T - 5_000 },
  }, T, false);

  applyInfo(state, {
    id: 'grand',
    parentID: 'child',
    title: 'Grand',
    time: { created: T + 30 },
  }, T + 30, true);

  const view = snapshot(state, T + 40);
  assert.equal(view.groups.length, 1);
  const group = view.groups[0];
  assert.equal(group.id, 'root');
  assert.equal(group.active, true);
  assert.equal(group.rootActive, true);
  assert.equal(group.rootFinishedAt, null);
  assert.equal(group.directory, 'C:\\project');
  assert.equal(view.runningCount, 2);

  assert.equal(group.agents.length, 2);
  const byId = Object.fromEntries(group.agents.map((agent) => [agent.id, agent]));
  assert.equal(byId.child.depth, 1);
  assert.equal(byId.child.active, false);
  assert.equal(byId.grand.depth, 2);
  assert.equal(byId.grand.active, true);
  assert.equal(byId.old, undefined, 'previous-run child is hidden');
  assert.equal(state.sessions.has('old'), true, 'hidden child stays in state');
  assert.equal(group.agents[0].id, 'grand', 'active agents come first');
});

test('hides previous-run finished descendants under an active root', () => {
  const state = createState();

  applyInfo(state, {
    id: 'root',
    title: 'Root',
    time: { created: T - 5_000, busy: T },
  }, T, true);
  applyInfo(state, {
    id: 'a',
    parentID: 'root',
    title: 'Old finished child',
    time: { created: T - 500 },
  }, T, false);
  applyInfo(state, {
    id: 'b',
    parentID: 'root',
    title: 'Current finished child',
    time: { created: T + 500 },
  }, T, false);
  applyInfo(state, {
    id: 'c',
    parentID: 'root',
    title: 'Active child',
    time: { created: T - 500, busy: T },
  }, T, true);

  const view = snapshot(state, T + 1_000);
  assert.equal(view.groups.length, 1);
  assert.deepEqual(view.groups[0].agents.map((agent) => agent.id), ['c', 'b']);
  assert.equal(state.sessions.has('a'), true, 'hidden previous-run child stays in state');
});

test('finished groups remain visible after an hour', () => {
  const state = createState();
  applyInfo(state, {
    id: 'done',
    title: 'Done',
    time: { created: T, busy: T },
  }, T, true);
  reduce(state, ev('session.execution.succeeded', { sessionID: 'done' }), T + 1_000);

  const later = snapshot(state, T + 60 * 60_000);
  assert.equal(later.groups.length, 1);
  assert.equal(later.groups[0].active, false);
  assert.equal(later.groups[0].rootActive, false);
  assert.equal(later.groups[0].rootFinishedAt, T + 1_000);
  assert.equal(later.groups[0].outcome, 'succeeded');
});

test('dismissFinished hides finished groups and agents but keeps active work', () => {
  const state = createState();

  reduce(state, ev('session.execution.started', { sessionID: 'done' }), T);
  reduce(state, ev('session.execution.succeeded', { sessionID: 'done' }), T + 10);

  reduce(state, ev('session.execution.started', { sessionID: 'active' }), T);
  reduce(state, ev('session.execution.started', { sessionID: 'child' }), T + 1);
  reduce(state, ev('session.execution.succeeded', { sessionID: 'child' }), T + 2);
  applyInfo(state, { id: 'child', parentID: 'active' }, T + 2);

  dismissFinished(state);

  const view = snapshot(state, T + 100);
  assert.equal(view.groups.length, 1);
  assert.equal(view.groups[0].id, 'active');
  assert.equal(view.groups[0].active, true);
  assert.equal(view.groups[0].agents.length, 0);
  assert.equal(view.runningCount, 1);
  assert.equal(state.sessions.has('done'), false);
});

test('a dismissed session that starts again is visible', () => {
  const state = createState();
  applyInfo(state, { id: 'root', title: 'Root', time: { created: T, idle: T + 5 } }, T, false);
  applyInfo(state, {
    id: 'child',
    parentID: 'root',
    title: 'Child',
    time: { created: T, busy: T },
  }, T, true);

  dismissFinished(state);
  assert.equal(state.dismissed.has('root'), true);

  reduce(state, ev('session.execution.started', { sessionID: 'root' }), T + 200);

  assert.equal(state.dismissed.has('root'), false);
  const view = snapshot(state, T + 200);
  assert.equal(view.groups.length, 1);
  assert.equal(view.groups[0].id, 'root');
  assert.equal(view.groups[0].active, true);
});

test('dismissed ids stay hidden after prune and re-add until restarted', () => {
  const state = createState();
  reduce(state, ev('session.execution.started', { sessionID: 'done' }), T);
  reduce(state, ev('session.execution.succeeded', { sessionID: 'done' }), T + 10);

  dismissFinished(state);
  assert.equal(state.dismissed.has('done'), true);
  assert.equal(state.sessions.has('done'), false);

  applyInfo(state, {
    id: 'done',
    title: 'Done again',
    time: { created: T + 20, idle: T + 30 },
  }, T + 40, false);
  assert.equal(state.sessions.has('done'), true);
  assert.equal(snapshot(state, T + 40).groups.length, 0, 're-added id is still hidden');

  reduce(state, ev('session.execution.started', { sessionID: 'done' }), T + 50);
  assert.equal(state.dismissed.has('done'), false);
  const view = snapshot(state, T + 50);
  assert.equal(view.groups.length, 1);
  assert.equal(view.groups[0].id, 'done');
  assert.equal(view.groups[0].active, true);
});

test('dismissSession hides one finished sibling but not active or re-added ids', () => {
  const state = createState();

  applyInfo(state, {
    id: 'root',
    title: 'Root',
    time: { created: T, busy: T },
  }, T, true);
  applyInfo(state, {
    id: 'f1',
    parentID: 'root',
    title: 'Finished one',
    time: { created: T + 10, idle: T + 20 },
  }, T + 20, false);
  applyInfo(state, {
    id: 'f2',
    parentID: 'root',
    title: 'Finished two',
    time: { created: T + 30, idle: T + 40 },
  }, T + 40, false);
  applyInfo(state, {
    id: 'a1',
    parentID: 'root',
    title: 'Active one',
    time: { created: T + 50, busy: T + 50 },
  }, T + 50, true);

  let view = snapshot(state, T + 60);
  assert.deepEqual(
    view.groups[0].agents.map((agent) => agent.id).sort(),
    ['a1', 'f1', 'f2'],
  );

  assert.equal(dismissSession(state, 'f1'), true);
  view = snapshot(state, T + 60);
  assert.deepEqual(view.groups[0].agents.map((agent) => agent.id).sort(), ['a1', 'f2']);
  assert.equal(state.sessions.has('f1'), false);

  assert.equal(dismissSession(state, 'a1'), false);
  assert.equal(state.sessions.has('a1'), true);

  applyInfo(state, {
    id: 'f1',
    parentID: 'root',
    title: 'Finished one again',
    time: { created: T + 70, idle: T + 80 },
  }, T + 80, false);
  assert.equal(state.sessions.has('f1'), true);
  assert.equal(
    snapshot(state, T + 90).groups[0].agents.some((agent) => agent.id === 'f1'),
    false,
    're-added dismissed id stays hidden',
  );

  reduce(state, ev('session.execution.started', { sessionID: 'f1' }), T + 100);
  assert.equal(
    snapshot(state, T + 100).groups[0].agents.some((agent) => agent.id === 'f1'),
    true,
    'startRun shows the id again',
  );
});

test('dismissFamily hides a finished family without affecting others', () => {
  const state = createState();

  applyInfo(state, {
    id: 'family-a',
    title: 'Family A',
    time: { created: T, busy: T, idle: T + 1_000 },
  }, T + 1_000, false);
  applyInfo(state, {
    id: 'a-child',
    parentID: 'family-a',
    title: 'A child',
    time: { created: T, busy: T, idle: T + 2_000 },
  }, T + 2_000, false);
  applyInfo(state, {
    id: 'a-grand',
    parentID: 'a-child',
    title: 'A grandchild',
    time: { created: T, busy: T, idle: T + 3_000 },
  }, T + 3_000, false);

  applyInfo(state, {
    id: 'family-b',
    title: 'Family B',
    time: { created: T, busy: T, idle: T + 1_500 },
  }, T + 1_500, false);
  applyInfo(state, {
    id: 'b-child',
    parentID: 'family-b',
    title: 'B child',
    time: { created: T, busy: T, idle: T + 1_600 },
  }, T + 1_600, false);

  const before = snapshot(state, T + 4_000);
  assert.equal(before.groups.length, 2);

  assert.equal(dismissFamily(state, 'family-a'), true);
  assert.equal(state.dismissed.has('family-a'), true);
  assert.equal(state.dismissed.has('a-child'), true);
  assert.equal(state.dismissed.has('a-grand'), true);

  const after = snapshot(state, T + 4_000);
  assert.equal(after.groups.length, 1);
  assert.equal(after.groups[0].id, 'family-b');

  assert.equal(dismissSession(state, 'b-child'), true);
  assert.equal(snapshot(state, T + 4_000).groups[0].agents.length, 0);
  assert.equal(state.sessions.has('family-b'), true);
});

test('dismissFamily refuses active families', () => {
  const state = createState();
  applyInfo(state, {
    id: 'live-a',
    title: 'Live A',
    time: { created: T, busy: T },
  }, T, true);
  applyInfo(state, {
    id: 'live-child',
    parentID: 'live-a',
    title: 'Live child',
    time: { created: T, busy: T },
  }, T, true);

  assert.equal(dismissFamily(state, 'live-a'), false);
  assert.equal(state.dismissed.has('live-a'), false);
  assert.equal(state.dismissed.has('live-child'), false);
  assert.ok(snapshot(state, T + 1_000).groups.some((group) => group.id === 'live-a'));
});

test('re-added family members stay hidden and a restarted member returns', () => {
  const state = createState();
  applyInfo(state, {
    id: 'family-a',
    title: 'Family A',
    time: { created: T, busy: T, idle: T + 1_000 },
  }, T + 1_000, false);
  applyInfo(state, {
    id: 'a-child',
    parentID: 'family-a',
    title: 'A child',
    time: { created: T, busy: T, idle: T + 2_000 },
  }, T + 2_000, false);
  applyInfo(state, {
    id: 'a-grand',
    parentID: 'a-child',
    title: 'A grandchild',
    time: { created: T, busy: T, idle: T + 3_000 },
  }, T + 3_000, false);

  assert.equal(dismissFamily(state, 'family-a'), true);

  applyInfo(state, {
    id: 'family-a',
    title: 'Family A',
    time: { created: T, busy: T, idle: T + 1_000 },
  }, T + 4_000, false);
  applyInfo(state, {
    id: 'a-child',
    parentID: 'family-a',
    title: 'A child',
    time: { created: T, busy: T, idle: T + 2_000 },
  }, T + 4_000, false);
  applyInfo(state, {
    id: 'a-grand',
    parentID: 'a-child',
    title: 'A grandchild',
    time: { created: T, busy: T, idle: T + 3_000 },
  }, T + 4_000, false);

  assert.equal(snapshot(state, T + 5_000).groups.length, 0);

  reduce(state, ev('session.execution.started', { sessionID: 'a-grand' }), T + 6_000);
  const view = snapshot(state, T + 6_000);
  assert.equal(view.groups.length, 1);
  const grand = view.groups[0].agents.find((agent) => agent.id === 'a-grand');
  assert.ok(grand);
  assert.equal(grand.active, true);
});

test('new members under a dismissed parent inherit dismissal', () => {
  const state = createState();
  applyInfo(state, {
    id: 'family-a',
    title: 'Family A',
    time: { created: T, busy: T, idle: T + 1_000 },
  }, T + 1_000, false);
  assert.equal(dismissFamily(state, 'family-a'), true);
  assert.equal(state.sessions.has('family-a'), false);

  applyInfo(state, {
    id: 'new-child',
    parentID: 'family-a',
    title: 'New child',
    time: { created: T, busy: T, idle: T + 2_000 },
  }, T + 2_000, false);
  assert.equal(state.dismissed.has('new-child'), true);

  reduce(state, ev('session.created', {
    sessionID: 'created-child',
    parentID: 'family-a',
    title: 'Created child',
  }), T + 3_000);
  assert.equal(state.dismissed.has('created-child'), true);
  assert.equal(snapshot(state, T + 3_000).groups.length, 0);
});

test('retry phase then failed execution sets outcome and error', () => {
  const state = createState();
  reduce(state, ev('session.execution.started', { sessionID: 's' }), T);
  reduce(state, ev('session.status', {
    sessionID: 's',
    status: { type: 'retry', attempt: 1, message: 'rate limited', next: T + 1_000 },
  }), T + 5);

  let view = snapshot(state, T + 5);
  assert.equal(view.groups[0].phase, 'retrying');
  assert.equal(view.groups[0].active, true);

  reduce(state, ev('session.execution.failed', {
    sessionID: 's',
    error: { message: 'boom' },
  }), T + 10);

  view = snapshot(state, T + 10);
  assert.equal(view.groups[0].phase, 'finished');
  assert.equal(view.groups[0].active, false);
  assert.equal(view.groups[0].outcome, 'failed');
  assert.equal(view.groups[0].error, 'boom');
  assert.equal(view.runningCount, 0);
});

test('idle and status idle finish active sessions; late deltas do not resurrect', () => {
  const state = createState();
  reduce(state, ev('session.execution.started', { sessionID: 'a' }), T);
  reduce(state, ev('session.idle', { sessionID: 'a' }), T + 5);
  reduce(state, ev('session.text.delta', { sessionID: 'a', delta: 'late' }), T + 6);

  reduce(state, ev('session.execution.started', { sessionID: 'b' }), T + 100);
  reduce(state, ev('session.status', { sessionID: 'b', status: { type: 'idle' } }), T + 105);

  const view = snapshot(state, T + 200);
  assert.equal(view.runningCount, 0);
  assert.equal(view.groups.length, 2);
  for (const group of view.groups) {
    assert.equal(group.active, false);
    assert.equal(group.phase, 'finished');
  }
  const a = view.groups.find((group) => group.id === 'a');
  assert.equal(a.preview, '', 'late text delta is ignored');
});

test('applyInfo with active=false finalizes finishedAt and freezes elapsed', () => {
  const state = createState();

  applyInfo(state, { id: 'a', title: 'A', time: { created: T, busy: T } }, T, true);
  applyInfo(state, {
    id: 'a',
    outcome: 'succeeded',
    time: { created: T, busy: T, idle: T + 1_000, updated: T + 2_000 },
  }, T + 3_000, false);

  const early = snapshot(state, T + 3_000).groups.find((entry) => entry.id === 'a');
  assert.equal(early.phase, 'finished');
  assert.equal(early.finishedAt, T + 1_000, 'finishedAt takes the earlier idle time');
  assert.equal(early.elapsedMs, 1_000);

  const later = snapshot(state, T + 60_000).groups.find((entry) => entry.id === 'a');
  assert.equal(later.elapsedMs, 1_000, 'elapsed no longer grows with now');
  assert.equal(later.finishedAt, T + 1_000);

  // A session first seen inactive gets finishedAt from idle/updated, not now.
  applyInfo(state, {
    id: 'b',
    title: 'B',
    time: { created: T + 100, updated: T + 800, idle: T + 500 },
  }, T + 1_000, false);

  const rec = state.sessions.get('b');
  assert.equal(rec.finishedAt, T + 500);
  assert.equal(rec.phase, 'finished');
  const group = snapshot(state, T + 1_000).groups.find((entry) => entry.id === 'b');
  assert.equal(group.finishedAt, T + 500);
});

test('applyMessage with a running tool seeds tool phase and toolStartedAt', () => {
  const state = createState();
  reduce(state, ev('session.execution.started', { sessionID: 's' }), T);
  applyMessage(state, 's', {
    type: 'assistant',
    time: { created: T },
    content: [
      { type: 'text', text: 'before' },
      { type: 'tool', name: 'read', state: { status: 'completed' }, time: { created: T + 1, ran: T + 2 } },
      { type: 'tool', name: 'bash', state: { status: 'running' }, time: { created: T + 10, ran: T + 20 } },
      { type: 'tool', name: 'glob', state: { status: 'streaming' }, time: { created: T + 80 } },
      { type: 'text', text: 'after' },
    ],
  }, T + 30);

  const view = snapshot(state, T + 30);
  assert.equal(view.groups[0].phase, 'tool');
  assert.equal(view.groups[0].toolName, 'glob', 'last running/streaming tool wins');
  assert.equal(view.groups[0].active, true);
  assert.equal(view.groups[0].preview, 'after');
  assert.equal(state.sessions.get('s').toolStartedAt, T + 80);
});

test('applyMessage with incomplete text seeds writing and preview', () => {
  const state = createState();
  reduce(state, ev('session.execution.started', { sessionID: 's' }), T);
  applyMessage(state, 's', {
    type: 'assistant',
    time: { created: T },
    content: [{ type: 'text', text: 'Hello   mid  run' }],
  }, T + 5);

  const view = snapshot(state, T + 5);
  assert.equal(view.groups[0].phase, 'writing');
  assert.equal(view.groups[0].preview, 'Hello mid run');
});

test('applyMessage with a completed message and no running tool seeds thinking', () => {
  const state = createState();
  reduce(state, ev('session.execution.started', { sessionID: 's' }), T);
  applyMessage(state, 's', {
    type: 'assistant',
    time: { created: T, completed: T + 10 },
    content: [
      { type: 'text', text: 'done' },
      { type: 'tool', name: 'bash', state: { status: 'completed' }, time: { created: T + 1 } },
    ],
  }, T + 20);

  const view = snapshot(state, T + 20);
  assert.equal(view.groups[0].phase, 'thinking');
  assert.equal(view.groups[0].preview, 'done');
});

test('applyMessage never changes active', () => {
  const state = createState();
  reduce(state, ev('session.execution.started', { sessionID: 's' }), T);
  applyMessage(state, 's', {
    type: 'assistant',
    time: { created: T, completed: T + 1 },
    content: [{ type: 'text', text: 'done' }],
  }, T + 2);
  assert.equal(state.sessions.get('s').active, true);

  reduce(state, ev('session.execution.succeeded', { sessionID: 's' }), T + 10);
  applyMessage(state, 's', {
    type: 'assistant',
    time: { created: T + 20 },
    content: [{ type: 'tool', name: 'bash', state: { status: 'running' }, time: { created: T + 20 } }],
  }, T + 30);

  const view = snapshot(state, T + 30);
  assert.equal(view.groups[0].active, false);
  assert.equal(view.groups[0].phase, 'finished');
  assert.equal(view.groups[0].toolName, null);
});

test('stale assistant message does not overwrite newer live text', () => {
  const state = createState();
  reduce(state, ev('session.execution.started', { sessionID: 's' }), T);
  reduce(state, ev('session.text.delta', {
    sessionID: 's',
    assistantMessageID: 'm1',
    delta: 'live text',
  }), T + 2_000);

  applyMessage(state, 's', {
    type: 'assistant',
    time: { created: T + 1_000 },
    content: [{ type: 'text', text: 'stale text' }],
  }, T + 3_000);

  assert.equal(snapshot(state, T + 3_000).groups[0].preview, 'live text');
});

test('newer text delta wins over an older fetched message', () => {
  const state = createState();
  reduce(state, ev('session.execution.started', { sessionID: 's' }), T);
  reduce(state, ev('session.text.delta', {
    sessionID: 's',
    assistantMessageID: 'm1',
    delta: 'delta text',
  }), T + 100);

  applyMessage(state, 's', {
    type: 'assistant',
    time: { created: T + 50 },
    content: [{ type: 'text', text: 'message text' }],
  }, T + 150);

  assert.equal(snapshot(state, T + 150).groups[0].preview, 'delta text');
});

test('same live message id applies full text even when older than previewAt', () => {
  const state = createState();
  reduce(state, ev('session.execution.started', { sessionID: 's' }), T);
  reduce(state, ev('session.text.delta', {
    sessionID: 's',
    assistantMessageID: 'm1',
    delta: 'partial',
  }), T + 100);

  applyMessage(state, 's', {
    id: 'm1',
    type: 'assistant',
    time: { created: T + 50 },
    content: [{ type: 'text', text: 'partial full text' }],
  }, T + 150);

  assert.equal(snapshot(state, T + 150).groups[0].preview, 'partial full text');
});

test('different message id older than previewAt does not overwrite', () => {
  const state = createState();
  reduce(state, ev('session.execution.started', { sessionID: 's' }), T);
  reduce(state, ev('session.text.delta', {
    sessionID: 's',
    assistantMessageID: 'm1',
    delta: 'live text',
  }), T + 100);

  applyMessage(state, 's', {
    id: 'm2',
    type: 'assistant',
    time: { created: T + 50 },
    content: [{ type: 'text', text: 'stale text' }],
  }, T + 150);

  assert.equal(snapshot(state, T + 150).groups[0].preview, 'live text');
});

test('message id fallback applies full text when no live message id was captured', () => {
  const state = createState();
  applyInfo(state, {
    id: 's',
    title: 'S',
    time: { created: 1_000, busy: 1_000 },
  }, 1_000, true);
  reduce(state, ev('session.text.delta', { sessionID: 's', delta: 'partial' }), 5_000);
  assert.equal(state.sessions.get('s').previewMessageID, null);

  applyMessage(state, 's', {
    id: 'mX',
    type: 'assistant',
    time: { created: 3_000 },
    content: [{ type: 'text', text: 'full' }],
  }, 6_000);
  assert.equal(snapshot(state, 6_000).groups[0].preview, 'full');

  reduce(state, ev('session.text.delta', {
    sessionID: 's',
    assistantMessageID: 'm1',
    delta: ' live',
  }), 7_000);
  applyMessage(state, 's', {
    id: 'm2',
    type: 'assistant',
    time: { created: 3_000 },
    content: [{ type: 'text', text: 'stale' }],
  }, 8_000);
  assert.equal(snapshot(state, 8_000).groups[0].preview, 'full live');
});

test('older message may supply preview without rewinding the phase', () => {
  const state = createState();
  reduce(state, ev('session.execution.started', { sessionID: 's' }), T);
  reduce(state, ev('session.tool.input.started', { sessionID: 's', name: 'bash' }), T + 100);

  applyMessage(state, 's', {
    type: 'assistant',
    time: { created: T + 50 },
    content: [{ type: 'text', text: 'hello' }],
  }, T + 150);

  const group = snapshot(state, T + 150).groups[0];
  assert.equal(group.preview, 'hello');
  assert.equal(group.phase, 'tool');
  assert.equal(group.toolName, 'bash');
});

test('message from a previous run does not change preview or phase', () => {
  const state = createState();
  reduce(state, ev('session.execution.started', { sessionID: 's' }), T + 100);

  applyMessage(state, 's', {
    type: 'assistant',
    time: { created: T + 50, completed: T + 80 },
    content: [{ type: 'text', text: 'old run' }],
  }, T + 200);

  const group = snapshot(state, T + 200).groups[0];
  assert.equal(group.preview, '');
  assert.equal(group.phase, 'starting');
});

test('model and token usage appear on root and agent views', () => {
  const state = createState();

  applyInfo(state, {
    id: 'root',
    title: 'Root',
    model: { id: 'provider/root-model' },
    tokens: { input: 10, output: 20, reasoning: 5, cache: { read: 7, write: 8 } },
    time: { created: T, busy: T },
  }, T, true);
  applyInfo(state, {
    id: 'child',
    parentID: 'root',
    title: 'Child',
    model: { id: 'provider/child-model' },
    tokens: { input: 1, output: 2, reasoning: 3, cache: { read: 4, write: 5 } },
    time: { created: T + 10, busy: T + 10 },
  }, T + 10, true);
  reduce(state, ev('session.tool.success', { sessionID: 'child' }), T + 20);
  reduce(state, ev('permission.asked', {
    sessionID: 'child',
    id: 'p-child',
    action: 'read',
    resources: ['x'],
    message: 'Allow child?',
  }), T + 30);

  const group = snapshot(state, T + 30).groups[0];
  assert.equal(group.model, 'provider/root-model');
  assert.deepEqual(group.tokens, {
    input: 10,
    output: 20,
    reasoning: 5,
    cache: { read: 7, write: 8 },
  });
  assert.equal(group.tokenTotal, 35, 'cache tokens are excluded');

  const agent = group.agents[0];
  assert.equal(agent.model, 'provider/child-model');
  assert.deepEqual(agent.tokens, {
    input: 1,
    output: 2,
    reasoning: 3,
    cache: { read: 4, write: 5 },
  });
  assert.equal(agent.tokenTotal, 6);
  assert.equal(agent.toolCalls, 1);
  assert.equal(agent.permission.id, 'p-child');
});

test('inactive info seeds startedAt from busy while active keeps its start', () => {
  const state = createState();

  applyInfo(state, {
    id: 'done',
    title: 'Done',
    time: { created: T, busy: T + 1_000, idle: T + 5_000 },
  }, T + 6_000, false);

  const rec = state.sessions.get('done');
  assert.equal(rec.startedAt, T + 1_000);
  assert.equal(rec.finishedAt, T + 5_000);
  const group = snapshot(state, T + 6_000).groups.find((entry) => entry.id === 'done');
  assert.equal(group.elapsedMs, 4_000);

  applyInfo(state, {
    id: 'live',
    title: 'Live',
    time: { created: T, busy: T },
  }, T, true);
  const live = state.sessions.get('live');
  assert.equal(live.startedAt, T);

  applyInfo(state, { id: 'live', time: { created: T, busy: T + 2_000 } }, T + 3_000);
  assert.equal(live.startedAt, T);

  applyInfo(state, {
    id: 'live',
    time: { created: T, busy: T + 3_000 },
  }, T + 4_000, true);
  assert.equal(live.startedAt, T);
});

test('permission events set approval, clear on reply, and finish clears stale permission', () => {
  const state = createState();
  reduce(state, ev('session.execution.started', { sessionID: 's' }), T);

  reduce(state, ev('permission.asked', {
    sessionID: 's',
    id: 'p1',
    action: 'bash',
    resources: ['a.txt'],
    message: 'Allow?',
  }), T + 10);

  let group = snapshot(state, T + 10).groups[0];
  assert.equal(group.phase, 'approval');
  assert.deepEqual(group.permission, {
    id: 'p1',
    sessionID: 's',
    action: 'bash',
    resources: ['a.txt'],
    message: 'Allow?',
    askedAt: T + 10,
  });

  reduce(state, ev('permission.replied', {
    sessionID: 's',
    requestID: 'p1',
    reply: 'once',
  }), T + 20);
  group = snapshot(state, T + 20).groups[0];
  assert.equal(group.permission, null);
  assert.equal(group.phase, 'thinking');

  reduce(state, ev('permission.asked', {
    sessionID: 's',
    id: 'p2',
    action: 'read',
    resources: ['b.txt'],
  }), T + 30);
  reduce(state, ev('session.execution.succeeded', { sessionID: 's' }), T + 40);
  assert.equal(snapshot(state, T + 40).groups[0].permission, null);

  reduce(state, ev('session.execution.started', { sessionID: 's' }), T + 50);
  reduce(state, ev('permission.asked', {
    sessionID: 's',
    id: 'p3',
    action: 'edit',
    resources: ['c.txt'],
  }), T + 60);
  reduce(state, ev('permission.replied', {
    sessionID: 's',
    id: 'p3',
    reply: 'always',
  }), T + 70);
  assert.equal(snapshot(state, T + 70).groups[0].permission, null);
});

test('applyPermissions seeds and clears pending permissions', () => {
  const state = createState();
  applyInfo(state, { id: 'a', title: 'A', time: { created: T, busy: T } }, T, true);
  applyInfo(state, { id: 'b', title: 'B', time: { created: T, busy: T } }, T, true);

  applyPermissions(state, [{
    id: 'p1',
    sessionID: 'a',
    action: 'bash',
    resources: ['a.txt'],
    message: 'Allow?',
  }], T + 10);

  assert.equal(state.sessions.get('a').permission.id, 'p1');
  assert.equal(state.sessions.get('a').phase, 'approval');
  assert.equal(state.sessions.get('b').permission, null);

  applyPermissions(state, [], T + 20);
  assert.equal(state.sessions.get('a').permission, null);
  assert.equal(state.sessions.get('a').phase, 'thinking');
});

test('malformed permission lists do not discard an existing permission', () => {
  const state = createState();
  applyInfo(state, { id: 'a', title: 'A', time: { created: T, busy: T } }, T, true);
  applyPermissions(state, [{
    id: 'p1',
    sessionID: 'a',
    action: 'bash',
    resources: ['a.txt'],
    message: 'Allow?',
  }], T + 10);
  assert.equal(state.sessions.get('a').permission.id, 'p1');

  applyPermissions(state, [{ id: '', sessionID: 'a', action: 'bash', resources: [] }], T + 20);
  assert.equal(state.sessions.get('a').permission.id, 'p1');

  applyPermissions(state, [{ id: 'p2', action: 'bash', resources: [] }], T + 30);
  assert.equal(state.sessions.get('a').permission.id, 'p1');

  applyPermissions(state, [], T + 40);
  assert.equal(state.sessions.get('a').permission, null);
});

test('finish clears a stale permission and sets phase finished on inactive records', () => {
  const state = createState();
  reduce(state, ev('session.execution.started', { sessionID: 's' }), T);
  reduce(state, ev('session.execution.succeeded', { sessionID: 's' }), T + 10);
  reduce(state, ev('permission.asked', {
    sessionID: 's',
    id: 'stale',
    action: 'bash',
    resources: ['x'],
  }), T + 20);

  const rec = state.sessions.get('s');
  assert.equal(rec.active, false);
  assert.equal(rec.permission.id, 'stale');
  rec.phase = 'approval';

  markFinished(state, 's', T + 30);
  assert.equal(rec.permission, null);
  assert.equal(rec.phase, 'finished');
});

test('zero idle timestamps fall back to updated/now and stay visible', () => {
  const state = createState();

  applyInfo(state, { id: 'a', time: { created: T, busy: T } }, T, true);
  applyInfo(state, {
    id: 'a',
    time: { created: T, busy: T, idle: 0, updated: T + 2_000 },
  }, T + 3_000, false);
  assert.equal(state.sessions.get('a').finishedAt, T + 2_000);

  applyInfo(state, { id: 'b', time: { created: T + 1_000, idle: 0 } }, T + 4_000, false);
  assert.equal(state.sessions.get('b').finishedAt, T + 4_000);

  const view = snapshot(state, T + 5_000);
  assert.equal(view.groups.length, 2);
  assert.equal(view.groups.find((group) => group.id === 'a').finishedAt, T + 2_000);
  assert.equal(view.groups.find((group) => group.id === 'b').finishedAt, T + 4_000);
});

test('prune deletes dismissed records but keeps visible finished groups and ancestors', () => {
  const state = createState();

  applyInfo(state, {
    id: 'visible',
    title: 'Visible finished',
    time: { created: T, idle: T + 1 },
  }, T, false);

  applyInfo(state, {
    id: 'dismissed',
    title: 'Dismissed finished',
    time: { created: T, idle: T + 1 },
  }, T, false);
  state.dismissed.add('dismissed');

  applyInfo(state, {
    id: 'root',
    title: 'Dismissed root',
    time: { created: T, idle: T + 1 },
  }, T, false);
  applyInfo(state, {
    id: 'active',
    parentID: 'root',
    title: 'Active child',
    time: { created: T, busy: T },
  }, T, true);
  state.dismissed.add('root');

  prune(state);

  assert.ok(state.sessions.has('visible'), 'visible finished groups are never auto-pruned');
  assert.equal(state.sessions.has('dismissed'), false);
  assert.ok(state.sessions.has('root'), 'ancestors of active sessions are kept');
  assert.ok(state.sessions.has('active'));
  assert.equal(snapshot(state, T + 200).groups.length, 2);
});

test('form events seed, clear on reply, and ignore mismatched ids', () => {
  const state = createState();
  reduce(state, ev('session.execution.started', { sessionID: 's' }), T);

  reduce(state, ev('form.created', {
    sessionID: 's',
    form: {
      id: 'f1',
      sessionID: 's',
      title: 'Choose a mode',
      fields: [{ label: 'a' }, { label: 'b' }],
    },
  }), T + 10);

  let group = snapshot(state, T + 10).groups[0];
  assert.equal(group.phase, 'question');
  assert.deepEqual(group.form, {
    id: 'f1',
    sessionID: 's',
    title: 'Choose a mode',
    fields: 2,
    askedAt: T + 10,
  });

  assert.equal(reduce(state, ev('form.created', { sessionID: 's' }), T + 15), false,
    'a missing form payload is ignored');

  reduce(state, ev('form.replied', { sessionID: 's', formID: 'other' }), T + 20);
  assert.equal(snapshot(state, T + 20).groups[0].form.id, 'f1', 'mismatched id keeps the form');

  reduce(state, ev('form.replied', { sessionID: 's', formID: 'f1' }), T + 30);
  group = snapshot(state, T + 30).groups[0];
  assert.equal(group.form, null);
  assert.equal(group.phase, 'thinking');

  reduce(state, ev('form.created', {
    sessionID: 's',
    form: { id: 'f2', sessionID: 's', title: 'Next' },
  }), T + 40);
  assert.equal(snapshot(state, T + 40).groups[0].form.id, 'f2');

  reduce(state, ev('form.cancelled', { sessionID: 's', formID: 'f2' }), T + 50);
  group = snapshot(state, T + 50).groups[0];
  assert.equal(group.form, null);
  assert.equal(group.phase, 'thinking');
});

test('form.created with only data.form still targets the session', () => {
  const state = createState();
  reduce(state, ev('session.execution.started', { sessionID: 's' }), T);

  reduce(state, ev('form.created', {
    form: { id: 'f1', sessionID: 's', title: 'Pick', fields: [{}, {}] },
  }), T + 10);

  const group = snapshot(state, T + 10).groups[0];
  assert.equal(group.phase, 'question');
  assert.equal(group.form.id, 'f1');
  assert.equal(group.form.title, 'Pick');
  assert.equal(group.form.fields, 2);

  reduce(state, ev('form.replied', { sessionID: 's' }), T + 20);
  const after = snapshot(state, T + 20).groups[0];
  assert.equal(after.form, null);
  assert.equal(after.phase, 'thinking');
});

test('finish clears a pending form', () => {
  const state = createState();
  reduce(state, ev('session.execution.started', { sessionID: 's' }), T);
  reduce(state, ev('form.created', {
    sessionID: 's',
    form: { id: 'f1', sessionID: 's', title: 'Q' },
  }), T + 10);
  assert.equal(state.sessions.get('s').form.id, 'f1');

  reduce(state, ev('session.execution.succeeded', { sessionID: 's' }), T + 20);
  assert.equal(state.sessions.get('s').form, null);
  const group = snapshot(state, T + 20).groups[0];
  assert.equal(group.form, null);
  assert.equal(group.phase, 'finished');
});

test('applyForms seeds and clears pending forms', () => {
  const state = createState();
  applyInfo(state, { id: 'a', title: 'A', time: { created: T, busy: T } }, T, true);
  applyInfo(state, { id: 'b', title: 'B', time: { created: T, busy: T } }, T, true);

  applyForms(state, [{
    id: 'f1',
    sessionID: 'a',
    title: 'Question',
    fields: [{}, {}],
  }], T + 10);

  assert.equal(state.sessions.get('a').form.id, 'f1');
  assert.equal(state.sessions.get('a').form.fields, 2);
  assert.equal(state.sessions.get('a').phase, 'question');
  assert.equal(state.sessions.get('b').form, null);

  applyForms(state, [], T + 20);
  assert.equal(state.sessions.get('a').form, null);
  assert.equal(state.sessions.get('a').phase, 'thinking');
});

test('malformed form lists do not discard an existing form', () => {
  const state = createState();
  applyInfo(state, { id: 'a', title: 'A', time: { created: T, busy: T } }, T, true);
  applyForms(state, [{
    id: 'f1',
    sessionID: 'a',
    title: 'Question',
    fields: [],
  }], T + 10);
  assert.equal(state.sessions.get('a').form.id, 'f1');

  applyForms(state, [{ id: '', sessionID: 'a', title: 'Broken' }], T + 20);
  assert.equal(state.sessions.get('a').form.id, 'f1');

  applyForms(state, [{ id: 'f2', title: 'No session' }], T + 30);
  assert.equal(state.sessions.get('a').form.id, 'f1');

  applyForms(state, [], T + 40);
  assert.equal(state.sessions.get('a').form, null);
});
