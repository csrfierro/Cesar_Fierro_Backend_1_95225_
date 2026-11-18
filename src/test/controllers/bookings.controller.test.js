// Mockear dependencias de bajo nivel SIN extensión .js (Jest resuelve automáticamente)

jest.mock('../../repositories/bookings.repository', () => jest.fn().mockImplementation(() => ({
  countByFilter: jest.fn().mockResolvedValue(0),
  getByFiltersWithPagination: jest.fn().mockResolvedValue([]),
  getByIdWithServices: jest.fn().mockResolvedValue(null),
  create: jest.fn().mockResolvedValue({}),
  update: jest.fn().mockResolvedValue({}),
  deleteOne: jest.fn().mockResolvedValue({}),
  getByClientIdWithServices: jest.fn().mockResolvedValue([]),
})));

jest.mock('../../repositories/services.repository', () => jest.fn().mockImplementation(() => ({
  getById: jest.fn().mockResolvedValue(null),
  findAll: jest.fn().mockResolvedValue([]),
})));

jest.mock('../../socket/index', () => ({ getIO: jest.fn().mockReturnValue({ emit: jest.fn() }) }));


// Mock del service - retorna una clase con métodos controlables
const mockBookingsService = {
  getBookings: jest.fn(),
  createBooking: jest.fn(),
  getBookingById: jest.fn(),
  addServiceToBooking: jest.fn(),
  updateStatus: jest.fn(),
  deleteBooking: jest.fn(),
};

jest.mock('../../services/bookings.service', () => {
  return class MockBookingsService {
    constructor() {}
    getBookings(...args) { return mockBookingsService.getBookings(...args); }
    createBooking(...args) { return mockBookingsService.createBooking(...args); }
    getBookingById(...args) { return mockBookingsService.getBookingById(...args); }
    addServiceToBooking(...args) { return mockBookingsService.addServiceToBooking(...args); }
    updateStatus(...args) { return mockBookingsService.updateStatus(...args); }
    deleteBooking(...args) { return mockBookingsService.deleteBooking(...args); }
  };
});

import { getBookings, createBooking, getBookingById, addServiceToBooking, updateStatus, deleteBooking } from '../../controllers/bookings.controller.js';


const mockRes = () => ({ status: jest.fn().mockReturnThis(), json: jest.fn() });
const mockReq = (params = {}, body = {}, query = {}) => ({ params, body, validatedQuery: query });

describe('Bookings Controller', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockBookingsService.getBookings.mockResolvedValue({ data: [], meta: {} });
    mockBookingsService.createBooking.mockResolvedValue({ id: 'mock-id', cliente: 'Test User' });
    mockBookingsService.getBookingById.mockResolvedValue({ id: 'booking123', cliente: 'Test User' });
    mockBookingsService.addServiceToBooking.mockResolvedValue({ id: 'booking123', servicios: ['service456'] });
    mockBookingsService.updateStatus.mockResolvedValue({ id: 'booking123', status: 'confirmada' });
    mockBookingsService.deleteBooking.mockResolvedValue({ deleted: true });
  });

  describe('getBookings', () => {
    it('should return all bookings with pagination', async () => {
      const res = mockRes();
      await getBookings(mockReq({}, {}, { page: 1, limit: 10, sortBy: 'createdAt', order: 'desc' }), res);
      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json).toHaveBeenCalledWith({ status: 'correcto', payload: [], meta: {} });
    });

    it('should filter by status when provided', async () => {
      const res = mockRes();
      await getBookings(mockReq({}, {}, { page: 1, limit: 10, status: 'pendiente' }), res);
      expect(res.status).toHaveBeenCalledWith(200);
    });
  });

  describe('createBooking', () => {
    it('should create a new booking', async () => {
      const res = mockRes();
      await createBooking(mockReq({}, { cliente: 'Test User' }), res);
      expect(res.status).toHaveBeenCalledWith(201);
    });
  });

  describe('getBookingById', () => {
    it('should return a booking by id', async () => {
      const res = mockRes();
      await getBookingById(mockReq({ bid: 'booking123' }), res);
      expect(res.status).toHaveBeenCalledWith(200);
    });

    it('should handle not found booking', async () => {
      const res = mockRes();
      mockBookingsService.getBookingById.mockResolvedValue(null);
      await getBookingById(mockReq({ bid: 'not-found' }), res);
      expect(res.status).toHaveBeenCalledWith(200);
    });
  });

  describe('addServiceToBooking', () => {
    it('should add a service to a booking', async () => {
      const res = mockRes();
      await addServiceToBooking(mockReq({ bid: 'booking123', sid: 'service456' }), res);
      expect(res.status).toHaveBeenCalledWith(200);
    });
  });

  describe('updateStatus', () => {
    it('should update booking status', async () => {
      const res = mockRes();
      await updateStatus(mockReq({ bid: 'booking123' }, { status: 'confirmada' }), res);
      expect(res.status).toHaveBeenCalledWith(200);
    });

    it('should handle missing status field with 500', async () => {
      const res = mockRes();
      await updateStatus(mockReq({ bid: 'booking123' }, {}), res);
      expect(res.status).toHaveBeenCalledWith(500);
    });
  });

  describe('deleteBooking', () => {
    it('should delete a booking', async () => {
      const res = mockRes();
      await deleteBooking(mockReq({ bid: 'booking123' }), res);
      expect(res.status).toHaveBeenCalledWith(200);
    });
  });
});
