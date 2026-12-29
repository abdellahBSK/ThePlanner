import { describe, expect, it } from "vitest";
import { repeatLabel } from "../src/components/bits";

describe("repeat labels", () => {
  it("names chosen weekdays in Monday-first order", () => {
    expect(repeatLabel({ unit: "week", interval: 1, weekdays: [1, 3, 5] })).toBe("every Mon, Wed, Fri");
    expect(repeatLabel({ unit: "week", interval: 1, weekdays: [5, 0, 6] })).toBe("every Fri, Sat, Sun");
    expect(repeatLabel({ unit: "week", interval: 1, weekdays: [0] })).toBe("every Sun");
  });
  it("reads 'every 2 weeks on weekdays' for an interval", () => {
    expect(repeatLabel({ unit: "week", interval: 2, weekdays: [1, 2, 3, 4, 5] })).toBe("every 2 weeks on weekdays");
  });
  it("uses 'every weekday' for Monday to Friday only", () => {
    expect(repeatLabel({ unit: "week", interval: 1, weekdays: [1, 2, 3, 4, 5] })).toBe("every weekday");
    expect(repeatLabel({ unit: "week", interval: 1, weekdays: [1, 2, 3, 4, 5, 6] })).toBe("every Mon, Tue, Wed, Thu, Fri, Sat");
  });
  it("names every day of the week", () => {
    expect(repeatLabel({ unit: "week", interval: 1, weekdays: [0, 1, 2, 3, 4, 5, 6] })).toBe("every Mon, Tue, Wed, Thu, Fri, Sat, Sun");
  });
  it("adds the interval when it is more than one", () => {
    expect(repeatLabel({ unit: "week", interval: 2, weekdays: [1, 3, 5] })).toBe("every 2 weeks on Mon, Wed, Fri");
  });
  it("keeps the old labels without weekdays", () => {
    expect(repeatLabel({ unit: "week", interval: 1 })).toBe("weekly");
    expect(repeatLabel({ unit: "week", interval: 1, weekdays: [] })).toBe("weekly");
    expect(repeatLabel({ unit: "week", interval: 3 })).toBe("every 3 weeks");
    expect(repeatLabel({ unit: "month", interval: 1 })).toBe("monthly");
    expect(repeatLabel({ unit: "day", interval: 1 })).toBe("daily");
  });
});
