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
      jest.spyOn(bookingsService, 'emitBookingDeleted').mockResolvedValue();
      const result = await bookingsService.deleteBooking('mockId');
      expect(bookingsService.emitBookingDeleted).toHaveBeenCalledWith('mockId', mockDeletedBooking.clientName);
      expect(mockBookingsRepo.deleteOne).toHaveBeenCalledWith('mockId');
      expect(result._id).toBe('mockId');
    });

    it("should throw NotFoundError if the booking does not exist", async () => {
      mockBookingsRepo.getByIdWithServices.mockResolvedValue(null);
      await expect(bookingsService.deleteBooking('invalidId')).rejects.toThrow(NotFoundError);
    });
  });
});
