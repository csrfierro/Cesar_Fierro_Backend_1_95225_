import { 
  serviceCreateSchema, 
  serviceUpdateSchema, 
  serviceQuerySchema, 
  validateServiceCreate, 
  validateServiceUpdate, 
  validateServiceQuery 
} from "../../validators/service.validator.js";

describe("Service Validator Tests", () => {

  describe("serviceCreateSchema", () => {
    test("debe validar correctamente datos válidos", () => {
      const validData = {
        name: "Corte de Cabello",
        description: "Corte clásico de cabello",
        duration: 30,
        price: 15.5,
        category: "Peluquería",
        available: true
      };
      const result = serviceCreateSchema.safeParse(validData);
      expect(result.success).toBe(true);
      expect(result.data).toEqual(validData);
    });

    test("debe fallar si el nombre está vacío", () => {
      const invalidData = {
        name: "",
        description: "Descripción",
        duration: 30,
        price: 15.5,
        category: "Peluquería"
      };
      const result = serviceCreateSchema.safeParse(invalidData);
      expect(result.success).toBe(false);
      expect(result.error.issues[0].message).toContain("name debe tener al menos 2 caracteres");
    });

    test("debe fallar si el precio es negativo o cero", () => {
      const invalidData = {
        name: "Servicio",
        description: "Desc",
        duration: 30,
        price: -10,
        category: "Peluquería"
      };
      const result = serviceCreateSchema.safeParse(invalidData);
      expect(result.success).toBe(false);
      expect(result.error.issues[0].message).toContain("price debe ser un numero mayor a 0");
    });
  });

  describe("serviceUpdateSchema", () => {
    test("debe permitir campos opcionales", () => {
      const partialData = {
        name: "Nombre Actualizado"
      };
      const result = serviceUpdateSchema.safeParse(partialData);
      expect(result.success).toBe(true);
      expect(result.data.name).toBe("Nombre Actualizado");
    });

    test("debe fallar si un campo obligatorio de actualización (pero opcional en el objeto) es incorrecto", () => {
      // Nota: Aunque es opcional en el objeto, si se envía, debe cumplir el formato
      const invalidData = {
        name: "" // Fallará porque name.min(1)
      };
      const result = serviceUpdateSchema.safeParse(invalidData);
      expect(result.success).toBe(false);
    });
  });

  describe("serviceQuerySchema", () => {
    test("debe validar parámetros de consulta válidos", () => {
      const validQuery = {
        category: "Peluquería",
        available: true,
        page: 1,
        limit: 20,
        sortBy: "price",
        order: "desc"
      };
      const result = serviceQuerySchema.safeParse(validQuery);
      expect(result.success).toBe(true);
    });

    test("debe fallar si la página es menor a 1", () => {
      const invalidQuery = { page: 0 };
      const result = serviceQuerySchema.safeParse(invalidQuery);
      expect(result.success).toBe(false);
      expect(result.error.issues[0].message).toContain("page debe ser mayor a 0");
    });

    test("debe aplicar valores por defecto", () => {
      const result = serviceQuerySchema.parse({});
      expect(result.page).toBe(1);
      expect(result.limit).toBe(10);
      expect(result.sortBy).toBe("createdAt");
      expect(result.order).toBe("asc");
    });
  });

  describe("Validación de funciones (validateServiceCreate, etc.)", () => {
    test("validateServiceCreate debe retornar datos limpios", () => {
      const data = {
        name: "  Servicio Con Espacios  ",
        description: "Descripción limpia",
        duration: 60,
        price: 50,
        category: "Fitness"
      };
      const result = validateServiceCreate(data);
      expect(result.name).toBe("Servicio Con Espacios");
    });

    test("validateServiceCreate debe lanzar error en datos inválidos", () => {
      expect(() => {
        validateServiceCreate({ name: "S", description: "D", duration: 10, price: 10, category: "C" });
      }).toThrow("Datos invalidos");
    });
  });
});
