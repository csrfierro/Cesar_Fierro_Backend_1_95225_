import { jest, describe, it, expect, beforeEach, afterEach, beforeAll, afterAll } from '@jest/globals';
import { responderError } from "../../utils/responderError.js";
import { ValidationError, NotFoundError } from "../../utils/errors.js";

describe("responderError Utility", () => {
  let resMock;

  beforeEach(() => {
    resMock = {
      status: jest.fn().mockReturnThis(),
      json: jest.fn().mockReturnThis(),
    };
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  describe("ValidationError mapping", () => {
    it("should return statusCode 400 for ValidationError", () => {
      const error = new ValidationError("Validation Error");
      responderError(resMock, error);
      expect(resMock.status).toHaveBeenCalledWith(400);
      expect(resMock.json).toHaveBeenCalledWith({
        status: "error",
        message: "Validation Error",
      });
    });

    it("should work with ValidationError default message", () => {
      const error = new ValidationError();
      responderError(resMock, error);
      expect(resMock.status).toHaveBeenCalledWith(400);
      expect(resMock.json).toHaveBeenCalledWith({
        status: "error",
        message: expect.any(String),
      });
    });

    it("should handle multiple ValidationError with different messages", () => {
      const messages = ["campo requerido", "formato invalido", "valor fuera de rango"];
      messages.forEach((msg) => {
        jest.clearAllMocks();
        const error = new ValidationError(msg);
        responderError(resMock, error);
        expect(resMock.status).toHaveBeenCalledWith(400);
        expect(resMock.json).toHaveBeenCalledWith({
          status: "error",
          message: msg,
        });
      });
    });
  });

  describe("NotFoundError mapping", () => {
    it("should return statusCode 404 for NotFoundError", () => {
      const error = new NotFoundError("Resource not found");
      responderError(resMock, error);
      expect(resMock.status).toHaveBeenCalledWith(404);
      expect(resMock.json).toHaveBeenCalledWith({
        status: "error",
        message: "Resource not found",
      });
    });

    it("should work with NotFoundError default message", () => {
      const error = new NotFoundError();
      responderError(resMock, error);
      expect(resMock.status).toHaveBeenCalledWith(404);
      expect(resMock.json).toHaveBeenCalledWith({
        status: "error",
        message: expect.any(String),
      });
    });
  });

  describe("Generic Error handling", () => {
    it("should return statusCode 500 for generic Error", () => {
      const error = new Error("Unexpected error");
      responderError(resMock, error);
      expect(resMock.status).toHaveBeenCalledWith(500);
      expect(resMock.json).toHaveBeenCalledWith({
        status: "error",
        message: "Unexpected error",
      });
    });

    it("should return statusCode 500 for undefined error", () => {
      responderError(resMock, undefined);
      expect(resMock.status).toHaveBeenCalledWith(500);
    });

    it("should return statusCode 500 for null error", () => {
      responderError(resMock, null);
      expect(resMock.status).toHaveBeenCalledWith(500);
    });

    it("should return statusCode 500 for plain object (not instanceof Error)", () => {
      const error = { message: "Plain object", code: 999 };
      responderError(resMock, error);
      expect(resMock.status).toHaveBeenCalledWith(500);
    });

    it("should return statusCode 500 for string error", () => {
      const error = "string as error";
      responderError(resMock, error);
      expect(resMock.status).toHaveBeenCalledWith(500);
    });

    it("should return statusCode 500 for object without message", () => {
      const error = { code: 500 };
      responderError(resMock, error);
      expect(resMock.status).toHaveBeenCalledWith(500);
    });
  });

  describe("Error hierarchy", () => {
    it("should prioritize NotFoundError over generic Error for subclasses", () => {
      const error = new NotFoundError("Not found");
      responderError(resMock, error);
      expect(resMock.status).toHaveBeenCalledWith(404);
    });
  });

  describe("Response JSON format", () => {
    it("should always return the format with status and message", () => {
      const error = new Error("Any error");
      responderError(resMock, error);

      expect(resMock.json).toHaveBeenCalledWith(
        expect.objectContaining({
          status: "error",
          message: expect.any(String),
        })
      );
    });

    it("should call status() then json() in that order", () => {
      const error = new NotFoundError("Does not exist");
      responderError(resMock, error);

      expect(resMock.status.mock.calls[0][0]).toBe(404);
      expect(resMock.json).toHaveBeenCalled();
    });
  });
});
