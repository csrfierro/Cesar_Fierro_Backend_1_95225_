const mockService = {
  getServices: jest.fn(),
  getServiceById: jest.fn(),
  createService: jest.fn(),
  updateService: jest.fn(),
  deleteService: jest.fn(),
};

jest.mock(" ../services/services.service.js\, () => {
 return jest.fn().mockImplementation(() => mockService);
});

import ServicesService from \../services/services.service.js\;
import { getServices, getServiceById, createService, updateService, deleteService } from \../../controllers/services.controller.js\;

const servicesService = new ServicesService();

describe(\Services Controller\, () => {
 beforeEach(() => {
 jest.clearAllMocks();
 });

 describe(\getServices\, () => {
 it(\should return all services with pagination\, async () => {
 const mockResult = {
 data: [{ id: \srv1\, nombre: \Corte Clásico\ }],
 meta: { page: 1, limit: 10, totalPages: 1 },
 };
 servicesService.getServices.mockResolvedValue(mockResult);

 const req = { validatedQuery: { page: 1, limit: 10 } };
 const res = { status: jest.fn().mockReturnThis(), json: jest.fn() };

 await getServices(req, res);

 expect(servicesService.getServices).toHaveBeenCalledWith({ page: 1, limit: 10 });
 expect(res.status).toHaveBeenCalledWith(200);
 expect(res.json).toHaveBeenCalledWith({ status: \correcto\, payload: mockResult.data, meta: mockResult.meta });
 });

 it(\should pass filters to service\, async () => {
 servicesService.getServices.mockResolvedValue({ data: [], meta: {} });

 const req = { validatedQuery: { category: \peluquia\, available: true, page: 2, limit: 5, sortBy: \nombre\, order: \asc\ } };
 const res = { status: jest.fn().mockReturnThis(), json: jest.fn() };

 await getServices(req, res);

 expect(servicesService.getServices).toHaveBeenCalledWith({
 category: \peluquia\,
 available: true,
 page: 2,
 limit: 5,
 sortBy: \nombre\,
 order: \asc\,
 });
 });

 it(\should return 500 on error\, async () => {
 servicesService.getServices.mockRejectedValue(new Error(\Database error\));
 const req = { validatedQuery: {} };
 const res = { status: jest.fn().mockReturnThis(), json: jest.fn() };

 await getServices(req, res);

 expect(res.status).toHaveBeenCalledWith(500);
 });
 });

 describe(\getServiceById\, () => {
 it(\should return a service when found\, async () => {
 const mockService = { id: \srv1\, nombre: \Corte Clásico\ };
 servicesService.getServiceById.mockResolvedValue(mockService);

 const req = { params: { sid: \srv1\ } };
 const res = { status: jest.fn().mockReturnThis(), json: jest.fn() };

 await getServiceById(req, res);

 expect(servicesService.getServiceById).toHaveBeenCalledWith(\srv1\);
 expect(res.status).toHaveBeenCalledWith(200);
 expect(res.json).toHaveBeenCalledWith({ status: \correcto\, payload: mockService });
 });

 it(\should handle errors properly\, async () => {
 servicesService.getServiceById.mockRejectedValue(new Error(\Not found\));
 const req = { params: { sid: \999\ } };
 const res = { status: jest.fn().mockReturnThis(), json: jest.fn() };

 await getServiceById(req, res);

 expect(res.status).toHaveBeenCalledWith(500);
 });
 });

 describe(\createService\, () => {
 it(\should create a service and return 201\, async () => {
 const newService = { id: \new1\, nombre: \Nuevo Servicio\ };
 servicesService.createService.mockResolvedValue(newService);

 const req = { body: { nombre: \Nuevo Servicio\, categoria: \peluquia\, precio: 1500 } };
 const res = { status: jest.fn().mockReturnThis(), json: jest.fn() };

 await createService(req, res);

 expect(servicesService.createService).toHaveBeenCalledWith(req.body);
 expect(res.status).toHaveBeenCalledWith(201);
 });

 it(\should emit socket event on success\, async () => {
 const newService = { id: \new1\, nombre: \Nuevo Servicio\ };
 servicesService.createService.mockResolvedValue(newService);
 const emitSpy = jest.spyOn(require(\../../socket/index.js\), \getIO\).mockReturnValue({ emit: jest.fn() });

 const req = { body: { nombre: \Test\ } };
 const res = { status: jest.fn().mockReturnThis(), json: jest.fn() };

 await createService(req, res);

 expect(emitSpy).toHaveBeenCalled();
 });

 it(\should return 400 on ValidationError\, async () => {
 servicesService.createService.mockRejectedValue({ name: \ValidationError\, message: \Nombre requerido\ });
 const req = { body: {} };
 const res = { status: jest.fn().mockReturnThis(), json: jest.fn() };

 await createService(req, res);

 expect(res.status).toHaveBeenCalledWith(400);
 });

 it(\should return 500 on unknown error\, async () => {
 servicesService.createService.mockRejectedValue(new Error(\Unknown\));
 const req = { body: {} };
 const res = { status: jest.fn().mockReturnThis(), json: jest.fn() };

 await createService(req, res);

 expect(res.status).toHaveBeenCalledWith(500);
 });
 });

 describe(\updateService\, () => {
 it(\should update a service and return 200\, async () => {
 const updated = { id: \srv1\, nombre: \Actualizado\ };
 servicesService.updateService.mockResolvedValue(updated);

 const req = { params: { sid: \srv1\ }, body: { nombre: \Actualizado\ } };
 const res = { status: jest.fn().mockReturnThis(), json: jest.fn() };

 await updateService(req, res);

 expect(servicesService.updateService).toHaveBeenCalledWith(\srv1\, req.body);
 expect(res.status).toHaveBeenCalledWith(200);
 });

 it(\should emit socket event on success\, async () => {
 const updated = { id: \srv1\, nombre: \Updated\ };
 servicesService.updateService.mockResolvedValue(updated);
 const emitSpy = jest.spyOn(require(\../../socket/index.js\), \getIO\).mockReturnValue({ emit: jest.fn() });

 const req = { params: { sid: \srv1\ }, body: {} };
 const res = { status: jest.fn().mockReturnThis(), json: jest.fn() };

 await updateService(req, res);

 expect(emitSpy).toHaveBeenCalled();
 });

 it(\should return 404 on NotFoundError\, async () => {
 servicesService.updateService.mockRejectedValue({ name: \NotFoundError\, message: \No encontrado\ });
 const req = { params: { sid: \srv1\ }, body: {} };
 const res = { status: jest.fn().mockReturnThis(), json: jest.fn() };

 await updateService(req, res);

 expect(res.status).toHaveBeenCalledWith(404);
 });
 });

 describe(\deleteService\, () => {
 it(\should delete a service and return payload\, async () => {
 const deleted = { id: \srv1\, nombre: \Eliminado\ };
 servicesService.deleteService.mockResolvedValue(deleted);

 const req = { params: { sid: \srv1\ } };
 const res = { status: jest.fn().mockReturnThis(), json: jest.fn() };

 await deleteService(req, res);

 expect(servicesService.deleteService).toHaveBeenCalledWith(\srv1\);
 expect(res.status).toHaveBeenCalledWith(200);
 });

 it(\should emit socket event on success\, async () => {
 const deleted = { id: \srv1\ };
 servicesService.deleteService.mockResolvedValue(deleted);
 const emitSpy = jest.spyOn(require(\../../socket/index.js\), \getIO\).mockReturnValue({ emit: jest.fn() });

 const req = { params: { sid: \srv1\ } };
 const res = { status: jest.fn().mockReturnThis(), json: jest.fn() };

 await deleteService(req, res);

 expect(emitSpy).toHaveBeenCalled();
 });

 it(\should handle errors properly\, async () => {
 servicesService.deleteService.mockRejectedValue(new Error(\Error\));
 const req = { params: { sid: \srv1\ } };
 const res = { status: jest.fn().mockReturnThis(), json: jest.fn() };

 await deleteService(req, res);

 expect(res.status).toHaveBeenCalledWith(500);
 });
 });
});
