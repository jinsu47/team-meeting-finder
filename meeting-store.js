(function () {
  "use strict";

  const meetingPrefix = "team-meeting-finder:meeting:";
  const slotPattern = /^(?:mon|tue|wed|thu|fri)-(?:09|1\d|2[01]):(?:00|30)$/;

  function isNonemptyString(value) {
    return typeof value === "string" && value.trim().length > 0;
  }

  function isValidRecord(record) {
    if (
      !record ||
      !isNonemptyString(record.id) ||
      !isNonemptyString(record.name) ||
      !Number.isFinite(record.createdAt) ||
      Number.isNaN(new Date(record.createdAt).getTime()) ||
      !Array.isArray(record.members)
    ) {
      return false;
    }

    const memberIds = new Set();
    for (const member of record.members) {
      if (
        !member ||
        !Number.isSafeInteger(member.id) ||
        memberIds.has(member.id) ||
        !isNonemptyString(member.name) ||
        !Array.isArray(member.slots) ||
        !member.slots.every((slot) => typeof slot === "string" && slotPattern.test(slot))
      ) {
        return false;
      }
      memberIds.add(member.id);
    }

    return true;
  }

  function readMeeting(storage, key) {
    const serialized = storage.getItem(key);
    let record;

    try {
      record = JSON.parse(serialized);
    } catch {
      return null;
    }

    if (key !== meetingPrefix + record?.id) {
      return null;
    }

    return fromRecord(record);
  }

  function fromRecord(record) {
    if (!isValidRecord(record)) return null;
    return {
      id: record.id,
      name: record.name,
      createdAt: record.createdAt,
      members: record.members.map(({ id, name, slots }) => ({
        id,
        name,
        slots: new Set(slots),
      })),
    };
  }

  function toRecord(meeting) {
    return {
      id: meeting.id,
      name: meeting.name,
      createdAt: meeting.createdAt,
      members: meeting.members.map(({ id, name, slots }) => ({
        id,
        name,
        slots: slots instanceof Set ? [...slots] : null,
      })),
    };
  }

  function loadAll() {
    try {
      const storage = globalThis.localStorage;
      const meetings = [];
      for (let index = 0; index < storage.length; index++) {
        const key = storage.key(index);
        if (!key?.startsWith(meetingPrefix)) continue;

        const meeting = readMeeting(storage, key);
        if (meeting) meetings.push(meeting);
      }

      meetings.sort((first, second) => second.createdAt - first.createdAt);
      return { meetings, available: true };
    } catch {
      return { meetings: [], available: false };
    }
  }

  function save(meeting) {
    try {
      const record = toRecord(meeting);
      if (!isValidRecord(record)) return false;

      globalThis.localStorage.setItem(meetingPrefix + record.id, JSON.stringify(record));
      return true;
    } catch {
      return false;
    }
  }

  function remove(id) {
    if (!isNonemptyString(id)) return false;

    try {
      globalThis.localStorage.removeItem(meetingPrefix + id);
      return true;
    } catch {
      return false;
    }
  }

  const store = { loadAll, save, remove, toRecord, fromRecord };
  if (typeof module === "object" && module.exports) {
    module.exports = store;
  } else {
    globalThis.MeetingStore = store;
  }
})();
