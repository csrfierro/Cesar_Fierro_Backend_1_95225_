# Sistema de Turnos y Reservas — API REST

API REST con **Node.js (ESM)**, **Express** y **MongoDB Atlas** (via **Mongoose**) para gestionar los **servicios** disponibles de un sistema de turnos y las **reservas** (`bookings`) que hacen los clientes. El proyecto sigue una arquitectura en capas: router → controller → service → repository → DAO/Mongoose model.

## Tabla de contenido

- [Instalación](#instalación)
- [Variables de entorno](#variables-de-entorno)
- [Ejecución](#ejecución)
- [Formato de respuestas](#formato-de-respuestas)
- [Endpoints](#endpoints)
  - [Services (`/api/services`)](#services-apismservices)
  - [Bookings (`/api/bookings`)](#bookings-apiapibookings)
- [Validaciones con Zod](#validaciones-con-zod)
- [Vistas con Handlebars](#vistas-con-handlebars)
- [Tiempo real (Socket.io)](#tiempo-real-socketio)
- [Arquitectura en capas](#arquitectura-en-capas)
- [Manejo de errores](#manejo-de-errores)
- [Estructura del proyecto](#estructura-del-proyecto)

## Instalación

1. Clonar el repositorio:
   ```bash
   git clone <URL-DEL-REPOSITORIO>
   cd Cesar_Fierro_Backend_1_95225_
   ```

2. Instalar dependencias:
   ```bash
   npm install
   ```

3. Crear `.env` a partir de `.env.example` y completar los valores.

## Variables de entorno

| Variable    | Descripción                     | Ejemplo                              |
| ----------- | ------------------------------- | ------------------------------------ |
| `PORT`      | Puerto del servidor             | `8080`                               |
| `MONGO_URI` | URI de conexión a MongoDB Atlas | `mongodb+srv://user:pass@cluster...` |

## Ejecución

```bash
npm start        # Producción
npm run dev      # Desarrollo (nodemon)
```

`GET http://localhost:<PORT>/` → `{ "status": "ok" }`

## Formato de respuestas

**Éxito:**
```json
{ "status": "correcto", "payload": {...} }
```
(con `meta: {...}` en listados paginados)

**Error:**
```json
{ "status": "error", "message": "...", "errors": [...] }
```

| Código | Cuándo                          |
| ------ | ------------------------------- |
| `200`  | Petición exitosa                |
| `201`  | Recurso creado                  |
| `400`  | Datos inválidos / validación    |
| `404`  | Recurso no encontrado           |
| `500`  | Error interno del servidor      |

## Endpoints

### Services — `/api/services`

| Método     | Ruta                    | Descripción                                  | Validación   | Filtros / Paginación                          |
| ---------- | ----------------------- | -------------------------------------------- | ------------ | --------------------------------------------- |
| `GET`      | `/api/services`         | Listar servicios                             | Zod (`query`) | `?category=&available=&page=&limit=&sortBy=&order=` |
| `GET`      | `/api/services/:sid`    | Obtener servicio por ID                      | —            | —                                             |
| `POST`     | `/api/services`         | Crear servicio                               | Zod (`body`) | —                                             |
| `PUT`      | `/api/services/:sid`    | Actualizar servicio                          | Zod (`body`) | —                                             |
| `DELETE`   | `/api/services/:sid`    | Eliminar servicio                            | —            | —                                             |

#### Filtros GET `/api/services`

| Param      | Tipo     | Default     | Descripción                   |
| ---------- | -------- | ----------- | ----------------------------- |
| `category` | `string` | —           | Filtrar por categoría         |
| `available`| `bool`   | —           | Filtrar por disponibilidad    |

## Validaciones con Zod

| Schema                  | Uso                        | Campos validados                                       |
| ----------------------- | -------------------------- | ------------------------------------------------------ |
| `serviceCreateSchema`   | POST /services (body)      | name, description, duration, price, category, available |
| `serviceUpdateSchema`   | PUT /services/:id (body)   | todos opcionales                                       |
| `serviceQuerySchema`    | GET /services (query)      | page, limit, sortBy, order, category, available         |
| `bookingCreateSchema`   | POST /bookings (body)      | clientName, clientEmail, date, time, status             |
| `bookingQuerySchema`    | GET /bookings (query)      | page, limit, sortBy, status                             |
| `serviceToBookingSchema`| PUT bookings/:bid/svc (body)| quantity                                               |

## Vistas con Handlebars

- **GET `/api/bookings/:bid/detail`** → renderiza `views/booking-detail.handlebars`
  - La reserva se busca con `.populate('services.service')` para incluir el documento Service completo.
  - Los datos se pasan como JSON embebido en la vista (`res.locals.booking`) y accedidos vía `{{booking}}`.

## Tiempo real (Socket.io)

El servidor expone eventos Socket.io:
- **`service-created`** → broadcast al crear un servicio
- **`service-updated`** → broadcast al actualizar un servicio
- **`service-deleted`** → broadcast al eliminar un servicio
- **`booking-created`** → broadcast al crear una reserva
- **`booking-updated`** → broadcast al actualizar el estado de una reserva
- **`booking-deleted`** → broadcast al eliminar una reserva

Los controllers llaman a `emitServiceEvent()` / `emitBookingEvent()` para notificar a los clientes conectados.

## Arquitectura en capas

```
router  → controller → service → repository → DAO/Mongoose model
 (HTTP)   (req/res)    (reglas)   (interfaz)   (persistencia)
```

- **Router**: Define rutas HTTP, aplica middlewares de validación Zod (`validateRequest(schema, source)`).
- **Controller**: Lee `req`, llama al service, responde JSON con `responderError`. No contiene reglas de negocio.
- **Service**: Reglas de negocio (validaciones, existencia de recursos, lógica de suma de `quantity`, filtros). Lanza errores propios (`ValidationError`, `NotFoundError`).
- **Repository**: Interfaz de acceso a datos (`getAll`, `getById`, `create`, `update`, `delete`, etc.). Separa la persistencia.
- **DAO / Modelo Mongoose**: Persiste en MongoDB Atlas (`.populate()`, `.lean()`, queries).

> Todos los datos se almacenan en MongoDB Atlas. Los modelos están definidos como clases DAO (`extends mongoose.Model`) que delegan consultas a `mongoose.query()`.

## Manejo de errores

| Error               | Código HTTP | Cuándo                                    |
| ------------------- | ----------- | ----------------------------------------- |
| `ValidationError`  | `400`       | Campos faltantes, tipos incorrectos       |
| `NotFoundError`    | `404`       | ID inexistente, recurso no encontrado     |
| Cualquier otro      | `500`       | Error inesperado del servidor             |

El controller traduce el error a JSON con `responderError(error)`.

## Estructura del proyecto

```
src/
  app.js                         → arma la app Express (middlewares, rutas, socket.io)
  server.js                      → levanta el servidor
  routes/
    services.router.js           → /api/services (CRUD + validaciones Zod query/body)
    bookings.router.js           → /api/bookings (CRUD + filtros + paginación + validaciones)
  controllers/
    services.controller.js       → req/res, llama al service, emite socket events
    bookings.controller.js       → igual para reservas
  services/
    services.service.js          → reglas de negocio de services (filtros, paginación)
    bookings.service.js          → reglas de booking (cantidad, populate)
  repositories/
    services.repository.js       → interfaz acceso datos servicios (MongoDAO)
    bookings.repository.js       → interfaz acceso datos reservas (.populate())
  dao/
    models/                      → modelos Mongoose (service.model.js, booking.model.js)
  middlewares/
    validateRequest.js           → middleware validación Zod genérico
    validarIds.js                → valida :bid y :sid numéricos
  validators/
    service.validator.js         → schemas: createSchema, updateSchema, querySchema
    booking.validator.js         → schemas: createSchema, serviceToBookingSchema, querySchema
  utils/
    errors.js                    → ValidationError, NotFoundError
    responderError.js            → traduce errores a HTTP JSON
  socket/
    index.js                     → inicializa y expone Socket.io (getIO)
  config/
    env.config.js                → carga y valida .env vars
  views/
    booking-detail.handlebars    → vista de detalle de reserva con servicios populated
views/
  layout.hbs                     → template base Handlebars
config/
  env.config.js                  → carga y valida las variables de entorno
package.json
.env.example                     → documentación de variables requeridas
.gitignore                       ← excluye node_modules/, .env, *.log
README.md
```

## Notas importantes

- **Los datos se persisten en MongoDB Atlas** (no en archivos locales). La variable `MONGO_URI` en `.env` contiene la cadena de conexión.
- **No subir `.env` al repositorio**: las credenciales de MongoDB son sensibles y están en `.gitignore`.
| `page`     | `int`    | `1`         | Número de página              |
| `limit`    | `int`    | `10`        | Elementos por página (max 100)|
| `sortBy`   | `string` | `createdAt` | Campo: name, price, duration, category, createdAt |
| `order`    | `string` | `asc`       | asc o desc                    |

#### Respuesta paginada GET `/api/services`
```json
{
  "status": "correcto",
  "payload": [...],
  "meta": { "total": 20, "page": 1, "limit": 10, "totalPages": 2, "hasPrevPage": false, "hasNextPage": true }
}
```

#### Cuerpo POST / body PUT — campos (Zod `serviceCreateSchema` / `serviceUpdateSchema`)

| Campo         | Tipo    | Validación                        |
| ------------- | ------- | --------------------------------- |
| `name`        | string  | obligatorio, no vacío             |
| `description` | string  | obligatorio, no vacío             |
| `duration`    | number  | > 0                               |
| `price`       | number  | > 0                               |
| `category`    | string  | obligatorio, no vacío             |
| `available`   | boolean | opcional (default: true)          |
