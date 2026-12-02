#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');

// Resolve through the npm-link junction to the real package root.
const appDir = path.dirname(fs.realpathSync(__dirname));
const args = process.argv.slice(2);
const smoke = args.includes('--smoke-test');

function fail(message) {
  console.error(message);
  process.exit(1);
}

let electronPath;
try {
  electronPath = require(path.join(appDir, 'node_modules', 'electron'));
} catch {
  fail(`Electron is not installed. Run npm install in ${appDir} first.`);
}

if (typeof electronPath !== 'string' || !electronPath) {
  fail(`Electron is not installed. Run npm install in ${appDir} first.`);
}

let child;
try {
  child = spawn(electronPath, [appDir, ...args], smoke
    ? { cwd: appDir, stdio: 'inherit' }
    : { cwd: appDir, detached: true, stdio: 'ignore' });
} catch (error) {
  fail(`Failed to launch opencode-widget: ${error.message}`);
}

child.once('error', (error) => {
  fail(`Failed to launch opencode-widget: ${error.message}`);
});

child.once('spawn', () => {
  if (smoke) return;
  child.unref();
  console.log('OpenCode widget launched.');
});

if (smoke) {
  child.once('exit', (code, signal) => {
    process.exitCode = signal || code == null ? 1 : code;
  });
}
