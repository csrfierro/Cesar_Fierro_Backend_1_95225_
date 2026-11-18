import { ValidationError, NotFoundError } from "../../utils/errors.js";

describe("errors Utility", () => {
  describe("ValidationError", () => {
    it("should be a subclass of Error", () => {
      const error = new ValidationError("Validation Error");
      expect(error instanceof Error).toBe(true);
      expect(error instanceof ValidationError).toBe(true);
    });

    it("should preserve the message", () => {
      const error = new ValidationError("Field required");
      expect(error.message).toBe("Field required");
    });

    it("should have a default message of empty string when no parameter specified", () => {
      const error = new ValidationError();
      expect(error.message).toBe("");
    });

    it("should be a valid Error with stack trace", () => {
      const error = new ValidationError("error");
      expect(error.stack).toBeDefined();
      expect(typeof error.stack).toBe("string");
    });
  });

  describe("NotFoundError", () => {
    it("should be a subclass of Error", () => {
      const error = new NotFoundError("Resource not found");
      expect(error instanceof Error).toBe(true);
      expect(error instanceof NotFoundError).toBe(true);
    });

    it("should preserve the message", () => {
      const error = new NotFoundError("User not found");
      expect(error.message).toBe("User not found");
    });

    it("should have a default message of empty string when no parameter specified", () => {
      const error = new NotFoundError();
      expect(error.message).toBe("");
    });

    it("should be a valid Error with stack trace", () => {
      const error = new NotFoundError("error");
      expect(error.stack).toBeDefined();
      expect(typeof error.stack).toBe("string");
    });
  });
});
