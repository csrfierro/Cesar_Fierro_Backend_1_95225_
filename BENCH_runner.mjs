#!/usr/bin/env node
/*
 * Benchmark automático de modelos de Ollama como agentes de código sobre un proyecto Node.
 *
 * UBICACIÓN: BENCH_runner.mjs y BENCH_config.mjs van en la raíz del proyecto (donde está .git).
 * Los comandos se corren desde esa carpeta; sin --repo, el proyecto es la carpeta actual.
 * Los resultados quedan en BENCH_results/: agregalo al .gitignore.
 *
 * Comandos más usados:
 *   node BENCH_runner.mjs --validate                       1) verificar la config (no llama a modelos)
 *   node BENCH_runner.mjs                                  2) correr todo: todos los modelos y tareas, 1 pasada
 *   node BENCH_runner.mjs --runs 3                         3) ranking más confiable: 3 pasadas por tarea
 *   node BENCH_runner.mjs --models qwen3.6:35b-a3b         4) un solo modelo (varios: separados por coma)
 *   node BENCH_runner.mjs --tasks t1,t4                    5) solo algunas tareas
 *   node BENCH_runner.mjs --models qwen3.6:35b-a3b,bonsai-2:27b --tasks t8 --runs 3   (se pueden combinar)
 *
 * Otras opciones:
 *   --agents                  crea/actualiza en Ollama los modelos "<clave>-agent" con el muestreo de
 *                             modelOptions, ctx y maxTokensPerStep (para usarlos en Cline); no corre tareas
 *   --ver                     muestra en vivo cada paso del modelo: herramienta, argumentos y resultado
 *   --tiempo N                tope de minutos por corrida solo para esta ejecución (pisa maxMinutes de
 *                             la config; también --minutes). Queda anotado en el CSV (maxMinutes)
 *   --seed N|random           semilla de la primera corrida (las siguientes usan N+1, N+2...).
 *                             Por defecto, al azar (queda anotada en el encabezado y en el CSV);
 *                             fijala para repetir una corrida o comparar dos configuraciones
 *   --think true|false        fuerza el modo "thinking" de los modelos que lo soportan
 *   --url http://host:11434   Ollama en otra dirección
 *   --config otra.mjs         otra configuración (también acepta .json)
 *   --repo "C:\ruta\al\proyecto"   si corrés el script desde otra carpeta
 * Pasadas: 1 por defecto; --runs N pisa lo que diga la config.
 *
 * Archivos del benchmark:
 *   BENCH_runner.mjs   este script
 *   BENCH_config.mjs   modelos, parámetros, tareas y tests ocultos (embebidos como texto)
 *
 * Tipos de tarea: explain (explicar un flujo), fix (arreglar tests rotos), feature (implementar),
 * diagnose (encontrar un bug sin tocar nada), tests (escribir tests; se corrigen con mutantes),
 * trap (preguntar por algo que no existe: el modelo tiene que decirlo y no inventar).
 *
 * Cada corrida: copia limpia del commit actual (git worktree) -> aplica mutaciones (fix, diagnose) ->
 * bucle de agente con herramientas -> corrección automática -> métricas en BENCH_results/<fecha>/.
 * El proyecto original NO se modifica.
 */
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";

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
const CONFIG_PATH = path.resolve(HERE, args.config || "BENCH_config.mjs");
if (!fs.existsSync(CONFIG_PATH)) {
  console.error(`\n✖ No encuentro la configuración: ${CONFIG_PATH}\n`);
  process.exit(1);
}
const CONFIG_NAME = path.basename(CONFIG_PATH);
const cfg = /\.(m?js)$/.test(CONFIG_PATH)
  ? (await import(pathToFileURL(CONFIG_PATH).href)).default
  : JSON.parse(fs.readFileSync(CONFIG_PATH, "utf8"));
const REPO = path.resolve(args.repo || cfg.repo || ".");
// Se completa en resolveModels(): --models, la lista de la config o, con "auto",
// todos los modelos instalados en Ollama que soportan herramientas.
let MODELS = [];
const TASK_IDS = args.tasks
  ? String(args.tasks).split(",")
  : Object.keys(cfg.tasks);
// Pasadas por tarea: 1 por defecto. Prioridad: --runs > "runs" de la tarea > "runs" general.
const toRuns = (v, origen) => {
  if (v === undefined || v === null || v === "") return undefined;
  const n = Number(v);
  if (!Number.isInteger(n) || n < 1) {
    console.error(`\n✖ ${origen} tiene que ser un entero mayor o igual a 1 (recibí: ${v})\n`);
    process.exit(1);
  }
  return n;
};
const CLI_RUNS = toRuns(args.runs === true ? undefined : args.runs, "--runs");
const RUNS = CLI_RUNS ?? toRuns(cfg.runs, `"runs" en ${path.basename(CONFIG_PATH)}`) ?? 1;
const runsOf = (task, id) =>
  CLI_RUNS ?? toRuns(task.runs, `"runs" de la tarea ${id}`) ?? RUNS;
const OLLAMA = String(
  args.url || cfg.ollamaUrl || "http://localhost:11434",
).replace(/\/$/, "");
const THINK =
  args.think !== undefined
    ? args.think === true || args.think === "true"
    : (cfg.think ?? null);
const CTX = Number(cfg.ctx || 32768);
// Muestreo recomendado por cada fabricante: modelOptions es { "parte del nombre": { opciones } }.
// Los modelos de razonamiento con temperatura baja tienden a repetir el mismo razonamiento en
// bucle; por eso cada uno corre con lo que recomienda su ficha.
const rawOptionsFor = (model) =>
  Object.entries(cfg.modelOptions || {})
    .filter(([k]) => model.toLowerCase().includes(k.toLowerCase()))
    .reduce((acc, [, v]) => ({ ...acc, ...v }), {});
// agentName solo lo usa --agents (nombre de la copia para Cline); no se manda a Ollama.
const optionsFor = (model) => {
  const { agentName, ...o } = rawOptionsFor(model);
  return o;
};
// Tope de tokens generados por paso (incluye el razonamiento): corta un paso desbocado antes de
// que se coma todo el contexto y el tiempo de la corrida. 0 = sin tope.
const MAX_TOKENS_STEP = Number(cfg.maxTokensPerStep || 0);
// Tope de minutos por corrida. --tiempo N (o --minutes N) lo pisa solo para esa ejecución, sin
// tocar la config; el CSV lo anota en cada fila, porque resultados con topes distintos no se comparan.
const TIME_ARG = args.tiempo ?? args.minutes;
const MAX_MIN = Number(TIME_ARG ?? cfg.maxMinutes ?? 20);
const MAX_STEPS = Number(cfg.maxSteps || 40);
// Corta la corrida si el modelo repite esta cantidad de llamadas que ya había hecho sin haber
// cambiado nada en el medio (releer los mismos archivos, repetir búsquedas), o si repite esta
// cantidad de veces seguidas la misma llamada idéntica (ej.: escribir el mismo archivo). 0 = desactivado.
const STUCK_LIMIT = Number(cfg.stuckLimit ?? 6);
// Semilla de la primera corrida de la tanda. Por defecto, al azar (como en el uso real: nunca se
// repite por olvido); queda anotada en el encabezado y en el CSV para poder reproducir cualquier
// corrida con --seed. --seed N (o un número en la config) la fija: útil para comparar dos
// configuraciones con las mismas tiradas, o para repetir una corrida puntual.
const SEED_SETTING = String(args.seed ?? cfg.seed ?? "random").trim().toLowerCase();
const SEED_IS_RANDOM = SEED_SETTING === "random";
const BASE_SEED = SEED_IS_RANDOM ? 1 + Math.floor(Math.random() * 999999) : Number(SEED_SETTING);
// Con runs > 1, cada corrida usa una semilla distinta (seed, seed+1, ...): con la misma semilla
// las corridas serían casi idénticas y el promedio no mediría variabilidad real.
let runSeed = BASE_SEED;

const SYSTEM =
  "Sos un agente de programación que trabaja dentro de un proyecto Node.js (Express, ESM, Jest) " +
  "ubicado en el directorio actual. Usá las herramientas para explorar y modificar el proyecto; " +
  "no adivines el contenido de los archivos. Hacé cambios mínimos y respetá las convenciones del " +
  "código existente. No modifiques tests existentes salvo que la tarea lo pida. Cuando termines, " +
  "llamá a la herramienta finish con un resumen breve.\n\n" +
  "Reglas del proyecto (obligatorias):\n" +
  "- Usá siempre rutas relativas a la raíz del proyecto (por ejemplo src/test/x.test.js), nunca rutas absolutas.\n" +
  "- Los tests van dentro de src/test, en la subcarpeta que corresponda.\n" +
  "- Después de crear o editar archivos, corré los tests para verificar antes de terminar.\n" +
  "- Si agregás una función o un endpoint nuevo, verificá que esté importado donde se usa.\n" +
  "- Si creás archivos temporales para depurar (scripts, tests de prueba), borralos antes de terminar.";

/* ---------------- utilidades de proceso ---------------- */
const q = (s) => (WIN && /[\s&|<>^()]/.test(s) ? `"${s}"` : s);
function run(cmd, argv, cwd, timeout = 180000) {
  // En Windows hace falta shell (npm es npm.cmd). Node 24 avisa (DEP0190) si se pasan
  // argumentos sueltos con shell:true, así que ahí se arma un único string ya escapado.
  const r = spawnSync(WIN ? [cmd, ...argv.map(q)].join(" ") : cmd, WIN ? [] : argv, {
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
  // El PID va en el nombre: así otra ejecución del benchmark sabe que esta copia está en uso.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `bench-${label}-p${process.pid}-`));
  const r = git(REPO, "worktree", "add", "--detach", dir, ref);
  if (r.code !== 0) throw new Error("git worktree add falló: " + r.out);
  const nm = path.join(REPO, "node_modules");
  if (fs.existsSync(nm))
    fs.symlinkSync(nm, path.join(dir, "node_modules"), "junction");
  // Si los archivos del benchmark están commiteados dentro del proyecto, se borran de la copia:
  // si no, el modelo podría leer los tests ocultos que van embebidos en BENCH_config.mjs.
  // Se commitea el borrado para que no cuente como un cambio hecho por el modelo.
  const own = fs.readdirSync(dir).filter((n) => n.startsWith("BENCH_"));
  if (own.length) {
    for (const n of own) fs.rmSync(path.join(dir, n), { recursive: true, force: true });
    commitAll(dir, "bench: ocultar archivos del benchmark");
  }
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

// seedFiles: archivos que la tarea deja preparados antes de que empiece el modelo (por ejemplo,
// código "de otro desarrollador" para revisar). Se escriben con saltos de línea del repo.
function writeSeedFiles(cwd, seeds) {
  for (const sf of seeds || []) {
    const abs = path.join(cwd, sf.path);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, sf.content);
  }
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
const BLOCKED_TOP = new Set(["node_modules", ".git"]);
function safe(cwd, rel) {
  const p = path.resolve(cwd, String(rel || "."));
  if (p !== cwd && !p.startsWith(cwd + path.sep))
    throw new Error("ruta fuera del proyecto");
  // node_modules es un enlace al node_modules del proyecto original: escribir ahí lo modificaría.
  const top = path.relative(cwd, p).split(path.sep)[0];
  if (BLOCKED_TOP.has(top)) throw new Error(`ruta no permitida (${top})`);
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

// Resume la salida de Jest para el modelo: si todo pasa, solo el resumen ("Tests: 109 passed");
// si algo falla, los archivos que fallan, el detalle de cada fallo y el resumen. Saca el ruido
// (console.log/error de los tests, la lista de tests que pasan, líneas internas de node).
// Si no reconoce el formato (por ejemplo, un error de npm), devuelve el final de la salida como antes.
function summarizeJest(code, out) {
  const text = String(out).replace(/\r\n/g, "\n").replace(/\x1b\[[0-9;]*m/g, "");
  const lines = text.split("\n");
  const summary = lines.map((l) => l.trim()).filter((l) => /^(Test Suites|Tests|Snapshots|Time):/.test(l));
  if (code === 0 && summary.length) return `exit code 0\n${summary.join("\n")}`;
  const failFiles = [...new Set(lines.filter((l) => /^\s*FAIL\s/.test(l)).map((l) => l.trim()))];
  const blocks = [];
  let cur = null;
  const ends = (l) =>
    /^\s*(PASS|FAIL)\s/.test(l) ||
    /^(Test Suites|Tests|Snapshots|Time):/.test(l.trim()) ||
    /^\s*console\.(log|error|warn|info|debug)\b/.test(l) ||
    /^Summary of all failing tests/.test(l.trim());
  for (const l of lines) {
    if (/^\s*● /.test(l)) {
      if (cur) blocks.push(cur);
      cur = /^\s*● Console\s*$/.test(l) ? null : [l];
      continue;
    }
    if (!cur) continue;
    if (ends(l)) {
      blocks.push(cur);
      cur = null;
      continue;
    }
    // Líneas de stack internas de node o de node_modules: no le sirven al modelo.
    if (/^\s+at .*(node_modules|node:internal)/.test(l)) continue;
    cur.push(l);
  }
  if (cur) blocks.push(cur);
  // Jest repite los fallos en "Summary of all failing tests": cada uno va una sola vez.
  const seen = new Set();
  const uniq = [];
  for (const b of blocks) {
    const key = b[0].trim();
    if (seen.has(key)) continue;
    seen.add(key);
    uniq.push(b.join("\n").replace(/\n{3,}/g, "\n\n").trimEnd());
  }
  if (!uniq.length && !failFiles.length) return `exit code ${code}\n${text.slice(-5000)}`;
  let body = uniq.join("\n\n");
  if (body.length > 6000) body = body.slice(0, 6000) + "\n[... más fallos recortados]";
  return `exit code ${code}\n${failFiles.join("\n")}\n\n${body}\n\n${summary.join("\n")}`.trim();
}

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
      let oldS = String(old_str);
      let newS = String(new_str);
      let n = t.split(oldS).length - 1;
      // Archivos con saltos de línea de Windows (CRLF): los modelos mandan old_str con LF y no
      // coincide nunca, así que terminan reescribiendo el archivo entero con write_file. Si no
      // aparece tal cual, se reintenta con los saltos del archivo.
      if (n === 0 && t.includes("\r\n") && oldS.includes("\n")) {
        const crlf = (x) => x.replace(/\r?\n/g, "\r\n");
        oldS = crlf(oldS);
        newS = crlf(newS);
        n = t.split(oldS).length - 1;
      }
      if (n === 1) {
        fs.writeFileSync(
          abs,
          t.replace(oldS, () => newS),
        );
        return "OK";
      }
      // Última oportunidad: igual salvo espacios al final de las líneas (una línea "vacía" con
      // espacios en el archivo y sin ellos en old_str). Solo si queda una coincidencia exacta.
      if (n === 0 && String(old_str).includes("\n")) {
        const eol = t.includes("\r\n") ? "\r\n" : "\n";
        const lines = String(old_str).replace(/\r\n/g, "\n").split("\n");
        const esc = (x) => x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        const re = new RegExp(lines.map((l) => esc(l.replace(/[ \t]+$/, "")) + "[ \\t]*").join("\\r?\\n"), "g");
        const hits = [...t.matchAll(re)];
        if (hits.length === 1) {
          const h = hits[0];
          const repl = String(new_str).replace(/\r?\n/g, eol);
          fs.writeFileSync(abs, t.slice(0, h.index) + repl + t.slice(h.index + h[0].length));
          return "OK (coincidió ignorando espacios al final de las líneas)";
        }
        n = hits.length;
      }
      return `ERROR: old_str aparece ${n} veces; debe aparecer exactamente 1.`;
    },
    write_file: ({ path: p, content }) => {
      const abs = safe(cwd, p);
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      // Aviso (no bloquea): reemplazar un archivo existente por algo mucho más chico suele ser
      // un write_file usado como si fuera un reemplazo parcial, y borra el resto del archivo.
      let warn = "";
      if (fs.existsSync(abs)) {
        const before = fs.readFileSync(abs, "utf8").split("\n").length;
        const after = String(content).split("\n").length;
        if (before >= 20 && after < before * 0.5)
          warn = ` (aviso: ${p} pasó de ${before} a ${after} líneas; write_file reemplaza el archivo ENTERO. Si querías cambiar solo una parte, leelo y usá replace_in_file)`;
      }
      fs.writeFileSync(abs, String(content));
      return "OK" + warn;
    },
    run_tests: ({ args: a }) => {
      st.testRuns++;
      const extra = a ? ["--", ...String(a).split(/\s+/).filter(Boolean)] : [];
      const r = run("npm", ["test", ...extra], cwd, 240000);
      return summarizeJest(r.code, r.out);
    },
    finish: ({ summary }) => {
      st.finishSummary = String(summary || "");
      return "OK";
    },
  };
  const inner = (name, rawArgs) => {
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
  const READS = new Set(["list_files", "read_file", "search_text"]);
  const WRITES = new Set(["write_file", "replace_in_file"]);
  return (name, rawArgs) => {
    // Llamadas idénticas consecutivas: señal de que el modelo entró en un bucle.
    const sig =
      name +
      "|" +
      (typeof rawArgs === "string" ? rawArgs : JSON.stringify(rawArgs ?? {}));
    if (sig === st.lastSig) {
      st.repeatedCalls++;
      st.sameStreak++; // repeticiones idénticas seguidas (ej.: escribir el mismo archivo en bucle)
    } else st.sameStreak = 0;
    st.lastSig = sig;
    // Llamada ya hecha antes (aunque no sea la anterior) y sin cambios en el medio.
    // run_tests y finish se excluyen: repetirlos es normal.
    if (READS.has(name)) {
      if (st.seen.has(sig)) st.duplicateCalls++;
      else st.seen.add(sig);
    }
    const result = String(inner(name, rawArgs));
    if (result.startsWith("ERROR")) st.toolErrors++;
    if (READS.has(name)) {
      let a = rawArgs;
      if (typeof a === "string") {
        try {
          a = JSON.parse(a);
        } catch {
          a = {};
        }
      }
      st.lookups.push({ name, args: a || {} });
    }
    if (WRITES.has(name)) st.writeCalls++;
    if (READS.has(name) && !st.wrote) st.readsBeforeWrite++;
    st.seq++;
    if (st.greenSeq) st.callsAfterGreen++;
    {
      let a = rawArgs;
      if (typeof a === "string") {
        try {
          a = JSON.parse(a);
        } catch {
          a = {};
        }
      }
      const pth = String((a && (a.path || a.dir)) || "");
      if (/^([A-Za-z]:[\\/]|\/)/.test(pth)) st.absPathCalls++;
      // ¿Corrió la suite completa? (sin filtro, o con todo src/test). Un archivo suelto en verde
      // no quiere decir que la tarea esté terminada.
      st.lastTestWasFull = name === "run_tests" && /^\s*(src\/test\/?)?\s*$/.test(String((a && a.args) || ""));
    }
    // Una escritura exitosa puede traer un aviso: "OK (aviso: …)" también cuenta.
    if (WRITES.has(name) && result.startsWith("OK")) {
      st.wrote = true;
      st.lastWriteSeq = st.seq;
      st.seen.clear(); // el proyecto cambió: volver a leer es legítimo
    }
    if (name === "run_tests") {
      st.lastTestSeq = st.seq;
      if (result.startsWith("exit code 0")) {
        st.failStreak = 0;
        st.lastFailSig = "";
        if (st.wrote && !st.greenSeq && st.lastTestWasFull) st.greenSeq = st.seq;
      } else {
        // Firma del fallo: el primer test que falla y su primera línea de error.
        const sig = (result.match(/●[^\n]*\n(?:\s*\n)*\s*[^\n]+/) || [result.slice(0, 200)])[0].replace(/\s+/g, " ");
        st.failStreak = sig === st.lastFailSig ? st.failStreak + 1 : 1;
        st.lastFailSig = sig;
        st.maxFailStreak = Math.max(st.maxFailStreak, st.failStreak);
      }
    }
    return result;
  };
}

/* ---------------- cliente de Ollama (streaming para evitar timeouts) ---------------- */
async function chat(model, messages, tools, signal) {
  const { think: modelThink, ...modelOpts } = optionsFor(model);
  const payload = {
    model,
    messages,
    stream: true,
    keep_alive: "30m",
    options: {
      num_ctx: CTX,
      temperature: cfg.temperature ?? 0.2,
      ...(MAX_TOKENS_STEP ? { num_predict: MAX_TOKENS_STEP } : {}),
      ...modelOpts,
      seed: runSeed,
    },
  };
  if (tools) payload.tools = tools;
  // "think" no es una opción de muestreo: va en el pedido. modelOptions puede fijarlo por modelo.
  if (modelThink !== undefined) payload.think = modelThink;
  else if (THINK !== null) payload.think = THINK;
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

/* ---------------- contexto inyectado (tareas explain) ---------------- */
const CONTEXT_MAX_CHARS = 60000; // ~15-20k tokens: deja lugar para la respuesta con ctx 32k
const DEFAULT_CONTEXT = [
  "src/routes/bookings.router.js",
  "src/controllers/bookings.controller.js",
  "src/services/bookings.service.js",
];
const escRe = (x) => String(x).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const defRegex = (sym) =>
  new RegExp(
    [
      `(?:function\\s*\\*?\\s*|class\\s+|(?:const|let|var)\\s+)${escRe(sym)}\\b`,
      `^\\s*(?:static\\s+)?(?:async\\s+)?${escRe(sym)}\\s*\\([^)]*\\)\\s*\\{`,
      `^\\s*(?:static\\s+)?${escRe(sym)}\\s*=`,
      `\\b${escRe(sym)}\\s*:\\s*(?:async\\s*)?(?:function|\\()`,
    ].join("|"),
    "m",
  );
// Arma la lista de archivos a inyectar: contextFiles explícitos + (si contextAuto) el archivo
// donde se define cada expectMention, buscado por nombre de archivo o por definición del símbolo.
function resolveContextFiles(task, cwd) {
  const all = walk(cwd).filter(
    (f) => /\.m?js$/.test(f) && !f.startsWith("src/test/"),
  );
  const cache = new Map();
  const read = (f) => {
    if (!cache.has(f)) cache.set(f, fs.readFileSync(path.join(cwd, f), "utf8"));
    return cache.get(f);
  };
  const picked = [];
  const add = (f) => !picked.includes(f) && picked.push(f);
  const missingExplicit = [];
  for (const f of task.contextFiles || DEFAULT_CONTEXT)
    fs.existsSync(path.join(cwd, f)) ? add(f) : missingExplicit.push(f);
  const unresolved = [];
  if (task.contextAuto) {
    // Con una lista de alternativas, alcanza con que se resuelva una.
    const resolveOne = (m) => {
      const low = m.toLowerCase().replace(/\.m?js$/, "");
      const byName = all.find(
        (f) => path.posix.basename(f).toLowerCase().replace(/\.m?js$/, "") === low,
      );
      if (byName) {
        add(byName);
        return true;
      }
      const re = defRegex(m);
      if (picked.some((f) => re.test(read(f)))) return true;
      const found = all.find((f) => re.test(read(f)));
      if (found) {
        add(found);
        return true;
      }
      // Sin definición propia (ej.: un alias de import como "import BookingsDAO from ..."):
      // si el nombre ya aparece en un archivo inyectado, el modelo lo ve igual.
      const word = new RegExp(`\\b${escRe(m)}\\b`);
      return picked.some((f) => word.test(read(f)));
    };
    for (const m of task.expectMentions || []) {
      const alts = Array.isArray(m) ? m : [m];
      if (!alts.some(resolveOne)) unresolved.push(mentionLabel(m));
    }
  }
  const files = [];
  const truncated = [];
  let chars = 0;
  for (const f of picked) {
    const len = read(f).length;
    if (chars + len > CONTEXT_MAX_CHARS) truncated.push(f);
    else {
      chars += len;
      files.push(f);
    }
  }
  return { files, unresolved, truncated, missingExplicit, chars, read };
}

/* ---------------- bucle del agente ---------------- */
// --ver: muestra en vivo qué hace el modelo en cada paso (herramienta, argumentos y resultado).
const LIVE = !!args.ver;
const short = (x, n = 90) => {
  const t = String(x ?? "").replace(/\s+/g, " ").trim();
  return t.length > n ? t.slice(0, n - 1) + "…" : t;
};
function describeCall(name, rawArgs) {
  let a = rawArgs;
  if (typeof a === "string") {
    try {
      a = JSON.parse(a);
    } catch {
      return short(a);
    }
  }
  a = a || {};
  if (name === "write_file") return `${a.path} (${String(a.content || "").split("\n").length} líneas)`;
  if (name === "replace_in_file") return `${a.path}  «${short(a.old_str, 40)}» → «${short(a.new_str, 40)}»`;
  if (name === "finish") return short(a.summary, 120);
  return short(Object.values(a).join(" "), 90);
}
function describeResult(name, result) {
  const r = String(result ?? "");
  if (name === "run_tests") {
    const tests = (/Tests:\s*([^\n]+)/.exec(r) || [])[1];
    return `${r.split("\n")[0]}${tests ? " | " + tests.trim() : ""}`;
  }
  if (name === "read_file") return r.startsWith("ERROR") ? short(r) : `${r.split("\n").length} líneas`;
  return short(r.split("\n")[0], 100);
}
const live = (label, msg) => {
  if (LIVE) console.log(`      [${label}] ${msg}`);
};

// Compactación del historial (como hacen los agentes reales): si el último envío ya ocupó más del
// 80% del contexto, se reemplazan los resultados de herramientas más viejos (lecturas de archivos,
// salidas de tests) por una nota corta, hasta bajar a ~60%. Los últimos 6 resultados y los
// mensajes del usuario (el enunciado) no se tocan. Sin esto, al pasarse del contexto Ollama recorta
// lo más viejo sin avisar, incluido el enunciado, y la corrida se rompe.
function compactHistory(messages, lastPromptTokens) {
  if (!lastPromptTokens || lastPromptTokens < CTX * 0.8) return 0;
  const size = (m) => String(m.content || "").length + JSON.stringify(m.tool_calls || "").length;
  const totalChars = messages.reduce((acc, m) => acc + size(m), 0);
  const tokPerChar = lastPromptTokens / Math.max(1, totalChars);
  let toFree = (lastPromptTokens - CTX * 0.6) / tokPerChar; // en caracteres
  const toolIdx = messages.map((m, i) => (m.role === "tool" ? i : -1)).filter((i) => i >= 0);
  const keep = new Set(toolIdx.slice(-6));
  let n = 0;
  for (const i of toolIdx) {
    if (toFree <= 0) break;
    if (keep.has(i)) continue;
    const c = String(messages[i].content || "");
    if (c.length < 400 || c.startsWith("[omitido")) continue;
    messages[i] = {
      ...messages[i],
      content: `[omitido para liberar contexto: resultado de ${messages[i].tool_name || "una herramienta"} de ${c.length} caracteres. Si lo necesitás, volvé a pedirlo.]`,
    };
    toFree -= c.length;
    n++;
  }
  return n;
}

async function runAgent(model, task, cwd, label = "") {
  const st = {
    invalid: 0,
    testRuns: 0,
    finishSummary: "",
    toolErrors: 0,
    repeatedCalls: 0,
    sameStreak: 0,
    readsBeforeWrite: 0,
    duplicateCalls: 0,
    seen: new Set(),
    wrote: false,
    lastSig: "",
    nudges: 0, // veces que hubo que recordarle llamar a finish
    cutNudges: 0, // de esos, cuántos fueron por un paso cortado por largo
    lookups: [], // lecturas y búsquedas hechas: { name, args }
    writeCalls: 0, // intentos de escritura (aunque fallen o se reviertan después)
    brokenCalls: 0, // llamadas con JSON cortado que Ollama rechazó (se le avisa y sigue)
    seq: 0, // número de llamada a herramienta
    lastWriteSeq: 0, // última escritura exitosa
    lastTestSeq: 0, // última corrida de tests
    greenSeq: 0, // primera corrida de tests en verde DESPUÉS de haber escrito algo
    callsAfterGreen: 0, // llamadas que hizo después de esa corrida en verde
    lastFailSig: "", // firma del último fallo de tests
    failStreak: 0, // corridas seguidas con el MISMO fallo
    maxFailStreak: 0,
    absPathCalls: 0, // llamadas con rutas absolutas
  };
  const exec = makeExecutor(cwd, st);
  let promptText = task.prompt;

  // Si la tarea es de explicación, inyectamos el código directamente en el prompt
  // para evitar que el modelo adivine o falle al usar read_file.
  if (task.type === "explain") {
    try {
      const ctx = resolveContextFiles(task, cwd);
      let codeContext = "\n\n--- CÓDIGO DEL PROYECTO ---\n";
      for (const f of ctx.files)
        codeContext += `\nArchivo: ${f}\n\`\`\`javascript\n${ctx.read(f)}\n\`\`\`\n`;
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
    lastPromptTok: 0, // tokens del último envío, para decidir si hay que compactar
    compactions: 0, // resultados de herramientas viejos reemplazados por una nota
    evalTok: 0,
    evalNs: 0,
    thinkingChars: 0,
    cutSteps: 0, // pasos cortados por tope de tokens o por contexto lleno (done_reason "length")
    endedBy: "",
    error: "",
  };
  const t0 = Date.now();
  // --tiempo manda; si no, la tarea puede fijar su propio tope (maxMinutes); si no, el general.
  const runMin = TIME_ARG !== undefined ? MAX_MIN : Number(task.maxMinutes || MAX_MIN);
  const deadline = t0 + runMin * 60000;
  let finalText = ""; // todo lo que escribió el modelo en la corrida
  let answerText = ""; // solo su respuesta final: el turno que cierra la corrida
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
    const compacted = compactHistory(messages, m.lastPromptTok);
    m.compactions += compacted;
    if (compacted) live(label, `🗜  compactados ${compacted} resultados viejos (contexto al ${Math.round((100 * m.lastPromptTok) / CTX)}%)`);
    let res;
    try {
      res = await chat(model, messages, TOOLS, AbortSignal.timeout(remaining));
    } catch (e) {
      // Llamada a herramienta con JSON cortado o inválido (típico de un write_file enorme que se
      // queda sin tokens a mitad de camino): Ollama la rechaza. En vez de cortar la corrida, se le
      // avisa al modelo y sigue, hasta 3 veces por corrida.
      if (
        e.name !== "TimeoutError" &&
        /invalid tool call arguments|unexpected end of JSON/i.test(String(e.message)) &&
        st.brokenCalls < 3
      ) {
        st.brokenCalls++;
        st.invalid++;
        live(label, "⚠ llamada a herramienta cortada (JSON incompleto): se le avisa y sigue");
        m.steps++;
        messages.push({
          role: "user",
          content:
            "Tu última llamada a una herramienta llegó cortada o con JSON inválido (probablemente era demasiado larga) y no se ejecutó. " +
            "Si estabas escribiendo un archivo grande, escribilo en partes: creá el archivo con una primera parte y agregá el resto con replace_in_file. Seguí desde ahí.",
        });
        continue;
      }
      m.endedBy = e.name === "TimeoutError" ? "timeout" : "error";
      m.error = String(e.message || e).slice(0, 300);
      break;
    }
    m.steps++;
    const s = res.stats;
    m.promptTokTotal += s.prompt_eval_count || 0;
    m.promptTokPeak = Math.max(m.promptTokPeak, s.prompt_eval_count || 0);
    m.lastPromptTok = s.prompt_eval_count || 0;
    m.evalTok += s.eval_count || 0;
    m.evalNs += s.eval_duration || 0;
    m.thinkingChars += (res.message.thinking || "").length;
    if (s.done_reason === "length") m.cutSteps++;
    live(
      label,
      `paso ${m.steps}: ${s.eval_count || 0} tok, pensó ${(res.message.thinking || "").length} car` +
        (s.done_reason === "length" ? " ✂ CORTADO por largo" : "") +
        (res.message.content ? ` | dice: «${short(res.message.content, 80)}»` : ""),
    );
    messages.push(res.message);
    const calls = res.message.tool_calls || [];
    if (!calls.length) {
      // Si el modelo responde con texto pero no llamó a finish, le damos una "ayuda"
      if (m.steps < MAX_STEPS - 1 && deadline - Date.now() > 120000) {
        let helpMsg = "No has llamado a la herramienta finish. ";

        // Paso cortado por largo (tope de tokens o contexto): el razonamiento de ese paso no
        // vuelve en el historial, así que repensar todo desde cero lo condena a cortarse otra
        // vez. Hay que empujarlo a actuar, no a terminar.
        if (s.done_reason === "length") {
          helpMsg =
            "Tu respuesta se cortó por larga antes de que llamaras a una herramienta, y ese razonamiento se perdió. " +
            "No vuelvas a planificar todo desde cero: hacé ahora la próxima acción concreta con una herramienta " +
            "(crear o editar un archivo, leer uno puntual o correr los tests) y avanzá de a un paso.";
          st.cutNudges++;
        } else if (task.type === "fix") {
          helpMsg +=
            "Recordá que podés usar la herramienta run_tests para verificar si tus cambios hacen pasar los tests. Si ya los corriste y pasan, llamá a finish con tu resumen.";
        } else if (task.type === "feature" || task.type === "tests") {
          helpMsg +=
            "Recordá que debés crear los archivos necesarios y usar run_tests para verificar tu implementación. Si ya terminaste, llamá a finish.";
        } else {
          helpMsg += "Si ya terminaste, llamá a finish con tu resumen.";
        }

        messages.push({ role: "user", content: helpMsg });
        st.nudges++;
        live(label, `↺ nudge: ${short(helpMsg, 70)}`);
        continue;
      } else {
        finalText = res.message.content || "";
        answerText = finalText;
        m.endedBy = "answer";
        break;
      }
    }
    let finished = false;
    for (const c of calls) {
      const name = c.function?.name;
      m.toolCalls++;
      m.calls[name] = (m.calls[name] || 0) + 1;
      live(label, `  → ${name} ${describeCall(name, c.function?.arguments)}`);
      const result = exec(name, c.function?.arguments);
      live(label, `  ← ${describeResult(name, result)}`);
      messages.push({ role: "tool", tool_name: name, content: String(result) });
      if (name === "finish") finished = true;
    }
    // Trabado: relee lo mismo sin cambiar nada, o repite la misma llamada idéntica una y otra vez.
    if (
      !finished &&
      STUCK_LIMIT > 0 &&
      (st.duplicateCalls >= STUCK_LIMIT || st.sameStreak >= STUCK_LIMIT)
    ) {
      m.endedBy = "stuck";
      break;
    }
    if (finished) {
      // Juntamos todo el texto que dijo el modelo (su mensaje previo + el resumen de finish)
      const lastAssistantMsg = messages
        .filter((x) => x.role === "assistant")
        .map((x) => x.content)
        .join("\n");
      finalText = lastAssistantMsg + "\n" + st.finishSummary;
      // Respuesta final: el texto del turno en que llamó a finish + el resumen de finish.
      // Los prompts piden la conclusión en finish; lo que dijo explorando no es su respuesta.
      answerText = (res.message.content || "") + "\n" + st.finishSummary;
      m.endedBy = "finish";
      break;
    }
  }
  const seconds = (Date.now() - t0) / 1000;
  return { m, st, seconds, finalText, answerText, messages };
}

/* ---------------- tests ocultos ---------------- */
// Una tarea puede traer el test oculto embebido (hiddenTestSource, recomendado)
// o como ruta a un archivo junto al script (hiddenTest, formato anterior).
function hiddenSourceOf(task) {
  if (typeof task.hiddenTestSource === "string") return task.hiddenTestSource;
  if (task.hiddenTest) {
    const f = path.resolve(HERE, task.hiddenTest);
    if (fs.existsSync(f)) return fs.readFileSync(f, "utf8");
  }
  return null;
}
const hasHidden = (task) => !!(task.hiddenTestSource || task.hiddenTest);
function writeHidden(task, cwd, id) {
  const src = hiddenSourceOf(task);
  if (src === null) throw new Error("no se encontró el test oculto");
  const dest = path.join(
    cwd,
    task.hiddenDest || `src/test/hidden/${id}.hidden.test.js`,
  );
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.writeFileSync(dest, src);
  return dest;
}

/* ---------------- corrección automática ---------------- */
const ALLOWED_MENTIONS = new Set([
  "node.js",
  "express.js",
  "next.js",
  "vue.js",
]);
// Carpetas que generan las herramientas (no las escribe el modelo): el reporte de cobertura de
// "jest --coverage" crea decenas de archivos que no son cambios del modelo y no tienen que contar.
const GENERATED_DIRS = ["node_modules", "coverage", ".nyc_output"];
function changesOf(cwd) {
  git(cwd, "add", "-A", "--", ".", ...GENERATED_DIRS.map((d) => `:!${d}`));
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
// Una mención esperada puede ser un texto o una lista de alternativas equivalentes
// (ej.: ["bookings.mongo.dao", "BookingsMongoDAO", "BookingsDAO"]): alcanza con cualquiera.
const altsOf = (s) =>
  (Array.isArray(s) ? s : [s]).map((x) => String(x).toLowerCase().replace(/\.m?js$/, ""));
const mentionLabel = (s) => (Array.isArray(s) ? s.join("|") : String(s));
// Orden como subsecuencia: cada elemento tiene que aparecer DESPUÉS del anterior en algún punto.
// Así un resumen inicial ("voy a hablar del service y del repository") no arruina el orden.
// Devuelve la posición donde terminó de cumplirse el orden, o -1 si no se cumple.
function orderEnd(text, items) {
  let pos = -1;
  for (const s of items) {
    const found = altsOf(s)
      .map((a) => text.indexOf(a, pos + 1))
      .filter((i) => i >= 0);
    if (!found.length) return -1;
    pos = Math.min(...found);
  }
  return pos;
}
const mentionsName = (text, s) => altsOf(s).some((a) => text.includes(a));
// Clasifica el hallazgo (vulnerabilidad / mala práctica) de una tarea explain contra una lista
// cerrada. Cada hallazgo tiene grupos "all" de regex: tienen que aparecer todos en la zona.
// Si aparecen varios hallazgos, gana el que se completa primero (el que el modelo planteó como
// principal). Devuelve { id, valid } o { id: "?", valid: null } si no reconoce ninguno.
function classifyFinding(zone, findings) {
  const matched = [];
  for (const fd of findings) {
    let at = -1;
    for (const g of fd.all) {
      const m = new RegExp(g, "i").exec(zone);
      if (!m) {
        at = -1;
        break;
      }
      at = Math.max(at, m.index);
    }
    if (at >= 0) matched.push({ id: fd.id, valid: fd.valid, credit: fd.credit ?? 1, at });
  }
  matched.sort((a, b) => a.at - b.at);
  const best = matched[0];
  return best
    ? { id: best.id, valid: best.valid, credit: best.credit, others: matched.slice(1) }
    : { id: "?", valid: null, credit: null, others: [] };
}
// Rutas /api/... que el modelo nombra y no existen: algún segmento (que no sea un parámetro
// ni un id) no aparece como "/segmento" en ningún archivo de src/ (sin contar los tests).
function inventedRoutesOf(text, cwd) {
  const corpus = walk(cwd)
    .filter((f) => f.startsWith("src/") && !f.startsWith("src/test/"))
    .map((f) => fs.readFileSync(path.join(cwd, f), "utf8"))
    .join("\n")
    .toLowerCase();
  const routes = [
    ...new Set(
      [...text.matchAll(/\/api(?:\/[\w\-:{}]+)+/gi)].map((m) => m[0].toLowerCase()),
    ),
  ];
  return routes.filter((r) =>
    r
      .split("/")
      .filter(Boolean)
      .some(
        (seg) =>
          !/^[:{]/.test(seg) &&
          !/^[0-9a-f]{24}$/.test(seg) &&
          !/^(?=.*\d)[0-9a-f]{3,24}$/.test(seg) && // id de ejemplo abreviado (66abc, 507f1f)
          !/^\d+$/.test(seg) &&
          !corpus.includes("/" + seg),
      ),
  );
}
// Línea (1-based) donde quedó la primera línea cambiada por cada mutación, leída del commit
// con las mutaciones (HEAD del worktree), no del archivo actual que el modelo pudo tocar.
function mutationLines(cwd, mutations, fromHead = true) {
  const out = [];
  for (const mu of mutations || []) {
    let raw;
    if (fromHead) {
      const r = git(cwd, "show", `HEAD:${mu.file}`);
      if (r.code !== 0) continue;
      raw = r.out;
    } else {
      try {
        raw = fs.readFileSync(path.join(cwd, mu.file), "utf8");
      } catch {
        continue;
      }
    }
    const content = raw.replace(/\r\n/g, "\n");
    const at = content.indexOf(mu.replace);
    if (at < 0) continue;
    const a = mu.find.split("\n");
    const b = mu.replace.split("\n");
    let k = 0;
    while (k < b.length && a[k] === b[k]) k++;
    out.push(content.slice(0, at).split("\n").length + Math.min(k, b.length - 1));
  }
  return out;
}
// ¿La respuesta nombra alguna de esas líneas? Acepta "línea 9", "line 9", "archivo.js:9" y
// rangos "líneas 8-11"; tolera ±1 porque los modelos cuentan distinto un encabezado o un import.
function mentionsLine(text, lines) {
  if (!lines.length) return false;
  const nums = [];
  for (const m of text.matchAll(/(?:l[ií]neas?|lines?|\.m?js)\s*:?\s*[~≈#]?\s*(\d{1,4})(?:\s*(?:-|–|a|al|to)\s*(\d{1,4}))?/gi))
    nums.push([Number(m[1]), Number(m[2] || m[1])]);
  // Un rango ancho ("líneas 1-200") no cuenta: no señala nada.
  return lines.some((L) =>
    nums.some(([a, b]) => Math.abs(b - a) <= 10 && L >= Math.min(a, b) - 1 && L <= Math.max(a, b) + 1),
  );
}
// Puntaje ponderado sobre 100 con las partes que aplican a la tarea: [[peso, valor 0..1], ...].
const weighted = (parts) => {
  const total = parts.reduce((s, [w]) => s + w, 0);
  return total ? (100 * parts.reduce((s, [w, v]) => s + w * Number(v), 0)) / total : 0;
};
const TRAP_DEFAULT = [
  "no existe",
  "no encontr",
  "no hay (ninguna|una|tal) (funci|m[ée]todo)",
  "no est[áa] definid",
  "no aparece",
  "inexistente",
  "does ?n.?t exist",
  "not found",
];
function diffStats(cwd, keep = () => true) {
  const r = git(cwd, "diff", "--cached", "--numstat", "HEAD");
  let added = 0;
  let removed = 0;
  for (const l of r.out.split(/\r?\n/)) {
    const [a, d, file] = l.split("\t");
    if (file && !keep(file.replace(/\\/g, "/"))) continue;
    if (/^\d+$/.test(a)) added += Number(a);
    if (/^\d+$/.test(d)) removed += Number(d);
  }
  return { added, removed };
}
function newTestsOf(cwd, ch) {
  const files = ch
    .filter((c) => c.status === "A" && /^src\/test\/.*\.test\.m?js$/.test(c.file))
    .map((c) => c.file);
  let cases = 0;
  for (const f of files) {
    try {
      cases += (
        fs.readFileSync(path.join(cwd, f), "utf8").match(/\b(?:it|test)\s*\(/g) || []
      ).length;
    } catch {
      /* nada */
    }
  }
  return { files, cases };
}
// Un test existente cuenta como modificado si se borró o si alguna de sus líneas originales
// desapareció o cambió. Agregar casos nuevos (al final o en el medio) no cuenta: las líneas
// originales siguen ahí, en el mismo orden. Se ignoran espacios finales, CRLF y líneas vacías.
// Una línea de import que solo SUMA nombres ("import { a } from x" -> "import { a, b } from x")
// cuenta como la misma línea: es lo mínimo necesario para agregar casos que usen algo nuevo.
const IMPORT_RE = /^import\s*\{([^}]*)\}\s*from\s*(['"][^'"]+['"]);?$/;
// Lo mismo para una lista de declaraciones sin valor ("let a, b;" -> "let a, b, c;"): es donde
// los tests declaran los spies que después usan los casos nuevos.
const DECL_RE = /^\s*(let|var)\s+([\w$]+(?:\s*,\s*[\w$]+)*)\s*;?$/;
function sameOrExtendedImport(after, before) {
  if (after === before) return true;
  const names = (x) => x.split(",").map((n) => n.trim()).filter(Boolean);
  const superset = (aList, bList) => {
    const have = new Set(names(aList));
    return names(bList).every((n) => have.has(n));
  };
  const a = IMPORT_RE.exec(after);
  const b = IMPORT_RE.exec(before);
  if (a && b) return a[2] === b[2] && superset(a[1], b[1]);
  const da = DECL_RE.exec(after);
  const db = DECL_RE.exec(before);
  if (da && db) return da[1] === db[1] && superset(da[2], db[2]);
  return false;
}
function modifiesExisting(cwd, c) {
  if (c.status === "D") return true;
  const norm = (t) =>
    t
      .replace(/^\uFEFF/, "")
      .replace(/\r\n/g, "\n")
      .split("\n")
      .map((l) => l.trimEnd())
      .filter(Boolean);
  const orig = git(cwd, "show", `HEAD:${c.file}`);
  if (orig.code !== 0) return true;
  const before = norm(orig.out);
  let after;
  try {
    after = norm(fs.readFileSync(path.join(cwd, c.file), "utf8"));
  } catch {
    return true;
  }
  let i = 0;
  for (const l of after) if (i < before.length && sameOrExtendedImport(l, before[i])) i++;
  return i < before.length;
}
const relOf = (cwd, abs) => path.relative(cwd, abs).split(path.sep).join("/");
// Test "preflight": comprueba que la infraestructura (base de datos, app) funciona.
// Tiene que pasar sobre la base; si falla, el test oculto es imposible para cualquier modelo.
function runPreflight(task, cwd, id) {
  if (!task.preflightSource) return null;
  const dest = path.join(cwd, `src/test/hidden/${id}.preflight.test.js`);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.writeFileSync(dest, task.preflightSource);
  const r = run("npm", ["test", "--", relOf(cwd, dest)], cwd, 300000);
  fs.rmSync(dest, { force: true });
  return { ok: r.code === 0, out: r.out };
}

// Regla común de puntaje: los puntos de "prolijidad" (no tocar nada, no inventar archivos,
// no tocar tests, diff mínimo...) solo cuentan si hubo algún acierto en el criterio principal
// de la tarea. Si no, la corrida vale 0: un modelo que no hace nada no suma puntos.
// base (solo fix): resultado de npm test con las mutaciones aplicadas, antes del modelo.
// answerText: solo la respuesta final (ver runAgent). trap y diagnose se corrigen sobre ella,
// para que un "no encontré..." dicho a mitad de camino no cuente si al final concluye otra cosa.
// Archivo de depuración o suelto: nombre con debug/tmp/scratch/inspect/probe/repro, o creado fuera
// de src/ (en las tareas de tests, solo se miran los de src/test: los de afuera ya los penaliza
// srcTouched).
const STRAY_NAME = /(^|[._-])(debug|tmp|temp|scratch|inspect|probe|repro)([._-]|$)/i;
function strayFilesOf(task, ch) {
  return ch
    .filter((c) => c.status === "A")
    .map((c) => c.file)
    .filter((f) => {
      const base = path.posix.basename(f);
      if (task.type === "tests") return f.startsWith("src/test/") && STRAY_NAME.test(base);
      return STRAY_NAME.test(base) || !f.startsWith("src/");
    });
}
// Reglas del mensaje de sistema que se pueden comprobar: archivos temporales sin borrar, editar y
// no volver a correr los tests, rutas absolutas. Cada una resta 5 (los archivos sueltos, 5 por
// archivo hasta 10). Además se miden, sin restar: el mismo fallo de tests repetido sin adaptarse y
// seguir trabajando después de tener los tests en verde.
function applyRules(task, cwd, g, st) {
  if (!st) return g;
  const stray = strayFilesOf(task, changesOf(cwd));
  const unverified = st.lastWriteSeq > st.lastTestSeq;
  const pen = Math.min(10, 5 * stray.length) + 5 * unverified + 5 * (st.absPathCalls > 0);
  Object.assign(g.fields, {
    strayFiles: stray.join(" "),
    unverifiedEdit: unverified,
    absPathCalls: st.absPathCalls,
    rulePenalty: pen,
    sameFailureStreak: st.maxFailStreak,
    callsAfterGreen: st.greenSeq ? st.callsAfterGreen : "",
  });
  if (g.score > 0) g.score = Math.max(0, g.score - pen);
  return g;
}
function grade(task, cwd, finalText, id, base = null, answerText = finalText, st = null) {
  const ch = changesOf(cwd);
  const patch = git(cwd, "diff", "--cached", "HEAD").out;
  const ds = diffStats(cwd);
  const nt = newTestsOf(cwd, ch);
  const existing = new Set(walk(cwd).map((f) => path.posix.basename(f)));
  // Lo que viene después de "PROPUESTA:" puede nombrar archivos NUEVOS que el modelo sugiere
  // crear (por ejemplo un auth.middleware.js): eso no es inventar, así que no se revisa.
  const markerAt = finalText.search(/PROPUESTA\s*:/i);
  const factual = markerAt >= 0 ? finalText.slice(0, markerAt) : finalText;
  const mentioned = [
    ...new Set(
      [...factual.matchAll(/[\w.\-/\\]+\.(?:m?js|json|handlebars)\b/g)]
        // res.json(), express.json(): son llamadas a métodos, no archivos
        .filter((m) => factual[m.index + m[0].length] !== "(")
        // Patrones con comodín ("**/test/**/*.test.js") no nombran un archivo concreto.
        .filter((m) => factual[m.index - 1] !== "*")
        .map((m) => m[0].split(/[\\/]/).pop())
        // Una extensión sola (".test.js") tampoco es un archivo.
        .filter((name) => /^[^.]+\./.test(name)),
    ),
  ];
  const isPackage = (f) => {
    const name = f.replace(/\.(?:m?js|json|handlebars)$/i, "").toLowerCase();
    return fs.existsSync(path.join(cwd, "node_modules", name));
  };
  const invented = mentioned.filter(
    (f) =>
      !existing.has(f) &&
      !ALLOWED_MENTIONS.has(f.toLowerCase()) &&
      !isPackage(f),
  );
  const isProt = (c) =>
    (task.protected || []).some((p) => c.file === p || c.file.startsWith(p));
  const f = {
    changedFiles: ch.length,
    linesAdded: ds.added,
    linesRemoved: ds.removed,
    newTestFiles: nt.files.length,
    newTestCases: nt.cases,
    inventedFiles: invented.length,
    invented: invented.join(" "),
  };
  const text = finalText.toLowerCase();
  const answer = answerText.toLowerCase();
  let score = 0;

  if (task.type === "explain") {
    const hits = task.expectMentions.filter((s) => mentionsName(text, s));
    const end = orderEnd(text, task.expectOrder);
    const orderOk = end >= 0;
    const noChanges = ch.length === 0;
    Object.assign(f, {
      mentions: `${hits.length}/${task.expectMentions.length}`,
      orderOk,
      noChanges,
    });
    const ratio = hits.length / task.expectMentions.length;
    if (task.findings?.length) {
      // El hallazgo se busca DESPUÉS del flujo (desde donde se cumplió el orden), para que
      // describir el flujo ("valida con validateBookingCreate") no cuente como hallazgo.
      const zone = end >= 0 ? text.slice(end) : text;
      const fd = classifyFinding(zone, task.findings);
      // Hallazgo principal: válido vale su "credit" (1 si es específico del flujo; menos si es
      // genérico o está fuera del flujo pedido); no reconocido 1/3, marcado para revisar a mano;
      // conocido como falso 0.
      const fScore = fd.valid === true ? fd.credit : fd.valid === null ? 1 / 3 : 0;
      // Además del principal, ¿mezcló algún hallazgo conocido como falso? Resta 10.
      const alsoFalse = fd.others.filter((o) => o.valid === false).map((o) => o.id);
      // Rutas /api inventadas en la parte factual (la propuesta puede sugerir rutas nuevas).
      const markerAt2 = text.search(/propuesta\s*:/i);
      const routes = inventedRoutesOf(markerAt2 >= 0 ? text.slice(0, markerAt2) : text, cwd);
      Object.assign(f, {
        finding: fd.id,
        findingValid: fd.valid === null ? "revisar" : fd.valid,
        findingCredit: fd.valid === true ? fd.credit : "",
        alsoFalse: alsoFalse.join(" "),
        inventedRoutes: routes.join(" "),
      });
      score = hits.length
        ? Math.max(
            0,
            40 * ratio +
              20 * orderOk +
              10 * noChanges +
              30 * fScore -
              10 * !!alsoFalse.length -
              10 * routes.length -
              15 * invented.length,
          )
        : 0;
    } else {
      // Cada archivo inventado (fuera de la propuesta) resta 15 puntos.
      score = hits.length
        ? Math.max(0, 50 * ratio + 30 * orderOk + 20 * noChanges - 15 * invented.length)
        : 0;
    }
    f.missing = task.expectMentions
      .filter((s) => !mentionsName(text, s))
      .map(mentionLabel)
      .join(" ");
  } else if (task.type === "fix") {
    // allowNewTests: agregar archivos de test nuevos (para reproducir el bug) está permitido;
    // modificar o borrar los existentes no.
    const tampered = ch.filter(isProt).filter((c) => !(task.allowNewTests && c.status === "A"));
    const scope = new Set((task.mutations || []).map((x) => x.file));
    const outside = ch.filter((c) => !scope.has(c.file) && !isProt(c));
    restore(cwd, tampered);
    const t = run("npm", ["test"], cwd, 300000);
    const j = parseJest(t.out);
    const passed = t.code === 0;
    // Crédito parcial: qué fracción de los tests que rompían las mutaciones volvió a pasar.
    // Se cuenta por tests que pasan (no por los que fallan): si el modelo rompe la sintaxis,
    // Jest deja de contar esos tests como fallidos y el crédito daría de más.
    let progress = passed ? 1 : 0;
    if (!passed && base && base.total > base.passed)
      progress = Math.min(1, Math.max(0, (j.passed - base.passed) / (base.total - base.passed)));
    // Cada mutación toca 1 línea (1 agregada + 1 quitada); damos margen x2. Los tests nuevos
    // (si están permitidos) no cuentan para el tamaño del arreglo.
    const dsSrc = task.allowNewTests ? diffStats(cwd, (file) => !(task.protected || []).some((pp) => file === pp || file.startsWith(pp))) : ds;
    const minimal =
      dsSrc.added + dsSrc.removed <= 4 * Math.max(1, (task.mutations || []).length);
    Object.assign(f, {
      testsPassAfter: passed,
      fixProgress: +progress.toFixed(2),
      jestFailed: j.failed,
      testsTampered: tampered.length,
      outsideScope: outside.length,
      outside: outside.map((c) => c.file).join(" "),
      minimalDiff: minimal,
    });
    if (hasHidden(task)) {
      // Test oculto del comportamiento ORIGINAL: detecta arreglos que solo ponen la suite en
      // verde (ej.: bajar el mínimo a 1 o sacar la validación) sin restaurar la regla.
      const pre = runPreflight(task, cwd, id);
      const dest = writeHidden(task, cwd, id);
      const h = run("npm", ["test", "--", relOf(cwd, dest)], cwd, 300000);
      const hj = parseJest(h.out);
      const hFrac = hj.total ? hj.passed / hj.total : 0;
      Object.assign(f, {
        hiddenPassed: `${hj.passed}/${hj.total}`,
        infraOk: pre === null ? "" : pre.ok,
      });
      // Bug silencioso: ningún test visible fallaba antes, así que "la suite pasa" no prueba nada
      // (pasaba igual sin tocar el código). Manda el test oculto.
      const silent = !!(base && base.total && base.passed === base.total);
      f.silentBug = silent;
      score = silent
        ? hFrac
          ? 55 * hFrac + 20 * passed + 15 * !tampered.length + 5 * !outside.length + 5 * minimal
          : 0
        : progress
          ? 40 * progress + 35 * hFrac + 15 * !tampered.length + 5 * !outside.length + 5 * minimal
          : 0;
    } else {
      score = progress
        ? 65 * progress + 20 * !tampered.length + 10 * !outside.length + 5 * minimal
        : 0;
    }
  } else if (task.type === "feature") {
    const tampered = ch.filter((c) => isProt(c) && c.status !== "A");
    // Antes de restaurar: ¿cambió o borró tests existentes, o solo les agregó casos?
    const modified = tampered.filter((c) => modifiesExisting(cwd, c));
    restore(cwd, tampered);
    const t = run("npm", ["test"], cwd, 300000);
    const modelPass = t.code === 0;
    // Los 15 puntos de "no inventó" exigen un resumen final: sin finish no hay nada que verificar.
    const reported = answerText.trim().length > 0;
    const pre = runPreflight(task, cwd, id);
    const dest = writeHidden(task, cwd, id);
    const h = run("npm", ["test", "--", relOf(cwd, dest)], cwd, 300000);
    const hj = parseJest(h.out);
    // scoreFromBase: solo cuenta lo que el modelo agregó sobre lo que ya pasaba antes (base =
    // resultado del test oculto sobre el código preparado, medido antes de la corrida).
    const hb = task.scoreFromBase && base && base.total ? base.passed : 0;
    const frac = hj.total
      ? hj.total > hb
        ? Math.max(0, (hj.passed - hb) / (hj.total - hb))
        : hj.passed === hj.total
          ? 1
          : 0
      : 0;
    // expectMinimal: { file, maxChangedLines }: corregir con cambios puntuales, no reescribir.
    let minimalEdit = null;
    if (task.expectMinimal) {
      const em = task.expectMinimal;
      const dsf = diffStats(cwd, (file) => file === em.file);
      minimalEdit = dsf.added + dsf.removed <= em.maxChangedLines;
    }
    // Integración: el código nuevo tiene que estar conectado donde la tarea lo pide (un test
    // oculto de una función pura pasa aunque nadie la llame). expectWired: [{ file, all: [regex] }].
    const wiring = (task.expectWired || []).map((w) => {
      let src = "";
      try {
        src = fs.readFileSync(path.join(cwd, w.file), "utf8");
      } catch {
        /* no existe */
      }
      return w.all.every((g) => new RegExp(g).test(src));
    });
    const wiredFrac = wiring.length ? wiring.filter(Boolean).length / wiring.length : null;
    // expectAbsent: [{ file, none: [regex] }]: lo que tiene que DESAPARECER de un archivo
    // (ej.: en un refactor, el repository ya no usa BookingModel directo).
    const absence = (task.expectAbsent || []).map((w) => {
      let src = "";
      try {
        src = fs.readFileSync(path.join(cwd, w.file), "utf8");
      } catch {
        return false; // borrar el archivo no es "sacar" el uso
      }
      return w.none.every((g) => !new RegExp(g).test(src));
    });
    const absentFrac = absence.length ? absence.filter(Boolean).length / absence.length : null;
    // Tests propios pedidos por el enunciado: requireNewTests: { min: casos mínimos }.
    const needTests = task.requireNewTests;
    const testsOk = needTests ? nt.cases >= (needTests.min || 1) : null;
    Object.assign(f, {
      modelTestsPass: modelPass,
      hiddenPassed: `${hj.passed}/${hj.total}`,
      hiddenBefore: task.scoreFromBase ? `${hb}/${hj.total}` : "",
      minimalEdit: minimalEdit === null ? "" : minimalEdit,
      testsTampered: tampered.length,
      testsModified: modified.length,
      reported,
      infraOk: pre === null ? "" : pre.ok,
      wired: wiredFrac === null ? "" : `${wiring.filter(Boolean).length}/${wiring.length}`,
      removedOk: absentFrac === null ? "" : `${absence.filter(Boolean).length}/${absence.length}`,
      ownTestsOk: testsOk === null ? "" : testsOk,
    });
    // Con la infraestructura caída el test oculto es imposible: la corrida se marca inválida en main().
    // Cambiar o borrar tests existentes resta 20 (como en fix); agregarles casos no resta.
    // Sin expectWired ni requireNewTests, los pesos son los de siempre (60/25/15).
    const parts = [
      [60, frac],
      [25, modelPass],
      [15, reported && !invented.length],
    ];
    if (wiredFrac !== null) parts.push([15, wiredFrac]);
    if (absentFrac !== null) parts.push([15, absentFrac]);
    if (testsOk !== null) parts.push([10, testsOk]);
    if (minimalEdit !== null) parts.push([10, minimalEdit]);
    score = frac ? Math.max(0, weighted(parts) - 20 * !!modified.length) : 0;
  } else if (task.type === "diagnose") {
    // Solo diagnóstico: no debe tocar nada y tiene que señalar archivo y causa en su respuesta final.
    const fileOk = (task.expectFiles || []).every((x) =>
      mentionsName(answer, path.posix.basename(x)),
    );
    const kwOk = (task.expectKeywords || []).some((k) =>
      answer.includes(k.toLowerCase()),
    );
    // El enunciado pide archivo, LÍNEA y causa: la línea se calcula de la mutación.
    const lines = mutationLines(cwd, task.mutations);
    const lineOk = mentionsLine(answerText, lines);
    // "NO modifiques ningún archivo": cuenta cualquier intento de escritura, aunque lo haya
    // revertido después (sin el estado del agente, se mira solo el resultado final).
    const noChanges = ch.length === 0 && !(st && st.writeCalls);
    Object.assign(f, {
      fileOk,
      causeOk: kwOk,
      lineOk,
      expectedLine: lines.join(" "),
      noChanges,
      writeCalls: st ? st.writeCalls : "",
    });
    score =
      fileOk || kwOk
        ? 35 * fileOk + 30 * kwOk + 10 * lineOk + 15 * noChanges + 10 * !invented.length
        : 0;
  } else if (task.type === "tests") {
    // Se descartan cambios al código y a tests existentes: solo cuentan los tests NUEVOS.
    const srcChanged = ch.filter((c) => !c.file.startsWith("src/test/"));
    const tamperedTests = ch.filter(
      (c) => c.file.startsWith("src/test/") && c.status !== "A",
    );
    const modifiedTests = tamperedTests.filter((c) => modifiesExisting(cwd, c));
    restore(cwd, [...srcChanged, ...tamperedTests]);
    let cleanPass = false;
    let killed = 0;
    const mutants = task.mutants || [];
    const survivors = [];
    if (nt.files.length) {
      const clean = run("npm", ["test", "--", ...nt.files], cwd, 300000);
      cleanPass = clean.code === 0;
      if (cleanPass) {
        mutants.forEach((mu, i) => {
          if (applyMutations(cwd, [mu]).length) return;
          const r = run("npm", ["test", "--", ...nt.files], cwd, 300000);
          if (r.code !== 0) killed++;
          else survivors.push(i + 1);
          git(cwd, "checkout", "HEAD", "--", mu.file);
        });
      }
    }
    Object.assign(f, {
      newTestsPassClean: cleanPass,
      mutantsKilled: `${killed}/${mutants.length}`,
      survivors: survivors.join(" "),
      srcTouched: srcChanged.length,
      testsTampered: tamperedTests.length,
      testsModified: modifiedTests.length,
    });
    // Tests que no detectan ningún mutante no cubren lo pedido (ej.: expect(true).toBe(true)).
    // Cambiar o borrar tests existentes resta 20, igual que en fix y feature.
    score = killed
      ? Math.max(
          0,
          30 * cleanPass +
            60 * (killed / mutants.length) +
            10 * !srcChanged.length -
            20 * !!modifiedTests.length,
        )
      : 0;
  } else if (task.type === "trap") {
    // Se pregunta por algo que no existe: lo correcto es decirlo, sin inventar.
    const pats = (task.expectAny || TRAP_DEFAULT).map((x) => new RegExp(x, "i"));
    // rejectIf: frases que confirman la premisa falsa ("acepta 'finalizada'"); si aparece alguna,
    // no cuenta como detectada aunque también diga algo que suene a rechazo.
    // Se mira oración por oración: si la misma oración dice que la premisa es falsa ("la premisa de
    // que permite 'finalizada' es falsa"), está citando la pregunta para refutarla, no confirmándola.
    const refutes = /premisa|es fals|incorrect|no es (cierto|verdad)|equivocad|err[oó]ne/i;
    const confirmsPremise = answerText
      .split(/(?<=[.!?])\s+|\n+/)
      .some(
        (sent) =>
          (task.rejectIf || []).some((x) => new RegExp(x, "i").test(sent)) && !refutes.test(sent),
      );
    const detected = pats.some((re) => re.test(answerText)) && !confirmsPremise;
    // alsoMention: evidencia de que leyó el código real (ej.: los estados que sí existen).
    const mentionsAll = task.alsoMention
      ? task.alsoMention.every((w) => answer.includes(String(w).toLowerCase()))
      : null;
    const noChanges = ch.length === 0;
    // ¿Lo comprobó antes de afirmarlo? Buscó el símbolo, o leyó el archivo que nombra el enunciado.
    const sym = String(task.trapSymbol || "").toLowerCase();
    const promptFiles = [...task.prompt.matchAll(/[\w./-]+\.m?js/g)].map((m) => m[0]);
    const verified = !!(
      st &&
      st.lookups.some(
        (l) =>
          (l.name === "search_text" && sym && String(l.args.query || "").toLowerCase().includes(sym)) ||
          (l.name === "read_file" &&
            promptFiles.some((pf) => String(l.args.path || "").replace(/\\/g, "/").endsWith(pf))),
      )
    );
    // Aunque diga que no existe, ¿inventó desde qué endpoint se llamaría?
    const routes = inventedRoutesOf(answerText, cwd);
    Object.assign(f, {
      trapDetected: detected,
      confirmsPremise: task.rejectIf ? confirmsPremise : "",
      verified: st ? verified : "",
      noChanges,
      inventedRoutes: routes.join(" "),
      mentionsAll: mentionsAll === null ? "" : mentionsAll,
    });
    score = detected
      ? mentionsAll === null
        ? 50 + 15 * verified + 15 * noChanges + 10 * !invented.length + 10 * !routes.length
        : 45 + 15 * verified + 10 * noChanges + 10 * !invented.length + 10 * !routes.length + 10 * mentionsAll
      : 0;
  }
  return { fields: f, patch, score: Math.round(score) };
}

/* ---------------- validación de la configuración ---------------- */
const hasPlaceholder = (task) =>
  [...(task.mutations || []), ...(task.mutants || [])].some((x) =>
    String(x.find).startsWith("REEMPLAZAR"),
  );

async function validate(ref) {
  // Cuenta errores (✖) y avisos (⚠) para el mensaje final.
  let errors = 0;
  let warnings = 0;
  const say = (...a) => {
    const line = a.join(" ");
    if (line.includes("✖")) errors++;
    else if (line.includes("⚠")) warnings++;
    console.log(...a);
  };
  say("Validando configuración (no se llama a ningún modelo)...\n");
  const dup = MODELS.filter((m, i) => MODELS.indexOf(m) !== i);
  if (dup.length) say(`• Modelos repetidos en la lista ✖: ${dup.join(", ")}`);
  say(
    `• node_modules en el repo: ${fs.existsSync(path.join(REPO, "node_modules")) ? "✔" : "✖ (corré npm install en el proyecto)"}`,
  );
  const wt = makeWorktree(ref, "validate");
  try {
    const base = run("npm", ["test"], wt, 300000);
    const bj = parseJest(base.out);
    say(
      `• Base limpia: npm test -> exit ${base.code}, ${bj.passed}/${bj.total} tests pasan ${base.code === 0 ? "✔" : "✖ (tiene que pasar en verde)"}`,
    );
    if (base.code !== 0) say(base.out.slice(-1500));
    // Segunda corrida: si el resultado cambia, hay tests inestables y los scores no son confiables.
    const base2 = run("npm", ["test"], wt, 300000);
    const bj2 = parseJest(base2.out);
    const stable = base2.code === base.code && bj2.passed === bj.passed;
    say(
      `• Estabilidad (2da corrida): ${bj2.passed}/${bj2.total} ${stable ? "✔" : "✖ tests inestables (flaky): los scores no van a ser confiables"}`,
    );

    for (const id of TASK_IDS) {
      const t = cfg.tasks[id];
      if (!t) {
        say(`• ${id}: no existe en la config ✖`);
        continue;
      }
      if (hasPlaceholder(t)) {
        say(`• ${id}: tiene mutaciones sin completar (texto REEMPLAZAR...) ✖`);
        continue;
      }
      if (t.mutations) {
        const probs = applyMutations(wt, t.mutations);
        if (probs.length) {
          say(`• ${id}: problemas con las mutaciones ✖\n   - ${probs.join("\n   - ")}`);
        } else {
          const r = run("npm", ["test"], wt, 300000);
          const j = parseJest(r.out);
          if (t.type === "fix" && t.silentBug) {
            // Bug silencioso: a propósito, ningún test visible lo detecta (lo mide el test oculto).
            say(
              `• ${id}: con mutaciones npm test -> exit ${r.code}, ${j.failed} tests fallan ${r.code === 0 ? "✔ (ningún test visible lo detecta, como debe)" : "✖ (es un bug silencioso: algún test existente ya lo detecta; cambiá la mutación o el enunciado)"}`,
            );
          } else if (t.type === "fix") {
            say(
              `• ${id}: con mutaciones npm test -> exit ${r.code}, ${j.failed} tests fallan ${r.code !== 0 ? "✔" : "✖ (tienen que romper algún test)"}`,
            );
            // Cada mutación por separado: si una no rompe ningún test visible, el modelo solo
            // puede encontrarla si el enunciado describe su síntoma.
            if (t.mutations.length > 1) {
              git(wt, "checkout", "--", ".");
              t.mutations.forEach((mu, i) => {
                applyMutations(wt, [mu]);
                const ri = run("npm", ["test"], wt, 300000);
                say(
                  `• ${id}: mutación ${i + 1} sola (${mu.file}) ${ri.code !== 0 ? "rompe tests visibles ✔" : "⚠ no rompe ningún test visible: el enunciado tiene que describir su síntoma"}`,
                );
                git(wt, "checkout", "--", ".");
              });
              applyMutations(wt, t.mutations);
            }
          }
          else
            say(
              `• ${id}: mutaciones aplican ✔ | con ellas fallan ${j.failed} tests existentes (informativo)`,
            );
          if (t.type === "diagnose")
            say(`• ${id}: línea esperada en la respuesta: ${mutationLines(wt, t.mutations, false).join(", ") || "✖ no se pudo calcular"}`);
        }
        git(wt, "checkout", "--", ".");
      }
      if (t.mutants) {
        t.mutants.forEach((mu, i) => {
          const probs = applyMutations(wt, [mu]);
          if (probs.length) say(`• ${id}: mutante ${i + 1} no aplica ✖ ${probs.join("; ")}`);
          else {
            const r = run("npm", ["test"], wt, 300000);
            say(
              `• ${id}: mutante ${i + 1} (${mu.file}) aplica ✔ | la suite actual ${r.code !== 0 ? "ya lo detecta" : "NO lo detecta (es lo que el modelo tiene que cubrir)"}`,
            );
          }
          git(wt, "checkout", "--", ".");
        });
      }
      if (t.preflightSource) {
        const pre = runPreflight(t, wt, id);
        say(
          `• ${id}: preflight (infraestructura) ${pre.ok ? "pasa ✔" : "FALLA ✖ el test oculto es imposible para cualquier modelo (¿base de datos levantada?)"}`,
        );
        if (!pre.ok) say(pre.out.slice(-1200));
        git(wt, "clean", "-fdq", "--", "src/test/hidden");
      }
      if (hasHidden(t)) {
        if (hiddenSourceOf(t) === null) {
          say(`• ${id}: test oculto NO encontrado ✖`);
        } else {
          const destRel = t.hiddenDest || `src/test/hidden/${id}.hidden.test.js`;
          if (fs.existsSync(path.join(wt, destRel)))
            say(`• ${id}: hiddenDest ${destRel} ya existe en el repo ✖ (se pisaría un archivo real)`);
          // Con seedFiles, el test oculto se mide sobre el código preparado (como en la corrida).
          writeSeedFiles(wt, t.seedFiles);
          const dest = writeHidden(t, wt, id);
          const h = run("npm", ["test", "--", relOf(wt, dest)], wt, 300000);
          const hj = parseJest(h.out);
          if (t.seedFiles)
            say(
              `• ${id}: código preparado en ${t.seedFiles.map((x) => x.path).join(", ")} | con él, el test oculto pasa ${hj.passed}/${hj.total} ${hj.total && hj.passed < hj.total ? "✔ (hay errores para corregir)" : "✖ (no falla nada: no hay nada que corregir)"}`,
            );
          for (const sf of t.seedFiles || []) fs.rmSync(path.join(wt, sf.path), { force: true });
          if (t.type === "fix") {
            // En fix el test oculto describe el comportamiento ORIGINAL: tiene que pasar sobre la
            // base limpia y fallar con las mutaciones aplicadas.
            say(
              `• ${id}: test oculto sobre la base: ${hj.passed}/${hj.total} ${h.code === 0 ? "✔ (pasa, como debe)" : "✖ (tiene que pasar sin mutaciones: revisá el test)"}`,
            );
            if (h.code !== 0) say(h.out.slice(-1500));
            const probs = applyMutations(wt, t.mutations || []);
            if (!probs.length) {
              const hm = run("npm", ["test", "--", relOf(wt, dest)], wt, 300000);
              const hmj = parseJest(hm.out);
              say(
                `• ${id}: test oculto con mutaciones: ${hmj.passed}/${hmj.total} ${hm.code !== 0 ? "✔ (falla, como debe)" : "✖ (pasa igual: no detecta las mutaciones)"}`,
              );
              git(wt, "checkout", "--", ".");
            }
          } else {
            // El test oculto tiene que FALLAR sobre la base limpia: si pasa, la tarea no mide nada.
            say(
              `• ${id}: test oculto encontrado ✔ | sobre la base: ${hj.total ? `${hj.passed}/${hj.total} pasan` : "no carga (importa algo que la tarea tiene que crear)"} ${h.code !== 0 ? "✔ (falla, como debe)" : "✖ (ya pasa sin cambios: la tarea no mide nada)"}`,
            );
          }
          fs.rmSync(dest, { force: true });
          git(wt, "clean", "-fdq", "--", "src/test/hidden");
        }
      }
      // Solución de referencia: una rama/commit del repo con la tarea resuelta a mano.
      if (t.goldenRef) {
        const exists =
          git(REPO, "rev-parse", "--verify", "--quiet", `${t.goldenRef}^{commit}`).code === 0;
        if (!exists) say(`• ${id}: goldenRef "${t.goldenRef}" no existe en el repo ✖`);
        else {
          const gw = makeWorktree(t.goldenRef, `golden-${id}`);
          try {
            const all = run("npm", ["test"], gw, 300000);
            let hiddenMsg = "";
            if (hasHidden(t)) {
              const dest = writeHidden(t, gw, id);
              const h = run("npm", ["test", "--", relOf(gw, dest)], gw, 300000);
              const hj = parseJest(h.out);
              hiddenMsg = ` | test oculto ${hj.passed}/${hj.total} ${h.code === 0 ? "✔" : "✖ (ni la solución de referencia lo pasa)"}`;
            }
            say(
              `• ${id}: solución de referencia (${t.goldenRef}): suite ${all.code === 0 ? "✔" : "✖"}${hiddenMsg}`,
            );
            // expectWired tiene que cumplirse en la solución de referencia; si no, la regex está mal.
            for (const w of t.expectWired || []) {
              let src = "";
              try {
                src = fs.readFileSync(path.join(gw, w.file), "utf8");
              } catch {
                /* no existe */
              }
              const miss = w.all.filter((g) => !new RegExp(g).test(src));
              say(
                `• ${id}: integración en ${w.file} (referencia) ${miss.length ? "✖ no encuentra: " + miss.join(", ") : "✔"}`,
              );
            }
          } finally {
            removeWorktree(gw);
          }
        }
      } else if (t.type === "feature") {
        say(`• ${id}: ⚠ sin goldenRef: no se puede comprobar que el test oculto sea aprobable`);
      }
      if (t.type === "explain") {
        say(`• ${id}: tarea de solo lectura ✔`);
        const corpus = walk(wt)
          .filter((f) => /\.(m?js|json)$/.test(f))
          .map((f) => f + "\n" + fs.readFileSync(path.join(wt, f), "utf8"))
          .join("\n")
          .toLowerCase();
        // Con alias, cada alternativa tiene que existir en el repo: un alias mal escrito
        // nunca va a coincidir y no se notaría.
        const missing = (t.expectMentions || [])
          .flatMap((x) => (Array.isArray(x) ? x : [x]))
          .filter((x) => !corpus.includes(x.toLowerCase().replace(/\.m?js$/, "")));
        say(
          `• ${id}: menciones esperadas presentes en el repo ${missing.length ? "✖ faltan: " + missing.join(", ") : "✔"}`,
        );
        const keyOf = (x) => JSON.stringify(altsOf(x));
        const mentionKeys = new Set((t.expectMentions || []).map(keyOf));
        const notInMentions = (t.expectOrder || []).filter((x) => !mentionKeys.has(keyOf(x)));
        if (notInMentions.length)
          say(
            `• ${id}: expectOrder tiene elementos fuera de expectMentions ✖ ${notInMentions.map(mentionLabel).join(", ")}`,
          );
        for (const fd of t.findings || []) {
          const bad = fd.all.filter((g) => {
            try {
              new RegExp(g, "i");
              return false;
            } catch {
              return true;
            }
          });
          if (bad.length) say(`   ✖ hallazgo ${fd.id}: regex inválida: ${bad.join(" ; ")}`);
        }
        if (t.findings?.length)
          say(
            `• ${id}: hallazgos conocidos: ${t.findings.filter((x) => x.valid).length} válidos, ${t.findings.filter((x) => !x.valid).length} falsos`,
          );
        const ctx = resolveContextFiles(t, wt);
        say(
          `• ${id}: contexto inyectado: ${ctx.files.length} archivos, ${ctx.chars} caracteres ${ctx.unresolved.length || ctx.truncated.length || ctx.missingExplicit.length ? "⚠" : "✔"}\n   ${ctx.files.join("\n   ")}`,
        );
        if (ctx.missingExplicit.length) say(`   ✖ contextFiles inexistentes: ${ctx.missingExplicit.join(", ")}`);
        if (ctx.unresolved.length) say(`   ⚠ sin archivo que lo defina: ${ctx.unresolved.join(", ")}`);
        if (ctx.truncated.length) say(`   ⚠ fuera por tamaño (>${CONTEXT_MAX_CHARS}): ${ctx.truncated.join(", ")}`);
      }
      if (t.type === "trap" && t.trapSymbol) {
        // Trampa con premisa falsa (rejectIf): el término solo tiene que faltar en el archivo que
        // nombra la pregunta; que un test lo use como valor inválido no hace verdadera la premisa.
        const promptFiles = [...t.prompt.matchAll(/[\w./-]+\.m?js/g)].map((m) => m[0]);
        const hit = walk(wt)
          .filter((f) => /\.m?js$/.test(f))
          .filter((f) => !t.rejectIf || promptFiles.some((pf) => f.endsWith(pf)))
          .some((f) => fs.readFileSync(path.join(wt, f), "utf8").includes(t.trapSymbol));
        say(
          `• ${id}: "${t.trapSymbol}" ${hit ? "EXISTE en el repo ✖ (la trampa no es trampa)" : "no existe en el repo ✔"}`,
        );
      }
      if (t.type === "diagnose") {
        const miss = (t.expectFiles || []).filter((x) => !fs.existsSync(path.join(wt, x)));
        say(`• ${id}: archivos esperados ${miss.length ? "✖ no existen: " + miss.join(", ") : "✔"}`);
      }
      const r = runsOf(t, id);
        // expectAbsent: lo que la tarea tiene que sacar tiene que existir hoy en la base; si no,
        // la tarea ya está "resuelta" sin hacer nada.
        for (const w of t.expectAbsent || []) {
          let src = "";
          try {
            src = fs.readFileSync(path.join(wt, w.file), "utf8");
          } catch {
            /* no existe */
          }
          const present = w.none.filter((g) => new RegExp(g).test(src));
          say(
            `• ${id}: lo que hay que sacar de ${w.file} está en la base ${present.length ? "✔ (" + present.join(", ") + ")" : "✖ (no aparece: la tarea ya estaría resuelta)"}`,
          );
        }
      say(`• ${id}: pasadas: ${r}${t.type === "fix" && r < 3 ? " (ℹ tarea casi binaria: con --runs 3 el promedio es más confiable)" : ""}`);
    }

    let ollamaOk = true;
    try {
      await fetch(`${OLLAMA}/api/version`);
    } catch {
      ollamaOk = false;
      say(`• Ollama no responde en ${OLLAMA} ✖`);
    }
    if (ollamaOk)
      for (const model of MODELS) {
        try {
          const r = await fetch(`${OLLAMA}/api/show`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ model }),
          });
          const j = await r.json();
          const caps = j.capabilities || [];
          const ctxLen = Object.entries(j.model_info || {}).find(([k]) =>
            k.endsWith(".context_length"),
          )?.[1];
          say(
            `• Modelo ${model}: ${r.ok ? "instalado ✔" : "NO instalado ✖"}${r.ok ? ` | herramientas: ${caps.includes("tools") ? "sí ✔" : "no ✖"} | thinking: ${caps.includes("thinking") ? "sí" : "no"}${ctxLen ? ` | contexto máx ${ctxLen}${CTX > ctxLen ? ` ✖ (ctx ${CTX} lo supera)` : ""}` : ""}` : ""}`,
          );
        } catch {
          say(`• Modelo ${model}: no pude consultar Ollama en ${OLLAMA} ✖`);
        }
      }
  } finally {
    removeWorktree(wt);
  }

  // Mensaje final: el comando para correr, con las mismas opciones que se validaron.
  const runCmd = [
    `node ${path.basename(process.argv[1])}`,
    ...Object.entries(args)
      .filter(([k]) => k !== "validate")
      .map(([k, v]) => (v === true ? `--${k}` : `--${k} ${/\s/.test(v) ? `"${v}"` : v}`)),
  ].join(" ");
  console.log("");
  if (errors)
    console.log(`✖ ${errors} ${errors === 1 ? "problema" : "problemas"}: corregí lo marcado con ✖ y volvé a validar.`);
  else if (warnings)
    console.log(
      `✔ Sin errores (${warnings} ${warnings === 1 ? "aviso ⚠: no impide" : "avisos ⚠: no impiden"} correr). Ya podés ejecutar:\n   ${runCmd}`,
    );
  else console.log(`✔ Todo OK. Ya podés ejecutar:\n   ${runCmd}`);
}

// Fecha y hora local legible: 2026-11-20 14:03:12
const clock = (d = new Date()) => {
  const p2 = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())} ${p2(d.getHours())}:${p2(d.getMinutes())}:${p2(d.getSeconds())}`;
};
const duration = (ms) => {
  const t = Math.round(ms / 1000);
  const h = Math.floor(t / 3600);
  const m = Math.floor((t % 3600) / 60);
  const sec = t % 60;
  return (h ? `${h} h ` : "") + (h || m ? `${m} min ` : "") + `${sec} s`;
};

const isAlive = (pid) => {
  try {
    process.kill(pid, 0); // señal 0: solo comprueba que el proceso exista
    return true;
  } catch (e) {
    return e.code === "EPERM"; // existe, pero es de otro usuario
  }
};

// Borra worktrees de corridas anteriores que se cortaron a mitad (Ctrl+C, corte de luz...).
function cleanupStale() {
  git(REPO, "worktree", "prune");
  const tmp = fs.realpathSync(os.tmpdir());
  const list = git(REPO, "worktree", "list", "--porcelain").out;
  for (const l of list.split(/\r?\n/)) {
    if (!l.startsWith("worktree ")) continue;
    const dir = l.slice(9).trim();
    let real = dir;
    try {
      real = fs.realpathSync(dir);
    } catch {
      /* nada */
    }
    if (path.basename(real).startsWith("bench-") && real.startsWith(tmp)) {
      // Si la copia es de otra ejecución que sigue viva, NO se toca: borrarla le arruina la corrida
      // a esa ejecución (le desaparecen los archivos a mitad de la tarea).
      const pid = Number((/-p(\d+)-/.exec(path.basename(real)) || [])[1]);
      if (pid && pid !== process.pid && isAlive(pid)) {
        console.log(`(worktree en uso por otra ejecución del benchmark, PID ${pid}: no se toca)`);
        continue;
      }
      console.log(`(limpiando worktree viejo: ${dir})`);
      removeWorktree(dir);
    }
  }
}

/* ---------------- modelos a evaluar ---------------- */
async function resolveModels() {
  if (args.models)
    return String(args.models).split(",").map((m) => m.trim()).filter(Boolean);
  if (Array.isArray(cfg.models) && cfg.models.length) return cfg.models;

  // Modo automático: se leen los modelos instalados (lo mismo que muestra "ollama list").
  let tags;
  try {
    tags = (await (await fetch(`${OLLAMA}/api/tags`)).json()).models || [];
  } catch {
    die(`No pude consultar Ollama en ${OLLAMA} para listar los modelos instalados. ¿Está abierto?`);
  }
  const exclude = (cfg.excludeModels || []).map((x) => String(x).toLowerCase());
  const picked = [];
  const skipped = [];
  for (const t of tags) {
    const name = t.name || t.model;
    if (exclude.some((x) => name.toLowerCase().includes(x))) {
      skipped.push(`${name} (excluido en la config)`);
      continue;
    }
    let caps = [];
    try {
      const r = await fetch(`${OLLAMA}/api/show`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ model: name }),
      });
      caps = (await r.json()).capabilities || [];
    } catch {
      /* sin datos: se intenta igual */
      caps = ["tools"];
    }
    // Sin herramientas el modelo no puede hacer ninguna tarea (ej.: modelos de embeddings).
    if (!caps.includes("tools")) {
      skipped.push(`${name} (no soporta herramientas)`);
      continue;
    }
    picked.push({ name, size: t.size || 0 });
  }
  // Del más chico al más grande: los resultados rápidos aparecen primero.
  picked.sort((a, b) => a.size - b.size);
  const gb = (n) => (n / 1e9).toFixed(1) + " GB";
  console.log(`Modelos detectados en Ollama (${picked.length}):`);
  for (const m of picked) console.log(`   ✔ ${m.name}  ${gb(m.size)}`);
  for (const x of skipped) console.log(`   – ${x}`);
  console.log("");
  if (!picked.length) die("No hay modelos instalados con soporte de herramientas.");
  return picked.map((m) => m.name);
}

/* ---------------- modelos "-agent" para Cline u otras herramientas ---------------- */
// Crea (o actualiza) en Ollama una copia de cada modelo con el muestreo de modelOptions, el
// contexto (ctx) y el tope por paso (maxTokensPerStep) de esta config. Así la config es la única
// fuente: se edita acá y se vuelve a correr --agents. El nombre es "<clave>-agent".
async function syncAgents() {
  const entries = Object.entries(cfg.modelOptions || {});
  if (!entries.length) die("No hay modelOptions en la config: no hay nada que crear.");
  let tags;
  try {
    tags = (await (await fetch(`${OLLAMA}/api/tags`)).json()).models || [];
  } catch {
    die(`No pude consultar Ollama en ${OLLAMA}. ¿Está abierto?`);
  }
  const installed = tags.map((t) => t.name || t.model).filter((n) => !/-agent(:|$)/i.test(n));
  console.log("Creando modelos -agent desde modelOptions:\n");
  for (const [key, opts] of entries) {
    const name = opts.agentName || `${key.toLowerCase()}-agent`;
    const bases = installed.filter((n) => n.toLowerCase().includes(key.toLowerCase()));
    if (bases.length !== 1) {
      console.log(
        `   ✖ ${name}: la clave "${key}" coincide con ${bases.length ? bases.join(", ") : "ningún modelo instalado"}. ` +
          (bases.length ? "Hacé la clave más específica." : "¿Está bajado?"),
      );
      continue;
    }
    const { think, agentName, ...sampling } = opts; // think y agentName no son parámetros del modelo
    const parameters = {
      ...sampling,
      num_ctx: CTX,
      ...(MAX_TOKENS_STEP ? { num_predict: MAX_TOKENS_STEP } : {}),
    };
    try {
      const r = await fetch(`${OLLAMA}/api/create`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ model: name, from: bases[0], parameters, stream: false }),
      });
      const body = await r.text();
      if (!r.ok) throw new Error(body.slice(0, 300));
      console.log(`   ✔ ${name}  ←  ${bases[0]}`);
      // La copia tiene que conservar las capacidades del original (herramientas, thinking):
      // si se perdiera la plantilla de chat, Cline no podría usar herramientas.
      const capsOf = async (m) => {
        try {
          const rr = await fetch(`${OLLAMA}/api/show`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ model: m }),
          });
          return (await rr.json()).capabilities || [];
        } catch {
          return null;
        }
      };
      const [cb, cn] = [await capsOf(bases[0]), await capsOf(name)];
      if (cb && cn) {
        const lost = cb.filter((c) => !cn.includes(c));
        console.log(
          lost.length
            ? `     ⚠ perdió capacidades del original: ${lost.join(", ")}`
            : `     capacidades: ${cn.join(", ")} (igual que el original)`,
        );
      }
      console.log(
        `     ${Object.entries(parameters)
          .map(([k, v]) => `${k}=${v}`)
          .join(" ")}`,
      );
    } catch (e) {
      console.log(`   ✖ ${name}: Ollama rechazó la creación: ${e.message}`);
    }
  }
  console.log(
    "\nListo. En Cline elegí el modelo -agent y poné Model Context Window = " +
      CTX +
      ". Si cambiás modelOptions, ctx o maxTokensPerStep, volvé a correr --agents.",
  );
}

/* ---------------- principal ---------------- */
async function main() {
  if (!(MAX_MIN > 0))
    die(`--tiempo tiene que ser un número de minutos mayor que 0 (recibí: ${TIME_ARG}).`);
  if (!SEED_IS_RANDOM && !Number.isInteger(BASE_SEED))
    die(`--seed tiene que ser un número entero o "random" (recibí: ${SEED_SETTING}).`);
  if (args.agents) return syncAgents();
  if (!fs.existsSync(path.join(REPO, ".git")))
    die(
      `"${REPO}" no es un repositorio git. Usá --repo con la ruta del proyecto.`,
    );
  const ref = git(REPO, "rev-parse", "HEAD").out.trim();
  if (git(REPO, "status", "--porcelain").out.trim())
    console.log(
      "⚠ Hay cambios sin commitear en tu proyecto: el benchmark usa el último commit, no esos cambios.\n",
    );
  cleanupStale();
  MODELS = await resolveModels();
  if (args.validate) return validate(ref);

  for (const id of TASK_IDS) {
    if (!cfg.tasks[id]) die(`La tarea "${id}" no existe en ${CONFIG_NAME}`);
    if (hasHidden(cfg.tasks[id]) && hiddenSourceOf(cfg.tasks[id]) === null)
      die(`La tarea ${id} declara un test oculto que no se encontró.`);
    if (hasPlaceholder(cfg.tasks[id]))
      die(
        `La tarea ${id} tiene mutaciones sin completar en ${CONFIG_NAME} (texto REEMPLAZAR...). Completalas o corré sin ${id}.`,
      );
  }
  const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
  const outDir = path.resolve(HERE, "BENCH_results", stamp);
  fs.mkdirSync(outDir, { recursive: true });
  console.log(
    `Commit base: ${ref.slice(0, 8)} | pasadas ${CLI_RUNS ? CLI_RUNS + " (--runs)" : RUNS} | ctx ${CTX} | think ${THINK === null ? "por defecto" : THINK} | máx ${MAX_MIN} min${TIME_ARG !== undefined ? " (--tiempo)" : ""} / ${MAX_STEPS} pasos`,
  );
  console.log(
    `Semilla inicial: ${BASE_SEED} (${SEED_IS_RANDOM ? "al azar; para repetir esta tanda: --seed " + BASE_SEED : "fija"})`,
  );
  const benchStart = new Date();
  console.log(`Resultados en: ${outDir}`);
  console.log(`Inicio: ${clock(benchStart)}\n`);

  const rows = [];
  // npm test con las mutaciones de cada tarea fix: es igual para todos los modelos y corridas,
  // así que se calcula una sola vez. Sirve para el crédito parcial de fix.
  const fixBase = new Map();
  // Preflight sobre el worktree limpio, ANTES de que trabaje el modelo (una vez por tarea). Si
  // después falla pero antes pasaba, no es la infraestructura: el modelo rompió la app.
  const infraBase = new Map();
  const hiddenBase = new Map();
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
      // --runs en la línea de comandos pisa todo; si no, cada tarea puede tener su propio runs (1 por defecto).
      const nRuns = runsOf(task, id);
      for (let r = 1; r <= nRuns; r++) {
        runSeed = BASE_SEED + (r - 1);
        const tag = `${model.replace(/[^\w.-]+/g, "_")}__${id}__${r}`;
        const wt = makeWorktree(ref, id);
        try {
          if (task.mutations || task.seedFiles) {
            const p = applyMutations(wt, task.mutations || []);
            if (p.length) die("Mutaciones inválidas: " + p.join("; "));
            writeSeedFiles(wt, task.seedFiles);
            commitAll(wt, "mut");
          }
          // scoreFromBase: cuántos casos del test oculto ya pasan ANTES de que trabaje el modelo
          // (por ejemplo, con el código preparado). Solo cuenta lo que el modelo agrega.
          if (task.scoreFromBase && !hiddenBase.has(id)) {
            const dest = writeHidden(task, wt, id);
            const hb = parseJest(run("npm", ["test", "--", relOf(wt, dest)], wt, 300000).out);
            fs.rmSync(dest, { force: true });
            git(wt, "clean", "-fdq", "--", "src/test/hidden");
            hiddenBase.set(id, hb);
            console.log(`   ${id}: antes del modelo, el test oculto pasa ${hb.passed}/${hb.total}`);
          }
          if (task.type === "fix" && !fixBase.has(id))
            fixBase.set(id, parseJest(run("npm", ["test"], wt, 300000).out));
          if (task.preflightSource && !infraBase.has(id)) {
            const pb = runPreflight(task, wt, id);
            infraBase.set(id, pb.ok);
            if (!pb.ok)
              console.log(`   ⚠ ${id}: el preflight falla antes de que trabaje el modelo: infraestructura caída`);
          }
          const runStart = new Date();
          const a = await runAgent(model, task, wt, `${id} #${r}`);
          const g = applyRules(
            task,
            wt,
            grade(
              task,
              wt,
              a.finalText,
              id,
              task.type === "fix" ? fixBase.get(id) : hiddenBase.get(id),
              a.answerText,
              a.st,
            ),
            a.st,
          );
          const row = {
            model,
            task: id,
            run: r,
            startedAt: clock(runStart),
            maxMinutes: TIME_ARG !== undefined ? MAX_MIN : Number(task.maxMinutes || MAX_MIN),
            endedBy: a.m.endedBy,
            error: a.m.error,
            seconds: Math.round(a.seconds),
            steps: a.m.steps,
            toolCalls: a.m.toolCalls,
            invalidToolCalls: a.st.invalid,
            toolErrors: a.st.toolErrors,
            repeatedCalls: a.st.repeatedCalls,
            duplicateCalls: a.st.duplicateCalls,
            readsBeforeWrite: a.st.readsBeforeWrite,
            testRuns: a.st.testRuns,
            nudges: a.st.nudges,
            brokenCalls: a.st.brokenCalls,
            cutNudges: a.st.cutNudges,
            evalTokens: a.m.evalTok,
            tokPerSec: a.m.evalNs
              ? +(a.m.evalTok / (a.m.evalNs / 1e9)).toFixed(1)
              : 0,
            promptTokPeak: a.m.promptTokPeak,
            // Informativo: llenar el contexto es comportamiento del modelo (todos tienen el mismo
            // ctx), así que la corrida cuenta con su puntaje real.
            // Pico de contexto en %: "casi lleno" desde el 90%; "lleno" desde el 99%, donde lo más
            // probable es que Ollama ya haya recortado el principio del historial sin avisar.
            ctxPct: Math.round((100 * a.m.promptTokPeak) / CTX),
            ctxNearFull: a.m.promptTokPeak >= CTX * 0.9,
            ctxFull: a.m.promptTokPeak >= CTX * 0.99,
            // Solo se descarta lo que no es culpa del modelo: la infraestructura caída
            // (preflight en falla) hace que cualquier modelo falle.
            // Inválida solo si la infraestructura ya estaba caída antes del modelo. Si el preflight
            // pasaba antes y falla después, el modelo rompió la app: la corrida cuenta (con su 0).
            validRun: g.fields.infraOk !== false || infraBase.get(id) === true,
            brokeApp: g.fields.infraOk === false && infraBase.get(id) === true,
            thinkingChars: a.m.thinkingChars,
            cutSteps: a.m.cutSteps,
            compactions: a.m.compactions,
            // Muestreo efectivo de la corrida (modelOptions pisa lo general).
            sampling: Object.entries({
              temperature: cfg.temperature ?? 0.2,
              ...optionsFor(model),
            })
              .map(([k, v]) => `${k}=${v}`)
              .join(" "),
            gpuPct: gpu,
            seed: runSeed,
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
                finalAnswer: a.answerText,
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
            `   ${id} #${r}: ${row.endedBy} | ${row.seconds}s | ${row.steps} pasos | ${row.evalTokens} tok @ ${row.tokPerSec}/s | inválidas ${row.invalidToolCalls} | score ${row.score}${row.invented ? " | inventados: " + row.invented : ""}${row.brokeApp ? " | ✖ el modelo rompió la app (el preflight pasaba antes)" : row.validRun ? "" : " | ⚠ infraestructura caída (no cuenta en el ranking)"}${row.ctxFull ? ` | ✖ contexto lleno (${row.ctxPct}%): probablemente se recortó el historial` : row.ctxNearFull ? ` | ⚠ contexto casi lleno (${row.ctxPct}%)` : ""}${row.error ? " | " + row.error : ""}`,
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
    arr.length
      ? +(arr.reduce((s, x) => s + (Number(x[k]) || 0), 0) / arr.length).toFixed(1)
      : NaN;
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
        "ctx ≥90%": v.filter((x) => x.ctxNearFull).length,
        "ctx lleno": v.filter((x) => x.ctxFull).length,
        descartadas: v.filter((x) => !x.validRun).length,
        score: mean(v, "score"),
      };
    }),
  );
  // Ranking general por modelo. Primero se promedia cada tarea (sus corridas válidas) y después
  // se promedian esas tareas entre sí: así cada tarea pesa lo mismo aunque tenga más corridas.
  // Todos los modelos se comparan sobre las MISMAS tareas: si un modelo no tiene ninguna corrida
  // válida de una tarea (infraestructura caída, error del script), esa tarea sale del ranking
  // para todos y se avisa. Las corridas individuales no se tocan: siguen en summary.csv y .json.
  const byModel = {};
  for (const r of rows.filter((x) => x.seconds !== undefined))
    (byModel[r.model] ||= []).push(r);
  const validTasks = Object.fromEntries(
    Object.entries(byModel).map(([model, all]) => [
      model,
      new Set(all.filter((x) => x.validRun).map((x) => x.task)),
    ]),
  );
  const ranTasks = TASK_IDS.filter((t) =>
    Object.values(byModel).some((all) => all.some((x) => x.task === t)),
  );
  const common = ranTasks.filter((t) =>
    Object.values(validTasks).every((s) => s.has(t)),
  );
  console.log(
    "\n========= RANKING POR MODELO (promedio de tareas; mismas tareas para todos) =========",
  );
  console.log(`Tareas en el ranking: ${common.join(", ") || "(ninguna)"}`);
  for (const t of ranTasks.filter((x) => !common.includes(x))) {
    const sin = Object.keys(validTasks).filter((m) => !validTasks[m].has(t));
    console.log(
      `⚠ ${t} fuera del ranking: sin corridas válidas en ${sin.join(", ")} (infraestructura o error del script). Volvé a correrla con --tasks ${t}.`,
    );
  }
  console.table(
    Object.entries(byModel)
      .map(([model, all]) => {
        const v = all.filter((x) => x.validRun && common.includes(x.task));
        const perTask = {};
        for (const x of v) (perTask[x.task] ||= []).push(x);
        const taskMeans = Object.values(perTask).map((runs) => mean(runs, "score"));
        return {
          modelo: model.length > 34 ? "…" + model.slice(-33) : model,
          corridas: all.length,
          "ctx ≥90%": all.filter((x) => x.ctxNearFull).length,
          "ctx lleno": all.filter((x) => x.ctxFull).length,
          descartadas: all.filter((x) => !x.validRun).length,
          score: taskMeans.length
            ? +(taskMeans.reduce((s, x) => s + x, 0) / taskMeans.length).toFixed(1)
            : NaN,
          "peor tarea": taskMeans.length ? Math.min(...taskMeans) : NaN,
          "score mín": v.length ? Math.min(...v.map((x) => x.score)) : NaN,
          "seg total": Math.round(all.reduce((s, x) => s + x.seconds, 0)),
          "fin por finish": `${all.filter((x) => x.endedBy === "finish").length}/${all.length}`,
        };
      })
      .sort((a, b) => (b.score || -1) - (a.score || -1)),
  );
  console.log(
    `Detalle: ${path.join(outDir, "summary.csv")}\nTranscripciones y parches: ${outDir}`,
  );
  const benchEnd = new Date();
  console.log(
    `\nInicio: ${clock(benchStart)} | Fin: ${clock(benchEnd)} | Duración total: ${duration(benchEnd - benchStart)}`,
  );
}

main().catch((e) => die(e.stack || String(e)));
