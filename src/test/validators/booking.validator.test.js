import { 
  bookingCreateSchema, 
  serviceToBookingSchema, 
  bookingQuerySchema, 
  validateBookingCreate, 
  validateServiceToBooking, 
  validateBookingQuery 
} from "../../validators/booking.validator.js";

describe("Booking Validator Tests", () => {
  
  describe("bookingCreateSchema", () => {
    test("debe validar correctamente datos válidos", () => {
      const validData = {
        clientName: "Juan Perez",
        clientEmail: "juan@example.com",
        date: "2023-12-30",
        time: "15:30",
        status: "pendiente"
      };
      const result = bookingCreateSchema.safeParse(validData);
      expect(result.success).toBe(true);
      expect(result.data).toEqual(validData);
    });

    test("debe fallar si el email es inválido", () => {
      const invalidData = {
        clientName: "Juan",
        clientEmail: "email-invalido",
        date: "2023-12-30",
        time: "15:30"
      };
      const result = bookingCreateSchema.safeParse(invalidData);
      expect(result.success).toBe(false);
      expect(result.error.issues[0].message).toContain("clientEmail debe ser un email valido");
    });

    test("debe fallar si la fecha no cumple el formato YYYY-MM-DD", () => {
      const invalidData = {
        clientName: "Juan",
        clientEmail: "juan@example.com",
        date: "30-12-2023",
        time: "15:30"
      };
      const result = bookingCreateSchema.safeParse(invalidData);
      expect(result.success).toBe(false);
      expect(result.error.issues[0].message).toContain("date debe estar en formato YYYY-MM-DD");
    });

    test("debe fallar si la hora no cumple el formato HH:MM", () => {
      const invalidData = {
        clientName: "Juan",
        clientEmail: "juan@example.com",
        date: "2023-12-30",
        time: "25:00" // Hora inexistente
      };
      const result = bookingCreateSchema.safeParse(invalidData);
      expect(result.success).toBe(false);
      expect(result.error.issues[0].message).toContain("time debe estar en formato HH:MM (24h)");
    });
  });

  describe("serviceToBookingSchema", () => {
    test("debe validar cantidad mínima de 1", () => {
      const invalidData = { quantity: 0 };
      const result = serviceToBookingSchema.safeParse(invalidData);
      expect(result.success).toBe(false);
    });

    test("debe aplicar valor por defecto de 1", () => {
      const result = serviceToBookingSchema.parse({});
      expect(result.quantity).toBe(1);
    });
  });

  describe("bookingQuerySchema", () => {
    test("debe validar parámetros de paginación válidos", () => {
      const validQuery = {
        status: "pendiente",
        page: 2,
        limit: 50,
        sortBy: "date"
      };
      const result = bookingQuerySchema.safeParse(validQuery);
      expect(result.success).toBe(true);
    });

    test("debe fallar si la página es menor a 1", () => {
      const invalidQuery = { page: 0 };
      const result = bookingQuerySchema.safeParse(invalidQuery);
      expect(result.success).toBe(false);
    });
  });

  describe("Validación de funciones (validateBookingCreate, etc.)", () => {
    test("validateBookingCreate debe retornar datos limpios", () => {
      const data = {
        clientName: " Juan ",
        clientEmail: "test@test.com",
        date: "2023-01-01",
        time: "10:00"
      };
      const result = validateBookingCreate(data);
      expect(result.clientName).toBe("Juan"); // Verifica el trim()
      expect(result.status).toBe("pendiente"); // Verifica el default()
    });

    test("validateBookingCreate debe lanzar error en datos inválidos", () => {
      expect(() => {
        validateBookingCreate({ clientName: "" });
      }).toThrow("Datos invalidos");
    });
  });
});
