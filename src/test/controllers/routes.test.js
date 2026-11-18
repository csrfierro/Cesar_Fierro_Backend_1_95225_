import request from 'supertest';
import mongoose from 'mongoose';
import app from '../../app.js';

describe('Rutas API - Servicios', () => {
  beforeEach(async () => {
    const models = mongoose.models;
    const collectionNames = Object.keys(models);
    for (const collectionName of collectionNames) {
      await models[collectionName].deleteMany({});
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
        .send({ 
          name: 'Masaje', 
          description: 'Masaje descontracturante', // <-- AGREGADO
          price: 50, 
          duration: 60, 
          category: 'masaje', 
          available: true 
        })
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
          description: 'Masaje relajante para el cuerpo', // <-- AGREGADO
          price: 50,
          duration: 60,
          category: 'masaje',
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
        .send({ 
          name: 'Masaje', 
          description: 'Masaje descontracturante', // <-- AGREGADO
          price: 50, 
          duration: 60, 
          category: 'masaje', 
          available: true 
        })
        .expect(201);

      const response = await request(app)
        .get(`/api/services/${service.body.payload._id}`)
        .expect(200);

      expect(response.body.status).toBe('correcto');
      expect(response.body.payload.name).toBe('Masaje');
    });

    it('debe lanzar error 400 si el ID es inválido', async () => {
      await request(app).get('/api/services/invalidId').expect(400); // <-- CAMBIADO A 400
    });
  });

  describe('PUT /api/services/:sid', () => {
    it('debe actualizar un servicio existente', async () => {
      const service = await request(app)
        .post('/api/services')
        .send({ 
          name: 'Masaje Original', 
          description: 'Masaje original', // <-- AGREGADO
          price: 40, 
          duration: 60, 
          category: 'masaje', 
          available: true 
        })
        .expect(201);

      const response = await request(app)
        .put(`/api/services/${service.body.payload._id}`)
        .send({ name: 'Masaje Actualizado', price: 60 })
        .expect(200);

      expect(response.body.status).toBe('correcto');
      expect(response.body.payload.name).toBe('Masaje Actualizado');
    });

    it('debe lanzar error 400 si el ID es inválido', async () => {
      await request(app).put('/api/services/invalidId').send({ name: 'Nuevo' }).expect(400); // <-- CAMBIADO A 400
    });
  });

  describe('DELETE /api/services/:sid', () => {
    it('debe eliminar un servicio', async () => {
      const service = await request(app)
        .post('/api/services')
        .send({ 
          name: 'Servicio a Borrar', 
          description: 'Servicio para borrar', // <-- AGREGADO
          price: 50, 
          duration: 60, 
          category: 'masaje', 
          available: true 
        })
        .expect(201);

      const response = await request(app)
        .delete(`/api/services/${service.body.payload._id}`)
        .expect(200);

      expect(response.body.status).toBe('correcto');
    });

    it('debe lanzar error 400 si el ID es inválido', async () => {
      await request(app).delete('/api/services/invalidId').expect(400); // <-- CAMBIADO A 400
    });
  });
});