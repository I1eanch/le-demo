import { describe, it, expect } from "vitest";
import { add } from "../src/calculator.js";

describe("calculator", () => {
  it("add(2, 3) should equal 5", () => {
    expect(add(2, 3)).toBe(5);
  });
});
