/**
 * Configuración de Jest para el proyecto
 */

/**
 * Configuración de Jest para el proyecto
 */

import { fileURLToPath } from 'url';
import { dirname } from 'path';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

export default {
  testEnvironment: 'node',
  forceExit: true, // <--- AGREGÁ ESTA LÍNEA
  transform: {
    '^.+\\.js$': ['babel-jest', {
      presets: [
        ['@babel/preset-env', {
          targets: {
            node: 'current'
          }
        }]
      ]
    }]
  },
  transformIgnorePatterns: [
    'node_modules/(?!(mongodb-memory-server|mongodb)/)'
  ],
  moduleFileExtensions: ['js', 'json', 'mjs'],
  testMatch: [
    '**/test/**/*.test.js'
  ],
  collectCoverageFrom: [
    'src/**/*.js',
    '!src/server.js',
    '!src/app.js',
    '!src/config/**/*.js',
    '!src/socket/**/*.js',
    '!src/views/**/*.js'
  ],
  coverageDirectory: 'coverage',
  coverageReporters: ['text', 'lcov', 'html'],
  testTimeout: 10000,
  setupFilesAfterEnv: ['./src/test/setup.js'],
};