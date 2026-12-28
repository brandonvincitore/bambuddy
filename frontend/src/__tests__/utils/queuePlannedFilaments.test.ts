/**
 * A queued job's planned filaments include a support filament the slicer
 * weighs at 0.00 g (#3939): the plate lists it because the print uses it,
 * and the job needs a tray for it.
 */
import { describe, expect, it } from "vitest";
import { plannedQueueFilaments, plansAgree } from "../../utils/queuePlannedFilaments";
import type { PlateMetadata } from "../../types/plates";

const plate = {
  index: 1,
  filaments: [
    {
      slot_id: 1,
      type: "PLA",
      color: "#FFFFFF",
      used_grams: 5.6,
      used_meters: 1.76,
    },
    {
      slot_id: 6,
      type: "PLA-S",
      color: "#FFFFFF",
      used_grams: 0,
      used_meters: 0,
    },
  ],
} as unknown as PlateMetadata;

describe("plannedQueueFilaments", () => {
  it("keeps a support filament the slice weighs at 0 g", () => {
    const planned = plannedQueueFilaments(1, null, [plate]);

    expect(planned?.map((f) => [f.slotId, f.type])).toEqual([
      [1, "PLA"],
      [6, "PLA-S"],
    ]);
  });

  it("still drops a slot the plate does not use", () => {
    const unused = {
      ...plate,
      filaments: [
        ...plate.filaments,
        {
          slot_id: 2,
          type: "PETG",
          color: "#000000",
          used_grams: 0,
          used_meters: 0,
          used_in_plate: false,
        },
      ],
    } as unknown as PlateMetadata;

    expect(
      plannedQueueFilaments(1, null, [unused])?.map((f) => f.slotId),
    ).toEqual([1, 6]);
  });
});

describe("plansAgree", () => {
  it.each([
    ["#FF0000", "#FF000F", false],
    ["FF0000", "FF000F", false],
    ["#FF000000", "#ff000fff", false],
    ["#FF000F", "ff000f", true],
    ["#FF000F", "#ff000f80", true],
    ["#ff000f00", "FF000FFF", true],
  ])("compares the six RGB digits of %s and %s", (left, right, agree) => {
    const plans = [left, right].map((color, index) => ({
      model: index === 0 ? "X1C" : "P1S",
      plateLabel: null,
      filaments: [{ slotId: 1, type: "PLA", color, colorName: "Red" }],
    }));

    expect(plansAgree(plans)).toBe(agree);
  });
});
