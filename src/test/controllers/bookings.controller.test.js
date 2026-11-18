import { jest, describe, it, expect, beforeEach, afterEach } from '@jest/globals';
import BookingsService from '../../services/bookings.service.js';
import { getBookings, createBooking, getBookingById, addServiceToBooking, updateStatus, deleteBooking } from '../../controllers/bookings.controller.js';

describe('Bookings Controller', () => {
  let getBookingsSpy, createBookingSpy, getBookingByIdSpy, addServiceToBookingSpy, updateStatusSpy, deleteBookingSpy;

  beforeEach(() => {
    getBookingsSpy = jest.spyOn(BookingsService.prototype, 'getBookings').mockImplementation(() => {});
    createBookingSpy = jest.spyOn(BookingsService.prototype, 'createBooking').mockImplementation(() => {});
    getBookingByIdSpy = jest.spyOn(BookingsService.prototype, 'getBookingById').mockImplementation(() => {});
    addServiceToBookingSpy = jest.spyOn(BookingsService.prototype, 'addServiceToBooking').mockImplementation(() => {});
    updateStatusSpy = jest.spyOn(BookingsService.prototype, 'updateStatus').mockImplementation(() => {});
    deleteBookingSpy = jest.spyOn(BookingsService.prototype, 'deleteBooking').mockImplementation(() => {});
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  const mockRes = () => ({ status: jest.fn().mockReturnThis(), json: jest.fn() });
  const mockReq = (params = {}, body = {}, query = {}) => ({ params, body, validatedQuery: query });

  describe('getBookings', () => {
    it('should return all bookings with pagination', async () => {
      getBookingsSpy.mockResolvedValue({ data: [], meta: {} });
      const res = mockRes();
      await getBookings(mockReq({}, {}, { page: 1, limit: 10 }), res);
      expect(res.status).toHaveBeenCalledWith(200);
    });
  });

  describe('createBooking', () => {
    it('should create a new booking', async () => {
      createBookingSpy.mockResolvedValue({ id: 'mock-id' });
      const res = mockRes();
      await createBooking(mockReq({}, { cliente: 'Test User' }), res);
      expect(res.status).toHaveBeenCalledWith(201);
    });
  });

  describe('getBookingById', () => {
    it('should return a booking by id', async () => {
      getBookingByIdSpy.mockResolvedValue({ id: 'booking123' });
      const res = mockRes();
      await getBookingById(mockReq({ bid: 'booking123' }), res);
      expect(res.status).toHaveBeenCalledWith(200);
    });
  });

  describe('addServiceToBooking', () => {
    it('should add a service to a booking', async () => {
      addServiceToBookingSpy.mockResolvedValue({ id: 'booking123' });
      const res = mockRes();
      await addServiceToBooking(mockReq({ bid: 'booking123', sid: 'service456' }), res);
      expect(res.status).toHaveBeenCalledWith(200);
    });
  });

  describe('updateStatus', () => {
    it('should update booking status', async () => {
      updateStatusSpy.mockResolvedValue({ id: 'booking123' });
      const res = mockRes();
      await updateStatus(mockReq({ bid: 'booking123' }, { status: 'confirmada' }), res);
      expect(res.status).toHaveBeenCalledWith(200);
    });
  });

  describe('deleteBooking', () => {
    it('should delete a booking', async () => {
      deleteBookingSpy.mockResolvedValue({ deleted: true });
      const res = mockRes();
      await deleteBooking(mockReq({ bid: 'booking123' }), res);
      expect(res.status).toHaveBeenCalledWith(200);
    });
  });
});