"use strict";

const SharedMeetingStore = (() => {
  const endpoint = "/api/meetings";

  async function request(path, method, payload) {
    const options = { method, signal: AbortSignal.timeout(10_000) };
    if (payload !== undefined) {
      options.headers = { "Content-Type": "application/json" };
      options.body = JSON.stringify(payload);
    }

    const response = await fetch(path, options);
    if (response.status === 204) return;
    const data = await response.json();
    if (!response.ok) throw new Error(data.error ?? "unavailable");
    return data;
  }

  function parse(record) {
    const meeting = MeetingStore.fromRecord(record);
    if (!meeting || !Number.isSafeInteger(record.version) || record.version < 1) {
      throw new Error("invalid_response");
    }
    return { ...meeting, version: record.version };
  }

  return {
    watch(onChange) {
      if (typeof EventSource !== "function") return null;
      const events = new EventSource(`${endpoint}/events`);
      for (const event of ["open", "meetings", "error"]) events.addEventListener(event, onChange);
      return events;
    },
    async list() {
      const data = await request(endpoint, "GET");
      return data.meetings.map(parse);
    },
    async save(record, version) {
      const data = await request(`${endpoint}/${encodeURIComponent(record.id)}`, "PUT", { ...record, version });
      return parse(data.meeting);
    },
    remove(id, version) {
      return request(`${endpoint}/${encodeURIComponent(id)}`, "DELETE", { version });
    },
  };
})();
