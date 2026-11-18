import { jest, describe, it, expect, beforeEach, afterEach } from '@jest/globals';
import ServicesService from "../../services/services.service.js";
import { getServices, getServiceById, createService, updateService, deleteService } from "../../controllers/services.controller.js";

describe("Services Controller", () => {
  let getServicesSpy, getServiceByIdSpy, createServiceSpy, updateServiceSpy, deleteServiceSpy;

  beforeEach(() => {
    // Interceptamos los métodos del prototipo del servicio real
    getServicesSpy = jest.spyOn(ServicesService.prototype, "getServices").mockImplementation(() => {});
    getServiceByIdSpy = jest.spyOn(ServicesService.prototype, "getServiceById").mockImplementation(() => {});
    createServiceSpy = jest.spyOn(ServicesService.prototype, "createService").mockImplementation(() => {});
    updateServiceSpy = jest.spyOn(ServicesService.prototype, "updateService").mockImplementation(() => {});
    deleteServiceSpy = jest.spyOn(ServicesService.prototype, "deleteService").mockImplementation(() => {});
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe("getServices", () => {
    it("should return all services with pagination", async () => {
      const mockResult = {
        data: [{ id: "srv1" }],
        meta: { page: 1, limit: 10, totalPages: 1 },
      };
      getServicesSpy.mockResolvedValue(mockResult);

      const req = { validatedQuery: { page: 1, limit: 10 } };
      const res = { status: jest.fn().mockReturnThis(), json: jest.fn() };

      await getServices(req, res);

      expect(getServicesSpy).toHaveBeenCalledWith({
        page: 1, limit: 10, sortBy: undefined, order: undefined, category: undefined, available: undefined
      });
      expect(res.status).toHaveBeenCalledWith(200);
    });

    it("should return 500 on error", async () => {
      getServicesSpy.mockRejectedValue(new Error("Database error"));
      const req = { validatedQuery: {} };
      const res = { status: jest.fn().mockReturnThis(), json: jest.fn() };

      await getServices(req, res);

      expect(res.status).toHaveBeenCalledWith(500);
    });
  });

  describe("getServiceById", () => {
    it("should return a service when found", async () => {
      getServiceByIdSpy.mockResolvedValue({ id: "srv1" });

      const req = { params: { sid: "srv1" } };
      const res = { status: jest.fn().mockReturnThis(), json: jest.fn() };

      await getServiceById(req, res);

      expect(getServiceByIdSpy).toHaveBeenCalledWith("srv1");
      expect(res.status).toHaveBeenCalledWith(200);
    });
  });

  describe("createService", () => {
    it("should create a service and return 201", async () => {
      createServiceSpy.mockResolvedValue({ id: "new1" });

      const req = { body: { nombre: "Nuevo Servicio" } };
      const res = { status: jest.fn().mockReturnThis(), json: jest.fn() };

      await createService(req, res);

      expect(createServiceSpy).toHaveBeenCalledWith(req.body);
      expect(res.status).toHaveBeenCalledWith(201);
    });
  });

  describe("updateService", () => {
    it("should update a service and return 200", async () => {
      updateServiceSpy.mockResolvedValue({ id: "srv1" });

      const req = { params: { sid: "srv1" }, body: { nombre: "Actualizado" } };
      const res = { status: jest.fn().mockReturnThis(), json: jest.fn() };

      await updateService(req, res);

      expect(updateServiceSpy).toHaveBeenCalledWith("srv1", req.body);
      expect(res.status).toHaveBeenCalledWith(200);
    });
  });

  describe("deleteService", () => {
    it("should delete a service and return payload", async () => {
      deleteServiceSpy.mockResolvedValue({ id: "srv1" });

      const req = { params: { sid: "srv1" } };
      const res = { status: jest.fn().mockReturnThis(), json: jest.fn() };

      await deleteService(req, res);

      expect(deleteServiceSpy).toHaveBeenCalledWith("srv1");
      expect(res.status).toHaveBeenCalledWith(200);
    });
  });
});