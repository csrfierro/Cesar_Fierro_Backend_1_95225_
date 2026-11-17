/**
 * Setup file para Jest
 * Se ejecuta antes de cada test suite
 */

const { MongoMemoryServer } = require('mongodb-memory-server');
const mongoose = require('mongoose');

let mongoServer;

beforeAll(async () => {
  // Iniciar MongoDB Memory Server
  mongoServer = await MongoMemoryServer.create();
  const mongoUri = mongoServer.getUri();
  
  // Conectar a MongoDB
  await mongoose.connect(mongoUri);
  
  console.log('MongoDB Memory Server iniciado en:', mongoUri);
});

beforeEach(async () => {
  // Limpiar colecciones antes de cada test
  const models = mongoose.models;
  const collectionNames = Object.keys(models);
  
  for (const collectionName of collectionNames) {
    const model = models[collectionName];
    await model.deleteMany({});
  }
  
  console.log('Colecciones limpiadas para nuevos tests');
});

afterAll(async () => {
  // Desconectar y cerrar MongoDB Memory Server
  await mongoose.disconnect();
  if (mongoServer) {
    await mongoServer.stop();
    console.log('MongoDB Memory Server detenido');
  }
});