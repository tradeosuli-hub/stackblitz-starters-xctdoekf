/**
 * Expose a tiny desktop bridge (no Node APIs leaked).
 */
const { contextBridge } = require('electron');

contextBridge.exposeInMainWorld('pulDesktop', {
  isDesktop: true,
  platform: process.platform
});
