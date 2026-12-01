const api = window.autoloop;

const store = {
  tab: "overview",
  state: null,
  meta: null,
  rulesText: "",
  rulesObj: null,
  historyRule: "",
  historyRuns: [],
  historyNextBefore: null,
  plugins: [],
  doctorOutput: "",
  showRawRulesEditor: false,
};

const TAB_META = {
  overview: { title: "总览", sub: "实时监控后台 Agent 任务、在线状态与 Token 消耗" },
  decisions: { title: "待拍板", sub: "Agent 拿不准的事都在这里，点一下它就接着干" },
  rules: { title: "规则管理", sub: "控制规则运行与暂停，或直接编辑 rules.json（保存前自动校验）" },
  history: { title: "轮次历史 & Why", sub: "回溯每一轮的触发原因、执行时间线与消耗" },
  config: { title: "Agent / 通道 / 插件", sub: "管理本机 Agent、通知通道、事件来源与系统诊断" },
};

const RUN_STATE_MAP = {
  claimed: { label: "运行中", cls: "blue" },
  queued: { label: "排队中", cls: "amber" },
  done: { label: "已完成", cls: "green" },
  nothing: { label: "没事可做", cls: "" },
  cancelled: { label: "已停止", cls: "amber" },
  unknown: { label: "不确定", cls: "red" },
};

// ---------------------------------------------------------------------------
// 工具函数
// ---------------------------------------------------------------------------
function esc(value) {
  return String(value ?? "").replace(/[&<>"']/g, (m) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[m]);
}

function fmtTime(iso) {
  if (!iso) return "-";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const pad = (n) => String(n).padStart(2, "0");
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function fmtTokens(n) {
  if (!n) return "0";
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return String(n);
}

function fmtCost(c) {
  if (!c) return "$0.00";
  return `$${Number(c).toFixed(c < 0.01 ? 4 : 2)}`;
}

function toast(message, isError = false) {
  const container = document.getElementById("toastContainer");
  const el = document.createElement("div");
  el.className = `toast ${isError ? "error" : ""}`;
  el.textContent = message;
  container.appendChild(el);
  setTimeout(() => el.remove(), 3500);
}

function openModal(title, html, onMount) {
  document.getElementById("modalTitle").textContent = title;
  const body = document.getElementById("modalBody");
  body.innerHTML = html;
  document.getElementById("modalBackdrop").hidden = false;
  onMount?.(body);
}

function closeModal() {
  document.getElementById("modalBackdrop").hidden = true;
}

// ---------------------------------------------------------------------------
// 卡片组件渲染（复用在总览与待拍板页）
// ---------------------------------------------------------------------------
function renderCardBlock(card) {
  const isAsk = card.kind === "ask";
  return `
    <div class="decision-card ${isAsk ? "" : "notify"}" data-card-id="${card.id}" data-card-kind="${card.kind}">
      <div class="decision-head">
        <div class="inline-row">
          <span class="tag ${isAsk ? "amber" : "purple"}">${isAsk ? "需要决定" : "留意通知"}</span>
          <span class="muted">#${card.id} · ${esc(card.rule || "系统")}</span>
        </div>
        <span class="muted">${fmtTime(card.createdAt)}</span>
      </div>
      <div class="decision-title">${esc(card.title)}</div>
      ${card.text ? `<div class="decision-text">${esc(card.text)}</div>` : ""}
      <div class="option-list">
        ${(card.options || []).map((opt, idx) => `
          <button class="option-btn ${idx === card.recommend ? "recommended" : ""}" data-choice="${idx}">
            <span>${idx + 1}. ${esc(opt)}</span>
            ${idx === card.recommend ? `<span class="tag green">推荐</span>` : ""}
          </button>
        `).join("")}
      </div>
      <div class="inline-row">
        <input class="input" data-card-input placeholder="可选：补充说明，或输入自定义回复 / 结案原因…" />
        <button class="btn btn-primary btn-sm" data-card-action="text">文字回复</button>
        <button class="btn btn-ghost btn-sm" data-card-action="resolve">直接结案</button>
      </div>
    </div>
  `;
}

function bindCardEvents(root) {
  root.querySelectorAll(".decision-card").forEach((el) => {
    const id = Number(el.dataset.cardId);
    const kind = el.dataset.cardKind;
    const input = el.querySelector("[data-card-input]");

    el.querySelectorAll("[data-choice]").forEach((btn) => {
      btn.onclick = async () => {
        const choice = Number(btn.dataset.choice);
        const extra = input.value.trim();
        try {
          const payload = kind === "ask"
            ? { choice, ...(extra ? { text: extra } : {}) }
            : (extra ? { text: extra } : {});
          await api.answerCard(id, payload);
          toast(`卡片 #${id} 已回答，Agent 将继续处理`);
        } catch (err) {
          toast(err.message, true);
        }
      };
    });

    el.querySelector('[data-card-action="text"]').onclick = async () => {
      const text = input.value.trim();
      if (!text) return toast("请输入要回复的内容", true);
      try {
        await api.answerCard(id, { text });
        toast(`卡片 #${id} 已发送回复`);
      } catch (err) {
        toast(err.message, true);
      }
    };

    el.querySelector('[data-card-action="resolve"]').onclick = async () => {
      const reason = input.value.trim() || "已人工处理";
      try {
        await api.resolveCard(id, reason);
        toast(`卡片 #${id} 已结案`);
      } catch (err) {
        toast(err.message, true);
      }
    };
  });
}

// ---------------------------------------------------------------------------
// 页面 1：总览
// ---------------------------------------------------------------------------
function renderOverview(root) {
  const s = store.state;
  if (!s) {
    root.innerHTML = `<div class="panel empty-state">正在连接本机 agent-autoloop 中台…</div>`;
    return;
  }
  const { totals, spending, cards, agents, channels, runs, timers } = s;
  const activeRuns = (runs || []).filter((r) => r.state === "claimed" || r.state === "queued");

  root.innerHTML = `
    <div class="kpi-grid">
      <div class="kpi-card ${cards.length ? "highlight-amber" : ""}">
        <div class="kpi-label">等你拍板</div>
        <div class="kpi-value">${cards.length}</div>
        <div class="kpi-sub">${cards.length ? "需要你点选决定" : "当前无需人工介入"}</div>
      </div>
      <div class="kpi-card ${totals.running ? "highlight-blue" : ""}">
        <div class="kpi-label">运行中 / 排队</div>
        <div class="kpi-value">${totals.running} <span class="muted" style="font-size:16px">/ ${totals.queued}</span></div>
        <div class="kpi-sub">${totals.retrying ? `其中 ${totals.retrying} 轮等待重试` : "后台自动调度中"}</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">今日完成 / 累计</div>
        <div class="kpi-value">${totals.doneToday} <span class="muted" style="font-size:16px">/ ${totals.done}</span></div>
        <div class="kpi-sub">不确定 ${totals.unknown} · 没事可做 ${totals.nothing}</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">今日消耗</div>
        <div class="kpi-value">${fmtCost(spending.today.cost)}</div>
        <div class="kpi-sub">${spending.today.rounds} 轮 · ${fmtTokens(spending.today.tokens)} tokens</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">近 7 天消耗</div>
        <div class="kpi-value">${fmtCost(spending.week.cost)}</div>
        <div class="kpi-sub">${spending.week.rounds} 轮 · ${fmtTokens(spending.week.tokens)} tokens</div>
      </div>
    </div>

    ${cards.length ? `
      <div class="panel">
        <div class="panel-header">
          <h3 class="panel-title">待你拍板 (${cards.length})</h3>
          <button class="btn btn-ghost btn-sm" id="goDecisionsBtn">查看全部</button>
        </div>
        ${cards.slice(0, 3).map(renderCardBlock).join("")}
      </div>
    ` : ""}

    <div class="grid-2">
      <div class="panel">
        <div class="panel-header">
          <h3 class="panel-title">在线 Agent (${agents.length})</h3>
        </div>
        ${agents.length ? agents.map((a) => `
          <div class="list-item">
            <div>
              <div class="inline-row">
                <span class="status-dot ${a.online ? "online" : "offline"}"></span>
                <strong>${esc(a.name)}</strong>
                <span class="tag">${esc(a.use)}</span>
              </div>
              <div class="muted" style="margin-top:4px">
                Worker: ${esc(a.worker)} · 今日完成 ${a.totals.doneToday} · 费用 ${fmtCost(a.totals.usage.cost)}
                ${a.limited ? `<span style="color:var(--amber)"> · 限流至 ${fmtTime(a.limited.until)}</span>` : ""}
              </div>
            </div>
            <span class="tag ${a.online ? "green" : "red"}">${a.online ? "在线" : "离线"}</span>
          </div>
        `).join("") : `<div class="empty-state">未配置 Agent</div>`}
      </div>

      <div class="panel">
        <div class="panel-header">
          <h3 class="panel-title">通知通道 (${channels.length})</h3>
        </div>
        ${channels.length ? channels.map((c) => `
          <div class="list-item">
            <div>
              <div class="inline-row">
                <span class="status-dot ${c.online ? "online" : "offline"}"></span>
                <strong>${esc(c.name)}</strong>
                <span class="tag">${esc(c.id)}</span>
              </div>
              <div class="muted" style="margin-top:4px">
                最后心跳：${fmtTime(c.seenAt)}
                ${c.lastFailure ? `<span style="color:var(--red)"> · 最近失败 #${c.lastFailure.card}: ${esc(c.lastFailure.error)}</span>` : ""}
              </div>
            </div>
            <span class="tag ${c.online ? "green" : "red"}">${c.online ? "在线" : "离线"}</span>
          </div>
        `).join("") : `<div class="empty-state">未配置通知通道</div>`}
      </div>
    </div>

    <div class="panel">
      <div class="panel-header">
        <h3 class="panel-title">正在运行与排队 (${activeRuns.length})</h3>
      </div>
      ${activeRuns.length ? `
        <table class="table">
          <thead>
            <tr><th>轮次</th><th>状态</th><th>规则</th><th>Agent</th><th>触发事件</th><th>操作</th></tr>
          </thead>
          <tbody>
            ${activeRuns.map((r) => {
              const st = RUN_STATE_MAP[r.state] || { label: r.state, cls: "" };
              const ev = r.events?.[0];
              return `
                <tr class="clickable" data-why-run="${r.id}">
                  <td>#${r.id}</td>
                  <td><span class="tag ${st.cls}">${st.label}${r.stopping ? " (停止中)" : ""}</span></td>
                  <td>${esc(r.rule)}</td>
                  <td>${esc(r.agent)}</td>
                  <td class="muted">${ev ? esc(`${ev.type} ${ev.subject || ""}`) : "-"}</td>
                  <td>
                    <button class="btn btn-danger btn-sm" data-cancel-run="${r.id}">停止</button>
                  </td>
                </tr>
              `;
            }).join("")}
          </tbody>
        </table>
      ` : `<div class="empty-state">当前没有正在运行或排队的任务。可以点右上角「试跑闭环 (try)」体验完整流程。</div>`}
    </div>

    ${timers?.length ? `
      <div class="panel">
        <div class="panel-header"><h3 class="panel-title">已预约的定时复查 (${timers.length})</h3></div>
        ${timers.map((t) => `
          <div class="list-item">
            <div>
              <strong>${esc(t.rule)}</strong> · ${esc(t.about || t.key)}
            </div>
            <span class="tag blue">${fmtTime(t.at)}</span>
          </div>
        `).join("")}
      </div>
    ` : ""}
  `;

  bindCardEvents(root);
  const goBtn = root.querySelector("#goDecisionsBtn");
  if (goBtn) goBtn.onclick = () => switchTab("decisions");

  root.querySelectorAll("[data-cancel-run]").forEach((btn) => {
    btn.onclick = async (e) => {
      e.stopPropagation();
      const id = Number(btn.dataset.cancelRun);
      try {
        await api.cancelRun(id);
        toast(`已发送停止指令给第 #${id} 轮`);
      } catch (err) {
        toast(err.message, true);
      }
    };
  });

  root.querySelectorAll("[data-why-run]").forEach((row) => {
    row.onclick = () => openWhyDrawer(Number(row.dataset.whyRun));
  });
}

// ---------------------------------------------------------------------------
// 页面 2：待拍板
// ---------------------------------------------------------------------------
function renderDecisions(root) {
  const s = store.state;
  if (!s) return;
  const openCards = s.cards || [];
  const recent = s.recentCards || [];

  root.innerHTML = `
    <div class="panel">
      <div class="panel-header">
        <h3 class="panel-title">当前待处理 (${openCards.length})</h3>
      </div>
      ${openCards.length ? openCards.map(renderCardBlock).join("") : `<div class="empty-state">太棒了，目前没有需要你拍板的卡片。</div>`}
    </div>

    <div class="panel">
      <div class="panel-header">
        <h3 class="panel-title">最近已处理卡片 (${recent.length})</h3>
      </div>
      ${recent.length ? `
        <table class="table">
          <thead>
            <tr><th>卡片</th><th>状态</th><th>标题</th><th>你的决定 / 结果</th><th>时间</th></tr>
          </thead>
          <tbody>
            ${recent.map((c) => {
              const picked = c.choice !== null && c.options?.[c.choice] ? c.options[c.choice] : c.answer;
              return `
                <tr>
                  <td>#${c.id}</td>
                  <td><span class="tag ${c.state === "done" ? "green" : ""}">${esc(c.state)}</span></td>
                  <td>
                    <div>${esc(c.title)}</div>
                    <div class="muted">${esc(c.rule || "")}</div>
                  </td>
                  <td>
                    ${picked ? `<div>回答：${esc(picked)}</div>` : ""}
                    ${c.result ? `<div class="muted">结果：${esc(c.result)}</div>` : ""}
                  </td>
                  <td class="muted">${fmtTime(c.closedAt || c.decidedAt || c.createdAt)}</td>
                </tr>
              `;
            }).join("")}
          </tbody>
        </table>
      ` : `<div class="empty-state">暂无历史卡片记录</div>`}
    </div>
  `;

  bindCardEvents(root);
}

// ---------------------------------------------------------------------------
// 页面 3：规则管理
// ---------------------------------------------------------------------------
async function ensureRulesLoaded() {
  if (!store.rulesText) {
    store.rulesText = await api.readRules();
    try {
      store.rulesObj = JSON.parse(store.rulesText);
    } catch {
      store.rulesObj = null;
    }
  }
}

async function renderRules(root) {
  await ensureRulesLoaded();
  const lines = store.state?.lines || [];

  root.innerHTML = `
    <div class="panel">
      <div class="panel-header">
        <div>
          <h3 class="panel-title">已生效规则 (${lines.length})</h3>
          <div class="muted">规则修改保存在 rules.json，中台自动热加载</div>
        </div>
        <div class="inline-row">
          <button class="btn btn-primary btn-sm" id="btnNewRule">+ 新建规则</button>
          <button class="btn btn-secondary btn-sm" id="btnToggleJson">
            ${store.showRawRulesEditor ? "收起 JSON 编辑器" : "编辑 rules.json"}
          </button>
        </div>
      </div>

      ${lines.length ? lines.map((line) => `
        <div class="list-item" style="align-items:flex-start">
          <div style="flex:1">
            <div class="inline-row" style="flex-wrap:wrap">
              <strong>${esc(line.name)}</strong>
              <span class="tag blue">Agent: ${esc(line.agent)}</span>
              ${line.every
                ? `<span class="tag purple">定时：${esc(line.every)}</span>`
                : `<span class="tag">事件：${esc(line.source)} / ${esc((line.types || []).join(", "))}</span>`
              }
              ${line.paused ? `<span class="tag amber">已暂停</span>` : `<span class="tag green">运行中</span>`}
            </div>
            <div class="muted" style="margin-top:6px">
              今日完成 ${line.totals.doneToday} · 累计完成 ${line.totals.done} · 运行中 ${line.totals.running} · 费用 ${fmtCost(line.totals.usage.cost)}
              ${line.next ? ` · 下次定时 ${fmtTime(line.next)}` : ""}
            </div>
            ${line.paused ? `
              <div class="muted" style="margin-top:5px;color:var(--amber)">
                暂停原因：${esc(line.paused.reason || "无")} · 起始 ${fmtTime(line.paused.since)}
                ${line.paused.until ? ` · 自动恢复 ${fmtTime(line.paused.until)}` : ""}
                ${line.paused.skipped ? ` · 已跳过 ${line.paused.skipped.count} 条事件` : ""}
              </div>
            ` : ""}
          </div>
          <div class="inline-row" style="flex-wrap:wrap">
            <button class="btn btn-secondary btn-sm" data-rule-run="${esc(line.name)}">立即运行</button>
            ${line.paused
              ? `<button class="btn btn-success btn-sm" data-rule-resume="${esc(line.name)}">恢复</button>`
              : `<button class="btn btn-warn btn-sm" data-rule-pause="${esc(line.name)}">暂停</button>`
            }
            ${line.paused?.skipped?.count
              ? `<button class="btn btn-secondary btn-sm" data-rule-replay="${esc(line.name)}" data-since="${esc(line.paused.since)}">补跑(${line.paused.skipped.count})</button>`
              : ""
            }
            <button class="btn btn-ghost btn-sm" data-rule-edit="${esc(line.name)}">编辑</button>
          </div>
        </div>
      `).join("") : `<div class="empty-state">rules.json 里还没有规则</div>`}
    </div>

    ${store.showRawRulesEditor ? `
      <div class="panel">
        <div class="panel-header">
          <div>
            <h3 class="panel-title">rules.json 原始编辑器</h3>
            <div class="muted">${esc(store.meta?.rulesFile || "")}</div>
          </div>
          <div class="inline-row">
            <button class="btn btn-secondary btn-sm" id="btnValidateJson">校验格式</button>
            <button class="btn btn-primary btn-sm" id="btnSaveJson">校验并保存</button>
          </div>
        </div>
        <textarea class="textarea code" id="rulesJsonArea">${esc(store.rulesText)}</textarea>
      </div>
    ` : ""}
  `;

  root.querySelector("#btnToggleJson").onclick = () => {
    store.showRawRulesEditor = !store.showRawRulesEditor;
    renderCurrentTab();
  };

  root.querySelector("#btnNewRule").onclick = () => openRuleEditorModal(null);

  root.querySelectorAll("[data-rule-run]").forEach((btn) => {
    btn.onclick = async () => {
      const name = btn.dataset.ruleRun;
      try {
        const res = await api.runRule(name, {});
        toast(`已排上「${name}」：第 #${res.run} 轮`);
      } catch (err) {
        toast(err.message, true);
      }
    };
  });

  root.querySelectorAll("[data-rule-pause]").forEach((btn) => {
    btn.onclick = () => {
      const name = btn.dataset.rulePause;
      openModal(`暂停规则：${name}`, `
        <div class="form-field">
          <label>暂停原因（可选）</label>
          <input class="input" id="pauseReason" placeholder="例如：临时维护中" />
        </div>
        <div class="form-field">
          <label>自动恢复时间 ISO（可选，留空则手动恢复）</label>
          <input class="input" id="pauseUntil" placeholder="例如：2026-12-02T09:00:00+08:00" />
        </div>
        <div class="inline-row" style="justify-content:flex-end">
          <button class="btn btn-warn" id="confirmPauseBtn">确认暂停</button>
        </div>
      `, (body) => {
        body.querySelector("#confirmPauseBtn").onclick = async () => {
          const reason = body.querySelector("#pauseReason").value.trim();
          const until = body.querySelector("#pauseUntil").value.trim();
          try {
            await api.pauseRule(name, { ...(reason && { reason }), ...(until && { until }) });
            toast(`已暂停规则「${name}」`);
            closeModal();
          } catch (err) {
            toast(err.message, true);
          }
        };
      });
    };
  });

  root.querySelectorAll("[data-rule-resume]").forEach((btn) => {
    btn.onclick = async () => {
      const name = btn.dataset.ruleResume;
      try {
        const res = await api.resumeRule(name);
        const skipped = res.paused?.skipped?.count || 0;
        toast(`已恢复「${name}」${skipped ? `（暂停期间跳过 ${skipped} 条事件）` : ""}`);
      } catch (err) {
        toast(err.message, true);
      }
    };
  });

  root.querySelectorAll("[data-rule-replay]").forEach((btn) => {
    btn.onclick = async () => {
      try {
        const res = await api.replayRule(btn.dataset.ruleReplay, btn.dataset.since);
        toast(`已补跑 ${res.events?.length || 0} 条事件`);
      } catch (err) {
        toast(err.message, true);
      }
    };
  });

  root.querySelectorAll("[data-rule-edit]").forEach((btn) => {
    btn.onclick = () => openRuleEditorModal(btn.dataset.ruleEdit);
  });

  if (store.showRawRulesEditor) {
    const area = root.querySelector("#rulesJsonArea");
    root.querySelector("#btnValidateJson").onclick = async () => {
      try {
        await api.validateRules(area.value);
        toast("rules.json 校验通过");
      } catch (err) {
        toast(err.message, true);
      }
    };
    root.querySelector("#btnSaveJson").onclick = async () => {
      try {
        await api.saveRules(area.value);
        store.rulesText = area.value;
        store.rulesObj = JSON.parse(area.value);
        toast("已保存 rules.json，中台自动热加载生效");
      } catch (err) {
        toast(err.message, true);
      }
    };
  }
}

function openRuleEditorModal(editName) {
  if (!store.rulesObj) return toast("rules.json 解析失败，请先在 JSON 编辑器修复", true);
  const rulesList = store.rulesObj.rules || [];
  const existing = editName ? rulesList.find((r) => r.name === editName) : null;
  const agentIds = Object.keys(store.rulesObj.agents || {});
  const sourceIds = Object.keys(store.rulesObj.sources || {});
  const isCron = existing ? Boolean(existing.when?.cron) : true;

  openModal(existing ? `编辑规则：${existing.name}` : "新建规则", `
    <div class="form-grid">
      <div class="form-field">
        <label>规则名称 *</label>
        <input class="input" id="rName" value="${esc(existing?.name || "")}" placeholder="例如：每日早报" />
      </div>
      <div class="form-field">
        <label>执行 Agent *</label>
        <select class="select" id="rTo">
          ${agentIds.map((id) => `<option value="${esc(id)}" ${existing?.to === id ? "selected" : ""}>${esc(id)} (${esc(store.rulesObj.agents[id].name)})</option>`).join("")}
        </select>
      </div>
    </div>

    <div class="form-field">
      <label>工作目录 (cwd，必须是绝对路径) *</label>
      <input class="input" id="rCwd" value="${esc(existing?.cwd || "")}" placeholder="例如：D:\\Projects\\my-app" />
    </div>

    <div class="form-grid">
      <div class="form-field">
        <label>触发方式</label>
        <select class="select" id="rTriggerType">
          <option value="cron" ${isCron ? "selected" : ""}>定时任务 (cron)</option>
          <option value="event" ${!isCron ? "selected" : ""}>事件触发 (source + types)</option>
        </select>
      </div>
      <div class="form-field" id="cronField" ${!isCron ? "hidden" : ""}>
        <label>Cron 表达式（分 时 日 月 周）</label>
        <input class="input" id="rCron" value="${esc(existing?.when?.cron || "0 9 * * *")}" placeholder="0 9 * * *" />
      </div>
      <div class="form-field" id="eventSourceField" ${isCron ? "hidden" : ""}>
        <label>事件来源 (source)</label>
        <select class="select" id="rSource">
          ${sourceIds.map((id) => `<option value="${esc(id)}" ${existing?.when?.source === id ? "selected" : ""}>${esc(id)}</option>`).join("")}
        </select>
      </div>
    </div>

    <div class="form-field" id="eventTypesField" ${isCron ? "hidden" : ""}>
      <label>事件类型列表（逗号分隔，支持 x.* 或 *）</label>
      <input class="input" id="rTypes" value="${esc((existing?.when?.types || ["custom.*"]).join(", "))}" />
    </div>

    <div class="form-field">
      <label>提示词 (prompt)</label>
      <textarea class="textarea" id="rPrompt" rows="4" placeholder="告诉 Agent 这条规则触发时要做什么…">${esc(existing?.prompt || "")}</textarea>
    </div>

    <div class="form-grid">
      <div class="form-field">
        <label>Skill 名称（可选）</label>
        <input class="input" id="rSkill" value="${esc(existing?.skill || "")}" placeholder="可选" />
      </div>
      <div class="form-field">
        <label>并发度 parallel（可选，正整数）</label>
        <input class="input" id="rParallel" type="number" min="1" value="${existing?.parallel || ""}" placeholder="默认 1" />
      </div>
    </div>

    <div class="inline-row" style="justify-content:space-between;margin-top:8px">
      ${existing ? `<button class="btn btn-danger" id="btnDeleteRule">删除此规则</button>` : `<span></span>`}
      <button class="btn btn-primary" id="btnSaveRuleModal">校验并保存</button>
    </div>
  `, (body) => {
    const triggerSel = body.querySelector("#rTriggerType");
    triggerSel.onchange = () => {
      const cronMode = triggerSel.value === "cron";
      body.querySelector("#cronField").hidden = !cronMode;
      body.querySelector("#eventSourceField").hidden = cronMode;
      body.querySelector("#eventTypesField").hidden = cronMode;
    };

    if (existing) {
      body.querySelector("#btnDeleteRule").onclick = async () => {
        const cloned = structuredClone(store.rulesObj);
        cloned.rules = cloned.rules.filter((r) => r.name !== existing.name);
        try {
          const text = JSON.stringify(cloned, null, 2);
          await api.saveRules(text);
          store.rulesText = text;
          store.rulesObj = cloned;
          toast(`已删除规则「${existing.name}」`);
          closeModal();
          renderCurrentTab();
        } catch (err) {
          toast(err.message, true);
        }
      };
    }

    body.querySelector("#btnSaveRuleModal").onclick = async () => {
      const name = body.querySelector("#rName").value.trim();
      const to = body.querySelector("#rTo").value;
      const cwd = body.querySelector("#rCwd").value.trim();
      const prompt = body.querySelector("#rPrompt").value.trim();
      const skill = body.querySelector("#rSkill").value.trim();
      const parallelVal = Number(body.querySelector("#rParallel").value);
      const cronMode = triggerSel.value === "cron";

      const rule = {
        ...(existing || {}),
        name,
        when: cronMode
          ? { cron: body.querySelector("#rCron").value.trim() }
          : {
              source: body.querySelector("#rSource").value,
              types: body.querySelector("#rTypes").value.split(",").map((s) => s.trim()).filter(Boolean),
            },
        to,
        cwd,
      };
      if (prompt) rule.prompt = prompt;
      else delete rule.prompt;
      if (skill) rule.skill = skill;
      else delete rule.skill;
      if (Number.isInteger(parallelVal) && parallelVal > 0) rule.parallel = parallelVal;
      else delete rule.parallel;

      const cloned = structuredClone(store.rulesObj);
      if (existing) {
        const idx = cloned.rules.findIndex((r) => r.name === existing.name);
        cloned.rules[idx] = rule;
      } else {
        cloned.rules.push(rule);
      }

      try {
        const text = JSON.stringify(cloned, null, 2);
        await api.saveRules(text);
        store.rulesText = text;
        store.rulesObj = cloned;
        toast(`规则「${name}」已保存并生效`);
        closeModal();
        renderCurrentTab();
      } catch (err) {
        toast(err.message, true);
      }
    };
  });
}

// ---------------------------------------------------------------------------
// 页面 4：轮次历史 & Why
// ---------------------------------------------------------------------------
async function loadHistory(append = false) {
  if (store.historyRule) {
    const before = append ? store.historyNextBefore : undefined;
    const res = await api.getRuleRuns(store.historyRule, before);
    store.historyRuns = append ? [...store.historyRuns, ...(res.runs || [])] : (res.runs || []);
    store.historyNextBefore = res.nextBefore ?? null;
  } else if (append && store.historyNextBefore) {
    const res = await api.getState(store.historyNextBefore);
    store.historyRuns = [...store.historyRuns, ...(res.runs || [])];
    store.historyNextBefore = res.nextBefore ?? null;
  } else {
    store.historyRuns = store.state?.runs || [];
    store.historyNextBefore = store.state?.nextBefore ?? null;
  }
}

async function renderHistory(root) {
  if (!store.historyRuns.length && store.state?.runs?.length && !store.historyRule) {
    store.historyRuns = store.state.runs;
    store.historyNextBefore = store.state.nextBefore;
  }
  const lines = store.state?.lines || [];

  root.innerHTML = `
    <div class="panel">
      <div class="panel-header">
        <div class="inline-row">
          <h3 class="panel-title">轮次记录</h3>
          <select class="select" id="historyRuleFilter" style="width:200px">
            <option value="">全部规则</option>
            ${lines.map((l) => `<option value="${esc(l.name)}" ${store.historyRule === l.name ? "selected" : ""}>${esc(l.name)}</option>`).join("")}
          </select>
        </div>
        <span class="muted">点击任意一行查看完整时间线 (why)</span>
      </div>

      ${store.historyRuns.length ? `
        <table class="table">
          <thead>
            <tr><th>轮次</th><th>状态</th><th>规则</th><th>Agent</th><th>结论 / 错误</th><th>Token &amp; 费用</th><th>时间</th></tr>
          </thead>
          <tbody>
            ${store.historyRuns.map((r) => {
              const st = RUN_STATE_MAP[r.state] || { label: r.state, cls: "" };
              const tokens = r.usage ? (r.usage.input || 0) + (r.usage.output || 0) : 0;
              return `
                <tr class="clickable" data-why-run="${r.id}">
                  <td><strong>#${r.id}</strong></td>
                  <td><span class="tag ${st.cls}">${st.label}</span></td>
                  <td>${esc(r.rule)}</td>
                  <td>${esc(r.agent)}</td>
                  <td style="max-width:320px;word-break:break-word">
                    ${r.error ? `<span style="color:var(--red)">${esc(r.error)}</span>` : esc(r.summary || "-")}
                  </td>
                  <td class="muted">${tokens ? `${fmtTokens(tokens)} / ${fmtCost(r.usage?.cost)}` : "-"}</td>
                  <td class="muted">${fmtTime(r.finishedAt || r.claimedAt || r.createdAt)}</td>
                </tr>
              `;
            }).join("")}
          </tbody>
        </table>
      ` : `<div class="empty-state">暂无轮次记录</div>`}

      ${store.historyNextBefore ? `
        <div style="text-align:center;margin-top:14px">
          <button class="btn btn-secondary" id="btnLoadMoreHistory">加载更早的轮次</button>
        </div>
      ` : ""}
    </div>
  `;

  root.querySelector("#historyRuleFilter").onchange = async (e) => {
    store.historyRule = e.target.value;
    await loadHistory(false);
    renderCurrentTab();
  };

  root.querySelectorAll("[data-why-run]").forEach((row) => {
    row.onclick = () => openWhyDrawer(Number(row.dataset.whyRun));
  });

  const moreBtn = root.querySelector("#btnLoadMoreHistory");
  if (moreBtn) {
    moreBtn.onclick = async () => {
      await loadHistory(true);
      renderCurrentTab();
    };
  }
}

async function openWhyDrawer(runId) {
  const drawer = document.getElementById("whyDrawer");
  const body = document.getElementById("whyBody");
  document.getElementById("whyTitle").textContent = `第 #${runId} 轮时间线`;
  document.getElementById("whySub").textContent = "加载中…";
  body.innerHTML = `<div class="empty-state">正在读取事实日志…</div>`;
  drawer.hidden = false;

  try {
    const data = await api.getWhy(runId);
    const usageText = data.usage
      ? `Input ${fmtTokens(data.usage.input)} · Output ${fmtTokens(data.usage.output)} · 费用 ${fmtCost(data.usage.cost)}`
      : "无用量记录";
    document.getElementById("whySub").textContent = `${data.rule} · ${data.agent} · ${usageText}`;

    body.innerHTML = `
      <div class="timeline">
        ${data.items.map((item) => `
          <div class="tl-item ${esc(item.kind)}">
            <div class="tl-time">${fmtTime(item.at)}</div>
            <div class="tl-title">${esc(item.title)}</div>
            ${item.detail ? `<div class="tl-detail">${esc(item.detail)}</div>` : ""}
          </div>
        `).join("")}
      </div>
      <details style="margin-top:20px">
        <summary class="muted" style="cursor:pointer">查看原始事实 JSON (${data.rawFacts.length} 条)</summary>
        <pre class="log-box" style="margin-top:8px">${esc(JSON.stringify(data.rawFacts, null, 2))}</pre>
      </details>
    `;
  } catch (err) {
    body.innerHTML = `<div class="empty-state" style="color:var(--red)">${esc(err.message)}</div>`;
  }
}

// ---------------------------------------------------------------------------
// 页面 5：Agent / 通道 / 插件配置
// ---------------------------------------------------------------------------
async function renderConfig(root) {
  await ensureRulesLoaded();
  if (!store.plugins.length) {
    store.plugins = await api.listPlugins().catch(() => []);
  }
  const obj = store.rulesObj || { agents: {}, channels: {}, sources: {}, askFirst: [] };

  root.innerHTML = `
    <div class="grid-2">
      <div class="panel">
        <div class="panel-header">
          <h3 class="panel-title">Agents 配置</h3>
          <button class="btn btn-primary btn-sm" id="btnAddAgent">+ 添加 Agent</button>
        </div>
        ${Object.entries(obj.agents || {}).map(([id, a]) => `
          <div class="list-item">
            <div>
              <strong>${esc(a.name)}</strong> <span class="tag">${esc(id)}</span> <span class="tag blue">${esc(a.use)}</span>
              <div class="muted" style="margin-top:4px">
                worker: ${esc(a.worker)} · access: ${esc(a.access || "edit")}
                ${a.command ? ` · cmd: ${esc(a.command.join(" "))}` : ""}
              </div>
            </div>
            <button class="btn btn-ghost btn-sm" data-del-agent="${esc(id)}">移除</button>
          </div>
        `).join("") || `<div class="empty-state">无 Agent</div>`}
      </div>

      <div class="panel">
        <div class="panel-header">
          <h3 class="panel-title">通知通道 &amp; 事件来源</h3>
          <button class="btn btn-secondary btn-sm" id="btnAddSource">+ 添加来源</button>
        </div>
        <div class="muted" style="margin-bottom:8px">通知通道 (channels)</div>
        ${Object.entries(obj.channels || {}).map(([id, c]) => `
          <div class="list-item">
            <div><strong>${esc(c.name)}</strong> <span class="tag">${esc(id)}</span></div>
            <span class="muted">${c.links ? "带链接" : "直连"}</span>
          </div>
        `).join("") || `<div class="muted">无</div>`}

        <div class="muted" style="margin:14px 0 8px">事件来源 (sources)</div>
        ${Object.entries(obj.sources || {}).map(([id, src]) => `
          <div class="list-item">
            <div>
              <strong>${esc(src.name)}</strong> <span class="tag">${esc(id)}</span>
              ${src.adapter ? `<span class="tag purple">adapter: ${esc(src.adapter)}</span>` : ""}
            </div>
          </div>
        `).join("")}
      </div>
    </div>

    <div class="panel">
      <div class="panel-header">
        <div>
          <h3 class="panel-title">内置插件目录</h3>
          <div class="muted">位于 ~/.agent-autoloop/app/plugins</div>
        </div>
      </div>
      <div class="grid-2">
        ${store.plugins.map((p) => `
          <div class="list-item" style="flex-direction:column;align-items:flex-start">
            <strong>${esc(p.category)}</strong>
            <div class="inline-row" style="flex-wrap:wrap;margin-top:6px">
              ${p.items.map((item) => `<span class="tag">${esc(item)}</span>`).join("")}
            </div>
          </div>
        `).join("") || `<div class="muted">未扫描到插件目录</div>`}
      </div>
    </div>

    <div class="panel">
      <div class="panel-header">
        <div>
          <h3 class="panel-title">系统诊断 (agent-autoloop doctor)</h3>
          <div class="muted">检查 Node 版本、规则合法性、系统服务、中台连通性与 Agent 可用性</div>
        </div>
        <button class="btn btn-primary btn-sm" id="btnRunDoctor">运行诊断</button>
      </div>
      <pre class="log-box" id="doctorOut">${esc(store.doctorOutput || "点击右上角「运行诊断」检查当前环境。")}</pre>
    </div>
  `;

  root.querySelector("#btnRunDoctor").onclick = async () => {
    const outEl = root.querySelector("#doctorOut");
    outEl.textContent = "正在运行 agent-autoloop doctor…";
    const res = await api.runDoctor();
    store.doctorOutput = res.output;
    outEl.textContent = res.output || "无输出";
  };

  root.querySelector("#btnAddAgent").onclick = () => {
    const defaultWorker = store.meta?.worker || "this-machine";
    openModal("添加命令行 Agent", `
      <div class="form-grid">
        <div class="form-field">
          <label>编号 (小写字母/数字/-)</label>
          <input class="input" id="agId" placeholder="例如：hermes 或 gemini" />
        </div>
        <div class="form-field">
          <label>显示名称</label>
          <input class="input" id="agName" placeholder="例如：Hermes Agent" />
        </div>
      </div>
      <div class="form-grid">
        <div class="form-field">
          <label>类型 (use)</label>
          <select class="select" id="agUse">
            <option value="command">自定义命令 (command)</option>
            <option value="claude">Claude Code (claude)</option>
            <option value="codex">Codex (codex)</option>
          </select>
        </div>
        <div class="form-field">
          <label>Worker 名称</label>
          <input class="input" id="agWorker" value="${esc(defaultWorker)}" />
        </div>
      </div>
      <div class="form-field" id="agCmdWrap">
        <label>命令行参数（空格分隔，含 {prompt} 占位符）</label>
        <input class="input" id="agCmd" placeholder="例如：hermes chat -Q -q {prompt}" />
      </div>
      <div class="inline-row" style="justify-content:flex-end">
        <button class="btn btn-primary" id="btnSaveAgent">校验并保存</button>
      </div>
    `, (body) => {
      const useSel = body.querySelector("#agUse");
      useSel.onchange = () => {
        body.querySelector("#agCmdWrap").hidden = useSel.value !== "command";
      };
      body.querySelector("#btnSaveAgent").onclick = async () => {
        const id = body.querySelector("#agId").value.trim();
        const name = body.querySelector("#agName").value.trim();
        const use = useSel.value;
        const worker = body.querySelector("#agWorker").value.trim();
        const cmd = body.querySelector("#agCmd").value.trim().split(/\s+/).filter(Boolean);

        const cloned = structuredClone(store.rulesObj);
        cloned.agents[id] = { name, worker, use, ...(use === "command" ? { command: cmd } : {}) };
        try {
          const text = JSON.stringify(cloned, null, 2);
          await api.saveRules(text);
          store.rulesText = text;
          store.rulesObj = cloned;
          toast(`已添加 Agent「${name}」`);
          closeModal();
          renderCurrentTab();
        } catch (err) {
          toast(err.message, true);
        }
      };
    });
  };

  root.querySelectorAll("[data-del-agent]").forEach((btn) => {
    btn.onclick = async () => {
      const id = btn.dataset.delAgent;
      const cloned = structuredClone(store.rulesObj);
      delete cloned.agents[id];
      try {
        const text = JSON.stringify(cloned, null, 2);
        await api.saveRules(text);
        store.rulesText = text;
        store.rulesObj = cloned;
        toast(`已移除 Agent「${id}」`);
        renderCurrentTab();
      } catch (err) {
        toast(err.message, true);
      }
    };
  });

  root.querySelector("#btnAddSource").onclick = () => {
    openModal("添加事件来源", `
      <div class="form-field">
        <label>来源编号 (小写字母/数字/-)</label>
        <input class="input" id="srcId" placeholder="例如：github" />
      </div>
      <div class="form-field">
        <label>显示名称</label>
        <input class="input" id="srcName" placeholder="例如：GitHub" />
      </div>
      <div class="form-field">
        <label>Webhook 适配器（可选，如 github）</label>
        <input class="input" id="srcAdapter" placeholder="留空表示通过本地 emit 发送" />
      </div>
      <div class="inline-row" style="justify-content:flex-end">
        <button class="btn btn-primary" id="btnSaveSource">校验并保存</button>
      </div>
    `, (body) => {
      body.querySelector("#btnSaveSource").onclick = async () => {
        const id = body.querySelector("#srcId").value.trim();
        const name = body.querySelector("#srcName").value.trim();
        const adapter = body.querySelector("#srcAdapter").value.trim();
        const cloned = structuredClone(store.rulesObj);
        cloned.sources[id] = { name, ...(adapter ? { adapter } : {}) };
        try {
          const text = JSON.stringify(cloned, null, 2);
          await api.saveRules(text);
          store.rulesText = text;
          store.rulesObj = cloned;
          toast(`已添加事件来源「${name}」`);
          closeModal();
          renderCurrentTab();
        } catch (err) {
          toast(err.message, true);
        }
      };
    });
  };
}

// ---------------------------------------------------------------------------
// 导航与全局事件绑定
// ---------------------------------------------------------------------------
function updateSidebarBadges() {
  const s = store.state;
  const pendingPill = document.getElementById("navPendingPill");
  const runningPill = document.getElementById("navRunningPill");
  const openCount = s?.cards?.length || 0;
  const runCount = s?.totals?.running || 0;

  pendingPill.textContent = openCount;
  pendingPill.hidden = openCount === 0;
  runningPill.textContent = runCount;
  runningPill.hidden = runCount === 0;
}

function updateConnectionUI(status) {
  const badge = document.getElementById("connBadge");
  const online = Boolean(status?.connected);
  badge.innerHTML = `
    <span class="status-dot ${online ? "online" : "offline"}"></span>
    <span>${online ? "已连接中台 (SSE 实时)" : `未连接：${esc(status?.error || "离线")}`}</span>
  `;
  if (status?.url) document.getElementById("hubUrlText").textContent = status.url;
}

function renderCurrentTab() {
  const root = document.getElementById("contentRoot");
  const meta = TAB_META[store.tab];
  document.getElementById("pageTitle").textContent = meta.title;
  document.getElementById("pageSub").textContent = meta.sub;
  updateSidebarBadges();

  if (store.tab === "overview") renderOverview(root);
  else if (store.tab === "decisions") renderDecisions(root);
  else if (store.tab === "rules") renderRules(root);
  else if (store.tab === "history") renderHistory(root);
  else if (store.tab === "config") renderConfig(root);
}

function switchTab(tab) {
  store.tab = tab;
  document.querySelectorAll(".nav-item").forEach((el) => {
    el.classList.toggle("active", el.dataset.tab === tab);
  });
  if (tab === "history" && !store.historyRule) {
    store.historyRuns = store.state?.runs || [];
    store.historyNextBefore = store.state?.nextBefore ?? null;
  }
  renderCurrentTab();
}

document.querySelectorAll(".nav-item").forEach((btn) => {
  btn.onclick = () => switchTab(btn.dataset.tab);
});

document.getElementById("btnCloseWhy").onclick = () => {
  document.getElementById("whyDrawer").hidden = true;
};
document.getElementById("whyDrawer").onclick = (e) => {
  if (e.target.id === "whyDrawer") e.target.hidden = true;
};
document.getElementById("btnCloseModal").onclick = closeModal;
document.getElementById("modalBackdrop").onclick = (e) => {
  if (e.target.id === "modalBackdrop") closeModal();
};

document.getElementById("btnRefresh").onclick = async () => {
  try {
    store.state = await api.getState();
    store.rulesText = "";
    renderCurrentTab();
    toast("已刷新");
  } catch (err) {
    toast(err.message, true);
  }
};

document.getElementById("btnTry").onclick = async () => {
  try {
    await api.triggerTry();
    toast("已发出 try.start 事件，Agent 开始试跑，稍后会自动弹出拍板卡片");
  } catch (err) {
    toast(err.message, true);
  }
};

document.getElementById("btnEmitModal").onclick = () => {
  openModal("发送测试事件 (emit)", `
    <div class="form-field">
      <label>事件类型 (type) *</label>
      <input class="input" id="evType" value="try.start" placeholder="例如：try.start 或 issues.opened" />
    </div>
    <div class="form-field">
      <label>主题对象 (subject)</label>
      <input class="input" id="evSubject" value="#manual-${Date.now().toString().slice(-4)}" />
    </div>
    <div class="form-field">
      <label>摘要 (summary)</label>
      <input class="input" id="evSummary" placeholder="可选" />
    </div>
    <div class="form-field">
      <label>详情 (detail)</label>
      <textarea class="textarea" id="evDetail" rows="3" placeholder="可选"></textarea>
    </div>
    <div class="inline-row" style="justify-content:flex-end">
      <button class="btn btn-primary" id="btnSendEvent">发送事件</button>
    </div>
  `, (body) => {
    body.querySelector("#btnSendEvent").onclick = async () => {
      const type = body.querySelector("#evType").value.trim();
      const subject = body.querySelector("#evSubject").value.trim();
      const summary = body.querySelector("#evSummary").value.trim();
      const detail = body.querySelector("#evDetail").value.trim();
      if (!type) return toast("请填写事件类型", true);
      try {
        const res = await api.emitEvent({
          id: `ui-${Date.now()}`,
          type,
          ...(subject && { subject }),
          ...(summary && { summary }),
          ...(detail && { detail }),
        });
        const routed = res.routed?.length ? `已路由给：${res.routed.join("、")}` : "已记录，但没有匹配到规则";
        toast(routed);
        closeModal();
      } catch (err) {
        toast(err.message, true);
      }
    };
  });
};

document.getElementById("popupToggle").onchange = (e) => {
  api.setPopupEnabled(e.target.checked);
};

// 订阅主进程推送
api.onStateUpdated((state) => {
  store.state = state;
  if (store.tab === "history" && !store.historyRule) {
    store.historyRuns = state.runs || [];
    store.historyNextBefore = state.nextBefore ?? null;
  }
  // 正在编辑原始 JSON 时不打断用户输入
  if (!(store.tab === "rules" && store.showRawRulesEditor)) {
    renderCurrentTab();
  } else {
    updateSidebarBadges();
  }
});

api.onConnectionStatus(updateConnectionUI);
api.onNavigateTab((tab) => switchTab(tab));

// 启动初始化
(async () => {
  store.meta = await api.getMeta();
  if (store.meta?.url) document.getElementById("hubUrlText").textContent = store.meta.url;
  document.getElementById("popupToggle").checked = store.meta?.popupEnabled !== false;
  updateConnectionUI(store.meta?.connection);
  try {
    store.state = await api.getState();
  } catch (err) {
    toast(`连接中台失败：${err.message}`, true);
  }
  renderCurrentTab();
})();
