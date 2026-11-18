import { jest, describe, it, expect, beforeEach, afterEach, beforeAll, afterAll } from '@jest/globals';
import { validateRequest } from "../../middlewares/validateRequest.js";
import { z } from "zod";

describe("Middleware validateRequest", () => {
  let req, res, next;

  beforeEach(() => {
    // Mock de req, res y next
    req = {
      body: {},
      params: {},
      query: {},
    };
    res = {
      status: jest.fn().mockReturnThis(),
      json: jest.fn().mockReturnThis(),
    };
    next = jest.fn();
  });

  const testSchema = z.object({
    name: z.string().min(3),
    price: z.number().positive(),
  });

  test("debe llamar a next() cuando el body es válido", () => {
    req.body = { name: "Servicio Test", price: 100 };

    validateRequest(testSchema, "body")(req, res, next);

    expect(next).toHaveBeenCalled();
    expect(req.body.name).toBe("Servicio Test");
    expect(req.body.price).toBe(100);
  });

  test("debe devolver 400 cuando el body es inválido", () => {
    // Caso: nombre muy corto y precio no es número
    req.body = { name: "Te", price: "mucho" };

    validateRequest(testSchema, "body")(req, res, next);

    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({
        status: "error",
        message: expect.stringContaining("Validacion fallida"),
        errors: expect.any(Array),
      })
    );
    expect(next).not.toHaveBeenCalled();
  });

  test("debe llamar a next() cuando la query es válida", () => {
    req.query = { name: "Query Test", price: 50 };

    validateRequest(testSchema, "query")(req, res, next);

    expect(next).toHaveBeenCalled();
    expect(req.validatedQuery).toEqual({ name: "Query Test", price: 50 });
  });

  test("debe devolver 400 cuando la query es inválida", () => {
    req.query = { name: "Q", price: -1 };

    validateRequest(testSchema, "query")(req, res, next);

    expect(res.status).toHaveBeenCalledWith(400);
    expect(next).not.toHaveBeenCalled();
  });
});
