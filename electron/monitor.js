'use strict';

const { discoverService, ServiceClient } = require('./service');
const {
  createState,
  reduce,
  applyInfo,
  applyMessage,
  applyPermissions,
  applyForms,
  markFinished,
  snapshot,
  prune,
  dismissFinished,
  dismissSession,
  dismissFamily: dismissFamilyState,
} = require('./state');

const RECONCILE_MS = 30_000;
const LINGER_TICK_MS = 5_000;
const COALESCE_MS = 100;
const MAX_BACKOFF_MS = 10_000;
const STABLE_MS = 30_000;

const enc = (value) => encodeURIComponent(value);

class Monitor {
  constructor() {
    this.state = createState();
    this.client = null;
    this.subscribers = new Set();
    this.inflight = new Set();
    this.intervalTimers = [];
    this.emitTimer = null;
    this.sleepTimer = null;
    this.syncPromise = null;
    this.abortController = null;
    this.backoffMs = 1000;
    this.connectedAt = null;
    this.stopped = true;
  }

  start() {
    if (!this.stopped) return;
    this.stopped = false;
    this.intervalTimers.push(setInterval(() => {
      this._sync().catch(() => {});
    }, RECONCILE_MS));
    this.intervalTimers.push(setInterval(() => this._emitNow(), LINGER_TICK_MS));
    this._loop();
  }

  stop() {
    this.stopped = true;
    for (const timer of this.intervalTimers) clearInterval(timer);
    this.intervalTimers = [];
    if (this.emitTimer) {
      clearTimeout(this.emitTimer);
      this.emitTimer = null;
    }
    if (this.sleepTimer) {
      clearTimeout(this.sleepTimer);
      this.sleepTimer = null;
    }
    if (this.abortController) {
      this.abortController.abort();
      this.abortController = null;
    }
    this.client = null;
  }

  subscribe(callback) {
    this.subscribers.add(callback);
    return () => this.subscribers.delete(callback);
  }

  getSnapshot() {
    return snapshot(this.state, Date.now());
  }

  seedDemoFinished() {
    const now = Date.now();
    applyInfo(this.state, {
      id: 'ses_demo_finished_root',
      title: 'Demo: finished session',
      agent: 'build',
      directory: process.cwd(),
      model: { id: 'demo/demo-model' },
      tokens: { input: 1234, output: 567, reasoning: 89, cache: { read: 0, write: 0 } },
      time: { created: now - 15_000, busy: now - 12_000, idle: now - 3_000 },
      outcome: 'succeeded',
    }, now, false);
    applyInfo(this.state, {
      id: 'ses_demo_finished_child',
      parentID: 'ses_demo_finished_root',
      title: 'Demo: finished subagent',
      agent: 'explore',
      directory: process.cwd(),
      model: { id: 'demo/demo-child-model' },
      tokens: { input: 200, output: 100, reasoning: 25, cache: { read: 0, write: 0 } },
      time: { created: now - 11_000, busy: now - 10_000, idle: now - 4_000 },
      outcome: 'succeeded',
    }, now, false);
  }

  clearFinished() {
    dismissFinished(this.state);
    this._emitNow();
  }

  dismiss(id) {
    if (!dismissSession(this.state, id)) return false;
    this._emitNow();
    return true;
  }

  dismissFamily(id) {
    if (!dismissFamilyState(this.state, id)) return false;
    this._emitNow();
    return true;
  }

  // --- connection loop -----------------------------------------------------

  async _loop() {
    while (!this.stopped) {
      const controller = new AbortController();
      this.abortController = controller;
      try {
        const service = await discoverService();
        if (this.stopped) break;
        this.client = new ServiceClient(service.url, service.password);

        const streamTask = this._consume(controller.signal).then(() => null, (err) => err);
        await this._sync();
        this.connectedAt = Date.now();
        this._setConnection('online', null);

        const streamError = await streamTask;
        if (this.stopped) break;
        throw streamError instanceof Error ? streamError : new Error('Event stream ended');
      } catch (err) {
        if (this.stopped) break;
        this._setConnection('offline', err);
      } finally {
        controller.abort();
        if (this.abortController === controller) this.abortController = null;
      }

      if (this.stopped) break;
      if (this.connectedAt != null && Date.now() - this.connectedAt >= STABLE_MS) {
        this.backoffMs = 1000;
      }
      this.connectedAt = null;
      await this._sleep(this.backoffMs);
      this.backoffMs = Math.min(this.backoffMs * 2, MAX_BACKOFF_MS);
    }
  }

  _sleep(ms) {
    return new Promise((resolve) => {
      this.sleepTimer = setTimeout(() => {
        this.sleepTimer = null;
        resolve();
      }, ms);
    });
  }

  _setConnection(connection, error) {
    this.state.connection = connection;
    this.state.error = error ? (typeof error.message === 'string' ? error.message : String(error)) : null;
    this._emitNow();
  }

  async _consume(signal) {
    for await (const event of this.client.stream(signal)) {
      try {
        this._handleEvent(event);
      } catch {
        // A bad event must never kill the stream.
      }
    }
  }

  // --- events --------------------------------------------------------------

  _handleEvent(event) {
    const type = event && event.type;
    if (typeof type !== 'string') return;

    if (type === 'server.connected') {
      this._sync().catch(() => {});
      return;
    }

    const data = (event && event.data) || {};
    const id = data.sessionID ?? data.form?.sessionID;
    if (!id) return;

    const now = Date.now();
    const known = this.state.sessions.has(id);
    const handled = reduce(this.state, event, now);

    const isForm = type === 'form.created' || type === 'form.replied' || type === 'form.cancelled';
    if (isForm) {
      if (known) this._refreshForms();
      else this._refreshSession(id).then(() => this._refreshForms()).catch(() => {});
    } else if (!known && type !== 'session.deleted') {
      this._refreshSession(id);
    }
    if (type === 'session.created' || type === 'session.renamed' || type === 'session.moved') {
      this._refreshSession(id);
    }
    if (type === 'session.execution.succeeded' || type === 'session.execution.failed'
      || type === 'session.execution.interrupted' || type === 'session.idle') {
      this._refreshInfo(id);
    }
    if (type === 'session.status' && data.status && data.status.type === 'idle') {
      this._refreshInfo(id);
    }

    if (handled) this._emit();
  }

  // --- background refreshes ------------------------------------------------

  _refreshSession(id) {
    const client = this.client;
    if (!client) return Promise.resolve();
    const key = 'session:' + id;
    if (this.inflight.has(key)) return Promise.resolve();
    this.inflight.add(key);
    return this._refreshInfo(id)
      .then(() => this._refreshMessage(id))
      .catch(() => {})
      .finally(() => {
        this.inflight.delete(key);
        this._emit();
      });
  }

  _refreshForms() {
    const client = this.client;
    if (!client) return Promise.resolve();
    const key = 'forms';
    if (this.inflight.has(key)) return Promise.resolve();
    this.inflight.add(key);
    return client.request('/api/form')
      .then((body) => {
        if (body && Array.isArray(body.data)) {
          applyForms(this.state, body.data, Date.now());
          this._emit();
        }
      })
      .catch(() => {})
      .finally(() => this.inflight.delete(key));
  }

  _refreshInfo(id) {
    const client = this.client;
    if (!client) return Promise.resolve();
    const key = 'info:' + id;
    if (this.inflight.has(key)) return Promise.resolve();
    this.inflight.add(key);
    return client.request('/api/session/' + enc(id))
      .then((body) => {
        if (body && body.data) applyInfo(this.state, body.data, Date.now());
        this._emit();
      })
      .catch(() => {})
      .finally(() => this.inflight.delete(key));
  }

  _refreshMessage(id) {
    const client = this.client;
    if (!client) return Promise.resolve();
    const key = 'message:' + id;
    if (this.inflight.has(key)) return Promise.resolve();
    this.inflight.add(key);
    return client.request(`/api/session/${enc(id)}/message?type=assistant&limit=1&order=desc`)
      .then((body) => {
        if (body && Array.isArray(body.data) && body.data[0]) {
          applyMessage(this.state, id, body.data[0], Date.now());
        }
        this._emit();
      })
      .catch(() => {})
      .finally(() => this.inflight.delete(key));
  }

  // --- sync ----------------------------------------------------------------

  _sync() {
    if (this.syncPromise) return this.syncPromise;
    this.syncPromise = this._doSync().finally(() => {
      this.syncPromise = null;
    });
    return this.syncPromise;
  }

  _rootId(id) {
    let rec = this.state.sessions.get(id);
    let guard = 0;
    while (rec && rec.parentID && guard < 50) {
      const parent = this.state.sessions.get(rec.parentID);
      if (!parent) break;
      rec = parent;
      guard += 1;
    }
    return rec ? rec.id : id;
  }

  async _doSync() {
    const client = this.client;
    if (!client) throw new Error('OpenCode service not connected');

    const syncAt = Date.now();
    const finishFresh = (id) => {
      const rec = this.state.sessions.get(id);
      return !!(rec && rec.lastFinishAt > syncAt);
    };
    const eventFresh = (id) => {
      const rec = this.state.sessions.get(id);
      return !!(rec && rec.lastEventAt > syncAt);
    };

    const previousActive = new Set();
    for (const rec of this.state.sessions.values()) {
      if (rec.active) previousActive.add(rec.id);
    }

    const permissionsPromise = client.request('/api/permission/request')
      .then((body) => (body && Array.isArray(body.data) ? body.data : null))
      .catch(() => null);

    const formsPromise = client.request('/api/form')
      .then((body) => (body && Array.isArray(body.data) ? body.data : null))
      .catch(() => null);

    const activeBody = await client.request('/api/session/active');
    const activeIds = Object.keys((activeBody && activeBody.data) || {});
    const activeSet = new Set(activeIds);

    const infos = new Map();
    await Promise.all(activeIds.map(async (id) => {
      try {
        const body = await client.request('/api/session/' + enc(id));
        if (body && body.data && body.data.id) infos.set(id, body.data);
      } catch {
        // A single missing session must not fail the whole sync.
      }
    }));
    for (const [id, info] of infos) {
      applyInfo(this.state, info, Date.now(), finishFresh(id) ? undefined : true);
    }

    // Walk ancestors so active subagents know their root.
    for (const info of infos.values()) {
      let current = info;
      const seen = new Set([info.id]);
      for (let depth = 0; depth < 50 && current && current.parentID; depth += 1) {
        if (seen.has(current.parentID)) break;
        seen.add(current.parentID);

        let parent = infos.get(current.parentID) || this.state.sessions.get(current.parentID);
        if (!parent) {
          try {
            const body = await client.request('/api/session/' + enc(current.parentID));
            if (body && body.data) parent = body.data;
          } catch {
            // Missing ancestor: treat the deepest known session as root later.
          }
        }
        if (!parent) break;
        if (parent.id && !infos.has(parent.id)) infos.set(parent.id, parent);
        applyInfo(this.state, parent, Date.now());
        current = parent;
      }
    }

    const roots = new Set();
    for (const id of activeIds) roots.add(this._rootId(id));

    const childLists = await Promise.all([...roots].map(async (rootId) => {
      try {
        const body = await client.request(`/api/session?parentID=${enc(rootId)}&limit=50&order=desc`);
        return body && Array.isArray(body.data) ? body.data : [];
      } catch {
        return [];
      }
    }));
    for (const list of childLists) {
      for (const info of list) {
        if (info && info.id && !infos.has(info.id)) {
          const isActive = activeSet.has(info.id);
          applyInfo(
            this.state,
            info,
            Date.now(),
            isActive ? (finishFresh(info.id) ? undefined : true)
              : (eventFresh(info.id) ? undefined : false),
          );
        }
      }
    }

    await Promise.all(activeIds.map(async (id) => {
      try {
        const body = await client.request(`/api/session/${enc(id)}/message?type=assistant&limit=1&order=desc`);
        if (body && Array.isArray(body.data) && body.data[0]) {
          applyMessage(this.state, id, body.data[0], Date.now());
        }
      } catch {
        // Preview is best-effort.
      }
    }));

    const pendingPermissions = await permissionsPromise;
    if (pendingPermissions) applyPermissions(this.state, pendingPermissions, Date.now());

    const pendingForms = await formsPromise;
    if (pendingForms) applyForms(this.state, pendingForms, Date.now());

    // Known active sessions that vanished are finished; confirm in background.
    for (const id of previousActive) {
      if (activeSet.has(id) || eventFresh(id)) continue;
      const rec = this.state.sessions.get(id);
      if (rec && rec.active) {
        markFinished(this.state, id, Date.now(), rec.outcome);
        this._refreshInfo(id);
      }
    }

    prune(this.state);
    this.state.connection = 'online';
    this.state.error = null;
    this._emit();
  }

  // --- notifications -------------------------------------------------------

  _emit() {
    if (this.emitTimer) return;
    this.emitTimer = setTimeout(() => {
      this.emitTimer = null;
      this._emitNow();
    }, COALESCE_MS);
  }

  _emitNow() {
    const view = this.getSnapshot();
    for (const callback of [...this.subscribers]) {
      try {
        callback(view);
      } catch {
        // A failing subscriber must not stop the monitor.
      }
    }
  }
}

module.exports = { Monitor };
