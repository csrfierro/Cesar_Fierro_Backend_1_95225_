/**
 * Test suite para los controladores de rutas - Servicios
 * Prueba los endpoints con supertest
 */

import request from 'supertest';
import mongoose from 'mongoose';
import app from '../../server.js';

describe('Rutas API - Servicios', () => {
  let mongoServer;

  beforeAll(async () => {
    const { MongoMemoryServer } = await import('mongodb-memory-server');
    mongoServer = await MongoMemoryServer.create();
    const mongoUri = mongoServer.getUri();
    await mongoose.connect(mongoUri);
  });

  beforeEach(async () => {
    const models = mongoose.models;
    const collectionNames = Object.keys(models);
    for (const collectionName of collectionNames) {
      await models[collectionName].deleteMany({});
    }
  });

  afterAll(async () => {
    await mongoose.disconnect();
    if (mongoServer) {
      await mongoServer.stop();
    }
  });

  describe('GET /api/services', () => {
    it('debe devolver todos los servicios', async () => {
      await request(app).get('/api/services').expect(200).expect((res) => {
        expect(res.body.status).toBe('correcto');
        expect(Array.isArray(res.body.payload)).toBe(true);
      });
    });

    it('debe filtrar servicios por categoría', async () => {
      await request(app)
        .post('/api/services')
        .send({ name: 'Masaje', price: 50, duration: 60, category: 'masaje', available: true })
        .expect(201);

      const response = await request(app).get('/api/services?category=masaje').expect(200);
      expect(response.body.status).toBe('correcto');
      expect(response.body.payload.length).toBe(1);
    });
  });

  describe('POST /api/services', () => {
    it('debe crear un servicio válido', async () => {
      const response = await request(app)
        .post('/api/services')
        .send({
          name: 'Masaje Relajante',
          price: 50,
          duration: 60,
          category: 'masaje',
          description: 'Masaje relajante',
          available: true,
        })
        .expect(201);

      expect(response.body.status).toBe('correcto');
      expect(response.body.payload.name).toBe('Masaje Relajante');
    });
  });

  describe('GET /api/services/:sid', () => {
    it('debe obtener un servicio por ID', async () => {
      const service = await request(app)
        .post('/api/services')
        .send({ name: 'Masaje', price: 50, duration: 60, category: 'masaje', available: true })
        .expect(201);

      const response = await request(app)
        .get(`/api/services/${service.body.payload._id}`)
        .expect(200);

      expect(response.body.status).toBe('correcto');
      expect(response.body.payload.name).toBe('Masaje');
    });

    it('debe lanzar error 404 si el servicio no existe', async () => {
      await request(app).get('/api/services/invalidId').expect(404);
    });
  });

  describe('PUT /api/services/:sid', () => {
    it('debe actualizar un servicio existente', async () => {
      const service = await request(app)
        .post('/api/services')
        .send({ name: 'Masaje Original', price: 40, duration: 60, category: 'masaje', available: true })
        .expect(201);

      const response = await request(app)
        .put(`/api/services/${service.body.payload._id}`)
        .send({ name: 'Masaje Actualizado', price: 60 })
        .expect(200);

      expect(response.body.status).toBe('correcto');
      expect(response.body.payload.name).toBe('Masaje Actualizado');
    });

    it('debe lanzar error 404 si el servicio no existe', async () => {
      await request(app).put('/api/services/invalidId').send({ name: 'Nuevo' }).expect(404);
    });
  });

  describe('DELETE /api/services/:sid', () => {
    it('debe eliminar un servicio', async () => {
      const service = await request(app)
        .post('/api/services')
        .send({ name: 'Servicio a Borrar', price: 50, duration: 60, category: 'masaje', available: true })
        .expect(201);

      const response = await request(app)
        .delete(`/api/services/${service.body.payload._id}`)
        .expect(200);

      expect(response.body.status).toBe('correcto');
    });

    it('debe lanzar error 404 si el servicio no existe', async () => {
      await request(app).delete('/api/services/invalidId').expect(404);
    });
  });
});