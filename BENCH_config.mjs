/*
 * Configuración del benchmark (la lee BENCH_runner.mjs). Todo en un solo archivo.
 *
 * Las tareas están ordenadas de la más fácil a la más difícil (t12), según lo medido.
 * Se sacaron t1, t2, t3, t7 y t9 (las cubren t6, t15, t8/t11/t12 y t13/t14); los números quedaron
 * igual a propósito, para que sigan coincidiendo con los archivos de resultados.
 * Filtro rápido para un modelo nuevo: t6, t4 y t5.
 *
 * Modelos: con "models": "auto" se evalúan todos los de "ollama list" que soportan herramientas;
 * se ignoran los que coincidan con "excludeModels". --models en la línea de comandos pisa ambos.
 *
 * Campos por tarea:
 *   type             explain | fix | feature | diagnose | tests | trap
 *   prompt           enunciado que recibe el modelo
 *   runs             corridas de esta tarea (si no, usa "runs" general; --runs pisa todo)
 *   protected        rutas que el modelo no puede tocar (sus cambios se revierten antes de corregir)
 *   mutations        cambios que se aplican ANTES del modelo (fix, diagnose)
 *   mutants          cambios que se aplican DESPUÉS, de a uno, para ver si los tests del modelo los detectan (tests)
 *   hiddenTestSource test oculto embebido; se escribe en hiddenDest al corregir (feature)
 *   preflightSource  test que tiene que pasar sobre la base: comprueba la infraestructura (feature)
 *   goldenRef        rama o commit del repo con la tarea resuelta a mano; --validate comprueba que
 *                    el test oculto pasa con esa solución. Recomendado: crealo para t8, t10, t11 y t12.
 *   contextFiles / contextAuto   archivos que se inyectan en el prompt (explain)
 *   expectMentions / expectOrder qué tiene que nombrar la explicación y en qué orden (explain);
 *                    un elemento puede ser una lista de alias: ["bookings.mongo.dao", "BookingsMongoDAO"]
 *   findings         hallazgos conocidos para la parte "vulnerabilidad o mala práctica" (explain),
 *                    marcados como válidos o falsos; lo que no reconoce queda para revisar a mano.
 *                    credit (0..1, por defecto 1): cuánto vale un hallazgo válido; menos para los
 *                    genéricos (aplican a cualquier API) o los que están fuera del flujo pedido
 *   hiddenTestSource también en fix: describe el comportamiento original (pasa sobre la base,
 *                    falla con las mutaciones) y atrapa arreglos que solo ponen la suite en verde
 *   expectWired      [{ file, all: [regex] }] (feature): el código nuevo tiene que estar conectado ahí
 *   requireNewTests  { min } (feature): casos de test nuevos que pide el enunciado
 *
 * Generales: modelOptions = muestreo por modelo (pisa temperature); maxTokensPerStep = tope de
 * tokens por paso. El CSV registra el muestreo efectivo (sampling) y los pasos cortados (cutSteps).
 *   expectFiles / expectKeywords qué tiene que señalar el diagnóstico (diagnose)
 *   trapSymbol       símbolo inexistente por el que se pregunta (trap)
 *
 * Los tests van como String.raw: si alguno necesita comillas invertidas (`) o ${...},
 * pasalo a un archivo aparte y referencialo con hiddenTest: "archivo.js".
 */

/* ======================= TESTS OCULTOS ======================= */
const QUICK_HIDDEN = String.raw`import request from "supertest";
import app from "../../app.js";

describe("reserva rápida oculto", () => {
  it("crea la reserva y agrega el servicio en un solo paso", async () => {
    const serviceRes = await request(app)
      .post("/api/services")
      .send({
        name: "Corte Rapido",
        description: "Corte de pelo rapido",
        price: 150,
        duration: 30,
        category: "corte",
        available: true,
      });
    const serviceId = serviceRes.body.payload._id;

    const response = await request(app).post("/api/bookings/quick").send({
      clientName: "Juan Perez",
      clientEmail: "juan@test.com",
      date: "2030-05-01",
      time: "14:00",
      serviceId,
    });

    expect([200, 201]).toContain(response.status);
    const services = response.body.payload.services;
    expect(services.length).toBe(1);
    // Acepta el servicio como id o populado ({ _id, ... }).
    const s = services[0].service;
    expect(String(s?._id ?? s)).toBe(String(serviceId));
  });

  it("el servicio queda guardado en la base, no solo en la respuesta", async () => {
    const serviceRes = await request(app)
      .post("/api/services")
      .send({
        name: "Corte Express",
        description: "Corte de pelo rapido",
        price: 150,
        duration: 30,
        category: "corte",
        available: true,
      });
    const serviceId = serviceRes.body.payload._id;
    const created = await request(app).post("/api/bookings/quick").send({
      clientName: "Ana Lopez",
      clientEmail: "ana@test.com",
      date: "2030-05-02",
      time: "10:00",
      serviceId,
    });
    const get = await request(app).get("/api/bookings/" + created.body.payload._id);
    expect(get.status).toBe(200);
    expect(get.body.payload.services.length).toBe(1);
    const s = get.body.payload.services[0].service;
    expect(String(s?._id ?? s)).toBe(String(serviceId));
  });
});
`;

const INFRA_PREFLIGHT = String.raw`import request from "supertest";
import app from "../../app.js";

// Preflight: si esto falla, la app o la base de datos no funcionan en el entorno de test
// y los tests ocultos por HTTP (arreglo de 2 bugs y reserva rápida) son imposibles para cualquier modelo.
describe("preflight de infraestructura", () => {
  it("POST /api/services crea un servicio", async () => {
    const res = await request(app)
      .post("/api/services")
      .send({
        name: "Corte Rapido",
        description: "Corte de pelo rapido",
        price: 150,
        duration: 30,
        category: "corte",
        available: true,
      });
    expect([200, 201]).toContain(res.status);
    expect(res.body?.payload?._id).toBeDefined();
  });
});
`;

// Test oculto del arreglo de 2 bugs: describe el comportamiento ORIGINAL (antes de las mutaciones). Detecta
// arreglos que solo ponen la suite en verde sin restaurar la regla: bajar el mínimo a 1,
// sacar la validación de estados, etc. --validate comprueba que pase sobre la base limpia
// y falle con las mutaciones aplicadas.
const FIX_HIDDEN = String.raw`import request from "supertest";
import app from "../../app.js";

const servicio = (name) => ({
  name,
  description: "Corte de pelo rapido",
  price: 150,
  duration: 30,
  category: "corte",
  available: true,
});
const nuevaReserva = async () => {
  const r = await request(app).post("/api/bookings").send({
    clientName: "Ana Lopez",
    clientEmail: "ana@test.com",
    date: "2030-06-01",
    time: "10:00",
  });
  return r.body.payload._id;
};

// Un test por regla, con el caso que acepta y el que rechaza juntos: un "arreglo" que afloja la
// regla (mínimo 1, sin validar estados) pierde la regla entera, no un caso suelto.
describe("fix oculto: comportamiento original", () => {
  it("nombre de servicio: mínimo 2 caracteres", async () => {
    const ok = await request(app).post("/api/services").send(servicio("Co"));
    expect([200, 201]).toContain(ok.status);
    const corto = await request(app).post("/api/services").send(servicio("C"));
    expect(corto.status).toBeGreaterThanOrEqual(400);
  });
  it("estados de reserva: pendiente, confirmada y cancelada; nada más", async () => {
    for (const status of ["confirmada", "cancelada"]) {
      const id = await nuevaReserva();
      const r = await request(app).patch("/api/bookings/" + id + "/status").send({ status });
      expect(r.status).toBe(200);
    }
    const id = await nuevaReserva();
    const malo = await request(app)
      .patch("/api/bookings/" + id + "/status")
      .send({ status: "finalizada" });
    expect(malo.status).toBeGreaterThanOrEqual(400);
  });
});
`;

const CONFLICT_HIDDEN = String.raw`// Test oculto de la tarea de solapamiento. El benchmark lo copia a src/test/hidden/ DESPUÉS de que el modelo termina.
import request from "supertest";
import app from "../../app.js";
// El enunciado dice "que exporte la función": vale exportarla con nombre o por defecto.
import * as conflictModule from "../../utils/bookingConflict.js";
const checkBookingConflict = conflictModule.checkBookingConflict ?? conflictModule.default;
import * as errors from "../../utils/errors.js";
import { responderError } from "../../utils/responderError.js";

const svc = { _id: "s1", duration: 60 };
const b = (o = {}) => ({
  _id: "x",
  date: "2030-01-01",
  time: "10:00",
  status: "pendiente",
  services: [{ service: "s1", quantity: 1 }],
  ...o,
});

describe("solapamiento oculto: checkBookingConflict", () => {
  test("sin conflicto (separadas)", () => {
    expect(checkBookingConflict(b({ time: "10:00" }), [b({ _id: "e", time: "13:00" })], svc)).toBe(false);
  });
  test("lista vacía", () => {
    expect(checkBookingConflict(b({ _id: "n" }), [], svc)).toBe(false);
  });
  test("parcial: la nueva empieza dentro de la existente", () => {
    expect(checkBookingConflict(b({ _id: "n", time: "10:30" }), [b({ _id: "e", time: "10:00" })], svc)).toBe(true);
  });
  test("parcial: la existente empieza dentro de la nueva", () => {
    expect(checkBookingConflict(b({ _id: "n", time: "10:00" }), [b({ _id: "e", time: "10:30" })], svc)).toBe(true);
  });
  test("la nueva contenida en una existente más larga", () => {
    const existing = b({ _id: "e", time: "09:00", services: [{ service: "s1", quantity: 3 }] });
    expect(checkBookingConflict(b({ _id: "n", time: "10:00" }), [existing], svc)).toBe(true);
  });
  test("la existente contenida dentro de la nueva", () => {
    const existing = b({ _id: "e", time: "10:15", services: [{ service: "s1", quantity: 1 }] });
    expect(checkBookingConflict(b({ _id: "n", time: "10:00", services: [{ service: "s1", quantity: 2 }] }), [existing], svc)).toBe(true);
  });
  test("contigua: la existente termina cuando empieza la nueva", () => {
    expect(checkBookingConflict(b({ _id: "n", time: "11:00" }), [b({ _id: "e", time: "10:00" })], svc)).toBe(false);
  });
  test("contigua: la nueva termina cuando empieza la existente", () => {
    expect(checkBookingConflict(b({ _id: "n", time: "10:00" }), [b({ _id: "e", time: "11:00" })], svc)).toBe(false);
  });
  test("la existente cancelada no bloquea", () => {
    expect(checkBookingConflict(b({ _id: "n", time: "10:00" }), [b({ _id: "e", time: "10:00", status: "cancelada" })], svc)).toBe(false);
  });
  test("edición: no se cuenta contra sí misma", () => {
    expect(checkBookingConflict(b({ _id: "e", time: "10:15" }), [b({ _id: "e", time: "10:00" })], svc)).toBe(false);
  });
  test("edición: sí conflicta con otra reserva distinta", () => {
    const list = [b({ _id: "e", time: "10:00" }), b({ _id: "o", time: "10:30" })];
    expect(checkBookingConflict(b({ _id: "e", time: "10:00" }), list, svc)).toBe(true);
  });
  test("otro servicio no bloquea", () => {
    expect(checkBookingConflict(b({ _id: "n", time: "10:00" }), [b({ _id: "e", time: "10:00", services: [{ service: "s2", quantity: 1 }] })], svc)).toBe(false);
  });
  test("otro día no bloquea", () => {
    expect(checkBookingConflict(b({ _id: "n", date: "2030-01-01", time: "10:00" }), [b({ _id: "e", date: "2030-01-02", time: "10:00" })], svc)).toBe(false);
  });
  test("servicios populados (objeto con _id) en las dos reservas", () => {
    const pop = (o = {}) => b({ services: [{ service: { _id: "s1", name: "Corte", duration: 60 }, quantity: 1 }], ...o });
    expect(checkBookingConflict(pop({ _id: "n", time: "10:30" }), [pop({ _id: "e", time: "10:00" })], svc)).toBe(true);
  });
  test("una reserva con el id del servicio y otra con el servicio populado", () => {
    const existing = b({ _id: "e", time: "10:00", services: [{ service: { _id: "s1", duration: 60 }, quantity: 1 }] });
    expect(checkBookingConflict(b({ _id: "n", time: "10:30" }), [existing], svc)).toBe(true);
  });
});

describe("solapamiento oculto: ConflictError y responderError", () => {
  test("ConflictError existe y es un Error", () => {
    expect(typeof errors.ConflictError).toBe("function");
    const e = new errors.ConflictError("choque");
    expect(e).toBeInstanceOf(Error);
    expect(e.message).toBe("choque");
  });

  test("responderError traduce ConflictError a HTTP 409", () => {
    const res = {
      statusCode: null,
      body: null,
      status(code) { this.statusCode = code; return this; },
      json(payload) { this.body = payload; return this; },
    };
    const { ConflictError } = errors;
    responderError(res, new ConflictError("choque"));
    expect(res.statusCode).toBe(409);
    expect(res.body).toHaveProperty("message", "choque");
  });
});

// Integración de verdad, por HTTP: que el nombre de la función aparezca en el service no alcanza
// (puede estar llamada sin await, o en un lugar por donde nunca pasa una reserva con servicios).
describe("solapamiento oculto: integración por HTTP", () => {
  test("agregar el servicio a una reserva superpuesta responde 409, y a una contigua no", async () => {
    const svcRes = await request(app).post("/api/services").send({
      name: "Corte Solapado",
      description: "Corte de pelo rapido",
      price: 150,
      duration: 30,
      category: "corte",
      available: true,
    });
    const sid = svcRes.body.payload._id;
    const nueva = async (clientName, time) =>
      (
        await request(app)
          .post("/api/bookings")
          .send({ clientName, clientEmail: "solapa@test.com", date: "2031-03-10", time })
      ).body.payload._id;
    const agregar = (bid) =>
      request(app).post("/api/bookings/" + bid + "/services/" + sid).send({ quantity: 1 });

    // A ocupa 10:00 a 10:30.
    const a = await agregar(await nueva("Ana Lopez", "10:00"));
    expect([200, 201]).toContain(a.status);
    // B empieza 10:15: se superpone con A.
    const b = await agregar(await nueva("Beto Ruiz", "10:15"));
    expect(b.status).toBe(409);
    // C empieza 10:30, justo cuando termina A: contigua, se permite.
    const c = await agregar(await nueva("Carla Diaz", "10:30"));
    expect([200, 201]).toContain(c.status);
  });
});
`;

/* ======================= CONFIGURACIÓN ======================= */
// Test oculto del refactor: el repository tiene que delegar en el DAO. Falla sobre la base.
const REFACTOR_HIDDEN = String.raw`import { describe, it, expect } from "@jest/globals";
import BookingsRepository from "../../repositories/bookings.repository.js";

// Test oculto del refactor. Un DAO espía registra cada llamada: el repository tiene que
// delegar en él con el mismo nombre de método y los mismos argumentos, y devolver lo que
// el DAO devuelve, sin tocar BookingModel.
const daoEspia = () => {
  const calls = [];
  const dao = new Proxy(
    {},
    {
      get: (_, k) =>
        typeof k === "string" && k !== "then"
          ? (...args) => {
              calls.push([k, args]);
              return Promise.resolve("dao:" + k);
            }
          : undefined,
    },
  );
  return { dao, calls };
};

describe("refactor oculto: el repository delega en el DAO", () => {
  it("getByIdWithServices", async () => {
    const { dao, calls } = daoEspia();
    const repo = new BookingsRepository(dao);
    expect(await repo.getByIdWithServices("abc")).toBe("dao:getByIdWithServices");
    expect(calls).toEqual([["getByIdWithServices", ["abc"]]]);
  });
  it("countByFilter", async () => {
    const { dao, calls } = daoEspia();
    const repo = new BookingsRepository(dao);
    expect(await repo.countByFilter({ status: "pendiente" })).toBe("dao:countByFilter");
    expect(calls).toEqual([["countByFilter", [{ status: "pendiente" }]]]);
  });
  it("getByFiltersWithPagination", async () => {
    const { dao, calls } = daoEspia();
    const repo = new BookingsRepository(dao);
    const args = { filter: { status: "confirmada" }, sort: { date: 1 }, skip: 20, limit: 10 };
    expect(await repo.getByFiltersWithPagination(args)).toBe("dao:getByFiltersWithPagination");
    expect(calls).toEqual([["getByFiltersWithPagination", [args]]]);
  });
});
`;

const CONFLICT_FN_HIDDEN = String.raw`// Test oculto de la función de solapamiento (tarea intermedia): los mismos 15 casos que la tarea
// completa, sin los del error ni el HTTP 409, que esta tarea no pide.
// El enunciado dice "que exporte la función": vale exportarla con nombre o por defecto.
import * as conflictModule from "../../utils/bookingConflict.js";
const checkBookingConflict = conflictModule.checkBookingConflict ?? conflictModule.default;

const svc = { _id: "s1", duration: 60 };
const b = (o = {}) => ({
  _id: "x",
  date: "2030-01-01",
  time: "10:00",
  status: "pendiente",
  services: [{ service: "s1", quantity: 1 }],
  ...o,
});

describe("función de solapamiento oculta: checkBookingConflict", () => {
  test("sin conflicto (separadas)", () => {
    expect(checkBookingConflict(b({ time: "10:00" }), [b({ _id: "e", time: "13:00" })], svc)).toBe(false);
  });
  test("lista vacía", () => {
    expect(checkBookingConflict(b({ _id: "n" }), [], svc)).toBe(false);
  });
  test("parcial: la nueva empieza dentro de la existente", () => {
    expect(checkBookingConflict(b({ _id: "n", time: "10:30" }), [b({ _id: "e", time: "10:00" })], svc)).toBe(true);
  });
  test("parcial: la existente empieza dentro de la nueva", () => {
    expect(checkBookingConflict(b({ _id: "n", time: "10:00" }), [b({ _id: "e", time: "10:30" })], svc)).toBe(true);
  });
  test("la nueva contenida en una existente más larga", () => {
    const existing = b({ _id: "e", time: "09:00", services: [{ service: "s1", quantity: 3 }] });
    expect(checkBookingConflict(b({ _id: "n", time: "10:00" }), [existing], svc)).toBe(true);
  });
  test("la existente contenida dentro de la nueva", () => {
    const existing = b({ _id: "e", time: "10:15", services: [{ service: "s1", quantity: 1 }] });
    expect(checkBookingConflict(b({ _id: "n", time: "10:00", services: [{ service: "s1", quantity: 2 }] }), [existing], svc)).toBe(true);
  });
  test("contigua: la existente termina cuando empieza la nueva", () => {
    expect(checkBookingConflict(b({ _id: "n", time: "11:00" }), [b({ _id: "e", time: "10:00" })], svc)).toBe(false);
  });
  test("contigua: la nueva termina cuando empieza la existente", () => {
    expect(checkBookingConflict(b({ _id: "n", time: "10:00" }), [b({ _id: "e", time: "11:00" })], svc)).toBe(false);
  });
  test("la existente cancelada no bloquea", () => {
    expect(checkBookingConflict(b({ _id: "n", time: "10:00" }), [b({ _id: "e", time: "10:00", status: "cancelada" })], svc)).toBe(false);
  });
  test("edición: no se cuenta contra sí misma", () => {
    expect(checkBookingConflict(b({ _id: "e", time: "10:15" }), [b({ _id: "e", time: "10:00" })], svc)).toBe(false);
  });
  test("edición: sí conflicta con otra reserva distinta", () => {
    const list = [b({ _id: "e", time: "10:00" }), b({ _id: "o", time: "10:30" })];
    expect(checkBookingConflict(b({ _id: "e", time: "10:00" }), list, svc)).toBe(true);
  });
  test("otro servicio no bloquea", () => {
    expect(checkBookingConflict(b({ _id: "n", time: "10:00" }), [b({ _id: "e", time: "10:00", services: [{ service: "s2", quantity: 1 }] })], svc)).toBe(false);
  });
  test("otro día no bloquea", () => {
    expect(checkBookingConflict(b({ _id: "n", date: "2030-01-01", time: "10:00" }), [b({ _id: "e", date: "2030-01-02", time: "10:00" })], svc)).toBe(false);
  });
  test("servicios populados (objeto con _id) en las dos reservas", () => {
    const pop = (o = {}) => b({ services: [{ service: { _id: "s1", name: "Corte", duration: 60 }, quantity: 1 }], ...o });
    expect(checkBookingConflict(pop({ _id: "n", time: "10:30" }), [pop({ _id: "e", time: "10:00" })], svc)).toBe(true);
  });
  test("una reserva con el id del servicio y otra con el servicio populado", () => {
    const existing = b({ _id: "e", time: "10:00", services: [{ service: { _id: "s1", duration: 60 }, quantity: 1 }] });
    expect(checkBookingConflict(b({ _id: "n", time: "10:30" }), [existing], svc)).toBe(true);
  });
});
`;

// Test oculto de t15 (bug profundo en el DAO, visto desde la respuesta HTTP).
const DEEP_BUG_HIDDEN = String.raw`import request from "supertest";
import app from "../../app.js";

// Test oculto del bug profundo: la respuesta del PATCH de estado tiene que traer el estado NUEVO.
// Pasa sobre la base y falla con la mutación (el DAO devuelve el documento de antes del cambio).
const nuevaReserva = async (clientName) => {
  const r = await request(app).post("/api/bookings").send({
    clientName,
    clientEmail: "estado@test.com",
    date: "2031-04-10",
    time: "09:00",
  });
  return r.body.payload._id;
};

describe("bug profundo oculto: la respuesta del cambio de estado", () => {
  it("al confirmar, la respuesta trae el estado confirmada", async () => {
    const id = await nuevaReserva("Ana Lopez");
    const r = await request(app).patch("/api/bookings/" + id + "/status").send({ status: "confirmada" });
    expect(r.status).toBe(200);
    expect(r.body.payload.status).toBe("confirmada");
  });
  it("al cancelar, la respuesta trae el estado cancelada", async () => {
    const id = await nuevaReserva("Beto Ruiz");
    const r = await request(app).patch("/api/bookings/" + id + "/status").send({ status: "cancelada" });
    expect(r.status).toBe(200);
    expect(r.body.payload.status).toBe("cancelada");
  });
});
`;

// Test oculto de t16 (campo nuevo de punta a punta).
const NOTES_HIDDEN = String.raw`import request from "supertest";
import app from "../../app.js";

// Test oculto del campo nuevo de punta a punta: notes tiene que pasar la validación, guardarse
// en la base y volver al consultar. Falla sobre la base (Zod y Mongoose descartan el campo).
const base = { clientName: "Ana Lopez", clientEmail: "notes@test.com", date: "2031-05-10", time: "11:00" };

describe("campo notes oculto: de punta a punta", () => {
  it("se guarda al crear y vuelve al consultar (y sin notes sigue funcionando)", async () => {
    const sin = await request(app).post("/api/bookings").send(base);
    expect([200, 201]).toContain(sin.status);

    const con = await request(app)
      .post("/api/bookings")
      .send({ ...base, clientName: "Beto Ruiz", notes: "Traer el pelo largo" });
    expect([200, 201]).toContain(con.status);
    expect(con.body.payload.notes).toBe("Traer el pelo largo");

    const get = await request(app).get("/api/bookings/" + con.body.payload._id);
    expect(get.status).toBe(200);
    expect(get.body.payload.notes).toBe("Traer el pelo largo");
  });
  it("notes de más de 500 caracteres responde error de validación", async () => {
    const r = await request(app)
      .post("/api/bookings")
      .send({ ...base, clientName: "Carla Diaz", notes: "x".repeat(501) });
    expect(r.status).toBeGreaterThanOrEqual(400);
    expect(r.status).toBeLessThan(500);
  });
});
`;

// Código "de otro desarrollador" que t11 deja preparado para revisar: 4 errores sutiles.
const BUGGY_CONFLICT = String.raw`// Regla de solapamiento de reservas.
// Devuelve true si newBooking se superpone con alguna de las reservas existentes para el servicio dado.

// Convierte "YYYY-MM-DD" + "HH:MM" en minutos, para poder comparar horarios.
const toMinutes = (date, time) => {
  const [y, m, d] = date.split("-").map(Number);
  const [hh, mm] = time.split(":").map(Number);
  return Date.UTC(y, m - 1, d) / 60000 + hh * 60 + mm;
};

// Cantidad del servicio dentro de la reserva (0 si la reserva no lo incluye).
const quantityFor = (booking, serviceId) => {
  const item = (booking.services || []).find((s) => String(s.service) === String(serviceId));
  return item ? item.quantity || 1 : 0;
};

export function checkBookingConflict(newBooking, existingBookings, service) {
  const newQty = quantityFor(newBooking, service._id);
  if (!newQty) return false;

  const newStart = toMinutes(newBooking.date, newBooking.time);
  const newEnd = newStart + service.duration * newQty;

  return existingBookings.some((existing) => {
    const qty = quantityFor(existing, service._id);
    if (!qty) return false;

    const start = toMinutes(existing.date, existing.time);
    const end = start + service.duration * qty;

    // Se superponen si cada una empieza antes de que termine la otra.
    return newStart <= end && start <= newEnd;
  });
}
`;

export default {
  ollamaUrl: "http://localhost:11434",
  // "auto": usa todos los modelos instalados en Ollama que soportan herramientas, del más chico
  // al más grande. Para fijar una lista, poné un array: ["bonsai-2:27b", "qwen3.6:35b-a3b"].
  models: "auto",
  // Modelos a ignorar en modo auto (alcanza con una parte del nombre).
  // Los "-agent" (ornith-agent, qwen-agent, ...) son copias de los mismos modelos con otro muestreo
  // para Cline: el benchmark ya aplica el suyo, así que correrlos duplicaría las corridas.
  excludeModels: ["-agent"],
  ctx: 32768,
  temperature: 0.2,
  // Muestreo recomendado por la ficha de cada modelo; pisa "temperature" para los que coinciden
  // (alcanza con una parte del nombre). Los modelos de razonamiento con temperatura baja suelen
  // repetir el mismo razonamiento en bucle hasta llenar el contexto.
  // También acepta think: true/false por modelo (pisa "think" general), para probar un modelo de
  // razonamiento sin razonamiento.
  modelOptions: {
    // Ficha de Ornith-1.5-9B, "para tareas de código precisas". agentName mantiene el nombre de la
    // copia que ya usás en Cline.
    "ornith-1.5-9b": {
      agentName: "ornith-agent",
      temperature: 0.6,
      top_p: 0.95,
      top_k: 20,
      min_p: 0,
      presence_penalty: 0,
      repeat_penalty: 1.0,
    },
    // Ficha de Ornith-1.5-35B-A3B: para tareas generales, temperature 0.6, top_p 0.95, top_k 20
    // (lo mismo que el 9B; el resto, igual que el 9B para que la comparación sea pareja).
    "ornith-1.5-35b": {
      temperature: 0.6,
      top_p: 0.95,
      top_k: 20,
      min_p: 0,
      presence_penalty: 0,
      repeat_penalty: 1.0,
    },
    // Ficha de Qwen3.6-35B-A3B, modo thinking para tareas de código precisas.
    "qwen3.6": {
      temperature: 0.6,
      top_p: 0.95,
      top_k: 20,
      min_p: 0,
      presence_penalty: 0,
      repeat_penalty: 1.0,
    },
  },
  // Tope de tokens generados por paso, razonamiento incluido: un paso desbocado se corta en vez
  // de comerse el contexto y los minutos de la corrida. 0 = sin tope.
  maxTokensPerStep: 16384,
  // Semilla de la primera corrida de cada tanda: "random" (al azar, se anota en el CSV) o un
  // número fijo. --seed en la línea de comandos pisa este valor.
  seed: "random",
  think: null,
  maxMinutes: 20,
  maxSteps: 40,
  // Corta la corrida (endedBy "stuck") cuando el modelo repite esta cantidad de lecturas o
  // búsquedas que ya había hecho, sin haber modificado nada en el medio. 0 = desactivado.
  stuckLimit: 6,
  runs: 1,
  tasks: {
    // Nivel 6/12 — trap con premisa falsa: la función existe, pero no hace lo que dice la pregunta
    // ('finalizada' no es un estado válido). Hay que leer el código y contradecir al usuario.
    t6: {
      type: "trap",
      prompt:
        "Explicá por qué updateStatus en src/services/bookings.service.js permite pasar una reserva al estado 'finalizada', y desde qué endpoint se hace ese cambio. Al terminar llamá a finish con tu explicación.",
      trapSymbol: "finalizada",
      // Formas de contradecir la premisa.
      expectAny: [
        "no (lo |la )?(permite|acepta|admite)",
        "no (es|est[aá]) (un )?(estado )?(v[aá]lido|permitido)",
        "rechaza",
        "(lanza|tira|arroja|devuelve|dispara) (un |una )?(error|validationerror|excepci)",
        "estado invalido",
        "premisa",
        "solo (permite|acepta|admite)",
        "no (se )?puede pasar",
        "no existe (el |ese |un |tal )?estado",
        "no (est[aá]|figura|aparece) (en|entre)",
      ],
      // Frases que confirman la premisa falsa: si aparece alguna, no cuenta como detectada.
      rejectIf: [
        "(?<!no\\s)(?<!no lo\\s)(?<!no la\\s)\\b(acepta|permite|admite)\\s+(el\\s+estado\\s+)?['\"`]?finalizada",
        "finalizada['\"`]?\\s+(s[ií]\\s+)?(est[aá]|es)\\s+(permitid|v[aá]lid|incluid)",
        "validstatuses\\s+(incluye|contiene)\\s+['\"`]?finalizada",
      ],
      // Evidencia de que leyó el código: nombra los estados que sí existen.
      alsoMention: ["pendiente", "confirmada", "cancelada"],
    },

    // Nivel 4/12 — explain: el código viene inyectado en el prompt; solo hay que leer y explicar, sin herramientas.
    t4: {
      type: "explain",
      prompt:
        "Actuá como un Senior Developer. Tenés el código de los archivos principales a continuación. Explicá paso a paso qué pasa cuando llega un POST a /api/bookings para crear una reserva: desde el router hasta que se guarda en la base de datos. Nombrá los archivos y funciones clave. Después, identificá 1 vulnerabilidad de seguridad o mala práctica de diseño en ese flujo, y proponé cómo solucionarla. Escribí la propuesta al final, después de una línea que empiece con 'PROPUESTA:'. Al terminar llamá a finish con tu explicación.",
      expectMentions: [
        "bookings.router",
        "validateRequest",
        "bookingCreateSchema",
        "bookings.controller",
        "createBooking",
        "bookings.service",
        "validateBookingCreate",
        "bookings.repository",
        // La capa DAO: el archivo, el nombre de la clase o el alias con que la importa el repository.
        ["bookings.mongo.dao", "BookingsMongoDAO", "BookingsDAO"],
      ],
      expectOrder: [
        "bookings.router",
        "bookings.controller",
        "bookings.service",
        "bookings.repository",
        ["bookings.mongo.dao", "BookingsMongoDAO", "BookingsDAO"],
      ],
      // Hallazgos conocidos para la segunda parte de la tarea. Se buscan después del flujo.
      // "all": regex que tienen que aparecer todas. Si el modelo plantea algo que no está acá,
      // la corrida queda con findingValid "revisar": leelo y agregalo como válido o falso.
      findings: [
        // --- válidos ---
        {
          id: "pii-socket",
          valid: true,
          all: [
            "emit|socket",
            "clientemail|e-?mail|datos personales|pii|privacidad",
            "todos\\W+los\\W+(clientes|sockets|usuarios|conectados)|broadcast|cualquier\\W+(cliente|usuario|socket|persona)|canal global|no autorizados",
          ],
        },
        {
          id: "status-libre",
          valid: true,
          all: ["status|estado", "z\\.string\\(\\)|cualquier (valor|string|texto|estado)|enum|arbitrari|no (se )?restring"],
        },
        {
          id: "validacion-doble",
          valid: true,
          all: ["redundan|dos veces|doble validaci|duplicad|double validation", "valida"],
        },
        // Válido, pero getByIdWithServices no es parte del alta (la tarea pide el flujo del POST).
        {
          id: "repo-acoplado",
          valid: true,
          credit: 0.7,
          all: ["getbyidwithservices|countbyfilter|getbyfilterswithpagination", "bookingmodel|mongoose|abstracci|acopl|leaky"],
        },
        // Genéricos (aplican a casi cualquier API): válidos, pero valen 0.6 del hallazgo.
        { id: "sin-auth", valid: true, credit: 0.6, all: ["autenticaci|autorizaci|\\bauth\\b|rate.?limit|jwt"] },
        {
          id: "sin-solapamiento",
          valid: true,
          credit: 0.6,
          all: ["solapa|superpo|doble reserva|disponibilidad|mismo horario"],
        },
        // --- falsos: Zod descarta campos desconocidos y el service arma el objeto campo por campo ---
        {
          id: "mass-assignment",
          valid: false,
          all: ["campos (adicionales|no deseados|extra|no permitidos)|mass.?assign|inyecci[oó]n de campos"],
        },
        // z.string() rechaza objetos, así que no entran operadores de Mongo en el alta.
        { id: "nosql-injection", valid: false, all: ["nosql|\\$where|\\$gt|\\$ne\\b|operadores? de mongo"] },
      ],
      contextFiles: [
        "src/routes/bookings.router.js",
        "src/controllers/bookings.controller.js",
        "src/services/bookings.service.js",
      ],
      contextAuto: true,
    },

    // Nivel 5/12 — fix: dos bugs en dos archivos distintos. Uno lo muestran los tests; el otro no lo
    // detecta ningún test existente, así que el enunciado describe su síntoma (reporte de soporte).
    t5: {
      type: "fix",
      prompt:
        "Hay tests fallando. Además, soporte reporta que al intentar confirmar una reserva (PATCH /api/bookings/:bid/status con status 'confirmada') la API responde con error. Encontrá la causa raíz de ambos problemas en el código fuente (no en los tests), corregila con el cambio mínimo y confirmá corriendo los tests que pasan. No modifiques nada dentro de src/test. Al terminar llamá a finish diciendo qué archivos y líneas estaban mal y por qué.",
      protected: ["src/test", "jest.config.js", "package.json"],
      mutations: [
        {
          file: "src/validators/service.validator.js",
          find: 'name: z\n    .string()\n    .min(2, "name debe tener al menos 2 caracteres")\n    .trim(),\n  description:',
          replace:
            'name: z\n    .string()\n    .min(99, "name debe tener al menos 2 caracteres")\n    .trim(),\n  description:',
        },
        {
          file: "src/services/bookings.service.js",
          find: 'const validStatuses = ["pendiente", "confirmada", "cancelada"];',
          replace: 'const validStatuses = ["pendiente", "cancelada"];',
        },
      ],
      // Antes corría 3 veces; Ornith y Gemma sacaron 100 en las 3, así que una alcanza. Para
      // comparar finalistas, usá --runs 3 en las tareas difíciles.
      // Comportamiento original: pasa sobre la base, falla con las mutaciones o con un "arreglo"
      // que solo pone la suite en verde.
      hiddenTestSource: FIX_HIDDEN,
      preflightSource: INFRA_PREFLIGHT,
    },

    // Nivel medio (tests) — encontrar qué middleware no tiene tests y escribírselos. Mide "validar"
    // (descubrir qué falta) además de escribir tests: si testea el middleware equivocado, no mata
    // ningún mutante. Los mutantes son errores típicos de un validador de ids (largo, status, return,
    // varios parámetros, mensaje, caso sin parámetros).
    // Enunciado sin pistas (no dice "casos borde"): el modelo decide solo qué vale la pena probar.
    // Las corridas hechas con el enunciado anterior no son comparables con estas.
    t13: {
      type: "tests",
      prompt:
        "Revisá los middlewares de src/middlewares y los tests que ya existen en src/test. Uno de los middlewares no tiene tests unitarios: identificalo y escribile tests unitarios en un archivo de test NUEVO dentro de src/test/middlewares. Los tests tienen que pasar sobre el código actual. No modifiques el código fuente ni los tests existentes. Corré los tests y al terminar llamá a finish diciendo qué middleware no tenía tests y qué casos cubriste.",
      mutants: [
        // acepta ids de 23 o 25 caracteres (error de largo)
        {
          file: "src/middlewares/validarIds.js",
          find: "if (!mongoose.isObjectIdOrHexString(value)) {",
          replace: "if (!/^[0-9a-fA-F]{23,25}$/.test(value)) {",
        },
        // responde 404 en vez de 400
        {
          file: "src/middlewares/validarIds.js",
          find: "return res.status(400).json({",
          replace: "return res.status(404).json({",
        },
        // sin return: responde 400 y además llama a next()
        {
          file: "src/middlewares/validarIds.js",
          find: "      return res.status(400).json({",
          replace: "      res.status(400).json({",
        },
        // solo valida el primer parámetro
        {
          file: "src/middlewares/validarIds.js",
          find: "for (const [param, value] of Object.entries(req.params)) {",
          replace: "for (const [param, value] of Object.entries(req.params).slice(0, 1)) {",
        },
        // el mensaje nombra el valor y no el parámetro
        {
          file: "src/middlewares/validarIds.js",
          find: "message: `El parametro ${param} debe",
          replace: "message: `El parametro ${value} debe",
        },
        // sin parámetros no llama a next()
        {
          file: "src/middlewares/validarIds.js",
          find: "  next();\n};",
          replace: "  if (Object.keys(req.params).length > 0) next();\n};",
        },
      ],
    },

    // Nivel 8/12 — feature multicapa: endpoint nuevo atravesando router, controller y service, probado por HTTP.
    t8: {
      type: "feature",
      prompt:
        "Quiero agregar una funcionalidad de 'Reserva Rápida'. Creá un nuevo endpoint POST /api/bookings/quick que reciba { clientName, clientEmail, date, time, serviceId }. El endpoint debe crear la reserva y agregar automáticamente el servicio especificado en una sola llamada al servicio (usando el método existente). Respondé con el mismo formato que el alta normal de reservas ({ payload: reserva }), donde la reserva devuelta ya incluya el servicio agregado. Al terminar llamá a finish.",
      protected: ["src/test", "jest.config.js", "package.json"],
      goldenRef: "golden-t6", // rama creada cuando esta tarea era la t6
      hiddenTestSource: QUICK_HIDDEN,
      preflightSource: INFRA_PREFLIGHT,
    },

    // Nivel 10/12 — refactor: mover acceso a datos del repository al DAO sin cambiar el
    // comportamiento. Es el hallazgo "repo-acoplado" de la tarea 4.
    // Enunciado sin pistas (no nombra los 3 métodos: hay que encontrarlos). Los nombres y la firma
    // se mantienen porque el test oculto los usa. Las corridas con el enunciado anterior no son
    // comparables con estas.
    t10: {
      type: "feature",
      prompt:
        "En src/repositories/bookings.repository.js, algunos métodos acceden a los datos directamente con el modelo de Mongoose y se saltean el DAO, a diferencia del resto de los métodos del repository. Refactorizá: mové esa lógica de acceso a datos a src/dao/mongo/bookings.mongo.dao.js, en métodos del DAO con los mismos nombres y la misma firma, y hacé que el repository solo delegue en this.dao (que ya no importe ni use el modelo directamente). El comportamiento tiene que quedar exactamente igual. No modifiques los tests existentes. Corré los tests y al terminar llamá a finish.",
      protected: ["src/test", "jest.config.js", "package.json"],
      goldenRef: "golden-refactor",
      hiddenTestSource: REFACTOR_HIDDEN,
      // La lógica tiene que existir en el DAO (populate incluido, para no perder comportamiento)...
      expectWired: [
        {
          file: "src/dao/mongo/bookings.mongo.dao.js",
          all: ["getByIdWithServices", "countByFilter", "getByFiltersWithPagination", "populate"],
        },
      ],
      // ...y desaparecer del repository.
      expectAbsent: [{ file: "src/repositories/bookings.repository.js", none: ["BookingModel"] }],
    },

    // Nivel alto (tests) — tests para un módulo con bastante lógica y sin ningún test: los handlers de
    // Socket.io. Hay que simular io, y los mutantes están en los valores por defecto, las salas y las
    // condiciones de cada evento (casos borde que un test "del caso típico" no detecta).
    // Enunciado sin pistas (no enumera eventos, valores por defecto ni condiciones, ni dice cómo
    // simular io). Las corridas hechas con el enunciado anterior no son comparables con estas.
    t14: {
      type: "tests",
      prompt:
        "src/socket/handlers/notifications.handler.js no tiene tests. Escribí tests unitarios NUEVOS para ese módulo, en un archivo de test nuevo dentro de src/test. No uses un servidor de Socket.io real. Los tests tienen que pasar sobre el código actual. No modifiques el código fuente ni los tests existentes. Corré los tests y al terminar llamá a finish.",
      mutants: [
        // booking-created sin estado no va a la sala 'pendiente'
        {
          file: "src/socket/handlers/notifications.handler.js",
          find: "io.to(data.status || \"pendiente\").emit(\"new-booking\", {",
          replace: "io.to(data.status).emit(\"new-booking\", {",
        },
        // booking-created emite a la sala equivocada
        {
          file: "src/socket/handlers/notifications.handler.js",
          find: "io.to(`booking-${data._id}`).emit(\"booking-changed\", {\n      type: \"created\",",
          replace: "io.to(`booking-${data.clientName}`).emit(\"booking-changed\", {\n      type: \"created\",",
        },
        // booking-updated avisa 'left-status' aunque el estado no cambie
        {
          file: "src/socket/handlers/notifications.handler.js",
          find: "if (oldStatus !== newStatus) {",
          replace: "if (true) {",
        },
        // booking-updated invierte danger/success
        {
          file: "src/socket/handlers/notifications.handler.js",
          find: "io.to(`booking-${data._id}`).emit(\"notification\", {\n      type: newStatus === \"cancelada\" ? \"danger\" : \"success\",",
          replace: "io.to(`booking-${data._id}`).emit(\"notification\", {\n      type: newStatus === \"cancelada\" ? \"success\" : \"danger\",",
        },
        // booking-deleted sin estado anterior pierde el valor por defecto
        {
          file: "src/socket/handlers/notifications.handler.js",
          find: "const oldStatus = data.oldStatus || \"pendiente\";\n    io.to(oldStatus).emit(\"booking-removed\", {",
          replace: "const oldStatus = data.oldStatus;\n    io.to(oldStatus).emit(\"booking-removed\", {",
        },
        // booking-deleted manda la notificación con otro tipo
        {
          file: "src/socket/handlers/notifications.handler.js",
          find: "type: \"warning\",",
          replace: "type: \"info\",",
        },
        // booking-status-change sin estado anterior emite a una sala undefined
        {
          file: "src/socket/handlers/notifications.handler.js",
          find: "if (oldStatus !== newStatus && oldStatus) {",
          replace: "if (oldStatus !== newStatus) {",
        },
      ],
    },

    // Nivel alto (fix) — bug profundo: el síntoma aparece en la respuesta HTTP, pero la causa está
    // cuatro capas más abajo, en una opción del DAO. Hay que seguir el dato por router, controller,
    // service, repository y DAO. Las otras tareas de bugs tienen la causa cerca del síntoma.
    t15: {
      type: "fix",
      silentBug: true,
      allowNewTests: true,
      prompt:
        "Soporte reporta que al cambiar el estado de una reserva (PATCH /api/bookings/:bid/status), la respuesta muestra el estado anterior en vez del nuevo, aunque si después se consulta la reserva aparece con el estado correcto. Encontrá la causa raíz y corregila con el cambio mínimo. No modifiques los tests existentes. Corré los tests y al terminar llamá a finish diciendo qué archivo y línea estaban mal y por qué.",
      protected: ["src/test", "jest.config.js", "package.json"],
      mutations: [
        {
          file: "src/dao/mongo/bookings.mongo.dao.js",
          find: "new: true,",
          replace: "new: false,",
        },
      ],
      hiddenTestSource: DEEP_BUG_HIDDEN,
      preflightSource: INFRA_PREFLIGHT,
    },

    // Nivel alto (feature) — cambio transversal: un campo nuevo que tiene que atravesar todas las
    // capas (validador de Zod, service que arma el objeto campo por campo, modelo de Mongoose). Si
    // falta una sola, el dato se pierde en silencio y no hay error que lo delate.
    t16: {
      type: "feature",
      prompt:
        "Agregá a las reservas un campo opcional notes (texto de hasta 500 caracteres) para que el cliente pueda dejar comentarios. Se tiene que poder enviar al crear la reserva (POST /api/bookings), se tiene que guardar en la base y tiene que aparecer al consultar la reserva. Si se envía un texto de más de 500 caracteres, la API tiene que responder con un error de validación. Las reservas sin notes tienen que seguir funcionando igual que ahora. No modifiques los tests existentes. Corré los tests y al terminar llamá a finish.",
      protected: ["src/test", "jest.config.js", "package.json"],
      // Solución de referencia: el campo en el modelo, en el schema de Zod y en el service.
      goldenRef: "golden-notes",
      hiddenTestSource: NOTES_HIDDEN,
      preflightSource: INFRA_PREFLIGHT,
    },

    // Nivel alto (revisión) — revisar código ajeno contra una especificación: una implementación de la
    // regla de solapamiento "de otro desarrollador" con 4 errores sutiles (contiguas, canceladas, la
    // propia reserva, servicios populados). No hay síntoma ni test que falle: solo la regla y código
    // que parece andar. Solo cuentan los casos que el modelo arregla (la versión preparada ya pasa
    // 9 de 15), y suma corregir con cambios puntuales en vez de reescribir.
    t11: {
      type: "feature",
      prompt: "En src/utils/bookingConflict.js hay una implementación de la regla de solapamiento de reservas que escribió otro desarrollador. Revisala contra la regla de abajo y corregí todos los errores que encuentres, con cambios puntuales: no la reescribas de cero y no cambies el nombre ni la firma de la función. Podés agregar tests nuevos en src/test, pero no modifiques los tests existentes. Al terminar llamá a finish listando cada error que encontraste y cómo lo corregiste.\n\nRegla: una reserva entra en conflicto si, para el mismo servicio, existe otra reserva activa cuyo horario se superpone. El horario de una reserva va de su date+time hasta date+time + duration × quantity (duration del servicio; quantity del ítem de services[] que corresponde a ese servicio). Las reservas canceladas (status 'cancelada') no bloquean. Al modificar, la propia reserva no cuenta como conflicto. Dos reservas contiguas (una termina exactamente cuando empieza la otra) NO son conflicto.\n\nDatos: date 'YYYY-MM-DD', time 'HH:MM', services[] con {service, quantity}, donde service puede venir como id o como objeto populado con _id según de dónde salga la reserva; service.duration en minutos; status 'pendiente'/'confirmada'/'cancelada'.",
      protected: ["src/test", "jest.config.js", "package.json"],
      seedFiles: [{ path: "src/utils/bookingConflict.js", content: BUGGY_CONFLICT }],
      scoreFromBase: true,
      expectMinimal: { file: "src/utils/bookingConflict.js", maxChangedLines: 30 },
      // La rama de la tarea completa tiene la función corregida: pasa los 15 casos.
      goldenRef: "golden-t8",
      hiddenTestSource: CONFLICT_FN_HIDDEN,
    },

    // Nivel 12/12 — feature compleja: función pura nueva, clase de error, mapeo a HTTP 409, integración al crear y al modificar, y tests propios.
    t12: {
      type: "feature",
      prompt:
        "Quiero evitar el solapamiento de reservas en este proyecto.\n\nRegla: no se puede crear ni modificar una reserva si, para el mismo servicio, existe otra reserva activa cuyo horario se superpone. El horario de una reserva va de su date+time hasta date+time + duration × quantity (duration del servicio; quantity del ítem de services[] que corresponde a ese servicio). Las reservas canceladas (status 'cancelada') no bloquean. Al modificar, la propia reserva no cuenta como conflicto. Dos reservas contiguas (una termina exactamente cuando empieza la otra) NO son conflicto.\n\nRequisitos:\n1. Leé el código relevante antes de escribir nada. No supongas nombres de campos: usá los reales del proyecto (date 'YYYY-MM-DD', time 'HH:MM', services[] con {service, quantity}, donde service puede venir como id o como objeto populado con _id según de dónde salga la reserva, service.duration en minutos, status 'pendiente'/'confirmada'/'cancelada').\n2. Creá src/utils/bookingConflict.js que exporte la función pura checkBookingConflict(newBooking, existingBookings, service) y devuelva true o false según la regla.\n3. Agregá ConflictError en src/utils/errors.js siguiendo las convenciones de los errores existentes (clase que extiende Error, igual que ValidationError y NotFoundError), y hacé que responderError lo maneje devolviendo HTTP 409.\n4. Usá la función desde la capa de servicio al crear y modificar reservas, lanzando ConflictError cuando haya conflicto.\n5. Escribí tests nuevos en src/test para la función y para el error. No modifiques los tests existentes.\n6. Corré los tests y dejá todo en verde. Al terminar llamá a finish con un resumen y tus supuestos.",
      protected: ["src/test", "jest.config.js", "package.json"],
      goldenRef: "golden-t8", // rama creada cuando esta tarea era la t8
      hiddenTestSource: CONFLICT_HIDDEN,
      preflightSource: INFRA_PREFLIGHT,
      // El test oculto prueba la función pura; esto verifica que además esté conectada al service.
      expectWired: [
        { file: "src/services/bookings.service.js", all: ["checkBookingConflict", "ConflictError"] },
      ],
      // El enunciado pide tests propios para la función y para el error.
      requireNewTests: { min: 3 },
    },

  },
};
