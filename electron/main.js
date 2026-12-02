'use strict';

const { app, BrowserWindow, ipcMain, Menu, screen, Tray, nativeImage } = require('electron');
const { spawn } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { Monitor } = require('./monitor');
const { computePlacement } = require('./geometry');

const IDLE_WIDTH = 164;
const ACTIVE_WIDTH = 340;
const IDLE_HEIGHT = 38;
const MAX_HEIGHT = 420;
const MARGIN = 16;
const ANIM_MS = 340;
const ANIM_STEP_MS = 16;
const OLD_WIDTH = 380;
const SMOKE = process.argv.includes('--smoke-test');
const DEMO_FINISHED = process.argv.includes('--demo-finished');

if (DEMO_FINISHED) {
  app.setPath('userData', path.join(app.getPath('userData'), 'demo-finished'));
}

let win = null;
let monitor = null;
let tray = null;
let saveTimer = null;
let resizeTimer = null;
let animationTarget = null;
let ignoreMoveUntil = 0;
let anchor = { right: 0, top: 0 };
let rawWidth = IDLE_WIDTH;
let rawHeight = IDLE_HEIGHT;
let reducedMotion = false;
let smokeTimer = null;
let smokeDone = false;
let pageLoaded = false;
const tempFiles = new Set();

function cleanupTempFile(file) {
  tempFiles.delete(file);
  try {
    fs.unlinkSync(file);
  } catch {
    // The terminal may already have consumed or removed it.
  }
}

function scheduleTempCleanup(file) {
  const timer = setTimeout(() => cleanupTempFile(file), 60_000);
  if (timer.unref) timer.unref();
}

function cleanupAllTempFiles() {
  for (const file of [...tempFiles]) cleanupTempFile(file);
}

function windowStateFile() {
  return path.join(app.getPath('userData'), 'window-state.json');
}

function defaultAnchor() {
  const area = screen.getPrimaryDisplay().workArea;
  return {
    right: area.x + area.width - MARGIN,
    top: area.y + MARGIN,
  };
}

function readSavedAnchor() {
  try {
    const data = JSON.parse(fs.readFileSync(windowStateFile(), 'utf8'));
    if (Number.isFinite(data.right) && Number.isFinite(data.top)) {
      return { right: data.right, top: data.top };
    }
    if (Number.isFinite(data.x) && Number.isFinite(data.y)) {
      return { right: data.x + OLD_WIDTH, top: data.y };
    }
  } catch {
    // Missing or invalid state falls back to the default anchor.
  }
  return null;
}

function workAreaFor(anchorRight, anchorTop, width, height) {
  return screen.getDisplayMatching({
    x: anchorRight - width,
    y: anchorTop,
    width: Math.max(1, width),
    height: Math.max(1, height),
  }).workArea;
}

function placementFor(anchorRight, anchorTop, width, height) {
  return computePlacement({
    anchorRight,
    anchorTop,
    width,
    height,
    workArea: workAreaFor(
      anchorRight,
      anchorTop,
      Math.max(IDLE_WIDTH, width),
      Math.max(IDLE_HEIGHT, height),
    ),
    margin: MARGIN,
    minWidth: IDLE_WIDTH,
    maxWidth: ACTIVE_WIDTH,
    minHeight: IDLE_HEIGHT,
    maxHeight: MAX_HEIGHT,
  });
}

function stopResizeAnimation() {
  if (resizeTimer) {
    clearInterval(resizeTimer);
    resizeTimer = null;
  }
  animationTarget = null;
}

function sameBounds(a, b) {
  return a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
}

function bezierValue(t, p1, p2) {
  const mt = 1 - t;
  return 3 * mt * mt * t * p1 + 3 * mt * t * t * p2 + t * t * t;
}

// Solves cubic-bezier(.2,.8,.2,1) for the given x progress.
function cubicBezierEase(progress) {
  if (progress <= 0) return 0;
  if (progress >= 1) return 1;
  let low = 0;
  let high = 1;
  let t = progress;
  for (let i = 0; i < 20; i += 1) {
    t = (low + high) / 2;
    if (bezierValue(t, 0.2, 0.2) < progress) low = t;
    else high = t;
  }
  return bezierValue(t, 0.8, 1);
}

function writeBounds(bounds) {
  ignoreMoveUntil = Date.now() + 500;
  win.setBounds(bounds);
}

function applyResize(width, height, immediate) {
  rawWidth = width;
  rawHeight = height;
  if (!win || win.isDestroyed()) return;

  const placement = placementFor(anchor.right, anchor.top, width, height);
  if (placement.right !== anchor.right || placement.top !== anchor.top) {
    anchor = { right: placement.right, top: placement.top };
    scheduleSave();
  }
  const target = {
    x: placement.x,
    y: placement.y,
    width: placement.width,
    height: placement.height,
  };

  // Identical snapshots must not restart an in-flight animation.
  if (!immediate && !reducedMotion && !SMOKE && win.isVisible()
    && resizeTimer && animationTarget) {
    if (sameBounds(target, animationTarget)) return;
    // Retarget height-only changes without restarting from the current bounds.
    if (target.x === animationTarget.x
      && target.y === animationTarget.y
      && target.width === animationTarget.width
      && target.height !== animationTarget.height) {
      animationTarget.height = target.height;
      return;
    }
  }

  stopResizeAnimation();

  const current = win.getBounds();
  if (current.x === target.x && current.y === target.y
    && current.width === target.width && current.height === target.height) {
    return;
  }

  if (immediate || reducedMotion || SMOKE || !win.isVisible()) {
    writeBounds(target);
    return;
  }

  animationTarget = { ...target };
  const start = current;
  const startedAt = Date.now();
  const tick = () => {
    if (!win || win.isDestroyed() || !animationTarget) {
      stopResizeAnimation();
      return;
    }
    const activeTarget = animationTarget;
    const progress = Math.min(1, (Date.now() - startedAt) / ANIM_MS);
    const eased = cubicBezierEase(progress);
    writeBounds({
      x: Math.round(start.x + (activeTarget.x - start.x) * eased),
      y: Math.round(start.y + (activeTarget.y - start.y) * eased),
      width: Math.round(start.width + (activeTarget.width - start.width) * eased),
      height: Math.round(start.height + (activeTarget.height - start.height) * eased),
    });
    if (progress >= 1) {
      writeBounds({ ...activeTarget });
      stopResizeAnimation();
    }
  };

  resizeTimer = setInterval(tick, ANIM_STEP_MS);
  tick();
}

function handleWindowMove() {
  if (!win || win.isDestroyed()) return;
  if (Date.now() < ignoreMoveUntil) return;
  const bounds = win.getBounds();
  anchor = { right: bounds.x + bounds.width, top: bounds.y };
  scheduleSave();
}

function keepOnScreen() {
  if (!win || win.isDestroyed()) return;
  applyResize(rawWidth, rawHeight, true);
}

function savePosition() {
  if (SMOKE || !win || win.isDestroyed()) return;
  try {
    fs.mkdirSync(path.dirname(windowStateFile()), { recursive: true });
    fs.writeFileSync(windowStateFile(), JSON.stringify({ right: anchor.right, top: anchor.top }));
  } catch {
    // Position persistence is best-effort.
  }
}

function scheduleSave() {
  if (SMOKE) return;
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    saveTimer = null;
    savePosition();
  }, 250);
}

function sendState(snapshot) {
  if (!win || win.isDestroyed()) return;
  const contents = win.webContents;
  if (!contents || contents.isDestroyed()) return;
  contents.send('widget:state', snapshot);
}

function expandWindow() {
  if (!win || win.isDestroyed()) return;
  if (win.isMinimized()) win.restore();
  win.webContents.send('widget:expand');
  win.show();
  win.focus();
}

function createWindow() {
  let saved = SMOKE ? null : readSavedAnchor();
  if (!saved) saved = defaultAnchor();
  const placement = placementFor(saved.right, saved.top, IDLE_WIDTH, IDLE_HEIGHT);
  anchor = { right: placement.right, top: placement.top };

  win = new BrowserWindow({
    width: placement.width,
    height: placement.height,
    x: placement.x,
    y: placement.y,
    frame: false,
    transparent: true,
    resizable: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    show: false,
    backgroundColor: '#00000000',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  win.setAlwaysOnTop(true, 'floating');
  Menu.setApplicationMenu(null);
  if (placement.right !== saved.right || placement.top !== saved.top) scheduleSave();

  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (event) => event.preventDefault());

  win.on('move', handleWindowMove);
  win.on('close', savePosition);

  win.once('ready-to-show', () => {
    if (!SMOKE) win.showInactive();
  });

  win.webContents.on('did-finish-load', () => {
    pageLoaded = true;
    if (monitor) sendState(monitor.getSnapshot());
  });

  win.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
}

function createTray() {
  if (SMOKE || DEMO_FINISHED) return;
  const iconPath = path.join(__dirname, '..', 'assets', 'tray.png');
  tray = new Tray(nativeImage.createFromPath(iconPath));
  tray.setToolTip('OpenCode');
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'Open', click: expandWindow },
    { type: 'separator' },
    { label: 'Quit', click: () => app.quit() },
  ]));
  tray.on('click', expandWindow);
}

function openSession(payload) {
  const sessionID = payload && payload.sessionID;
  const directory = payload && payload.directory;

  if (typeof sessionID !== 'string' || sessionID.length >= 100
    || !/^ses_[A-Za-z0-9]+$/.test(sessionID)) {
    return { ok: false, error: 'Invalid session id' };
  }
  if (typeof directory !== 'string' || !directory) {
    return { ok: false, error: 'Invalid directory' };
  }
  try {
    if (!fs.statSync(directory).isDirectory()) {
      return { ok: false, error: 'Directory not found' };
    }
  } catch {
    return { ok: false, error: 'Directory not found' };
  }
  if (process.platform !== 'win32') {
    return { ok: false, error: 'Opening a session is only supported on Windows' };
  }

  const tempFile = path.join(
    app.getPath('temp'),
    `opencode-widget-${crypto.randomBytes(8).toString('hex')}.cmd`,
  );
  try {
    fs.writeFileSync(
      tempFile,
      `@echo off\r\nopencode mini --session ${sessionID}\r\n`,
      'utf8',
    );
    tempFiles.add(tempFile);
  } catch (error) {
    cleanupTempFile(tempFile);
    return { ok: false, error: `Could not prepare session command: ${error.message}` };
  }

  try {
    const child = spawn('cmd.exe', ['/c', 'start', '', 'cmd.exe', '/k', tempFile], {
      cwd: directory,
      detached: true,
      stdio: 'ignore',
    });
    return new Promise((resolve) => {
      let settled = false;
      child.once('error', (error) => {
        if (settled) return;
        settled = true;
        cleanupTempFile(tempFile);
        resolve({ ok: false, error: `Could not open terminal: ${error.message}` });
      });
      child.once('spawn', () => {
        if (settled) return;
        settled = true;
        child.unref();
        scheduleTempCleanup(tempFile);
        resolve({ ok: true });
      });
    });
  } catch (error) {
    cleanupTempFile(tempFile);
    return { ok: false, error: `Could not open terminal: ${error.message}` };
  }
}

function boot() {
  monitor = new Monitor();
  if (DEMO_FINISHED && typeof monitor.seedDemoFinished === 'function') {
    monitor.seedDemoFinished();
  }
  monitor.subscribe((snapshot) => {
    if (pageLoaded) sendState(snapshot);
  });

  createWindow();
  monitor.start();
  createTray();

  screen.on('display-metrics-changed', keepOnScreen);
  screen.on('display-added', keepOnScreen);
  screen.on('display-removed', keepOnScreen);

  if (SMOKE) {
    smokeTimer = setTimeout(() => {
      smokeTimer = null;
      console.log('SMOKE_TIMEOUT');
      app.exit(1);
    }, 15_000);
  }
}

function isWidgetSender(event) {
  return !!win && !win.isDestroyed()
    && event.sender === win.webContents
    && event.senderFrame === win.webContents.mainFrame;
}

ipcMain.on('widget:clear-finished', (event) => {
  if (!isWidgetSender(event)) return;
  if (monitor) monitor.clearFinished();
});

ipcMain.on('widget:dismiss', (event, id) => {
  if (!isWidgetSender(event)) return;
  if (typeof id !== 'string' || id.length === 0 || id.length >= 100) return;
  if (monitor) monitor.dismiss(id);
});

ipcMain.on('widget:dismiss-family', (event, id) => {
  if (!isWidgetSender(event)) return;
  if (typeof id !== 'string' || id.length === 0 || id.length >= 100) return;
  if (monitor) monitor.dismissFamily(id);
});

ipcMain.on('widget:resize', (event, payload) => {
  if (!isWidgetSender(event)) return;

  let width;
  let height;
  let immediateMotion = false;

  if (typeof payload === 'number' && Number.isFinite(payload)) {
    // Old renderer compatibility: only needed for the hidden smoke test.
    if (!SMOKE || !win) return;
    width = win.getBounds().width;
    height = payload;
  } else if (payload && typeof payload === 'object') {
    width = Number(payload.width);
    height = Number(payload.height);
    immediateMotion = !!payload.reducedMotion;
  } else {
    return;
  }

  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return;
  reducedMotion = immediateMotion;
  applyResize(width, height, false);
});

ipcMain.handle('widget:open-session', (event, payload) => {
  if (!isWidgetSender(event)) return { ok: false, error: 'Unauthorized' };
  return openSession(payload);
});

ipcMain.on('widget:ready', (event) => {
  if (!isWidgetSender(event)) return;
  if (!SMOKE || smokeDone) return;
  smokeDone = true;
  if (smokeTimer) {
    clearTimeout(smokeTimer);
    smokeTimer = null;
  }
  console.log('SMOKE_OK');
  setTimeout(() => app.exit(0), 50);
});

const gotLock = SMOKE || DEMO_FINISHED || app.requestSingleInstanceLock();

if (!gotLock) {
  app.quit();
} else {
  if (!SMOKE && !DEMO_FINISHED) {
    app.on('second-instance', expandWindow);
  }

  app.on('window-all-closed', () => {
    app.quit();
  });

  app.on('before-quit', () => {
    if (smokeTimer) {
      clearTimeout(smokeTimer);
      smokeTimer = null;
    }
    if (saveTimer) {
      clearTimeout(saveTimer);
      saveTimer = null;
    }
    stopResizeAnimation();
    savePosition();
    cleanupAllTempFiles();
    if (tray) {
      tray.destroy();
      tray = null;
    }
    if (monitor) {
      monitor.stop();
      monitor = null;
    }
  });

  app.whenReady().then(boot);
}
