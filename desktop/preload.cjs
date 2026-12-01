// Lets the web app know it is running inside the desktop app (see web/js/platform.js).
const { contextBridge } = require('electron');
contextBridge.exposeInMainWorld('storyverseDesktop', { platform: process.platform });
