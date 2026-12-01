const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("autoloop", {
  // 状态与历史
  getState: (before) => ipcRenderer.invoke("hub:state", before),
  getRuleRuns: (rule, before) => ipcRenderer.invoke("hub:ruleRuns", rule, before),
  getWhy: (runId) => ipcRenderer.invoke("hub:why", runId),
  getHealth: () => ipcRenderer.invoke("hub:health"),
  getMeta: () => ipcRenderer.invoke("app:meta"),

  // 拍板与任务控制
  answerCard: (id, payload) => ipcRenderer.invoke("hub:answer", id, payload),
  resolveCard: (id, reason) => ipcRenderer.invoke("hub:resolve", id, reason),
  cancelRun: (id) => ipcRenderer.invoke("hub:cancel", id),

  // 规则控制与事件
  pauseRule: (name, payload) => ipcRenderer.invoke("hub:pauseRule", name, payload),
  resumeRule: (name) => ipcRenderer.invoke("hub:resumeRule", name),
  runRule: (name, payload) => ipcRenderer.invoke("hub:runRule", name, payload),
  replayRule: (name, since) => ipcRenderer.invoke("hub:replayRule", name, since),
  emitEvent: (event) => ipcRenderer.invoke("hub:emit", event),
  triggerTry: () => ipcRenderer.invoke("hub:try"),

  // 本地 rules.json 与诊断
  readRules: () => ipcRenderer.invoke("rules:read"),
  saveRules: (jsonText) => ipcRenderer.invoke("rules:save", jsonText),
  validateRules: (jsonText) => ipcRenderer.invoke("rules:validate", jsonText),
  runDoctor: () => ipcRenderer.invoke("cli:doctor"),
  listPlugins: () => ipcRenderer.invoke("app:plugins"),

  // 窗口与弹窗交互
  openMainWindow: (tab) => ipcRenderer.invoke("window:openMain", tab),
  closePopup: () => ipcRenderer.invoke("window:closePopup"),
  getPopupCards: () => ipcRenderer.invoke("popup:getCards"),
  setPopupEnabled: (enabled) => ipcRenderer.invoke("app:setPopupEnabled", enabled),

  // 事件监听
  onStateUpdated: (cb) => {
    const handler = (_, data) => cb(data);
    ipcRenderer.on("hub:updated", handler);
    return () => ipcRenderer.removeListener("hub:updated", handler);
  },
  onConnectionStatus: (cb) => {
    const handler = (_, status) => cb(status);
    ipcRenderer.on("hub:connection", handler);
    return () => ipcRenderer.removeListener("hub:connection", handler);
  },
  onNavigateTab: (cb) => {
    const handler = (_, tab) => cb(tab);
    ipcRenderer.on("app:navigate", handler);
    return () => ipcRenderer.removeListener("app:navigate", handler);
  },
  onPopupCards: (cb) => {
    const handler = (_, cards) => cb(cards);
    ipcRenderer.on("popup:cards", handler);
    return () => ipcRenderer.removeListener("popup:cards", handler);
  },
});
