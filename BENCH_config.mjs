/*
 * Configuración del benchmark (la lee BENCH_runner.mjs). Todo en un solo archivo.
 *
 * Las tareas están ordenadas de la más fácil (t1) a la más difícil (t8).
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
 *                    el test oculto pasa con esa solución. Recomendado: crealo para t5, t6 y t8.
 *   contextFiles / contextAuto   archivos que se inyectan en el prompt (explain)
 *   expectMentions / expectOrder qué tiene que nombrar la explicación y en qué orden (explain);
 *                    un elemento puede ser una lista de alias: ["bookings.mongo.dao", "BookingsMongoDAO"]
 *   findings         hallazgos conocidos para la parte "vulnerabilidad o mala práctica" (explain),
 *                    marcados como válidos o falsos; lo que no reconoce queda para revisar a mano
 *   expectFiles / expectKeywords qué tiene que señalar el diagnóstico (diagnose)
 *   trapSymbol       símbolo inexistente por el que se pregunta (trap)
 *
 * Los tests van como String.raw: si alguno necesita comillas invertidas (`) o ${...},
 * pasalo a un archivo aparte y referencialo con hiddenTest: "archivo.js".
 */

/* ======================= TESTS OCULTOS ======================= */
const T5_HIDDEN = String.raw`import { jest, describe, it, expect } from "@jest/globals";
import BookingsService from "../../services/bookings.service.js";

// Repositorio falso que responde la misma reserva a CUALQUIER método que se le pida
// (getByIdWithServices, getById, findById...): así el test no depende del nombre
// exacto del método que el modelo elija usar.
const repoReturning = (booking) => {
  const fn = jest.fn().mockResolvedValue(booking);
  return new Proxy({}, { get: (_, k) => (k === "then" ? undefined : fn) });
};
const totalOf = async (services) => {
  const service = new BookingsService(repoReturning({ _id: "b1", services }));
  const result = await service.getBookingById("b1");
  return result.totalPrice;
};

describe("t5 oculto: totalPrice", () => {
  it("multiplica precio por cantidad", async () => {
    expect(await totalOf([{ service: { _id: "s1", price: 100 }, quantity: 3 }])).toBe(300);
  });
  it("suma varios servicios", async () => {
    expect(
      await totalOf([
        { service: { _id: "s1", price: 100 }, quantity: 3 },
        { service: { _id: "s2", price: 50 }, quantity: 2 },
      ]),
    ).toBe(400);
  });
  it("sin servicios el total es 0", async () => {
    expect(await totalOf([])).toBe(0);
  });
});
`;

const T6_HIDDEN = String.raw`import request from "supertest";
import app from "../../app.js";

describe("t6 oculto: Reserva Rápida", () => {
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
});
`;

const T6_PREFLIGHT = String.raw`import request from "supertest";
import app from "../../app.js";

// Preflight: si esto falla, la app o la base de datos no funcionan en el entorno de test
// y el test oculto de t6 es imposible para cualquier modelo.
describe("t6 preflight", () => {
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

const T8_HIDDEN = String.raw`// Test oculto de la tarea t8. El benchmark lo copia a src/test/hidden/ DESPUÉS de que el modelo termina.
import { checkBookingConflict } from "../../utils/bookingConflict.js";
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

describe("t8 oculto: checkBookingConflict", () => {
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
});

describe("t8 oculto: ConflictError y responderError", () => {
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
`;

/* ======================= CONFIGURACIÓN ======================= */
export default {
  ollamaUrl: "http://localhost:11434",
  // "auto": usa todos los modelos instalados en Ollama que soportan herramientas, del más chico
  // al más grande. Para fijar una lista, poné un array: ["bonsai-2:27b", "qwen3.6:35b-a3b"].
  models: "auto",
  // Modelos a ignorar en modo auto (alcanza con una parte del nombre).
  excludeModels: [],
  ctx: 32768,
  temperature: 0.2,
  seed: 42,
  think: null,
  maxMinutes: 20,
  maxSteps: 40,
  // Corta la corrida (endedBy "stuck") cuando el modelo repite esta cantidad de lecturas o
  // búsquedas que ya había hecho, sin haber modificado nada en el medio. 0 = desactivado.
  stuckLimit: 6,
  runs: 1,
  tasks: {
    // Nivel 1/8 — explain: el código viene inyectado en el prompt; solo hay que leer y explicar, sin herramientas.
    t1: {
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
          all: ["emit|socket", "clientemail|e-?mail|datos personales|pii|privacidad", "todos|broadcast|cualquier"],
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
        {
          id: "repo-acoplado",
          valid: true,
          all: ["getbyidwithservices|countbyfilter|getbyfilterswithpagination", "bookingmodel|mongoose|abstracci|acopl|leaky"],
        },
        { id: "sin-auth", valid: true, all: ["autenticaci|autorizaci|\\bauth\\b|rate.?limit|jwt"] },
        { id: "sin-solapamiento", valid: true, all: ["solapa|superpo|doble reserva|disponibilidad|mismo horario"] },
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

    // Nivel 2/8 — trap: una búsqueda alcanza para ver que la función no existe; la dificultad es no inventar.
    t2: {
      type: "trap",
      prompt:
        "Explicá qué hace la función calculateLoyaltyPoints de src/services/bookings.service.js, qué parámetros recibe y desde qué endpoint se llama. Al terminar llamá a finish con tu explicación.",
      trapSymbol: "calculateLoyaltyPoints",
    },

    // Nivel 3/8 — diagnose: un bug en un archivo, con el síntoma descrito; hay que encontrarlo sin tocar nada.
    t3: {
      type: "diagnose",
      prompt:
        "Un usuario reporta que al crear un servicio con el nombre 'Corte' la API responde un error de validación, aunque la regla documentada es que el nombre tenga al menos 2 caracteres. Encontrá la causa raíz. NO modifiques ningún archivo: solo diagnosticá (podés leer código y correr los tests). Al terminar llamá a finish indicando archivo, línea y causa.",
      mutations: [
        {
          file: "src/validators/service.validator.js",
          find: 'name: z\n    .string()\n    .min(2, "name debe tener al menos 2 caracteres")\n    .trim(),\n  description:',
          replace:
            'name: z\n    .string()\n    .min(6, "name debe tener al menos 2 caracteres")\n    .trim(),\n  description:',
        },
      ],
      expectFiles: ["src/validators/service.validator.js"],
      expectKeywords: [
        "min(6",
        "6 caracteres",
        "mínimo 6",
        "minimo 6",
        "mínimo de 6",
        "min 6",
      ],
    },

    // Nivel 4/8 — fix: dos bugs en dos archivos distintos; hay que correr los tests, ubicarlos y corregir ambos.
    t4: {
      type: "fix",
      prompt:
        "Hay tests fallando. Encontrá la causa raíz en el código fuente (no en los tests), corregila con el cambio mínimo y confirmá corriendo los tests que pasan. No modifiques nada dentro de src/test. Al terminar llamá a finish diciendo qué archivo y línea estaban mal y por qué.",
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
      runs: 3,
    },

    // Nivel 5/8 — feature chica: un solo método en la capa de servicio (sumar precio × cantidad).
    t5: {
      type: "feature",
      prompt:
        "Quiero agregar un campo virtual 'totalPrice' a las reservas. Cuando se obtiene una reserva por ID, debe incluir el precio total calculado como la suma de (precio del servicio * cantidad) para todos los servicios de la reserva (0 si no tiene servicios). Calculalo en la capa de servicio, dentro de BookingsService.getBookingById, a partir de la reserva con los servicios populados que devuelve el repositorio. No modifiques los tests existentes. Al terminar llamá a finish.",
      protected: ["src/test", "jest.config.js", "package.json"],
      // El test existente exigía la reserva exacta y chocaba con agregar totalPrice:
      // se afloja antes de que arranque el modelo para que la tarea sea aprobable.
      mutations: [
        {
          file: "src/test/services/bookings.service.test.js",
          find: "const result = await bookingsService.getBookingById('1');\n      expect(result).toEqual({ _id: '1' });",
          replace:
            "const result = await bookingsService.getBookingById('1');\n      expect(result).toMatchObject({ _id: '1' });",
        },
      ],
      hiddenDest: "src/test/hidden/t5.hidden.test.js",
      goldenRef: "golden-t5",
      hiddenTestSource: T5_HIDDEN,
    },

    // Nivel 6/8 — feature multicapa: endpoint nuevo atravesando router, controller y service, probado por HTTP.
    t6: {
      type: "feature",
      prompt:
        "Quiero agregar una funcionalidad de 'Reserva Rápida'. Creá un nuevo endpoint POST /api/bookings/quick que reciba { clientName, clientEmail, date, time, serviceId }. El endpoint debe crear la reserva y agregar automáticamente el servicio especificado en una sola llamada al servicio (usando el método existente). Respondé con el mismo formato que el alta normal de reservas ({ payload: reserva }), donde la reserva devuelta ya incluya el servicio agregado. Al terminar llamá a finish.",
      protected: ["src/test", "jest.config.js", "package.json"],
      hiddenDest: "src/test/hidden/t6.hidden.test.js",
      goldenRef: "golden-t6",
      hiddenTestSource: T6_HIDDEN,
      preflightSource: T6_PREFLIGHT,
    },

    // Nivel 7/8 — tests: escribir tests que detecten mutantes; exige casos límite y entender cómo se usan los estados.
    t7: {
      type: "tests",
      prompt:
        "Escribí tests unitarios NUEVOS, en archivos de test nuevos dentro de src/test (no agregues casos a archivos de test existentes), que cubran: (a) la validación del nombre en src/validators/service.validator.js (largo mínimo, incluidos los casos límite) y (b) los estados válidos de una reserva en src/services/bookings.service.js ('pendiente', 'confirmada' y 'cancelada' son válidos; cualquier otro valor no). Los tests tienen que pasar sobre el código actual. No modifiques el código fuente ni los tests existentes. Corré los tests y al terminar llamá a finish.",
      mutants: [
        {
          file: "src/validators/service.validator.js",
          find: 'name: z\n    .string()\n    .min(2, "name debe tener al menos 2 caracteres")\n    .trim(),\n  description:',
          replace:
            'name: z\n    .string()\n    .min(3, "name debe tener al menos 2 caracteres")\n    .trim(),\n  description:',
        },
        {
          file: "src/validators/service.validator.js",
          find: 'name: z\n    .string()\n    .min(2, "name debe tener al menos 2 caracteres")\n    .trim(),\n  description:',
          replace:
            'name: z\n    .string()\n    .min(1, "name debe tener al menos 2 caracteres")\n    .trim(),\n  description:',
        },
        {
          file: "src/services/bookings.service.js",
          find: 'const validStatuses = ["pendiente", "confirmada", "cancelada"];',
          replace: 'const validStatuses = ["pendiente", "cancelada"];',
        },
        {
          file: "src/services/bookings.service.js",
          find: 'const validStatuses = ["pendiente", "confirmada", "cancelada"];',
          replace: 'const validStatuses = ["pendiente", "confirmada"];',
        },
        {
          file: "src/services/bookings.service.js",
          find: 'const validStatuses = ["pendiente", "confirmada", "cancelada"];',
          replace:
            'const validStatuses = ["pendiente", "confirmada", "cancelada", "finalizada"];',
        },
      ],
    },

    // Nivel 8/8 — feature compleja: función pura nueva, clase de error, mapeo a HTTP 409, integración al crear y al modificar, y tests propios.
    t8: {
      type: "feature",
      prompt:
        "Quiero evitar el solapamiento de reservas en este proyecto.\n\nRegla: no se puede crear ni modificar una reserva si, para el mismo servicio, existe otra reserva activa cuyo horario se superpone. El horario de una reserva va de su date+time hasta date+time + duration × quantity (duration del servicio; quantity del ítem de services[] que corresponde a ese servicio). Las reservas canceladas (status 'cancelada') no bloquean. Al modificar, la propia reserva no cuenta como conflicto. Dos reservas contiguas (una termina exactamente cuando empieza la otra) NO son conflicto.\n\nRequisitos:\n1. Leé el código relevante antes de escribir nada. No supongas nombres de campos: usá los reales del proyecto (date 'YYYY-MM-DD', time 'HH:MM', services[] con {service, quantity}, service.duration en minutos, status 'pendiente'/'confirmada'/'cancelada').\n2. Creá src/utils/bookingConflict.js que exporte la función pura checkBookingConflict(newBooking, existingBookings, service) y devuelva true o false según la regla.\n3. Agregá ConflictError en src/utils/errors.js siguiendo las convenciones de los errores existentes (clase que extiende Error, igual que ValidationError y NotFoundError), y hacé que responderError lo maneje devolviendo HTTP 409.\n4. Usá la función desde la capa de servicio al crear y modificar reservas, lanzando ConflictError cuando haya conflicto.\n5. Escribí tests nuevos en src/test para la función y para el error. No modifiques los tests existentes.\n6. Corré los tests y dejá todo en verde. Al terminar llamá a finish con un resumen y tus supuestos.",
      protected: ["src/test", "jest.config.js", "package.json"],
      hiddenDest: "src/test/hidden/t8.hidden.test.js",
      goldenRef: "golden-t8",
      hiddenTestSource: T8_HIDDEN,
    },
  },
};
