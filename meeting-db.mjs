import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

export const meetingIdPattern = /^[A-Za-z0-9_-]{1,128}$/;
const slotPattern = /^(?:mon|tue|wed|thu|fri)-(?:09|1\d|2[01]):(?:00|30)$/;
const maxMeetings = 200;

export function isVersion(value) {
  return Number.isSafeInteger(value) && value > 0;
}

function readName(value) {
  if (typeof value !== "string") return null;
  const name = value.trim();
  return name.length > 0 && name.length <= 100 ? name : null;
}

export function readMeeting(body, id) {
  if (!body || body.id !== id || (!isVersion(body.version) && body.version !== 0)
      || !Number.isSafeInteger(body.createdAt) || !Number.isFinite(new Date(body.createdAt).getTime())
      || !Array.isArray(body.members) || body.members.length > 64) return null;

  const name = readName(body.name);
  if (name === null) return null;

  const memberIds = new Set();
  const memberNames = new Set();
  const members = [];
  for (const member of body.members) {
    if (!member || !Number.isSafeInteger(member.id) || member.id < 0
        || memberIds.has(member.id) || !Array.isArray(member.slots) || member.slots.length > 130
        || member.slots.some((slot) => typeof slot !== "string" || !slotPattern.test(slot))
        || new Set(member.slots).size !== member.slots.length) return null;

    const memberName = readName(member.name);
    if (memberName === null || memberNames.has(memberName)) return null;
    memberIds.add(member.id);
    memberNames.add(memberName);
    members.push({ id: member.id, name: memberName, slots: member.slots.toSorted() });
  }
  return { id, name, createdAt: body.createdAt, members, version: body.version };
}

function toMeeting(row) {
  return {
    id: row.id,
    name: row.name,
    createdAt: row.created_at,
    members: JSON.parse(row.members),
    version: row.version,
  };
}

export function openMeetingDatabase(path = process.env.MEETING_DB || fileURLToPath(new URL("./data/meetings.sqlite", import.meta.url))) {
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
  const database = new DatabaseSync(path, { timeout: 5000 });
  database.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS meetings (
      id TEXT PRIMARY KEY,
      name TEXT,
      name_key TEXT UNIQUE,
      created_at INTEGER NOT NULL,
      members TEXT,
      version INTEGER NOT NULL CHECK (version > 0)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS active_meetings_by_date
      ON meetings (created_at DESC, id) WHERE members IS NOT NULL;
  `);

  const columns = "id, name, created_at, members, version";
  const all = database.prepare(`SELECT ${columns} FROM meetings WHERE members IS NOT NULL ORDER BY created_at DESC, id`);
  const get = database.prepare(`SELECT ${columns} FROM meetings WHERE id = ?`);
  const nameExists = database.prepare("SELECT 1 FROM meetings WHERE name_key = ?");
  const insert = database.prepare(`
    INSERT INTO meetings (id, name, name_key, created_at, members, version)
    SELECT ?, ?, ?, ?, ?, 1 FROM (SELECT count(*) AS active FROM meetings WHERE members IS NOT NULL)
    WHERE active < ?
    ON CONFLICT DO NOTHING RETURNING ${columns}
  `);
  const update = database.prepare(`
    UPDATE meetings SET name = ?, name_key = ?, members = ?, version = version + 1
    WHERE id = ? AND version = ? AND members IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM meetings WHERE name_key = ? AND id <> ?)
    RETURNING ${columns}
  `);
  // Keep only a tombstone so an old client cannot resurrect a deleted ID by retrying a create.
  const remove = database.prepare(`
    UPDATE meetings SET name = NULL, name_key = NULL, members = NULL, version = version + 1
    WHERE id = ? AND version = ? AND members IS NOT NULL
  `);

  return {
    list() {
      return all.all().map(toMeeting);
    },
    put(meeting) {
      const { id, name, createdAt, version } = meeting;
      const nameKey = name.normalize("NFC").toLowerCase();
      const members = JSON.stringify(meeting.members);
      if (version === 0) {
        const inserted = insert.get(id, name, nameKey, createdAt, members, maxMeetings);
        if (inserted) return { meeting: toMeeting(inserted) };

        const existing = get.get(id);
        if (!existing) return { error: nameExists.get(nameKey) ? "duplicate_name" : "capacity" };
        if (existing.version === 1 && existing.name === name && existing.created_at === createdAt && existing.members === members) {
          return { meeting: toMeeting(existing) };
        }
        return { error: "conflict" };
      }

      const updated = update.get(name, nameKey, members, id, version, nameKey, id);
      if (updated) return { meeting: toMeeting(updated) };

      const existing = get.get(id);
      if (!existing || existing.members === null) return { error: "not_found" };
      return { error: existing.version === version ? "duplicate_name" : "conflict" };
    },
    remove(id, version) {
      if (remove.run(id, version).changes) return {};
      const existing = get.get(id);
      return !existing || existing.members === null ? {} : { error: "conflict" };
    },
    close() {
      database.close();
    },
  };
}
