import BookingsService from "../../services/bookings.service.js";
import BookingsRepository from "../../repositories/bookings.repository.js";
import ServicesRepository from "../../repositories/services.repository.js";
import { getIO } from "../../socket/index.js";
import { NotFoundError, ValidationError } from "../../utils/errors.js";

jest.mock("../../repositories/bookings.repository.js");
jest.mock("../../repositories/services.repository.js");
jest.mock("../../socket/index.js", () => ({
  getIO: jest.fn(),
}));

describe("BookingsService", () => {
  let bookingsService;
  let mockBookingsRepo;
  let mockServicesRepo;
  let mockIO;

  beforeEach(() => {
    jest.clearAllMocks();
    mockBookingsRepo = new BookingsRepository();
    mockServicesRepo = new ServicesRepository();
    mockBookingsRepo.deleteOne = jest.fn();
    mockBookingsRepo.getByClientIdWithServices = jest.fn();
    mockIO = { emit: jest.fn() };
    getIO.mockReturnValue(mockIO);
    bookingsService = new BookingsService(mockBookingsRepo, mockServicesRepo);

  });

  describe("createBooking", () => {
    it("should create a booking and emit a socket event", async () => {
      const bookingData = {
        clientName: "John Doe",
        clientEmail: "john@example.com",
        date: "2023-10-27",
        time: "10:00",
      };
      const createdBooking = { ...bookingData, _id: "123", status: "pendiente" };
      mockBookingsRepo.create.mockResolvedValue(createdBooking);
      const result = await bookingsService.createBooking(bookingData);
      expect(mockBookingsRepo.create).toHaveBeenCalledWith(expect.objectContaining({
        clientName: "John Doe",
        clientEmail: "john@example.com",
      }));
      expect(mockIO.emit).toHaveBeenCalledWith("booking-created", expect.objectContaining({
        _id: "123",
        clientName: "John Doe",
      }));
      expect(result).toEqual(createdBooking);
    });
  });

  describe("getBookingById", () => {
    it("should return a booking if found", async () => {
      const booking = { _id: "123", clientName: "John Doe" };
      mockBookingsRepo.getByIdWithServices.mockResolvedValue(booking);
      const result = await bookingsService.getBookingById("123");
      expect(result).toEqual(booking);
    });

    it("should throw NotFoundError if booking is not found", async () => {
      mockBookingsRepo.getByIdWithServices.mockResolvedValue(null);
      await expect(bookingsService.getBookingById("999")).rejects.toThrow(NotFoundError);
    });
  });

  describe("updateStatus", () => {
    it("should update status and emit event", async () => {
      const booking = { _id: "123", status: "pendiente", clientName: "John Doe" };
      mockBookingsRepo.getByIdWithServices.mockResolvedValue(booking);
      mockBookingsRepo.update.mockResolvedValue({ ...booking, status: "confirmada" });
      const result = await bookingsService.updateStatus("123", "confirmada");
      expect(result.status).toBe("confirmada");
      expect(mockIO.emit).toHaveBeenCalledWith("booking-updated", expect.objectContaining({
        newStatus: "confirmada",
        oldStatus: "pendiente",
      }));
    });

    it("should throw ValidationError for invalid status", async () => {
      const booking = { _id: "123", status: "pendiente", clientName: "John Doe" };
      mockBookingsRepo.getByIdWithServices.mockResolvedValue(booking);
      await expect(bookingsService.updateStatus("123", "invalid_status")).rejects.toThrow(ValidationError);
    });
  });

  describe("addServiceToBooking", () => {
    it("should add a service to a booking", async () => {
      const mockBooking = {
        _id: "bookingId",
        clientName: "Juan",
        services: [{ service: "existingServiceId", quantity: 1 }],
      };
      const mockService = { _id: "serviceId", name: "Masaje" };
      mockBookingsRepo.getByIdWithServices.mockResolvedValue(mockBooking);
      mockServicesRepo.getById.mockResolvedValue(mockService);
      mockBookingsRepo.update.mockResolvedValue(mockBooking);
      await bookingsService.addServiceToBooking("bookingId", "serviceId");
      expect(mockServicesRepo.getById).toHaveBeenCalledWith("serviceId");
      expect(mockBookingsRepo.update).toHaveBeenCalledWith("bookingId", expect.any(Object));
      const updateCallArgs = mockBookingsRepo.update.mock.calls[0][1];
      expect(updateCallArgs.services).toContainEqual({ service: "serviceId", quantity: 1 });
    });

    it("should throw NotFoundError if booking does not exist", async () => {
      mockBookingsRepo.getByIdWithServices.mockResolvedValue(null);
      mockServicesRepo.getById.mockResolvedValue({ _id: "serviceId", name: "Masaje" });
      await expect(bookingsService.addServiceToBooking("invalidId", "serviceId")).rejects.toThrow(NotFoundError);
    });

    it("should throw NotFoundError if service does not exist", async () => {
      const mockBooking = { _id: "bookingId", clientName: "Juan", services: [] };
      mockBookingsRepo.getByIdWithServices.mockResolvedValue(mockBooking);
      mockServicesRepo.getById.mockResolvedValue(null);
      await expect(bookingsService.addServiceToBooking("bookingId", "invalidServiceId")).rejects.toThrow(NotFoundError);
    });

    it("should increment the quantity if the service already exists", async () => {
      const mockBooking = {
        _id: "bookingId",
        clientName: "Juan",
        services: [{ service: "serviceId", quantity: 3 }],
      };
      const mockService = { _id: "serviceId", name: "Masaje" };
      mockBookingsRepo.getByIdWithServices.mockResolvedValue(mockBooking);
      mockServicesRepo.getById.mockResolvedValue(mockService);
      mockBookingsRepo.update.mockResolvedValue(mockBooking);
      await bookingsService.addServiceToBooking("bookingId", "serviceId");
      expect(mockServicesRepo.getById).toHaveBeenCalledWith("serviceId");
      expect(mockBookingsRepo.update).toHaveBeenCalledWith("bookingId", expect.any(Object));
      const updateCallArgs = mockBookingsRepo.update.mock.calls[0][1];
      expect(updateCallArgs.services).toContainEqual({ service: "serviceId", quantity: 4 });
    });
  });

  describe("deleteBooking", () => {
    it("should delete a booking and emit event", async () => {
      const mockDeletedBooking = { _id: "mockId", clientName: "Juan" };
      mockBookingsRepo.getByIdWithServices.mockResolvedValue(mockDeletedBooking);
      mockBookingsRepo.deleteOne.mockResolvedValue(mockDeletedBooking);
      const result = await bookingsService.deleteBooking("mockId");
      expect(mockBookingsRepo.deleteOne).toHaveBeenCalledWith("mockId");
      expect(result._id).toBe("mockId");
      expect(mockIO.emit).toHaveBeenCalledWith("booking-deleted", expect.objectContaining({
        bookingId: "mockId",
        clientName: "Juan",
      }));
    });

    it("should throw NotFoundError if the booking does not exist", async () => {
      mockBookingsRepo.getByIdWithServices.mockResolvedValue(null);
      await expect(bookingsService.deleteBooking("invalidId")).rejects.toThrow(NotFoundError);
    });
  });

  describe("getBookings", () => {
    it("should return paginated bookings with metadata", async () => {
      const mockBookings = [
        { _id: "1", clientName: "John Doe", status: "pendiente" },
        { _id: "2", clientName: "Jane Smith", status: "confirmada" },
      ];
      mockBookingsRepo.countByFilter.mockResolvedValue(5);
      mockBookingsRepo.getByFiltersWithPagination.mockResolvedValue(mockBookings);

      const result = await bookingsService.getBookings({});

      expect(result.data).toEqual(mockBookings);
      expect(result.meta.total).toBe(5);
      expect(result.meta.page).toBe(1);
      expect(result.meta.limit).toBe(10);
      expect(result.meta.totalPages).toBe(1);
      expect(result.meta.hasPrevPage).toBe(false);
      expect(result.meta.hasNextPage).toBe(false);
    });

    it("should filter bookings by status", async () => {
      const mockBookings = [{ _id: "1", clientName: "John Doe", status: "pendiente" }];
      mockBookingsRepo.countByFilter.mockResolvedValue(1);
      mockBookingsRepo.getByFiltersWithPagination.mockResolvedValue(mockBookings);

      await bookingsService.getBookings({ status: "pendiente" });

      expect(mockBookingsRepo.countByFilter).toHaveBeenCalledWith({ status: "pendiente" });
    });

    it("should apply custom pagination", async () => {
      const mockBookings = [{ _id: "1", clientName: "John Doe" }];
      mockBookingsRepo.countByFilter.mockResolvedValue(25);
      mockBookingsRepo.getByFiltersWithPagination.mockResolvedValue(mockBookings);

      const result = await bookingsService.getBookings({ page: 2, limit: 5 });

      expect(result.meta.page).toBe(2);
      expect(result.meta.limit).toBe(5);
      expect(result.meta.totalPages).toBe(5);
      expect(result.meta.hasPrevPage).toBe(true);
      expect(result.meta.hasNextPage).toBe(true);
    });

    it("should apply default sorting by createdAt ascending", async () => {
      const mockBookings = [{ _id: "1", clientName: "John Doe" }];
      mockBookingsRepo.countByFilter.mockResolvedValue(1);
      mockBookingsRepo.getByFiltersWithPagination.mockResolvedValue(mockBookings);

      await bookingsService.getBookings({});

      const callArgs = mockBookingsRepo.getByFiltersWithPagination.mock.calls[0][0];
      expect(callArgs.sort.createdAt).toBe(1);
    });

    it("should apply custom sorting by date descending", async () => {
      const mockBookings = [{ _id: "1", clientName: "John Doe" }];
      mockBookingsRepo.countByFilter.mockResolvedValue(1);
      mockBookingsRepo.getByFiltersWithPagination.mockResolvedValue(mockBookings);

      await bookingsService.getBookings({ sortBy: "date", order: "desc" });

      const callArgs = mockBookingsRepo.getByFiltersWithPagination.mock.calls[0][0];
      expect(callArgs.sort.date).toBe(-1);
    });

    it("should return empty data when no bookings match", async () => {
      mockBookingsRepo.countByFilter.mockResolvedValue(0);
      mockBookingsRepo.getByFiltersWithPagination.mockResolvedValue([]);

      const result = await bookingsService.getBookings({});

      expect(result.data).toEqual([]);
      expect(result.meta.total).toBe(0);
      expect(result.meta.totalPages).toBe(0);
    });

    it("should handle invalid page parameter by defaulting to 1", async () => {
      const mockBookings = [{ _id: "1", clientName: "John Doe" }];
      mockBookingsRepo.countByFilter.mockResolvedValue(5);
      mockBookingsRepo.getByFiltersWithPagination.mockResolvedValue(mockBookings);

      await bookingsService.getBookings({ page: -5 });

      const callArgs = mockBookingsRepo.getByFiltersWithPagination.mock.calls[0][0];
      expect(callArgs.skip).toBe(0);
    });

    it("should enforce maximum limit of 100", async () => {
      const mockBookings = [];
      mockBookingsRepo.countByFilter.mockResolvedValue(0);
      mockBookingsRepo.getByFiltersWithPagination.mockResolvedValue(mockBookings);

      await bookingsService.getBookings({ limit: 200 });

      const callArgs = mockBookingsRepo.getByFiltersWithPagination.mock.calls[0][0];
      expect(callArgs.limit).toBe(100);
    });

    it("should handle all valid sort fields", async () => {
      const validFields = ["date", "time", "clientName", "createdAt", "status"];
      mockBookingsRepo.countByFilter.mockResolvedValue(1);
      const mockBooking = { _id: "1", clientName: "John Doe" };

      for (const field of validFields) {
        jest.clearAllMocks();
        mockBookingsRepo.countByFilter.mockResolvedValue(1);
        mockBookingsRepo.getByFiltersWithPagination.mockResolvedValue([mockBooking]);

        await bookingsService.getBookings({ sortBy: field, order: "desc" });

        const callArgs = mockBookingsRepo.getByFiltersWithPagination.mock.calls[0][0];
        expect(callArgs.sort[field]).toBe(-1);
      }
    });
  });

  describe("getBookingsByClient", () => {
    it("should return bookings with services for a specific client", async () => {
      const mockBooking = {
        _id: "bookingId",
        clientName: "Juan Perez",
        clientEmail: "juan@example.com",
        date: "2023-10-27",
        time: "10:00",
        status: "pendiente",
        services: [
          { service: "serviceId1", quantity: 2 },
          { service: "serviceId2", quantity: 1 },
        ],
      };
      mockBookingsRepo.getByClientIdWithServices.mockResolvedValue([mockBooking]);

      const result = await bookingsService.getBookingsByClient("clientId123");

      expect(mockBookingsRepo.getByClientIdWithServices).toHaveBeenCalledWith("clientId123");
      expect(result).toEqual([mockBooking]);
    });

    it("should return empty array when client has no bookings", async () => {
      mockBookingsRepo.getByClientIdWithServices.mockResolvedValue([]);

      const result = await bookingsService.getBookingsByClient("clientIdNonExistent");

      expect(result).toEqual([]);
      expect(mockBookingsRepo.getByClientIdWithServices).toHaveBeenCalledWith("clientIdNonExistent");
    });

    it("should return multiple bookings for a client with many appointments", async () => {
      const mockBooking1 = { _id: "1", clientEmail: "test@example.com", date: "2023-10-27" };
      const mockBooking2 = { _id: "2", clientEmail: "test@example.com", date: "2023-10-28" };
      const mockBooking3 = { _id: "3", clientEmail: "test@example.com", date: "2023-10-29" };
      mockBookingsRepo.getByClientIdWithServices.mockResolvedValue([mockBooking1, mockBooking2, mockBooking3]);

      const result = await bookingsService.getBookingsByClient("test@example.com");

      expect(result).toHaveLength(3);
      expect(mockBookingsRepo.getByClientIdWithServices).toHaveBeenCalledWith("test@example.com");
    });
  });

  describe("createBooking edge cases", () => {
    it("should default status to pendiente when not provided", async () => {
      const bookingData = { clientName: "Alice", clientEmail: "alice@test.com", date: "2023-11-01", time: "14:00" };
      const createdBooking = { ...bookingData, _id: "new1", status: "pendiente", services: [] };
      mockBookingsRepo.create.mockResolvedValue(createdBooking);

      const result = await bookingsService.createBooking(bookingData);

      expect(result.status).toBe("pendiente");
      expect(mockBookingsRepo.create).toHaveBeenCalledWith(
        expect.objectContaining({ status: "pendiente" })
      );
    });
  });

  describe("getBookings edge cases", () => {
    it("should correctly compute hasNextPage when not on last page", async () => {
      const mockBookings = [{ _id: "1", clientName: "Test" }];
      mockBookingsRepo.countByFilter.mockResolvedValue(20);
      mockBookingsRepo.getByFiltersWithPagination.mockResolvedValue(mockBookings);

      const result = await bookingsService.getBookings({ page: 1, limit: 10 });

      expect(result.meta.hasNextPage).toBe(true);
      expect(result.meta.hasPrevPage).toBe(false);
    });

    it("should correctly compute hasPrevPage when on first page", async () => {
      const mockBookings = [{ _id: "1", clientName: "Test" }];
      mockBookingsRepo.countByFilter.mockResolvedValue(20);
      mockBookingsRepo.getByFiltersWithPagination.mockResolvedValue(mockBookings);

      const result = await bookingsService.getBookings({ page: 2, limit: 10 });

      expect(result.meta.hasPrevPage).toBe(true);
      expect(result.meta.hasNextPage).toBe(false);
    });
  });
});
