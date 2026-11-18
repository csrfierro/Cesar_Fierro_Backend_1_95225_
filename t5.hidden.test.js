import request from 'supertest';
import app from '../../app.js';

describe("t5 oculto: Endpoint de Reserva Rápida", () => {
  it("debe crear una reserva y agregar el servicio en un solo paso", async () => {
    // 1. Primero creamos un servicio para tener un ID válido
    const serviceRes = await request(app)
      .post('/api/services')
      .send({
        name: 'Corte Rápido',
        description: 'Corte de pelo rápido',
        price: 150,
        duration: 30,
        category: 'corte',
        available: true
      });
    const serviceId = serviceRes.body.payload._id;

    // 2. Hacemos la petición al nuevo endpoint rápido
    const response = await request(app)
      .post('/api/bookings/quick')
      .send({
        clientName: 'Juan Perez',
        clientEmail: 'juan@test.com',
        date: '2030-05-01',
        time: '14:00',
        serviceId: serviceId
      });

    // 3. Verificamos que se creó correctamente
    expect(response.status).toBe(201);
    expect(response.body.payload.services.length).toBe(1);
    expect(response.body.payload.services[0].service).toBe(serviceId);
  });
});