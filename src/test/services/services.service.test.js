import { jest, describe, it, expect, beforeEach, afterEach, beforeAll, afterAll } from '@jest/globals';
import ServicesService from "../../services/services.service.js";
import { ValidationError, NotFoundError } from "../../utils/errors.js";

describe("ServicesService", () => {
  let servicesService;
  let mockRepo;

  beforeEach(() => {
    // Mock manual del repositorio para evitar problemas con ESM y jest.mock
    mockRepo = {
      countByFilter: jest.fn(),
      getByFiltersWithPagination: jest.fn(),
      getById: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
      delete: jest.fn(),
    };
    // Inyectamos el mock en el constructor
    servicesService = new ServicesService(mockRepo);
  });

  describe("getServices", () => {
    it("should return paginated and filtered services with correct arguments", async () => {
      const mockData = [{ _id: "1", name: "Service 1" }];
      mockRepo.countByFilter.mockResolvedValue(1);
      mockRepo.getByFiltersWithPagination.mockResolvedValue(mockData);

      const result = await servicesService.getServices({ 
        category: "Spa", 
        page: 2, 
        limit: 5, 
        sortBy: "price", 
        order: "desc" 
      });

      // Verificación de filtros
      expect(mockRepo.countByFilter).toHaveBeenCalledWith({ category: "Spa" });
      
      // Verificación de parámetros de paginación y ordenamiento
      // page 2, limit 5 -> skip = (2-1)*5 = 5
      expect(mockRepo.getByFiltersWithPagination).toHaveBeenCalledWith({
        filter: { category: "Spa" },
        sort: { price: -1 },
        skip: 5,
        limit: 5
      });

      expect(result.data).toEqual(mockData);
      expect(result.meta.total).toBe(1);
      expect(result.meta.totalPages).toBe(1);
      expect(result.meta.hasNextPage).toBe(false);
    });

    it("should use default sorting and pagination if no params are provided", async () => {
      const mockData = [];
      mockRepo.countByFilter.mockResolvedValue(0);
      mockRepo.getByFiltersWithPagination.mockResolvedValue(mockData);

      const result = await servicesService.getServices();

      expect(mockRepo.countByFilter).toHaveBeenCalledWith({});
      expect(mockRepo.getByFiltersWithPagination).toHaveBeenCalledWith({
        filter: {},
        sort: { createdAt: 1 },
        skip: 0,
        limit: 10
      });
      expect(result.meta.page).toBe(1);
      expect(result.meta.limit).toBe(10);
    });

    it("should limit the page size to 100 maximum", async () => {
      mockRepo.countByFilter.mockResolvedValue(0);
      mockRepo.getByFiltersWithPagination.mockResolvedValue([]);

      const result = await servicesService.getServices({ limit: 500 });

      expect(mockRepo.getByFiltersWithPagination).toHaveBeenCalledWith(
        expect.objectContaining({ limit: 100 })
      );
      expect(result.meta.limit).toBe(100);
    });
  });

  describe("getServiceById", () => {
    it("should return a service if found", async () => {
      const service = { _id: "1", name: "Service 1" };
      mockRepo.getById.mockResolvedValue(service);

      const result = await servicesService.getServiceById("1");

      expect(result).toEqual(service);
      expect(mockRepo.getById).toHaveBeenCalledWith("1");
    });

    it("should throw NotFoundError if service is not found", async () => {
      mockRepo.getById.mockResolvedValue(null);

      await expect(servicesService.getServiceById("999")).rejects.toThrow(NotFoundError);
    });
  });

  describe("createService", () => {
    it("should call repository create with validated data", async () => {
      const serviceData = { 
        name: "New Service", 
        description: "New Service Description", 
        price: 100, 
        duration: 60, 
        category: "Gym" 
      };
      mockRepo.create.mockResolvedValue({ _id: "2", ...serviceData });

      const result = await servicesService.createService(serviceData);

      expect(mockRepo.create).toHaveBeenCalledWith(expect.objectContaining({
        name: "New Service",
        description: "New Service Description",
        price: 100,
      }));
      expect(result).toHaveProperty("_id");
    });

    it("should throw error if data is invalid (e.g., name too short)", async () => {
      const invalidData = { 
        name: "A", 
        description: "Description", 
        price: 100, 
        duration: 60, 
        category: "Gym" 
      };

      await expect(servicesService.createService(invalidData)).rejects.toThrow();
    });
  });

  describe("updateService", () => {
    it("should update service if it exists", async () => {
      const existingService = { _id: "1", name: "Old Name", description: "Old Description", price: 50 };
      mockRepo.getById.mockResolvedValue(existingService);
      mockRepo.update.mockResolvedValue({ _id: "1", name: "New Name", description: "New Description", price: 60 });

      const result = await servicesService.updateService("1", { name: "New Name", description: "New Description", price: 60 });

      expect(result.name).toBe("New Name");
      expect(mockRepo.update).toHaveBeenCalledWith("1", { name: "New Name", description: "New Description", price: 60 });
    });

    it("should throw NotFoundError if service to update does not exist", async () => {
      mockRepo.getById.mockResolvedValue(null);

      await expect(servicesService.updateService("999", { name: "Fail" })).rejects.toThrow(NotFoundError);
    });

    it("should throw error if update data is invalid", async () => {
      mockRepo.getById.mockResolvedValue({ _id: "1", name: "Existing" });
      
      const invalidUpdate = { name: "X" }; 

      await expect(servicesService.updateService("1", invalidUpdate)).rejects.toThrow();
    });
  });

  describe("deleteService", () => {
    it("should delete service and return it", async () => {
      const service = { _id: "1", name: "To Delete" };
      mockRepo.delete.mockResolvedValue(service);

      const result = await servicesService.deleteService("1");

      expect(result).toEqual(service);
      expect(mockRepo.delete).toHaveBeenCalledWith("1");
    });

    it("should throw NotFoundError if service to delete does not exist", async () => {
      mockRepo.delete.mockResolvedValue(null);

      await expect(servicesService.deleteService("999")).rejects.toThrow(NotFoundError);
    });
  });
});



