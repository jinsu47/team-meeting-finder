(function () {
  "use strict";

  const days = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];

  function compareSlots(firstSlot, secondSlot) {
    const [firstDay, firstTime] = firstSlot.split("-");
    const [secondDay, secondTime] = secondSlot.split("-");
    const dayDifference = days.indexOf(firstDay) - days.indexOf(secondDay);
    return dayDifference || firstTime.localeCompare(secondTime);
  }

  function summarizeAvailability(members) {
    const memberCount = members.length;
    const slotCounts = new Map();

    for (const member of members) {
      for (const slotId of member.slots) {
        slotCounts.set(slotId, (slotCounts.get(slotId) ?? 0) + 1);
      }
    }

    const highestCount = Math.max(0, ...slotCounts.values());
    if (highestCount === 0) {
      return { kind: "empty", memberCount, candidates: [] };
    }

    const candidates = [...slotCounts.keys()]
      .filter((slotId) => slotCounts.get(slotId) === highestCount)
      .sort(compareSlots)
      .map((slotId) => ({
        slotId,
        availableCount: highestCount,
        unavailableNames: members
          .filter((member) => !member.slots.has(slotId))
          .map((member) => member.name),
      }));

    const kind = highestCount === memberCount ? "full" : "partial";
    return { kind, memberCount, candidates };
  }

  const scheduler = { summarizeAvailability };

  if (typeof module === "object" && module.exports) {
    module.exports = scheduler;
  } else {
    globalThis.MeetingScheduler = scheduler;
  }
})();
