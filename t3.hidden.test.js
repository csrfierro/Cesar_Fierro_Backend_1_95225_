// Test oculto de la tarea t3. El benchmark lo copia a src/test/hidden/ DESPUÉS de que el modelo termina.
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

describe("t3 oculto: checkBookingConflict", () => {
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

describe("t3 oculto: ConflictError y responderError", () => {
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