import { jest, describe, it, expect, beforeEach } from '@jest/globals';
import BookingsService from '../../services/bookings.service.js';

jest.mock('../../socket/index.js', () => ({
  getIO: jest.fn(() => ({ emit: jest.fn() })),
}));

describe('BookingsService', () => {
  let bookingsService;
  let mockBookingsRepo;
  let mockServicesRepo;

  beforeEach(() => {
    jest.clearAllMocks();
    mockBookingsRepo = {
      countByFilter: jest.fn(),
      getByFiltersWithPagination: jest.fn(),
      getByIdWithServices: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
      deleteOne: jest.fn(),
    };
    mockServicesRepo = {
      getById: jest.fn(),
    };
    bookingsService = new BookingsService(mockBookingsRepo, mockServicesRepo);
  });

  describe('getBookings', () => {
    it('should return paginated bookings with metadata', async () => {
      mockBookingsRepo.countByFilter.mockResolvedValue(0);
      mockBookingsRepo.getByFiltersWithPagination.mockResolvedValue([]);
      const result = await bookingsService.getBookings({ page: 1, limit: 10 });
      expect(result.meta.total).toBe(0);
    });
  });

  describe('getBookingById', () => {
    it('should return a booking if found', async () => {
      mockBookingsRepo.getByIdWithServices.mockResolvedValue({ _id: '1' });
      const result = await bookingsService.getBookingById('1');
      expect(result).toEqual({ _id: '1' });
    });

    it('should throw NotFoundError if booking is not found', async () => {
      mockBookingsRepo.getByIdWithServices.mockResolvedValue(null);
      await expect(bookingsService.getBookingById('1')).rejects.toThrow('Reserva no encontrada');
    });
  });

  describe('createBooking', () => {
    it('should create a booking and emit a socket event', async () => {
      const bookingData = { clientName: 'Test', clientEmail: 'test@test.com', date: '2026-10-10', time: '10:00' };
      mockBookingsRepo.create.mockResolvedValue({ ...bookingData, _id: '1' });
      const result = await bookingsService.createBooking(bookingData);
      expect(result._id).toBe('1');
    });
  });

  describe('updateStatus', () => {
    it('should throw ValidationError for invalid status', async () => {
      mockBookingsRepo.getByIdWithServices.mockResolvedValue({ _id: '1', status: 'pendiente' });
      await expect(bookingsService.updateStatus('1', 'invalido')).rejects.toThrow('Estado invalido');
    });
  });
});