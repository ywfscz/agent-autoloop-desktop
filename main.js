const path = require("node:path");
const zlib = require("node:zlib");
const { app, BrowserWindow, Tray, Menu, Notification, ipcMain, nativeImage, screen } = require("electron");
const hub = require("./hub-service");

let mainWindow = null;
let popupWindow = null;
let tray = null;
let isQuitting = false;
let stopStream = null;

let lastState = null;
let connectionStatus = { connected: false };
let knownOpenCardIds = new Set();
let hasBootstrappedCards = false;
let popupEnabled = true;

// ---------------------------------------------------------------------------
// 零依赖生成 32x32 托盘 PNG 图标（常规蓝紫环 / 待拍板带橙色角标）
// ---------------------------------------------------------------------------
function makePng(width, height, pixelFn) {
  const raw = Buffer.alloc(height * (1 + width * 4));
  for (let y = 0; y < height; y++) {
    const rowStart = y * (1 + width * 4);
    raw[rowStart] = 0;
    for (let x = 0; x < width; x++) {
      const [r, g, b, a] = pixelFn(x, y, width, height);
      const off = rowStart + 1 + x * 4;
      raw[off] = r;
      raw[off + 1] = g;
      raw[off + 2] = b;
      raw[off + 3] = a;
    }
  }

  const crcTable = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crcTable[n] = c >>> 0;
  }
  function crc32(buf) {
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  }
  function chunk(type, data) {
    const typeBuf = Buffer.from(type, "ascii");
    const lenBuf = Buffer.alloc(4);
    lenBuf.writeUInt32BE(data.length, 0);
    const crcBuf = Buffer.alloc(4);
    crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
    return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  return Buffer.concat([
    sig,
    chunk("IHDR", ihdr),
    chunk("IDAT", zlib.deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

function createTrayIcon(hasPending) {
  const png = makePng(32, 32, (x, y) => {
    const cx = 15.5;
    const cy = 15.5;
    const dist = Math.hypot(x - cx, y - cy);

    // 待拍板时右上角橙色角标
    if (hasPending) {
      const bd = Math.hypot(x - 24.5, y - 7.5);
      if (bd <= 5.5) return [245, 158, 11, 255];
      if (bd <= 6.8) return [15, 23, 42, 255];
    }

    if (dist > 14.2) return [0, 0, 0, 0];
    // 外圆深靛蓝背景
    let color = [59, 130, 246, 255];
    if (dist > 12.2) color = [37, 99, 235, 255];
    // 内部白色循环环
    if (dist >= 5.2 && dist <= 8.8) {
      color = [255, 255, 255, 255];
    } else if (dist < 5.2) {
      color = [30, 58, 138, 255];
    }
    return color;
  });
  return nativeImage.createFromBuffer(png);
}

// ---------------------------------------------------------------------------
// 窗口管理
// ---------------------------------------------------------------------------
function createMainWindow() {
  mainWindow = new BrowserWindow({
    width: 1220,
    height: 800,
    minWidth: 960,
    minHeight: 640,
    title: "Agent Autoloop",
    backgroundColor: "#0f1117",
    show: false,
    autoHideMenuBar: true,
    icon: createTrayIcon(false),
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  mainWindow.loadFile(path.join(__dirname, "renderer", "index.html"));
  mainWindow.once("ready-to-show", () => {
    mainWindow.show();
    if (lastState) mainWindow.webContents.send("hub:updated", lastState);
    mainWindow.webContents.send("hub:connection", connectionStatus);
  });

  mainWindow.on("close", (event) => {
    if (!isQuitting) {
      event.preventDefault();
      mainWindow.hide();
    }
  });
}

function showMainWindow(tab) {
  if (!mainWindow) createMainWindow();
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
  if (tab) mainWindow.webContents.send("app:navigate", tab);
}

function showDecisionPopup(cards) {
  if (!cards?.length) {
    if (popupWindow && !popupWindow.isDestroyed()) popupWindow.hide();
    return;
  }

  const { workArea } = screen.getPrimaryDisplay();
  const width = 420;
  const height = 460;
  const x = workArea.x + workArea.width - width - 18;
  const y = workArea.y + workArea.height - height - 18;

  if (!popupWindow || popupWindow.isDestroyed()) {
    popupWindow = new BrowserWindow({
      width,
      height,
      x,
      y,
      frame: false,
      resizable: false,
      alwaysOnTop: true,
      skipTaskbar: true,
      backgroundColor: "#141822",
      show: false,
      webPreferences: {
        preload: path.join(__dirname, "preload.js"),
        contextIsolation: true,
        nodeIntegration: false,
      },
    });
    popupWindow.loadFile(path.join(__dirname, "renderer", "popup.html"));
    popupWindow.once("ready-to-show", () => {
      popupWindow.webContents.send("popup:cards", cards);
      popupWindow.showInactive();
    });
    popupWindow.on("closed", () => {
      popupWindow = null;
    });
  } else {
    popupWindow.setBounds({ x, y, width, height });
    popupWindow.webContents.send("popup:cards", cards);
    popupWindow.show();
  }
}

// ---------------------------------------------------------------------------
// 系统托盘
// ---------------------------------------------------------------------------
function updateTray() {
  if (!tray) return;
  const openCount = lastState?.cards?.length ?? 0;
  const runningCount = lastState?.totals?.running ?? 0;
  tray.setImage(createTrayIcon(openCount > 0));
  tray.setToolTip(
    `Agent Autoloop · ${connectionStatus.connected ? "已连接" : "未连接"}` +
      ` | 待拍板 ${openCount} | 运行中 ${runningCount}`,
  );

  const menu = Menu.buildFromTemplate([
    { label: `状态：${connectionStatus.connected ? "中台在线" : "未连接中台"}`, enabled: false },
    { label: `待拍板：${openCount}  ·  运行中：${runningCount}`, enabled: false },
    { type: "separator" },
    { label: "打开主看板", click: () => showMainWindow("overview") },
    {
      label: openCount > 0 ? `立即拍板 (${openCount})` : "查看拍板列表",
      click: () => (openCount > 0 ? showDecisionPopup(lastState.cards) : showMainWindow("decisions")),
    },
    { label: "规则管理", click: () => showMainWindow("rules") },
    { type: "separator" },
    {
      label: "新卡片自动弹出拍板窗",
      type: "checkbox",
      checked: popupEnabled,
      click: (item) => {
        popupEnabled = item.checked;
      },
    },
    {
      label: "发起一次试跑 (try)",
      click: () => triggerTryRun().catch(() => {}),
    },
    { type: "separator" },
    {
      label: "退出",
      click: () => {
        isQuitting = true;
        app.quit();
      },
    },
  ]);
  tray.setContextMenu(menu);
}

function setupTray() {
  tray = new Tray(createTrayIcon(false));
  tray.on("click", () => {
    if (lastState?.cards?.length && (!mainWindow || !mainWindow.isVisible())) {
      showDecisionPopup(lastState.cards);
    } else {
      showMainWindow();
    }
  });
  updateTray();
}

// ---------------------------------------------------------------------------
// Hub 状态拉取与新卡片通知
// ---------------------------------------------------------------------------
let refreshTimer = null;
function scheduleRefresh(delayMs = 150) {
  clearTimeout(refreshTimer);
  refreshTimer = setTimeout(() => {
    refreshState().catch(() => {});
  }, delayMs);
}

async function refreshState() {
  try {
    const state = await hub.hubRequest("GET", "/v1/state");
    lastState = state;
    connectionStatus = { connected: true, url: hub.readConfig().url };
    broadcastState();
    handleCardNotifications(state.cards || []);
    updateTray();
    return state;
  } catch (err) {
    connectionStatus = { connected: false, error: err.message };
    broadcastConnection();
    updateTray();
    throw err;
  }
}

function broadcastState() {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send("hub:updated", lastState);
    mainWindow.webContents.send("hub:connection", connectionStatus);
  }
  if (popupWindow && !popupWindow.isDestroyed() && popupWindow.isVisible()) {
    const openCards = lastState?.cards || [];
    if (openCards.length) popupWindow.webContents.send("popup:cards", openCards);
    else popupWindow.hide();
  }
}

function broadcastConnection() {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send("hub:connection", connectionStatus);
  }
}

function handleCardNotifications(openCards) {
  const currentIds = new Set(openCards.map((c) => c.id));
  if (!hasBootstrappedCards) {
    knownOpenCardIds = currentIds;
    hasBootstrappedCards = true;
    return;
  }

  const newCards = openCards.filter((c) => !knownOpenCardIds.has(c.id));
  knownOpenCardIds = currentIds;
  if (!newCards.length) return;

  const first = newCards[0];
  if (Notification.isSupported()) {
    const note = new Notification({
      title: `【${first.kind === "ask" ? "等你拍板" : "要你留意"}】#${first.id} ${first.title}`,
      body: (first.text || "点击打开拍板窗口").slice(0, 160),
    });
    note.on("click", () => showDecisionPopup(openCards));
    note.show();
  }

  if (popupEnabled) {
    showDecisionPopup(openCards);
  }
}

async function triggerTryRun() {
  const stamp = Date.now();
  const res = await hub.hubRequest("POST", "/v1/events", {
    keyKind: "source",
    body: { id: `try-${stamp}`, type: "try.start", subject: `#${stamp}` },
  });
  scheduleRefresh(200);
  return res;
}

// ---------------------------------------------------------------------------
// IPC 接口注册
// ---------------------------------------------------------------------------
function registerIpc() {
  ipcMain.handle("hub:state", (_, before) => {
    if (before !== undefined && before !== null) {
      return hub.hubRequest("GET", `/v1/state?before=${before}`);
    }
    return refreshState();
  });

  ipcMain.handle("hub:ruleRuns", (_, rule, before) => {
    const q = new URLSearchParams({ rule });
    if (before !== undefined && before !== null) q.set("before", String(before));
    return hub.hubRequest("GET", `/v1/runs?${q}`);
  });

  ipcMain.handle("hub:why", async (_, runId) => {
    const facts = await hub.hubRequest("GET", `/v1/runs/${runId}/why`);
    return hub.parseWhyTimeline(Number(runId), facts);
  });

  ipcMain.handle("hub:health", () => hub.checkHealth());

  ipcMain.handle("app:meta", () => {
    const paths = hub.getPaths();
    let config = null;
    try {
      config = hub.readConfig();
    } catch {}
    return {
      home: paths.home,
      rulesFile: paths.rulesFile,
      configFile: paths.configFile,
      url: config?.url || "",
      worker: config?.worker?.name || "",
      popupEnabled,
      connection: connectionStatus,
    };
  });

  ipcMain.handle("hub:answer", async (_, id, payload) => {
    const res = await hub.hubRequest("POST", `/v1/cards/${id}/answer`, { body: payload });
    scheduleRefresh(150);
    return res;
  });

  ipcMain.handle("hub:resolve", async (_, id, reason) => {
    const res = await hub.hubRequest("POST", `/v1/cards/${id}/resolve`, { body: { reason } });
    scheduleRefresh(150);
    return res;
  });

  ipcMain.handle("hub:cancel", async (_, id) => {
    const res = await hub.hubRequest("POST", `/v1/runs/${id}/cancel`, { body: {} });
    scheduleRefresh(150);
    return res;
  });

  ipcMain.handle("hub:pauseRule", async (_, name, payload) => {
    const res = await hub.hubRequest("POST", `/v1/rules/${encodeURIComponent(name)}/pause`, { body: payload || {} });
    scheduleRefresh(150);
    return res;
  });

  ipcMain.handle("hub:resumeRule", async (_, name) => {
    const res = await hub.hubRequest("POST", `/v1/rules/${encodeURIComponent(name)}/resume`, { body: {} });
    scheduleRefresh(150);
    return res;
  });

  ipcMain.handle("hub:runRule", async (_, name, payload) => {
    const res = await hub.hubRequest("POST", `/v1/rules/${encodeURIComponent(name)}/run`, { body: payload || {} });
    scheduleRefresh(150);
    return res;
  });

  ipcMain.handle("hub:replayRule", async (_, name, since) => {
    const res = await hub.hubRequest("POST", `/v1/rules/${encodeURIComponent(name)}/replay`, { body: { since } });
    scheduleRefresh(150);
    return res;
  });

  ipcMain.handle("hub:emit", async (_, event) => {
    const res = await hub.hubRequest("POST", "/v1/events", { keyKind: "source", body: event });
    scheduleRefresh(200);
    return res;
  });

  ipcMain.handle("hub:try", () => triggerTryRun());

  ipcMain.handle("rules:read", () => hub.readRulesRaw());
  ipcMain.handle("rules:validate", (_, jsonText) => hub.validateRulesJson(jsonText));
  ipcMain.handle("rules:save", async (_, jsonText) => {
    const res = await hub.saveRulesRaw(jsonText);
    scheduleRefresh(400);
    return res;
  });

  ipcMain.handle("cli:doctor", () => hub.runCliCommand(["doctor"]));
  ipcMain.handle("app:plugins", () => hub.listBuiltinPlugins());

  ipcMain.handle("window:openMain", (_, tab) => showMainWindow(tab));
  ipcMain.handle("window:closePopup", () => {
    if (popupWindow && !popupWindow.isDestroyed()) popupWindow.hide();
  });
  ipcMain.handle("popup:getCards", () => lastState?.cards || []);
  ipcMain.handle("app:setPopupEnabled", (_, enabled) => {
    popupEnabled = Boolean(enabled);
    updateTray();
    return popupEnabled;
  });
}

// ---------------------------------------------------------------------------
// 生命周期
// ---------------------------------------------------------------------------
const singleLock = app.requestSingleInstanceLock();
if (!singleLock) {
  app.quit();
} else {
  app.on("second-instance", () => showMainWindow());

  app.whenReady().then(() => {
    registerIpc();
    setupTray();
    createMainWindow();

    refreshState().catch(() => {});
    stopStream = hub.startEventStream(
      () => scheduleRefresh(120),
      (status) => {
        connectionStatus = status;
        broadcastConnection();
        updateTray();
      },
    );
  });

  app.on("before-quit", () => {
    isQuitting = true;
    stopStream?.();
  });

  app.on("window-all-closed", (event) => {
    if (!isQuitting) event.preventDefault();
  });
}
