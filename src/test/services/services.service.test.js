import ServicesService from "../../services/services.service.js";
import ServicesRepository from "../../repositories/services.repository.js";
import { ValidationError, NotFoundError } from "../../utils/errors.js";

// Mocks
jest.mock("../../repositories/services.repository.js");

describe("ServicesService", () => {
  let servicesService;
  let mockRepo;

  beforeEach(() => {
    jest.clearAllMocks();
    mockRepo = new ServicesRepository();
    servicesService = new ServicesService(mockRepo);
  });

  describe("getServices", () => {
    it("should return paginated and filtered services", async () => {
      const mockData = [{ _id: "1", name: "Service 1" }];
      mockRepo.countByFilter.mockResolvedValue(1);
      mockRepo.getByFiltersWithPagination.mockResolvedValue(mockData);

      const result = await servicesService.getServices({ category: "Spa", page: 1, limit: 10 });

      expect(mockRepo.countByFilter).toHaveBeenCalledWith({ category: "Spa" });
      expect(result.data).toEqual(mockData);
      expect(result.meta.total).toBe(1);
    });
  });

  describe("getServiceById", () => {
    it("should return a service if found", async () => {
      const service = { _id: "1", name: "Service 1" };
      mockRepo.getById.mockResolvedValue(service);

      const result = await servicesService.getServiceById("1");

      expect(result).toEqual(service);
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
