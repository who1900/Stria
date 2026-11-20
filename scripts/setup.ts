import { spawn } from 'node:child_process';
import { resolve } from 'node:path';
await new Promise<void>((res, rej) => {
  const child = spawn(process.execPath, ['node_modules/playwright/cli.js', 'install', 'chromium'], {
    windowsHide: true,
    stdio: 'inherit',
    env: { ...process.env, PLAYWRIGHT_BROWSERS_PATH: resolve('.stria/browsers') },
  });
  child.on('error', rej);
  child.on('exit', (code) => (code === 0 ? res() : rej(new Error('Chromium installation failed'))));
});
