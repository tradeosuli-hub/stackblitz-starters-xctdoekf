/**
 * Electron main process — native window wrapping the Hamid trader server.
 * Keeps the local Express engine alive for always-online desktop use.
 */

const { app, BrowserWindow, Tray, Menu, nativeImage, shell, dialog } = require('electron');
const path = require('path');
const http = require('http');

const isDev = !app.isPackaged;
let mainWindow = null;
let tray = null;
let serverInfo = null;
let quitting = false;

const DESKTOP_HOST = '127.0.0.1';

function waitForHealth(port, attempts = 60) {
  return new Promise((resolve, reject) => {
    let left = attempts;
    const tick = () => {
      const req = http.get(
        { host: DESKTOP_HOST, port, path: '/api/health', timeout: 1500 },
        (res) => {
          res.resume();
          if (res.statusCode === 200) resolve();
          else retry();
        }
      );
      req.on('error', retry);
      req.on('timeout', () => {
        req.destroy();
        retry();
      });
    };
    const retry = () => {
      left -= 1;
      if (left <= 0) reject(new Error('سرور محلی بالا نیامد'));
      else setTimeout(tick, 250);
    };
    tick();
  });
}

async function bootServer() {
  // Dynamic import of ESM bootstrap from CJS Electron main
  const bootstrapPath = path.join(__dirname, '..', 'server', 'bootstrap.js');
  const { pathToFileURL } = require('url');
  const mod = await import(pathToFileURL(bootstrapPath).href);
  // Port 0 = ephemeral free port so desktop never collides with a browser session
  serverInfo = await mod.startServer({ port: 0, host: DESKTOP_HOST });
  await waitForHealth(serverInfo.port);
  return serverInfo;
}

function createWindow(port) {
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 860,
    minWidth: 900,
    minHeight: 640,
    title: 'پول ساختن — تریدر دسکتاپ',
    backgroundColor: '#0b0c0e',
    show: false,
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  });

  mainWindow.once('ready-to-show', () => mainWindow.show());
  mainWindow.loadURL(`http://${DESKTOP_HOST}:${port}/app.html?desktop=1`);

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url);
    return { action: 'deny' };
  });

  mainWindow.on('close', (e) => {
    if (!quitting && process.platform !== 'darwin') {
      e.preventDefault();
      mainWindow.hide();
    }
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

function buildTray() {
  // 16x16 green pixel as tray placeholder (no asset pipeline needed)
  const icon = nativeImage.createFromDataURL(
    'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAAFklEQVQ4T2NkYGD4z0ABYBzVMKoBAAj+AwH9tq3fAAAAAElFTkSuQmCC'
  );
  tray = new Tray(icon);
  tray.setToolTip('پول ساختن — آنلاین');
  const menu = Menu.buildFromTemplate([
    {
      label: 'نمایش داشبورد',
      click: () => {
        if (mainWindow) {
          mainWindow.show();
          mainWindow.focus();
        }
      }
    },
    {
      label: 'بازخوانی صفحه',
      click: () => mainWindow?.webContents.reload()
    },
    { type: 'separator' },
    {
      label: 'خروج',
      click: () => {
        quitting = true;
        app.quit();
      }
    }
  ]);
  tray.setContextMenu(menu);
  tray.on('double-click', () => {
    mainWindow?.show();
    mainWindow?.focus();
  });
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
    }
  });

  app.whenReady().then(async () => {
    try {
      const info = await bootServer();
      createWindow(info.port);
      buildTray();
    } catch (err) {
      dialog.showErrorBox('خطای راه‌اندازی', String(err?.message || err));
      app.quit();
    }

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0 && serverInfo) {
        createWindow(serverInfo.port);
      } else {
        mainWindow?.show();
      }
    });
  });
}

app.on('before-quit', () => {
  quitting = true;
  if (serverInfo?.server) {
    try {
      clearInterval(serverInfo.server._scanTimer);
      serverInfo.server.close();
    } catch {
      /* ignore */
    }
  }
});

app.on('window-all-closed', () => {
  // Keep process alive on tray platforms; macOS stays until Cmd+Q
  if (process.platform === 'darwin') return;
  // Windows/Linux: hide-to-tray — do not quit on close
});
