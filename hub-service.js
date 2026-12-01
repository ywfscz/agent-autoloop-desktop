const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFile } = require("node:child_process");
const { promisify } = require("node:util");

const execFileAsync = promisify(execFile);

function getAutoloopHome() {
  return process.env.AGENT_AUTOLOOP_HOME
    ? path.resolve(process.env.AGENT_AUTOLOOP_HOME)
    : path.join(os.homedir(), ".agent-autoloop");
}

function getPaths() {
  const home = getAutoloopHome();
  return {
    home,
    configFile: path.join(home, "config.json"),
    rulesFile: path.join(home, "rules.json"),
    appDir: path.join(home, "app"),
    programFile: path.join(home, "app", "bin", "agent-autoloop.ts"),
    pluginsDir: path.join(home, "app", "plugins"),
  };
}

function readConfig() {
  const { configFile } = getPaths();
  if (!fs.existsSync(configFile)) {
    throw new Error(`未找到配置文件：${configFile}，请先运行 agent-autoloop init`);
  }
  return JSON.parse(fs.readFileSync(configFile, "utf8"));
}

async function hubRequest(method, endpoint, { body, keyKind = "owner", timeoutMs = 15000 } = {}) {
  const config = readConfig();
  const base = config.url.replace(/\/$/, "");
  const token = keyKind === "source" ? config.source?.key : config.owner;
  if (!token) throw new Error(`config.json 中缺少 ${keyKind} 密钥`);

  const headers = { authorization: `Bearer ${token}` };
  const init = {
    method,
    headers,
    signal: AbortSignal.timeout(timeoutMs),
  };
  if (body !== undefined) {
    headers["content-type"] = "application/json";
    init.body = JSON.stringify(body);
  }

  const res = await fetch(`${base}${endpoint}`, init);
  const text = await res.text();
  let data = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = { raw: text };
    }
  }
  if (!res.ok) {
    throw new Error(data?.error || `中台返回 HTTP ${res.status}`);
  }
  return data;
}

async function checkHealth() {
  const config = readConfig();
  const base = config.url.replace(/\/$/, "");
  const res = await fetch(`${base}/healthz`, { signal: AbortSignal.timeout(4000) });
  return res.json();
}

function readRulesRaw() {
  const { rulesFile } = getPaths();
  if (!fs.existsSync(rulesFile)) return "";
  return fs.readFileSync(rulesFile, "utf8");
}

async function validateRulesJson(jsonText) {
  JSON.parse(jsonText);
  const { programFile } = getPaths();
  if (!fs.existsSync(programFile)) return { ok: true };

  const tmpFile = path.join(os.tmpdir(), `autoloop-rules-check-${Date.now()}.json`);
  fs.writeFileSync(tmpFile, jsonText, "utf8");
  try {
    await execFileAsync("node", ["--disable-warning=ExperimentalWarning", programFile, "check", tmpFile], {
      timeout: 10000,
    });
    return { ok: true };
  } catch (err) {
    const msg = (err.stderr || err.stdout || err.message || "规则校验失败").trim();
    throw new Error(msg);
  } finally {
    fs.rmSync(tmpFile, { force: true });
  }
}

async function saveRulesRaw(jsonText) {
  await validateRulesJson(jsonText);
  const { rulesFile } = getPaths();
  const formatted = `${JSON.stringify(JSON.parse(jsonText), null, 2)}\n`;
  fs.writeFileSync(rulesFile, formatted, "utf8");
  return { ok: true, rulesFile };
}

async function runCliCommand(args, timeout = 20000) {
  const { programFile } = getPaths();
  if (!fs.existsSync(programFile)) throw new Error(`未找到程序：${programFile}`);
  try {
    const { stdout, stderr } = await execFileAsync(
      "node",
      ["--disable-warning=ExperimentalWarning", programFile, ...args],
      { timeout },
    );
    return { ok: true, output: (stdout || stderr || "").trim() };
  } catch (err) {
    return {
      ok: false,
      output: ((err.stdout || "") + "\n" + (err.stderr || err.message || "")).trim(),
    };
  }
}

function listBuiltinPlugins() {
  const { pluginsDir } = getPaths();
  if (!fs.existsSync(pluginsDir)) return [];
  const categories = fs.readdirSync(pluginsDir, { withFileTypes: true }).filter((d) => d.isDirectory());
  const result = [];
  for (const cat of categories) {
    const catPath = path.join(pluginsDir, cat.name);
    const items = fs.readdirSync(catPath).filter((f) => !f.startsWith("."));
    result.push({ category: cat.name, items });
  }
  return result;
}

/**
 * 将 /v1/runs/:id/why 返回的原始 facts 转成结构化时间线条目，方便 UI 渲染。
 */
function parseWhyTimeline(runId, facts) {
  const items = [];
  const allChanges = facts.flatMap((fact) => fact.changes || []);
  const relations = new Map();
  for (const { table, key, row } of allChanges) {
    if (table !== "run_events") continue;
    if (row) relations.set(key, row);
    else relations.delete(key);
  }
  const ownRelations = [...relations.values()].filter((r) => r.run_id === runId);
  const eventIds = new Set(ownRelations.map((r) => r.event_id));
  const runs = allChanges.filter(({ table, row }) => table === "runs" && row?.id === runId).map(({ row }) => row);
  const versions = new Set(runs.map((r) => r.rules_version));
  const rulesAt = new Map();
  for (const fact of facts) {
    if (fact.type !== "rules") continue;
    const cfg = (fact.changes || []).find(({ table, key }) => table === "config" && key === "rules");
    if (cfg?.row?.value) rulesAt.set(fact.seq, cfg.row.value);
  }

  const previous = new Map();
  const started = new Set();
  const push = (at, kind, title, detail = "") => items.push({ at, kind, title, detail });

  for (const fact of facts) {
    if (fact.type === "rules" && versions.has(fact.seq)) {
      push(fact.at, "meta", `规则版本 #${fact.seq}`);
    }
    const changes = new Map((fact.changes || []).map((c) => [`${c.table}:${c.key}`, c]));
    const receipt = fact.type === "finish" && Boolean(changes.get(`runs:${runId}`)?.row);

    for (const [changed, { table, key, row }] of changes) {
      const before = previous.get(changed);
      if (table === "events" && row && !before && eventIds.has(row.id)) {
        push(
          row.received_at,
          "event",
          `触发事件：${row.type}`,
          `来源 ${row.source} · 对象 ${row.subject || "无"}${row.summary ? ` · ${row.summary}` : ""}`,
        );
      }
      if (fact.type === "replayRule" && table === "run_events" && row?.run_id === runId) {
        const ev = previous.get(`events:${row.event_id}`);
        push(fact.at, "event", "本人补跑暂停期间跳过的事件", ev ? `${ev.source} / ${ev.type} / ${ev.subject || ""}` : "");
      }
      if (table === "runs" && row?.id === runId) {
        if (row.claimed_at && row.claimed_at !== before?.claimed_at) {
          const agent = rulesAt.get(row.rules_version)?.agents?.[row.agent];
          push(
            row.claimed_at,
            "claim",
            `领取任务（${agent?.name || row.agent}）`,
            agent?.worker ? `Worker: ${agent.worker}` : "",
          );
        }
        if (fact.type === "started" && !started.has(row.issued)) {
          push(fact.at, "start", "Agent 开始处理");
          started.add(row.issued);
        }
        if (row.link && row.link !== before?.link) {
          push(fact.at, "meta", "会话链接", row.link);
        }
        if (row.finished_at && row.finished_at !== before?.finished_at) {
          const text =
            row.summary ||
            (row.error !== before?.error && row.error) ||
            (row.state === "cancelled" ? "已停止" : "没有填写结论");
          push(row.finished_at, row.error ? "error" : "done", `结束（${row.state}）`, text);
        }
        if (receipt && row.state === "queued" && row.attempts !== before?.attempts) {
          push(fact.at, "warn", "本次未完成，等待重试", `${row.error || ""} · 下次重试 ${row.not_before || ""}`);
        }
      }
      if (table === "cards" && row) {
        const own = row.run_id === runId;
        if (!before && own && (!row.fyi || String(row.key || "").startsWith("thread:"))) {
          const opts = JSON.parse(row.options || "[]");
          push(
            row.created_at,
            "card",
            `${row.kind === "ask" ? "发起拍板" : "发出通知"}：${row.title}`,
            `${row.text || ""}${opts.length ? `\n选项：${opts.join(" / ")}` : ""}`.trim(),
          );
        }
        if (row.decided_at && row.decided_at !== before?.decided_at && (own || eventIds.has(row.answer_event))) {
          const opts = JSON.parse(row.options || "[]");
          const ans = row.answer ?? opts[row.choice] ?? "";
          push(row.decided_at, "answer", `${row.by || "本人"}回答「${row.title}」`, ans);
        }
        if (row.state === "closed" && before?.state !== "closed" && (receipt || own) && !row.fyi) {
          push(row.closed_at, "done", `卡片结案：${row.title}`, row.result || "");
        }
      }
      if (receipt && table === "timers" && (row || before?.event_id == null)) {
        push(
          fact.at,
          "timer",
          row ? `安排定时复查：${row.about || row.key}` : `取消复查：${before?.key ?? key}`,
          row?.at ? `计划时间：${row.at}` : "",
        );
      }
      if (receipt && table === "events" && row && !before && !eventIds.has(row.id)) {
        push(fact.at, "event", `发出后续事件：${row.type}`, `来源 ${row.source} · 对象 ${row.subject || "无"}`);
      }

      if (row) previous.set(changed, row);
      else previous.delete(changed);
    }
  }

  return {
    runId,
    rule: runs.at(-1)?.rule || "",
    agent: runs.at(-1)?.agent || "",
    state: runs.at(-1)?.state || "",
    usage: runs.at(-1)?.usage ? JSON.parse(runs.at(-1).usage) : null,
    items,
    rawFacts: facts,
  };
}

/**
 * 订阅 /v1/stream SSE，在主进程维持长连接并在有新事实时回调。
 */
function startEventStream(onUpdate, onStatus) {
  let stopped = false;
  let controller = null;
  let lastSeq = 0;

  async function loop() {
    while (!stopped) {
      try {
        const config = readConfig();
        const base = config.url.replace(/\/$/, "");
        controller = new AbortController();
        const res = await fetch(`${base}/v1/stream?after=${lastSeq}`, {
          headers: { authorization: `Bearer ${config.owner}` },
          signal: controller.signal,
        });
        if (!res.ok || !res.body) throw new Error(`SSE HTTP ${res.status}`);
        onStatus?.({ connected: true, url: config.url });

        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";

        while (!stopped) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const frames = buffer.split("\n\n");
          buffer = frames.pop() || "";
          for (const frame of frames) {
            if (!frame.trim() || frame.startsWith(":")) continue;
            const idLine = frame.split("\n").find((l) => l.startsWith("id:"));
            if (idLine) {
              const seq = Number(idLine.slice(3).trim());
              if (Number.isFinite(seq) && seq > lastSeq) lastSeq = seq;
            }
            onUpdate?.(lastSeq);
          }
        }
      } catch (err) {
        if (stopped) break;
        onStatus?.({ connected: false, error: err.message });
      }
      if (!stopped) await new Promise((r) => setTimeout(r, 3000));
    }
  }

  loop();
  return () => {
    stopped = true;
    controller?.abort();
  };
}

module.exports = {
  getPaths,
  readConfig,
  hubRequest,
  checkHealth,
  readRulesRaw,
  validateRulesJson,
  saveRulesRaw,
  runCliCommand,
  listBuiltinPlugins,
  parseWhyTimeline,
  startEventStream,
};
