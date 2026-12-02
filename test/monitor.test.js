'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { Monitor } = require('../electron/monitor');
const { reduce, snapshot, applyInfo } = require('../electron/state');
const { buildSessions } = require('../renderer/present');

const T = Date.now() - 5_000;

function setup() {
  const monitor = new Monitor();
  monitor._emit = () => {};
  return monitor;
}

function seedActive(monitor, id) {
  reduce(monitor.state, { type: 'session.execution.started', data: { sessionID: id } }, T);
}

function unexpected(route) {
  return Promise.reject(new Error('unexpected route ' + route));
}

test('sync marks an active session online with one group', async () => {
  const monitor = setup();
  monitor.client = {
    request(route) {
      if (route === '/api/session/active') return Promise.resolve({ data: { A: { type: 'running' } } });
      if (route === '/api/permission/request') return Promise.resolve({ data: [] });
      if (route === '/api/form') return Promise.resolve({ data: [] });
      if (route === '/api/session/A') {
        return Promise.resolve({
          data: {
            id: 'A',
            title: 'A',
            agent: 'build',
            location: { directory: 'C:\\project' },
            time: { created: T, busy: T },
          },
        });
      }
      if (route.startsWith('/api/session?parentID=')) return Promise.resolve({ data: [] });
      if (route.includes('/message?')) return Promise.resolve({ data: [] });
      return unexpected(route);
    },
  };

  await monitor._doSync();

  assert.equal(monitor.state.connection, 'online');
  assert.equal(monitor.state.sessions.get('A').active, true);
  const view = snapshot(monitor.state, Date.now());
  assert.equal(view.groups.length, 1);
  assert.equal(view.groups[0].id, 'A');
  assert.equal(view.groups[0].active, true);
});

test('stale active snapshot does not revive a session that finished during sync', async () => {
  const monitor = setup();
  seedActive(monitor, 'B');

  let releaseActive;
  const activeGate = new Promise((resolve) => {
    releaseActive = resolve;
  });

  monitor.client = {
    request(route) {
      if (route === '/api/session/active') return activeGate.then(() => ({ data: { B: { type: 'running' } } }));
      if (route === '/api/permission/request') return Promise.resolve({ data: [] });
      if (route === '/api/form') return Promise.resolve({ data: [] });
      if (route === '/api/session/B') {
        return Promise.resolve({
          data: { id: 'B', title: 'B', time: { created: T, busy: T, idle: T + 500 } },
        });
      }
      if (route.startsWith('/api/session?parentID=')) return Promise.resolve({ data: [] });
      if (route.includes('/message?')) return Promise.resolve({ data: [] });
      return unexpected(route);
    },
  };

  const sync = monitor._doSync();
  const eventAt = Date.now() + 1_000;
  reduce(monitor.state, { type: 'session.execution.succeeded', data: { sessionID: 'B' } }, eventAt);
  releaseActive();
  await sync;

  assert.equal(monitor.state.sessions.get('B').active, false);
});

test('vanished detection skips a session that emitted an event during sync', async () => {
  const monitor = setup();
  seedActive(monitor, 'B');

  let releaseActive;
  const activeGate = new Promise((resolve) => {
    releaseActive = resolve;
  });

  monitor.client = {
    request(route) {
      if (route === '/api/session/active') return activeGate.then(() => ({ data: {} }));
      if (route === '/api/permission/request') return Promise.resolve({ data: [] });
      if (route === '/api/form') return Promise.resolve({ data: [] });
      return unexpected(route);
    },
  };

  const sync = monitor._doSync();
  const eventAt = Date.now() + 1_000;
  reduce(monitor.state, { type: 'session.text.delta', data: { sessionID: 'B', delta: 'still working' } }, eventAt);
  releaseActive();
  await sync;

  assert.equal(monitor.state.sessions.get('B').active, true);
  assert.equal(monitor.state.sessions.get('B').phase, 'writing');
});

test('a rename during sync does not suppress an active snapshot', async () => {
  const monitor = setup();
  applyInfo(monitor.state, {
    id: 'B',
    title: 'B',
    time: { created: T, updated: T },
  }, T, false);
  assert.equal(monitor.state.sessions.get('B').active, false);

  let releaseActive;
  const activeGate = new Promise((resolve) => {
    releaseActive = resolve;
  });

  monitor.client = {
    request(route) {
      if (route === '/api/session/active') return activeGate.then(() => ({ data: { B: { type: 'running' } } }));
      if (route === '/api/permission/request') return Promise.resolve({ data: [] });
      if (route === '/api/form') return Promise.resolve({ data: [] });
      if (route === '/api/session/B') {
        return Promise.resolve({ data: { id: 'B', title: 'B renamed', time: { created: T, busy: T } } });
      }
      if (route.startsWith('/api/session?parentID=')) return Promise.resolve({ data: [] });
      if (route.includes('/message?')) return Promise.resolve({ data: [] });
      return unexpected(route);
    },
  };

  const sync = monitor._doSync();
  const eventAt = Date.now() + 1_000;
  reduce(monitor.state, { type: 'session.renamed', data: { sessionID: 'B', title: 'B renamed' } }, eventAt);
  releaseActive();
  await sync;

  assert.equal(monitor.state.sessions.get('B').active, true);
});

test('sync seeds and clears pending permissions', async () => {
  const monitor = setup();
  let pending = [{
    id: 'p1',
    sessionID: 'A',
    action: 'bash',
    resources: ['src/a.js'],
    message: 'Allow?',
  }];

  monitor.client = {
    request(route) {
      if (route === '/api/permission/request') return Promise.resolve({ data: pending });
      if (route === '/api/form') return Promise.resolve({ data: [] });
      if (route === '/api/session/active') return Promise.resolve({ data: { A: { type: 'running' } } });
      if (route === '/api/session/A') {
        return Promise.resolve({
          data: { id: 'A', title: 'A', time: { created: T, busy: T } },
        });
      }
      if (route.startsWith('/api/session?parentID=')) return Promise.resolve({ data: [] });
      if (route.includes('/message?')) return Promise.resolve({ data: [] });
      return unexpected(route);
    },
  };

  await monitor._doSync();
  let view = monitor.getSnapshot();
  assert.equal(view.groups[0].permission.id, 'p1');
  assert.equal(view.groups[0].phase, 'approval');

  pending = [];
  await monitor._doSync();
  view = monitor.getSnapshot();
  assert.equal(view.groups[0].permission, null);
  assert.equal(view.groups[0].phase, 'thinking');
});

test('clearFinished dismisses finished work, keeps active work and emits', () => {
  const monitor = setup();
  reduce(monitor.state, { type: 'session.execution.started', data: { sessionID: 'A' } }, T);
  reduce(monitor.state, { type: 'session.execution.started', data: { sessionID: 'done' } }, T);
  reduce(monitor.state, { type: 'session.execution.succeeded', data: { sessionID: 'done' } }, T + 10);
  reduce(monitor.state, { type: 'session.execution.started', data: { sessionID: 'child' } }, T + 1);
  reduce(monitor.state, { type: 'session.execution.succeeded', data: { sessionID: 'child' } }, T + 2);
  applyInfo(monitor.state, { id: 'child', parentID: 'A' }, T + 2);

  assert.equal(monitor.getSnapshot().groups.length, 2);

  let emitted = null;
  monitor.subscribe((snapshot) => {
    emitted = snapshot;
  });
  monitor.clearFinished();

  assert.ok(emitted);
  assert.equal(emitted.groups.length, 1);
  assert.equal(emitted.groups[0].id, 'A');
  assert.equal(emitted.groups[0].active, true);
  assert.equal(emitted.groups[0].agents.length, 0);
  assert.equal(monitor.state.sessions.has('done'), false);
  assert.equal(monitor.state.sessions.has('child'), false);

  applyInfo(monitor.state, {
    id: 'done',
    title: 'Done again',
    time: { created: T, idle: T + 10 },
  }, T + 20, false);
  assert.equal(monitor.getSnapshot().groups.some((group) => group.id === 'done'), false);

  reduce(monitor.state, { type: 'session.execution.started', data: { sessionID: 'done' } }, T + 30);
  assert.equal(
    monitor.getSnapshot().groups.some((group) => group.id === 'done' && group.active),
    true,
  );
});

test('dismiss hides one finished agent and ignores active agents', () => {
  const monitor = setup();
  reduce(monitor.state, { type: 'session.execution.started', data: { sessionID: 'root' } }, T);
  reduce(monitor.state, { type: 'session.execution.started', data: { sessionID: 'done' } }, T);
  reduce(monitor.state, { type: 'session.execution.succeeded', data: { sessionID: 'done' } }, T + 10);
  applyInfo(monitor.state, { id: 'done', parentID: 'root' }, T + 10);

  assert.equal(monitor.getSnapshot().groups[0].agents.length, 1);

  let emissions = 0;
  let emitted = null;
  monitor.subscribe((snapshot) => {
    emissions += 1;
    emitted = snapshot;
  });

  assert.equal(monitor.dismiss('done'), true);
  assert.ok(emitted);
  assert.equal(emitted.groups[0].agents.length, 0);
  assert.equal(monitor.state.sessions.has('done'), false);

  const before = emissions;
  assert.equal(monitor.dismiss('root'), false);
  assert.equal(emissions, before);
});

test('seedDemoFinished provides a finished family with a dismissible root', () => {
  const monitor = setup();
  monitor.seedDemoFinished();

  const view = monitor.getSnapshot();
  const group = view.groups.find((entry) => entry.id === 'ses_demo_finished_root');
  assert.ok(group);
  assert.equal(group.active, false);
  assert.equal(group.agents.length, 1);
  assert.equal(group.agents[0].id, 'ses_demo_finished_child');

  const rows = buildSessions(view, Date.now());
  const root = rows.find((row) => row.id === 'ses_demo_finished_root');
  assert.equal(root.familyFinished, true);

  let emitted = null;
  monitor.subscribe((snapshotView) => {
    emitted = snapshotView;
  });
  assert.equal(monitor.dismissFamily('ses_demo_finished_root'), true);
  assert.ok(emitted);
  assert.equal(emitted.groups.some((entry) => entry.id === 'ses_demo_finished_root'), false);
});

test('dismissFamily hides a finished family and ignores an active family', () => {
  const monitor = setup();
  reduce(monitor.state, { type: 'session.execution.started', data: { sessionID: 'root' } }, T);
  reduce(monitor.state, { type: 'session.execution.succeeded', data: { sessionID: 'root' } }, T + 10);
  reduce(monitor.state, { type: 'session.execution.started', data: { sessionID: 'child' } }, T);
  reduce(monitor.state, { type: 'session.execution.succeeded', data: { sessionID: 'child' } }, T + 10);
  applyInfo(monitor.state, { id: 'child', parentID: 'root' }, T + 10);

  reduce(monitor.state, { type: 'session.execution.started', data: { sessionID: 'live' } }, T);
  reduce(monitor.state, { type: 'session.execution.started', data: { sessionID: 'live-child' } }, T);
  applyInfo(monitor.state, { id: 'live-child', parentID: 'live' }, T);

  let emissions = 0;
  let emitted = null;
  monitor.subscribe((snapshot) => {
    emissions += 1;
    emitted = snapshot;
  });

  assert.equal(monitor.dismissFamily('root'), true);
  assert.equal(emissions, 1);
  assert.ok(emitted);
  assert.equal(emitted.groups.some((group) => group.id === 'root'), false);
  assert.equal(monitor.state.sessions.has('root'), false);
  assert.equal(monitor.state.sessions.has('child'), false);

  const before = emissions;
  assert.equal(monitor.dismissFamily('live'), false);
  assert.equal(emissions, before);
  assert.equal(monitor.state.sessions.get('live').active, true);
});

test('sync seeds and clears pending forms', async () => {
  const monitor = setup();
  let pending = [{
    id: 'f1',
    sessionID: 'A',
    title: 'Pick one',
    fields: [{ label: 'a' }, { label: 'b' }],
  }];

  monitor.client = {
    request(route) {
      if (route === '/api/form') return Promise.resolve({ data: pending });
      if (route === '/api/permission/request') return Promise.resolve({ data: [] });
      if (route === '/api/session/active') return Promise.resolve({ data: { A: { type: 'running' } } });
      if (route === '/api/session/A') {
        return Promise.resolve({
          data: { id: 'A', title: 'A', time: { created: T, busy: T } },
        });
      }
      if (route.startsWith('/api/session?parentID=')) return Promise.resolve({ data: [] });
      if (route.includes('/message?')) return Promise.resolve({ data: [] });
      return unexpected(route);
    },
  };

  await monitor._doSync();
  let view = monitor.getSnapshot();
  assert.equal(view.groups[0].form.id, 'f1');
  assert.equal(view.groups[0].form.fields, 2);
  assert.equal(view.groups[0].phase, 'question');

  pending = [];
  await monitor._doSync();
  view = monitor.getSnapshot();
  assert.equal(view.groups[0].form, null);
  assert.equal(view.groups[0].phase, 'thinking');
});

test('form.created for an unknown session triggers a session refresh', async () => {
  const monitor = setup();
  const routes = [];
  monitor.client = {
    request(route) {
      routes.push(route);
      if (route === '/api/session/X') {
        return Promise.resolve({ data: { id: 'X', title: 'X', time: { created: T, busy: T } } });
      }
      if (route === '/api/form') return Promise.resolve({ data: [] });
      if (route.includes('/message?')) return Promise.resolve({ data: [] });
      return unexpected(route);
    },
  };

  monitor._handleEvent({
    type: 'form.created',
    data: { sessionID: 'X', form: { id: 'f1', title: 'Question' } },
  });
  await new Promise((resolve) => setTimeout(resolve, 20));

  assert.ok(routes.includes('/api/session/X'));
  assert.ok(routes.includes('/api/form'));
  assert.ok(routes.indexOf('/api/session/X') < routes.indexOf('/api/form'),
    'the session is refreshed before forms are applied');
});

test('form event fetches and applies the pending form', async () => {
  const monitor = setup();
  seedActive(monitor, 'A');
  const routes = [];
  monitor.client = {
    request(route) {
      routes.push(route);
      if (route === '/api/form') {
        return Promise.resolve({
          data: [{ id: 'f1', sessionID: 'A', title: 'Pick one', fields: [{}, {}] }],
        });
      }
      return unexpected(route);
    },
  };

  monitor._handleEvent({
    type: 'form.created',
    data: { sessionID: 'A', form: { id: 'f1', title: 'Pick one' } },
  });
  await new Promise((resolve) => setTimeout(resolve, 20));

  assert.ok(routes.includes('/api/form'));
  const form = monitor.state.sessions.get('A').form;
  assert.equal(form.id, 'f1');
  assert.equal(form.fields, 2);
  assert.equal(monitor.state.sessions.get('A').phase, 'question');
});
