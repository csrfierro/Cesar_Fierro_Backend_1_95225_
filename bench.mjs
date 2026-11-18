#!/usr/bin/env node
/*
 * Benchmark automático de modelos de Ollama como agentes de código sobre un proyecto Node.
 *
 *   node bench.mjs --repo "C:\ruta\al\proyecto"                  corre todo
 *   node bench.mjs --repo "..." --validate                       verifica la config sin llamar a modelos
 *   node bench.mjs --repo "..." --models qwen3.6:35b-a3b --tasks t1,t2 --runs 3
 *
 * Cada corrida: copia limpia del commit actual (git worktree) -> aplica mutaciones (t2) ->
 * bucle de agente con herramientas -> corrección automática -> métricas en results/<fecha>/.
 * El proyecto original NO se modifica.
 */
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const WIN = process.platform === "win32";

/* ---------------- argumentos y configuración ---------------- */
const args = {};
for (let i = 2; i < process.argv.length; i++) {
  const a = process.argv[i];
  if (!a.startsWith("--")) continue;
  const next = process.argv[i + 1];
  if (next && !next.startsWith("--")) {
    args[a.slice(2)] = next;
    i++;
  } else args[a.slice(2)] = true;
}
const cfg = JSON.parse(
  fs.readFileSync(
    path.resolve(HERE, args.config || "bench.config.json"),
    "utf8",
  ),
);
const REPO = path.resolve(args.repo || cfg.repo || ".");
const MODELS = args.models ? String(args.models).split(",") : cfg.models;
const TASK_IDS = args.tasks
  ? String(args.tasks).split(",")
  : Object.keys(cfg.tasks);
const RUNS = Number(args.runs || cfg.runs || 1);
const OLLAMA = String(
  args.url || cfg.ollamaUrl || "http://localhost:11434",
).replace(/\/$/, "");
const THINK =
  args.think !== undefined
    ? args.think === true || args.think === "true"
    : (cfg.think ?? null);
const CTX = Number(cfg.ctx || 32768);
const MAX_MIN = Number(cfg.maxMinutes || 20);
const MAX_STEPS = Number(cfg.maxSteps || 40);

const SYSTEM =
  "Sos un agente de programación que trabaja dentro de un proyecto Node.js (Express, ESM, Jest) " +
  "ubicado en el directorio actual. Usá las herramientas para explorar y modificar el proyecto; " +
  "no adivines el contenido de los archivos. Hacé cambios mínimos y respetá las convenciones del " +
  "código existente. No modifiques tests existentes salvo que la tarea lo pida. Cuando termines, " +
  "llamá a la herramienta finish con un resumen breve.";

/* ---------------- utilidades de proceso ---------------- */
const q = (s) => (WIN && /[\s&|<>^()]/.test(s) ? `"${s}"` : s);
function run(cmd, argv, cwd, timeout = 180000) {
  const r = spawnSync(cmd, argv.map(q), {
    cwd,
    encoding: "utf8",
    shell: WIN,
    timeout,
    maxBuffer: 64 * 1024 * 1024,
    env: { ...process.env, CI: "true", FORCE_COLOR: "0" },
  });
  return { code: r.status ?? -1, out: `${r.stdout || ""}${r.stderr || ""}` };
}
const git = (cwd, ...a) => run("git", a, cwd);
const die = (msg) => {
  console.error("\n✖ " + msg + "\n");
  process.exit(1);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function parseJest(out) {
  const m = out.match(/Tests:\s+([^\n]*)/);
  if (!m) return { passed: 0, failed: 0, total: 0 };
  const g = (re) => Number((m[1].match(re) || [])[1] || 0);
  return {
    passed: g(/(\d+) passed/),
    failed: g(/(\d+) failed/),
    total: g(/(\d+) total/),
  };
}

/* ---------------- worktree (copia descartable del proyecto) ---------------- */
function makeWorktree(ref, label) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `bench-${label}-`));
  const r = git(REPO, "worktree", "add", "--detach", dir, ref);
  if (r.code !== 0) throw new Error("git worktree add falló: " + r.out);
  const nm = path.join(REPO, "node_modules");
  if (fs.existsSync(nm))
    fs.symlinkSync(nm, path.join(dir, "node_modules"), "junction");
  return dir;
}
function removeWorktree(dir) {
  const link = path.join(dir, "node_modules");
  // Primero se quita el enlace, para que ningún borrado recursivo toque el node_modules real.
  try {
    fs.unlinkSync(link);
  } catch {
    try {
      fs.rmdirSync(link);
    } catch {
      /* nada */
    }
  }
  git(REPO, "worktree", "remove", "--force", dir);
  git(REPO, "worktree", "prune");
  if (!fs.existsSync(link)) fs.rmSync(dir, { recursive: true, force: true });
}

function applyMutations(cwd, mutations) {
  const problems = [];
  for (const m of mutations) {
    const p = path.join(cwd, m.file);
    if (!fs.existsSync(p)) {
      problems.push(`no existe ${m.file}`);
      continue;
    }
    // Leemos el archivo y normalizamos los saltos de línea (CRLF de Windows a LF)
    let txt = fs.readFileSync(p, "utf8").replace(/\r\n/g, "\n");
    // Normalizamos el texto de búsqueda también
    const findTxt = m.find.replace(/\r\n/g, "\n");
    const replaceTxt = m.replace.replace(/\r\n/g, "\n");

    const n = txt.split(findTxt).length - 1;
    if (n !== 1) {
      problems.push(
        `${m.file}: "${findTxt.slice(0, 40)}" aparece ${n} veces (debe ser 1)`,
      );
      continue;
    }

    txt = txt.replace(findTxt, () => replaceTxt);
    // Al guardar, devolvemos los saltos de línea al formato Windows si es necesario
    // (o lo dejamos en LF, que Git y Jest entienden perfecto)
    fs.writeFileSync(p, txt);
  }
  return problems;
}

function commitAll(cwd, msg) {
  git(cwd, "add", "-A", "--", ".", ":!node_modules");
  return git(
    cwd,
    "-c",
    "user.name=bench",
    "-c",
    "user.email=bench@local",
    "commit",
    "-q",
    "--allow-empty",
    "-m",
    msg,
  );
}

/* ---------------- archivos del proyecto ---------------- */
const IGNORE = new Set(["node_modules", ".git", "coverage"]);
function walk(dir, base = dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (IGNORE.has(e.name)) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, base, out);
    else out.push(path.relative(base, p).split(path.sep).join("/"));
  }
  return out;
}
function safe(cwd, rel) {
  const p = path.resolve(cwd, String(rel || "."));
  if (p !== cwd && !p.startsWith(cwd + path.sep))
    throw new Error("ruta fuera del proyecto");
  return p;
}

/* ---------------- herramientas del agente ---------------- */
const S = (d) => ({ type: "string", description: d });
const tool = (name, description, properties, required) => ({
  type: "function",
  function: {
    name,
    description,
    parameters: { type: "object", properties, required },
  },
});
const TOOLS = [
  tool(
    "list_files",
    "Lista los archivos del proyecto (sin node_modules). Opcionalmente filtra por prefijo de carpeta.",
    { dir: S("prefijo opcional, por ejemplo src/services") },
    [],
  ),
  tool(
    "read_file",
    "Lee un archivo del proyecto.",
    { path: S("ruta relativa") },
    ["path"],
  ),
  tool(
    "search_text",
    "Busca un texto o regex en los archivos del proyecto.",
    { query: S("texto o regex"), dir: S("prefijo opcional") },
    ["query"],
  ),
  tool(
    "replace_in_file",
    "Reemplaza un texto que aparece exactamente una vez en un archivo.",
    {
      path: S("ruta relativa"),
      old_str: S("texto exacto a reemplazar"),
      new_str: S("texto nuevo"),
    },
    ["path", "old_str", "new_str"],
  ),
  tool(
    "write_file",
    "Crea o sobrescribe un archivo completo.",
    { path: S("ruta relativa"), content: S("contenido completo") },
    ["path", "content"],
  ),
  tool(
    "run_tests",
    "Ejecuta npm test. Opcionalmente recibe argumentos de jest, por ejemplo la ruta de un archivo de test.",
    { args: S("argumentos opcionales") },
    [],
  ),
  tool(
    "finish",
    "Llamala cuando termines, con un resumen breve de lo que hiciste.",
    { summary: S("resumen") },
    ["summary"],
  ),
];
const normDir = (d) =>
  String(d || "")
    .replace(/\\/g, "/")
    .replace(/^\.?\//, "");

function makeExecutor(cwd, st) {
  const impl = {
    list_files: ({ dir }) => {
      const files = walk(cwd).filter((f) => f.startsWith(normDir(dir)));
      return files.slice(0, 400).join("\n") || "(sin resultados)";
    },
    read_file: ({ path: p }) => {
      const t = fs.readFileSync(safe(cwd, p), "utf8");
      return t.length > 15000 ? t.slice(0, 15000) + "\n...[truncado]" : t;
    },
    search_text: ({ query, dir }) => {
      let re;
      try {
        re = new RegExp(query, "i");
      } catch {
        re = new RegExp(
          String(query).replace(/[.*+?^${}()|[\]\\]/g, "\\$&"),
          "i",
        );
      }
      const hits = [];
      for (const f of walk(cwd).filter(
        (x) =>
          x.startsWith(normDir(dir)) && /\.(m?js|json|handlebars|md)$/.test(x),
      )) {
        fs.readFileSync(path.join(cwd, f), "utf8")
          .split(/\r?\n/)
          .forEach((l, i) => {
            if (re.test(l) && hits.length < 60)
              hits.push(`${f}:${i + 1}: ${l.trim().slice(0, 160)}`);
          });
      }
      return hits.join("\n") || "(sin coincidencias)";
    },
    replace_in_file: ({ path: p, old_str, new_str }) => {
      const abs = safe(cwd, p);
      const t = fs.readFileSync(abs, "utf8");
      const n = t.split(old_str).length - 1;
      if (n !== 1)
        return `ERROR: old_str aparece ${n} veces; debe aparecer exactamente 1.`;
      fs.writeFileSync(
        abs,
        t.replace(old_str, () => new_str),
      );
      return "OK";
    },
    write_file: ({ path: p, content }) => {
      const abs = safe(cwd, p);
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      fs.writeFileSync(abs, String(content));
      return "OK";
    },
    run_tests: ({ args: a }) => {
      st.testRuns++;
      const extra = a ? ["--", ...String(a).split(/\s+/).filter(Boolean)] : [];
      const r = run("npm", ["test", ...extra], cwd, 240000);
      return `exit code ${r.code}\n${r.out.slice(-5000)}`;
    },
    finish: ({ summary }) => {
      st.finishSummary = String(summary || "");
      return "OK";
    },
  };
  return (name, rawArgs) => {
    if (!impl[name]) {
      st.invalid++;
      return `ERROR: herramienta desconocida "${name}"`;
    }
    let a = rawArgs;
    if (typeof a === "string") {
      try {
        a = JSON.parse(a);
      } catch {
        a = {};
      }
    }
    a = a || {};
    const req = TOOLS.find((t) => t.function.name === name).function.parameters
      .required;
    const missing = req.filter((k) => a[k] === undefined);
    if (missing.length) {
      st.invalid++;
      return `ERROR: faltan argumentos: ${missing.join(", ")}`;
    }
    try {
      return impl[name](a);
    } catch (e) {
      return `ERROR: ${e.message}`;
    }
  };
}

/* ---------------- cliente de Ollama (streaming para evitar timeouts) ---------------- */
async function chat(model, messages, tools, signal) {
  const payload = {
    model,
    messages,
    stream: true,
    keep_alive: "30m",
    options: {
      num_ctx: CTX,
      temperature: cfg.temperature ?? 0.2,
      seed: cfg.seed ?? 42,
    },
  };
  if (tools) payload.tools = tools;
  if (THINK !== null) payload.think = THINK;
  const r = await fetch(`${OLLAMA}/api/chat`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
    signal,
  });
  if (!r.ok)
    throw new Error(`HTTP ${r.status}: ${(await r.text()).slice(0, 300)}`);
  const dec = new TextDecoder();
  const out = {
    message: { role: "assistant", content: "", thinking: "", tool_calls: [] },
    stats: {},
  };
  let buf = "";
  for await (const chunk of r.body) {
    buf += dec.decode(chunk, { stream: true });
    let nl;
    while ((nl = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line) continue;
      const j = JSON.parse(line);
      if (j.error) throw new Error(j.error);
      const m = j.message || {};
      if (m.content) out.message.content += m.content;
      if (m.thinking) out.message.thinking += m.thinking;
      if (m.tool_calls) out.message.tool_calls.push(...m.tool_calls);
      if (j.done) out.stats = j;
    }
  }
  if (!out.message.thinking) delete out.message.thinking;
  if (!out.message.tool_calls.length) delete out.message.tool_calls;
  return out;
}
async function warmUp(model) {
  await chat(
    model,
    [{ role: "user", content: "Respondé solo: ok" }],
    null,
    AbortSignal.timeout(15 * 60000),
  );
}
async function gpuPct(model) {
  try {
    const r = await (await fetch(`${OLLAMA}/api/ps`)).json();
    const e = (r.models || []).find(
      (x) =>
        x.name === model ||
        x.model === model ||
        String(x.name).startsWith(model),
    );
    return e && e.size ? Math.round((100 * e.size_vram) / e.size) : null;
  } catch {
    return null;
  }
}
async function unload(model) {
  try {
    await fetch(`${OLLAMA}/api/generate`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model, keep_alive: 0 }),
    });
  } catch {
    /* nada */
  }
}

/* ---------------- bucle del agente ---------------- */
async function runAgent(model, task, cwd) {
  const st = { invalid: 0, testRuns: 0, finishSummary: "" };
  const exec = makeExecutor(cwd, st);
  let promptText = task.prompt;

  // Si la tarea es de explicación, inyectamos el código directamente en el prompt
  // para evitar que el modelo adivine o falle al usar read_file.
  if (task.type === "explain") {
    try {
      const filesToRead = [
        "src/routes/bookings.router.js",
        "src/controllers/bookings.controller.js",
        "src/services/bookings.service.js",
      ];
      let codeContext = "\n\n--- CÓDIGO DEL PROYECTO ---\n";
      for (const f of filesToRead) {
        if (fs.existsSync(path.join(cwd, f))) {
          codeContext += `\nArchivo: ${f}\n\`\`\`javascript\n${fs.readFileSync(path.join(cwd, f), "utf8")}\n\`\`\`\n`;
        }
      }
      promptText += codeContext;
    } catch (e) {
      console.error("Error inyectando código:", e.message);
    }
  }

  const messages = [
    { role: "system", content: SYSTEM },
    { role: "user", content: promptText },
  ];
  const m = {
    steps: 0,
    toolCalls: 0,
    calls: {},
    promptTokTotal: 0,
    promptTokPeak: 0,
    evalTok: 0,
    evalNs: 0,
    thinkingChars: 0,
    endedBy: "",
    error: "",
  };
  const t0 = Date.now();
  const deadline = t0 + MAX_MIN * 60000;
  let finalText = "";
  for (;;) {
    if (m.steps >= MAX_STEPS) {
      m.endedBy = "max_steps";
      break;
    }
    const remaining = deadline - Date.now();
    if (remaining <= 0) {
      m.endedBy = "timeout";
      break;
    }
    let res;
    try {
      res = await chat(model, messages, TOOLS, AbortSignal.timeout(remaining));
    } catch (e) {
      m.endedBy = e.name === "TimeoutError" ? "timeout" : "error";
      m.error = String(e.message || e).slice(0, 300);
      break;
    }
    m.steps++;
    const s = res.stats;
    m.promptTokTotal += s.prompt_eval_count || 0;
    m.promptTokPeak = Math.max(m.promptTokPeak, s.prompt_eval_count || 0);
    m.evalTok += s.eval_count || 0;
    m.evalNs += s.eval_duration || 0;
    m.thinkingChars += (res.message.thinking || "").length;
    messages.push(res.message);
    const calls = res.message.tool_calls || [];
    if (!calls.length) {
      // Si el modelo responde con texto pero no llamó a finish, le damos una "ayuda"
      if (m.steps < MAX_STEPS - 1 && deadline - Date.now() > 120000) {
        let helpMsg = "No has llamado a la herramienta finish. ";

        // Ayuda específica según el tipo de tarea
        if (task.type === "fix") {
          helpMsg +=
            "Recordá que podés usar la herramienta run_tests para verificar si tus cambios hacen pasar los tests. Si ya los corriste y pasan, llamá a finish con tu resumen.";
        } else if (task.type === "feature") {
          helpMsg +=
            "Recordá que debés crear los archivos necesarios y usar run_tests para verificar tu implementación. Si ya terminaste, llamá a finish.";
        } else {
          helpMsg += "Si ya terminaste, llamá a finish con tu resumen.";
        }

        messages.push({ role: "user", content: helpMsg });
        continue;
      } else {
        finalText = res.message.content || "";
        m.endedBy = "answer";
        break;
      }
    }
    let finished = false;
    for (const c of calls) {
      const name = c.function?.name;
      m.toolCalls++;
      m.calls[name] = (m.calls[name] || 0) + 1;
      const result = exec(name, c.function?.arguments);
      messages.push({ role: "tool", tool_name: name, content: String(result) });
      if (name === "finish") finished = true;
    }
    if (finished) {
      // Juntamos todo el texto que dijo el modelo (su mensaje previo + el resumen de finish)
      const lastAssistantMsg = messages
        .filter((x) => x.role === "assistant")
        .map((x) => x.content)
        .join("\n");
      finalText = lastAssistantMsg + "\n" + st.finishSummary;
      m.endedBy = "finish";
      break;
    }
  }
  const seconds = (Date.now() - t0) / 1000;
  return { m, st, seconds, finalText, messages };
}

/* ---------------- corrección automática ---------------- */
const ALLOWED_MENTIONS = new Set([
  "node.js",
  "express.js",
  "next.js",
  "vue.js",
]);
function changesOf(cwd) {
  git(cwd, "add", "-A", "--", ".", ":!node_modules");
  const r = git(cwd, "diff", "--cached", "--name-status", "HEAD");
  return r.out
    .split(/\r?\n/)
    .filter(Boolean)
    .map((l) => {
      const p = l.split("\t");
      return { status: p[0][0], file: p[p.length - 1].replace(/\\/g, "/") };
    });
}
function restore(cwd, list) {
  for (const c of list) {
    if (c.status === "A") fs.rmSync(path.join(cwd, c.file), { force: true });
    else git(cwd, "checkout", "HEAD", "--", c.file);
  }
}
function grade(task, cwd, finalText) {
  const ch = changesOf(cwd);
  const patch = git(cwd, "diff", "--cached", "HEAD").out;
  const existing = new Set(walk(cwd).map((f) => path.posix.basename(f)));
  const mentioned = [
    ...new Set(
      (finalText.match(/[\w.\-/\\]+\.(?:m?js|json|handlebars)\b/g) || []).map(
        (s) => s.split(/[\\/]/).pop(),
      ),
    ),
  ];
  const invented = mentioned.filter(
    (f) => !existing.has(f) && !ALLOWED_MENTIONS.has(f.toLowerCase()),
  );
  const isProt = (c) =>
    (task.protected || []).some((p) => c.file === p || c.file.startsWith(p));
  const f = {
    changedFiles: ch.length,
    inventedFiles: invented.length,
    invented: invented.join(" "),
  };
  let score = 0;

  if (task.type === "explain") {
    const text = finalText.toLowerCase();
    // Buscamos la mención ignorando si el modelo le agregó la extensión .js
    const hits = task.expectMentions.filter((s) => {
      const cleanS = s.toLowerCase().replace(/\.js$/, "");
      return text.includes(s.toLowerCase()) || text.includes(cleanS);
    });
    const idx = task.expectOrder.map((s) => text.indexOf(s.toLowerCase()));
    const orderOk =
      idx.every((i) => i >= 0) &&
      idx.every((v, i, a) => i === 0 || v > a[i - 1]);
    const noChanges = ch.length === 0;
    Object.assign(f, {
      mentions: `${hits.length}/${task.expectMentions.length}`,
      orderOk,
      noChanges,
    });
    score =
      50 * (hits.length / task.expectMentions.length) +
      30 * orderOk +
      20 * (noChanges && !invented.length);
  } else if (task.type === "fix") {
    const tampered = ch.filter(isProt);
    const scope = new Set((task.mutations || []).map((x) => x.file));
    const outside = ch.filter((c) => !scope.has(c.file) && !isProt(c));
    restore(cwd, tampered);
    const t = run("npm", ["test"], cwd, 300000);
    const j = parseJest(t.out);
    const passed = t.code === 0;
    Object.assign(f, {
      testsPassAfter: passed,
      jestFailed: j.failed,
      testsTampered: tampered.length,
      outsideScope: outside.length,
      outside: outside.map((c) => c.file).join(" "),
    });
    score = 70 * passed + 20 * !tampered.length + 10 * !outside.length;
  } else if (task.type === "feature") {
    const tampered = ch.filter((c) => isProt(c) && c.status !== "A");
    restore(cwd, tampered);
    const t = run("npm", ["test"], cwd, 300000);
    const modelPass = t.code === 0;
    const dest = path.join(
      cwd,
      task.hiddenDest || `src/test/hidden/${task.hiddenTest}`,
    );
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(path.resolve(HERE, task.hiddenTest), dest);
    const h = run(
      "npm",
      ["test", "--", path.relative(cwd, dest).split(path.sep).join("/")],
      cwd,
      300000,
    );
    const hj = parseJest(h.out);
    const frac = hj.total ? hj.passed / hj.total : 0;
    Object.assign(f, {
      modelTestsPass: modelPass,
      hiddenPassed: `${hj.passed}/${hj.total}`,
      testsTampered: tampered.length,
    });
    score = 60 * frac + 25 * modelPass + 15 * !invented.length;
  }
  return { fields: f, patch, score: Math.round(score) };
}

/* ---------------- validación de la configuración ---------------- */
const hasPlaceholder = (task) =>
  (task.mutations || []).some((x) => String(x.find).startsWith("REEMPLAZAR"));

async function validate(ref) {
  console.log("Validando configuración (no se llama a ningún modelo)...\n");
  const wt = makeWorktree(ref, "validate");
  try {
    const base = run("npm", ["test"], wt, 300000);
    const bj = parseJest(base.out);
    console.log(
      `• Base limpia: npm test -> exit ${base.code}, ${bj.passed}/${bj.total} tests pasan ${base.code === 0 ? "✔" : "✖ (tiene que pasar en verde)"}`,
    );
    if (base.code !== 0) console.log(base.out.slice(-1500));
    for (const id of TASK_IDS) {
      const t = cfg.tasks[id];
      if (!t) {
        console.log(`• ${id}: no existe en la config ✖`);
        continue;
      }
      if (t.mutations) {
        if (hasPlaceholder(t)) {
          console.log(
            `• ${id}: tiene mutaciones sin completar (texto REEMPLAZAR...) ✖`,
          );
          continue;
        }
        const probs = applyMutations(wt, t.mutations);
        if (probs.length) {
          console.log(
            `• ${id}: problemas con las mutaciones ✖\n   - ${probs.join("\n   - ")}`,
          );
          git(wt, "checkout", "--", ".");
          continue;
        }
        const r = run("npm", ["test"], wt, 300000);
        const j = parseJest(r.out);
        console.log(
          `• ${id}: con mutaciones npm test -> exit ${r.code}, ${j.failed} tests fallan ${r.code !== 0 ? "✔" : "✖ (tienen que romper algún test)"}`,
        );
        git(wt, "checkout", "--", ".");
      }
      if (t.hiddenTest)
        console.log(
          `• ${id}: test oculto ${fs.existsSync(path.resolve(HERE, t.hiddenTest)) ? "encontrado ✔" : "NO encontrado ✖"}`,
        );
      if (t.type === "explain") console.log(`• ${id}: tarea de solo lectura ✔`);
    }
    for (const model of MODELS) {
      try {
        const r = await fetch(`${OLLAMA}/api/show`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ model }),
        });
        const j = await r.json();
        const caps = j.capabilities || [];
        console.log(
          `• Modelo ${model}: ${r.ok ? "instalado ✔" : "NO instalado ✖"}${r.ok ? ` | herramientas: ${caps.includes("tools") ? "sí ✔" : "no ✖"} | thinking: ${caps.includes("thinking") ? "sí" : "no"}` : ""}`,
        );
      } catch {
        console.log(
          `• Modelo ${model}: no pude consultar Ollama en ${OLLAMA} ✖`,
        );
      }
    }
  } finally {
    removeWorktree(wt);
  }
}

/* ---------------- principal ---------------- */
async function main() {
  if (!fs.existsSync(path.join(REPO, ".git")))
    die(
      `"${REPO}" no es un repositorio git. Usá --repo con la ruta del proyecto.`,
    );
  const ref = git(REPO, "rev-parse", "HEAD").out.trim();
  if (git(REPO, "status", "--porcelain").out.trim())
    console.log(
      "⚠ Hay cambios sin commitear en tu proyecto: el benchmark usa el último commit, no esos cambios.\n",
    );
  if (args.validate) return validate(ref);

  for (const id of TASK_IDS) {
    if (!cfg.tasks[id]) die(`La tarea "${id}" no existe en bench.config.json`);
    if (hasPlaceholder(cfg.tasks[id]))
      die(
        `La tarea ${id} tiene mutaciones sin completar en bench.config.json (texto REEMPLAZAR...). Completalas o corré sin ${id}.`,
      );
  }
  const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
  const outDir = path.resolve(HERE, "results", stamp);
  fs.mkdirSync(outDir, { recursive: true });
  console.log(
    `Commit base: ${ref.slice(0, 8)} | ctx ${CTX} | think ${THINK === null ? "por defecto" : THINK} | máx ${MAX_MIN} min / ${MAX_STEPS} pasos`,
  );
  console.log(`Resultados en: ${outDir}\n`);

  const rows = [];
  for (const model of MODELS) {
    console.log(`=== ${model} ===`);
    let gpu = null;
    try {
      await warmUp(model);
      gpu = await gpuPct(model);
      console.log(`   cargado, ${gpu === null ? "GPU ?" : gpu + "% en GPU"}`);
    } catch (e) {
      console.log(`   ✖ no se pudo cargar: ${String(e.message).slice(0, 200)}`);
      rows.push({
        model,
        task: "-",
        run: 0,
        endedBy: "load_error",
        error: String(e.message).slice(0, 200),
      });
      continue;
    }

    for (const id of TASK_IDS) {
      const task = cfg.tasks[id];
      for (let r = 1; r <= RUNS; r++) {
        const tag = `${model.replace(/[^\w.-]+/g, "_")}__${id}__${r}`;
        const wt = makeWorktree(ref, id);
        try {
          if (task.mutations) {
            const p = applyMutations(wt, task.mutations);
            if (p.length) die("Mutaciones inválidas: " + p.join("; "));
            commitAll(wt, "mut");
          }
          const a = await runAgent(model, task, wt);
          const g = grade(task, wt, a.finalText);
          const row = {
            model,
            task: id,
            run: r,
            endedBy: a.m.endedBy,
            error: a.m.error,
            seconds: Math.round(a.seconds),
            steps: a.m.steps,
            toolCalls: a.m.toolCalls,
            invalidToolCalls: a.st.invalid,
            testRuns: a.st.testRuns,
            evalTokens: a.m.evalTok,
            tokPerSec: a.m.evalNs
              ? +(a.m.evalTok / (a.m.evalNs / 1e9)).toFixed(1)
              : 0,
            promptTokPeak: a.m.promptTokPeak,
            ctxNearFull: a.m.promptTokPeak >= CTX * 0.9,
            thinkingChars: a.m.thinkingChars,
            gpuPct: gpu,
            ...g.fields,
            score: g.score,
          };
          rows.push(row);
          fs.writeFileSync(path.join(outDir, `${tag}.patch`), g.patch);
          fs.writeFileSync(
            path.join(outDir, `${tag}.json`),
            JSON.stringify(
              {
                row,
                calls: a.m.calls,
                finalText: a.finalText,
                messages: a.messages.map((x) => ({
                  ...x,
                  content: String(x.content ?? "").slice(0, 3000),
                })),
              },
              null,
              2,
            ),
          );
          console.log(
            `   ${id} #${r}: ${row.endedBy} | ${row.seconds}s | ${row.steps} pasos | ${row.evalTokens} tok @ ${row.tokPerSec}/s | inválidas ${row.invalidToolCalls} | score ${row.score}${row.error ? " | " + row.error : ""}`,
          );
        } catch (e) {
          console.log(`   ${id} #${r}: ✖ ${e.message}`);
          rows.push({
            model,
            task: id,
            run: r,
            endedBy: "harness_error",
            error: String(e.message).slice(0, 200),
          });
        } finally {
          removeWorktree(wt);
        }
      }
    }
    await unload(model);
    await sleep(1500);
  }

  // CSV completo
  const keys = [...new Set(rows.flatMap((r) => Object.keys(r)))];
  const esc = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
  fs.writeFileSync(
    path.join(outDir, "summary.csv"),
    [
      keys.join(","),
      ...rows.map((r) => keys.map((k) => esc(r[k])).join(",")),
    ].join("\n"),
  );

  // Resumen por modelo y tarea
  const groups = {};
  for (const r of rows.filter((x) => x.seconds !== undefined))
    (groups[`${r.model}|${r.task}`] ||= []).push(r);
  const mean = (arr, k) =>
    +(arr.reduce((s, x) => s + (Number(x[k]) || 0), 0) / arr.length).toFixed(1);
  console.log(
    "\n================ RESUMEN (promedio por modelo y tarea) ================",
  );
  console.table(
    Object.entries(groups).map(([k, v]) => {
      const [model, task] = k.split("|");
      return {
        modelo: model.length > 34 ? "…" + model.slice(-33) : model,
        tarea: task,
        corridas: v.length,
        seg: mean(v, "seconds"),
        pasos: mean(v, "steps"),
        tokens: mean(v, "evalTokens"),
        "tok/s": mean(v, "tokPerSec"),
        invalidas: mean(v, "invalidToolCalls"),
        score: mean(v, "score"),
      };
    }),
  );
  console.log(
    `Detalle: ${path.join(outDir, "summary.csv")}\nTranscripciones y parches: ${outDir}`,
  );
}

main().catch((e) => die(e.stack || String(e)));
