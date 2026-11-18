import { jest, describe, it, expect } from '@jest/globals';
import BookingsService from "../../services/bookings.service.js";

describe("t4 oculto: Cálculo de precio total", () => {
  it("debe multiplicar el precio por la cantidad de servicios", async () => {
    // Simulamos una reserva con 3 servicios del mismo tipo a $100 c/u
    const mockBooking = {
      _id: "b1",
      services: [
        { service: { _id: "s1", price: 100 }, quantity: 3 }
      ]
    };

    // Creamos una instancia falsa del repositorio
    const mockRepo = {
      getByIdWithServices: jest.fn().mockResolvedValue(mockBooking)
    };

    const service = new BookingsService(mockRepo);
    
    // Asumiendo que el service tiene un método que calcula el total (si no lo tiene, 
    // la IA tendrá que crearlo o el test fallará, lo cual es parte de la prueba).
    const result = await service.getBookingById("b1");
    
    // Si la IA arregló el bug, el total debe ser 300.
    // (Si tu código no calcula el total, este test forzará a la IA a agregarlo).
    expect(result.total).toBe(300);
  });
});