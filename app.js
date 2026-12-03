"use strict";

const days = [
  { id: "mon", label: "월요일" },
  { id: "tue", label: "화요일" },
  { id: "wed", label: "수요일" },
  { id: "thu", label: "목요일" },
  { id: "fri", label: "금요일" },
];

const dayStart = 9 * 60;
const dayEnd = 22 * 60;
const slotLength = 30;
const demoMembers = [
  { name: "민지", slots: ["thu-18:00", "thu-18:30", "thu-19:00"] },
  { name: "서준", slots: ["thu-18:30", "thu-19:00"] },
  { name: "지우", slots: ["thu-18:00", "thu-18:30"] },
  { name: "현우", slots: ["thu-18:30"] },
];

const directory = document.getElementById("meeting-directory");
const detail = document.getElementById("meeting-detail");
const directoryTitle = document.getElementById("directory-title");
const meetingTitle = document.getElementById("meeting-title");
const meetingList = document.getElementById("meeting-list");
const meetingName = document.getElementById("meeting-name");
const createError = document.getElementById("meeting-create-error");
const demoButton = document.getElementById("load-demo");
const storageNotice = document.getElementById("storage-notice");
const saveStatus = document.getElementById("save-status");
const renameDialog = document.getElementById("rename-dialog");
const renameInput = document.getElementById("rename-input");
const renameError = document.getElementById("rename-error");
const teamCount = document.getElementById("team-count");
const memberList = document.getElementById("members");
const memberName = document.getElementById("member-name");
const memberError = document.getElementById("member-error");
const overviewButton = document.getElementById("team-overview");
const calendar = document.getElementById("calendar");
const calendarScroll = document.getElementById("calendar-scroll");
const calendarNote = document.getElementById("calendar-note");
const calendarHelp = document.getElementById("calendar-help");
const slotInspector = document.getElementById("slot-inspector");
const findButton = document.getElementById("find-meeting");
const results = document.getElementById("results");
const appStatus = document.getElementById("app-status");

const sharedMode = location.protocol === "https:" || location.protocol === "http:";
const localStore = MeetingStore.loadAll();
const localMeetingsSection = document.getElementById("local-meetings");
const localMeetingList = document.getElementById("local-meeting-list");
const localMeetingNotice = document.getElementById("local-meeting-notice");
const meetingActions = document.querySelector(".meeting-actions");
const memberForm = document.getElementById("member-form");
let meetings = sharedMode ? [] : localStore.meetings;
let ready = false;
let refreshing = false;
let refreshRequested = false;
let syncFailed = false;
let pendingWrites = 0;
let writeGeneration = 0;
let writeQueue = Promise.resolve();
let writeError = null;
let writeNotice = "";

document.getElementById("sharing-notice").hidden = !sharedMode;
if (sharedMode) updateSyncNotice();
else storageNotice.hidden = localStore.available;
let currentMeeting = null;
let viewingLocalMeeting = false;
let members = [];
let nextMemberId = 0;
let selectedMemberId = null;
let inspectedSlot = null;
let hasSearched = false;
let drag = null;
let ignoreDragClick = false;

function formatTime(minutes) {
  const hours = String(Math.floor(minutes / 60)).padStart(2, "0");
  const remainder = String(minutes % 60).padStart(2, "0");
  return `${hours}:${remainder}`;
}

function describeSlot(slotId) {
  const [dayId, time] = slotId.split("-");
  const [hours, minutes] = time.split(":").map(Number);
  const day = days.find((entry) => entry.id === dayId);
  return `${day.label} ${time}–${formatTime(hours * 60 + minutes + slotLength)}`;
}

function addMember(name, slots = []) {
  const member = { id: nextMemberId++, name, slots: new Set(slots) };
  members.push(member);
  return member;
}

function updateMemberSelection() {
  cancelDrag();
  inspectedSlot = null;
  overviewButton.setAttribute("aria-pressed", String(selectedMemberId === null));
  for (const row of memberList.children) {
    const isSelected = Number(row.dataset.memberId) === selectedMemberId;
    row.classList.toggle("is-active", isSelected);
    row.querySelector(".member-select").setAttribute("aria-pressed", String(isSelected));
  }
  renderCalendar();
  renderSlotInspector();
}

function renderMembers() {
  teamCount.textContent = `${members.length}명`;
  findButton.disabled = members.length === 0;
  overviewButton.disabled = members.length === 0;
  memberList.replaceChildren();

  for (const member of members) {
    const row = document.createElement("li");
    row.className = "member-row";
    row.dataset.memberId = member.id;
    row.innerHTML = `<button class="member-select" type="button">
      <span class="avatar" aria-hidden="true"></span>
      <span class="member-details"><span class="member-name"></span><span class="member-slots"></span></span>
      </button><button class="member-remove" type="button">×</button>`;

    const avatar = row.querySelector(".avatar");
    avatar.textContent = Array.from(member.name)[0];
    const name = row.querySelector(".member-name");
    name.textContent = member.name;
    name.title = member.name;
    row.querySelector(".member-slots").textContent = `${member.slots.size}칸 선택`;
    row.querySelector(".member-select").addEventListener("click", () => {
      selectedMemberId = member.id;
      updateMemberSelection();
    });

    const remove = row.querySelector(".member-remove");
    remove.hidden = viewingLocalMeeting;
    remove.setAttribute("aria-label", `${member.name} 삭제`);
    remove.addEventListener("click", () => removeMember(member));
    memberList.append(row);
  }

  updateMemberSelection();
}

function removeMember(member) {
  if (!canEdit()) return;
  const index = members.indexOf(member);
  if (index < 0) return;
  members.splice(index, 1);
  const nextMember = members[index] ?? members[index - 1];
  if (selectedMemberId === member.id) {
    selectedMemberId = nextMember?.id ?? null;
  }
  renderMembers();
  renderResults();
  persistMeeting();
  const nextControl = memberList.querySelector(`[data-member-id="${nextMember?.id}"] .member-select`);
  (nextControl ?? memberName).focus();
  appStatus.textContent = `${member.name} 님을 삭제했습니다.`;
}

function updateSlot(button, member) {
  const slotId = button.dataset.slot;
  const isSelected = member?.slots.has(slotId) ?? false;
  const availableCount = members.filter((entry) => entry.slots.has(slotId)).length;
  button.disabled = members.length === 0 || Boolean(viewingLocalMeeting && member);
  if (member) {
    button.setAttribute("aria-pressed", String(isSelected));
  } else {
    button.removeAttribute("aria-pressed");
  }
  button.classList.toggle("is-overview-available", !member && availableCount > 0);
  button.classList.toggle("has-other-availability", Boolean(member) && !isSelected && availableCount > 0);
  button.classList.toggle("is-inspected", !member && slotId === inspectedSlot);
  button.setAttribute("aria-label", `${describeSlot(slotId)}, ${availableCount}명 가능`);
  button.textContent = isSelected ? "✓" : availableCount ? `${availableCount}명` : "";
}

function buildCalendar() {
  const headings = days.map(({ label }) => `<th scope="col"><abbr title="${label}">${label[0]}</abbr></th>`).join("");
  const rows = [];
  for (let minutes = dayStart; minutes < dayEnd; minutes += slotLength) {
    const time = formatTime(minutes);
    const row = rows.length;
    const cells = days.map(({ id }, column) => `<td><button class="slot" type="button" data-slot="${id}-${time}" data-row="${row}" data-column="${column}"></button></td>`).join("");
    rows.push(`<tr><th scope="row">${time}</th>${cells}</tr>`);
  }
  calendar.innerHTML = `<thead><tr><th scope="col">시간</th>${headings}</tr></thead><tbody>${rows.join("")}</tbody>`;
  return Array.from(calendar.querySelectorAll("tbody tr"), (row) => [...row.querySelectorAll(".slot")]);
}

function selectedMember() {
  return members.find((entry) => entry.id === selectedMemberId);
}

function renderCalendar() {
  const member = selectedMember();
  if (member) {
    calendarNote.textContent = viewingLocalMeeting
      ? `${member.name} 님이 표시한 가능 시간이에요.`
      : `${member.name} 님의 가능 시간을 편집하고 있어요.`;
  } else {
    calendarNote.textContent = members.length
      ? "시간대별 참석 가능 인원을 확인하세요."
      : "팀원을 추가하면 가능 시간을 입력할 수 있어요.";
  }
  calendarHelp.textContent = member
    ? viewingLocalMeeting
      ? "체크된 칸은 선택한 팀원이 참석할 수 있는 시간이에요."
      : "빈 칸에서 드래그해 범위를 선택하고, 선택한 칸에서 드래그해 해제하세요."
    : "시간 칸을 누르면 참석 가능한 팀원의 이름을 볼 수 있어요.";

  for (const row of calendarRows) {
    for (const button of row) updateSlot(button, member);
  }
}

function renderSlotInspector() {
  slotInspector.hidden = !inspectedSlot;
  if (!inspectedSlot) {
    slotInspector.replaceChildren();
    return;
  }

  const available = [];
  const unavailable = [];
  for (const member of members) {
    const names = member.slots.has(inspectedSlot) ? available : unavailable;
    names.push(member.name);
  }

  const time = document.createElement("div");
  time.className = "inspector-time";
  const title = document.createElement("h3");
  title.textContent = describeSlot(inspectedSlot);
  time.append(resultMessage("선택한 시간", "inspector-caption"), title);

  const roster = document.createElement("div");
  roster.className = "inspector-roster";
  roster.append(
    resultMessage(`${available.length}명 참석 가능`, "inspector-count"),
    resultMessage(available.join(" · ") || "참석 가능한 팀원 없음", "slot-inspector-names"),
  );
  if (unavailable.length) {
    roster.append(resultMessage(`참석 어려움 · ${unavailable.join(", ")}`, "slot-inspector-names"));
  }
  slotInspector.replaceChildren(time, roster);
}

function applyAvailability(member, buttons, isAvailable) {
  if (!canEdit()) return;
  for (const button of buttons) {
    const slotId = button.dataset.slot;
    if (isAvailable) {
      member.slots.add(slotId);
    } else {
      member.slots.delete(slotId);
    }
    updateSlot(button, member);
  }
  const count = memberList.querySelector(`[data-member-id="${member.id}"] .member-slots`);
  count.textContent = `${member.slots.size}칸 선택`;
  if (hasSearched) renderResults();
  persistMeeting();
}

function clearDragPreview() {
  for (const button of drag.buttons) button.classList.remove(drag.previewClass);
}

function updateDragPreview(clientX, clientY) {
  const end = document.elementFromPoint(clientX, clientY)?.closest(".slot");
  if (!end || !calendar.contains(end) || end === drag.end) return;

  clearDragPreview();
  drag.end = end;
  drag.buttons = [];
  const rowBounds = [Number(drag.start.dataset.row), Number(end.dataset.row)];
  const columnBounds = [Number(drag.start.dataset.column), Number(end.dataset.column)];
  for (let row = Math.min(...rowBounds); row <= Math.max(...rowBounds); row++) {
    const buttons = calendarRows[row].slice(Math.min(...columnBounds), Math.max(...columnBounds) + 1);
    for (const button of buttons) button.classList.add(drag.previewClass);
    drag.buttons.push(...buttons);
  }
}

function autoScrollDrag() {
  drag.frame = 0;
  const { left, right, bottom } = calendarScroll.getBoundingClientRect();
  const top = calendar.tHead.getBoundingClientRect().bottom;
  const { clientX, clientY } = drag;
  if (clientX < left || clientX > right) return;

  const edgeSize = 24;
  const scrollStep = clientY > bottom - edgeSize ? 8 : clientY < top + edgeSize ? -8 : 0;
  if (!scrollStep) return;

  const previousScroll = calendarScroll.scrollTop;
  calendarScroll.scrollTop += scrollStep;
  if (calendarScroll.scrollTop === previousScroll) return;

  const hitY = Math.max(top + 8, Math.min(clientY, bottom - 8));
  updateDragPreview(clientX, hitY);
  drag.frame = window.requestAnimationFrame(autoScrollDrag);
}

function cancelDrag() {
  if (!drag) return;
  window.cancelAnimationFrame(drag.frame);
  clearDragPreview();
  drag = null;
  if (refreshRequested) void refreshShared();
}

function resultMessage(message, className) {
  const paragraph = document.createElement("p");
  paragraph.className = className;
  paragraph.textContent = message;
  return paragraph;
}

function renderResults() {
  if (!hasSearched || members.length === 0) {
    results.replaceChildren(resultMessage("가능 시간을 입력하면 여기서 회의 후보를 확인할 수 있어요.", "result-empty"));
    return;
  }

  const summary = MeetingScheduler.summarizeAvailability(members);
  if (summary.kind === "empty") {
    results.replaceChildren(resultMessage("참석 가능한 시간이 없습니다. 팀원별 가능 시간을 확인하세요.", "result-empty"));
    return;
  }

  const isFull = summary.kind === "full";
  const isSingleCandidate = summary.candidates.length === 1;
  const message = isFull
    ? `전원이 가능한 시간 ${summary.candidates.length}개`
    : `전원이 가능한 시간이 없어 참석 가능 인원이 가장 많은 후보 ${summary.candidates.length}개를 표시했어요.`;
  const list = document.createElement("ul");
  list.className = "candidate-list";

  for (const candidate of summary.candidates) {
    const item = document.createElement("li");
    item.className = isFull ? "candidate" : "candidate is-partial";
    const details = document.createElement("div");
    details.className = "candidate-details";
    const time = document.createElement("h3");
    time.textContent = describeSlot(candidate.slotId);
    details.append(time);
    if (isFull && isSingleCandidate) {
      details.append(resultMessage(message, "candidate-context"));
    }
    if (!isFull) {
      details.append(resultMessage(`참석 어려움 · ${candidate.unavailableNames.join(", ")}`, "candidate-names"));
    }
    const status = document.createElement("span");
    status.className = "candidate-status";
    status.textContent = isFull
      ? `${candidate.availableCount}명 모두 가능`
      : `${candidate.availableCount}/${summary.memberCount}명 가능`;
    item.append(details, status);
    list.append(item);
  }

  results.replaceChildren(list);
  if (!isSingleCandidate) {
    results.prepend(resultMessage(message, "result-note"));
  }
}

function setInputError(input, error, message = "") {
  error.textContent = message;
  error.hidden = !message;
  if (message) {
    input.setAttribute("aria-invalid", "true");
    input.focus();
  } else {
    input.removeAttribute("aria-invalid");
  }
}

function updateSyncNotice() {
  const message = syncFailed
    ? "공유 회의를 불러오지 못했어요. 연결이 복구되면 다시 동기화합니다."
    : ready ? writeNotice : "공유 회의를 불러오고 있어요.";
  if (storageNotice.textContent !== message) storageNotice.textContent = message;
  storageNotice.hidden = !message;
}

function canEdit() {
  return !viewingLocalMeeting && (!sharedMode || (ready && !syncFailed && !writeError));
}

function describeWriteError(error) {
  switch (error.message) {
    case "conflict":
    case "not_found":
      return "다른 세션에서 회의를 먼저 변경했어요. 최신 내용에서 이번 변경을 다시 입력해 주세요.";
    case "duplicate_name":
      return "다른 회의에서 같은 이름을 쓰고 있어요. 다른 이름으로 다시 시도해 주세요.";
    case "capacity":
      return "공유 회의는 최대 200개까지 저장할 수 있어요.";
    case "invalid_meeting":
    case "too_large":
      return "변경을 저장할 수 없어요. 이름 길이와 팀원 수를 확인해 주세요.";
    default:
      return "서버가 변경을 저장했는지 확인하지 못했어요. 최신 내용을 다시 불러옵니다.";
  }
}

function queueWrite(action) {
  if (pendingWrites === 0) saveStatus.textContent = "변경사항을 저장하고 있어요.";
  pendingWrites++;
  writeGeneration++;
  const result = writeQueue.then(async () => {
    if (writeError) return false;
    try {
      await action();
      writeNotice = "";
      updateSyncNotice();
      return true;
    } catch (error) {
      writeError = error;
      writeNotice = describeWriteError(error);
      updateSyncNotice();
      return false;
    }
  });
  writeQueue = result.then(() => {
    pendingWrites--;
    if (pendingWrites === 0) {
      saveStatus.textContent = "";
      if (writeError) refreshRequested = true;
      if (refreshRequested) void refreshShared();
    }
  });
}

function persistMeeting(meeting = currentMeeting) {
  if (!sharedMode) {
    if (!MeetingStore.save(meeting)) storageNotice.hidden = false;
    return;
  }
  const record = MeetingStore.toRecord(meeting);
  queueWrite(async () => {
    const saved = await SharedMeetingStore.save(record, meeting.version ?? 0);
    meeting.version = saved.version;
  });
}

function meetingUrl(meeting) {
  return `#meeting/${meeting.id}`;
}

function localMeetingUrl(meeting) {
  return `#local-meeting/${encodeURIComponent(meeting.id)}`;
}

function renderLocalMeetings() {
  if (!sharedMode) return;
  localMeetingsSection.hidden = localStore.meetings.length === 0;
  localMeetingList.replaceChildren();
  for (const meeting of localStore.meetings) {
    const row = document.createElement("li");
    const link = document.createElement("a");
    link.href = localMeetingUrl(meeting);
    link.textContent = meeting.name;
    row.append(link);
    localMeetingList.append(row);
  }
}

function renderDirectory() {
  document.getElementById("meeting-count").textContent = `${meetings.length}개`;
  document.getElementById("meeting-empty").hidden = meetings.length > 0;
  meetingList.replaceChildren();
  for (const meeting of meetings) {
    const item = document.createElement("li");
    const card = document.createElement("a");
    card.className = "meeting-card";
    card.href = meetingUrl(meeting);
    const summary = MeetingScheduler.summarizeAvailability(meeting.members);
    card.dataset.status = summary.kind;

    const top = document.createElement("div");
    top.className = "meeting-card-top";
    const icon = document.createElement("span");
    icon.className = "meeting-card-icon";
    icon.setAttribute("aria-hidden", "true");
    icon.innerHTML = '<img class="calendar-icon" src="assets/calendar.svg" alt="">';
    const meta = resultMessage(`팀원 ${summary.memberCount}명`, "meeting-card-meta");
    top.append(icon, meta);

    const content = document.createElement("div");
    content.className = "meeting-card-content";
    const title = document.createElement("h3");
    title.className = "meeting-card-title";
    title.textContent = meeting.name;
    const status = resultMessage("가능 시간 입력 대기", "meeting-card-status");
    if (summary.kind === "full") {
      status.textContent = `전원 참석 가능 시간 ${summary.candidates.length}개`;
      status.classList.add("is-full");
    } else if (summary.kind === "partial") {
      status.textContent = `최대 ${summary.candidates[0].availableCount}/${summary.memberCount}명 참석 가능`;
      status.classList.add("is-partial");
    }

    content.append(title, status);
    card.append(top, content);
    item.append(card);
    meetingList.append(item);
  }
  renderLocalMeetings();
}

function updateMeetingTitle() {
  meetingTitle.textContent = currentMeeting.name;
  document.title = `${currentMeeting.name} · 모두의 시간`;
}

function renderRoute(moveFocus = false) {
  cancelDrag();
  if (renameDialog.open) renameDialog.close();
  const hash = window.location.hash;
  const local = sharedMode && localStore.meetings.find((meeting) => localMeetingUrl(meeting) === hash);
  currentMeeting = local || meetings.find((meeting) => meetingUrl(meeting) === hash) || null;
  viewingLocalMeeting = Boolean(local);
  localMeetingNotice.hidden = !viewingLocalMeeting;
  meetingActions.hidden = viewingLocalMeeting;
  memberForm.hidden = viewingLocalMeeting;
  directory.hidden = currentMeeting !== null;
  detail.hidden = currentMeeting === null;
  demoButton.hidden = currentMeeting !== null;

  if (currentMeeting) {
    members = currentMeeting.members;
    updateNextMemberId();
    selectedMemberId = null;
    hasSearched = members.some((member) => member.slots.size > 0);
    memberName.value = "";
    setInputError(memberName, memberError);
    updateMeetingTitle();
    renderMembers();
    renderResults();
    calendarScroll.scrollTop = 0;
    const firstAvailableSlot = calendar.querySelector(".slot.is-overview-available");
    if (firstAvailableSlot) {
      const startRow = Math.max(0, Number(firstAvailableSlot.dataset.row) - 3);
      const startSlot = calendarRows[startRow][0];
      calendarScroll.scrollTop = startSlot.getBoundingClientRect().top - calendar.tHead.getBoundingClientRect().bottom;
    }
  } else {
    members = [];
    document.title = "팀플 회의 관리 · 모두의 시간";
    renderDirectory();
  }

  if (moveFocus) {
    window.scrollTo(0, 0);
    (currentMeeting ? meetingTitle : directoryTitle).focus({ preventScroll: true });
  }
}

function updateNextMemberId() {
  nextMemberId = members.reduce((nextId, member) => Math.max(nextId, member.id + 1), 0);
}

function applySharedSnapshot(snapshot, force) {
  const next = snapshot.find((meeting) => meetingUrl(meeting) === window.location.hash);
  const unchanged = snapshot.length === meetings.length && snapshot.every((meeting, index) => (
    meeting.id === meetings[index].id && meeting.version === meetings[index].version
  ));
  if (unchanged && !force) return;

  if (viewingLocalMeeting) {
    meetings = snapshot;
    return;
  }
  const previous = currentMeeting;
  if (!force && previous && next?.id === previous.id && next.version === previous.version) {
    meetings = snapshot.map((meeting) => meeting.id === next.id ? previous : meeting);
    return;
  }
  meetings = snapshot;
  if (!next || previous?.id !== next.id) {
    renderRoute();
    return;
  }
  currentMeeting = next;
  members = next.members;
  updateNextMemberId();
  const previousSlot = inspectedSlot;
  if (!selectedMember()) selectedMemberId = null;
  hasSearched ||= members.some((member) => member.slots.size > 0);
  updateMeetingTitle();
  renderMembers();
  if (previousSlot && selectedMemberId === null && members.length) {
    inspectedSlot = previousSlot;
    renderCalendar();
    renderSlotInspector();
  }
  renderResults();
}

async function refreshShared() {
  if (refreshing || pendingWrites || drag) return;
  refreshRequested = false;
  refreshing = true;
  const generation = writeGeneration;
  try {
    const snapshot = await SharedMeetingStore.list();
    if (generation !== writeGeneration || pendingWrites || drag) {
      refreshRequested = true;
      return;
    }
    const recovered = !ready || syncFailed || Boolean(writeError);
    ready = true;
    syncFailed = false;
    writeError = null;
    applySharedSnapshot(snapshot, recovered);
  } catch {
    if (generation === writeGeneration && !pendingWrites) {
      syncFailed = true;
    }
  } finally {
    refreshing = false;
    updateSyncNotice();
    if (refreshRequested) void refreshShared();
  }
}

function requestSharedRefresh() {
  refreshRequested = true;
  void refreshShared();
}

function meetingNameExists(name, excludedMeeting = null) {
  const key = name.normalize("NFC").toLowerCase();
  return meetings.some((meeting) => meeting.id !== excludedMeeting?.id && meeting.name.normalize("NFC").toLowerCase() === key);
}

function uniqueMeetingName(baseName) {
  let name = baseName;
  for (let number = 2; meetingNameExists(name); number++) {
    const suffix = ` ${number}`;
    name = baseName.slice(0, 100 - suffix.length) + suffix;
  }
  return name;
}

function readMeetingName(input, error, excludedMeeting = null) {
  const name = input.value.trim();
  if (!name) {
    setInputError(input, error, "회의 이름을 입력하세요.");
    return null;
  }
  if (meetingNameExists(name, excludedMeeting)) {
    setInputError(input, error, "이미 사용 중인 회의 이름이에요.");
    return null;
  }
  return name;
}

function createMeeting(name, participants = []) {
  const id = window.crypto.randomUUID?.() ?? window.crypto.getRandomValues(new Uint32Array(4)).join("-");
  const meeting = { id, name, createdAt: Date.now(), members: participants };
  meetings.unshift(meeting);
  persistMeeting(meeting);
  window.location.hash = meetingUrl(meeting);
}

document.getElementById("meeting-create-form").addEventListener("submit", (event) => {
  event.preventDefault();
  if (!canEdit()) return;
  const name = readMeetingName(meetingName, createError);
  if (!name) return;
  meetingName.value = "";
  setInputError(meetingName, createError);
  createMeeting(name);
});

meetingName.addEventListener("input", () => setInputError(meetingName, createError));

document.getElementById("rename-meeting").addEventListener("click", () => {
  if (!canEdit()) return;
  renameInput.value = currentMeeting.name;
  setInputError(renameInput, renameError);
  renameDialog.showModal();
  renameInput.select();
});

renameInput.addEventListener("input", () => setInputError(renameInput, renameError));

document.getElementById("cancel-rename").addEventListener("click", () => renameDialog.close());

document.getElementById("rename-form").addEventListener("submit", (event) => {
  event.preventDefault();
  if (!canEdit() || !currentMeeting) return;
  const name = readMeetingName(renameInput, renameError, currentMeeting);
  if (!name) return;
  currentMeeting.name = name;
  persistMeeting();
  updateMeetingTitle();
  renameDialog.close();
  appStatus.textContent = `회의 이름을 ${name}(으)로 변경했습니다.`;
});

document.getElementById("delete-meeting").addEventListener("click", () => {
  if (!canEdit()) return;
  if (!window.confirm(`‘${currentMeeting.name}’ 회의와 그 일정 입력을 삭제할까요?`)) return;
  if (sharedMode) {
    const meeting = currentMeeting;
    queueWrite(() => SharedMeetingStore.remove(meeting.id, meeting.version ?? 0));
  } else if (!MeetingStore.remove(currentMeeting.id)) {
    storageNotice.hidden = false;
  }
  meetings.splice(meetings.indexOf(currentMeeting), 1);
  window.location.hash = "#meetings";
});

memberForm.addEventListener("submit", (event) => {
  event.preventDefault();
  if (!canEdit()) return;
  if (sharedMode && members.length >= 64) {
    setInputError(memberName, memberError, "공유 회의에는 팀원을 최대 64명까지 등록할 수 있어요.");
    return;
  }
  const name = memberName.value.trim();
  if (!name) {
    setInputError(memberName, memberError, "팀원 이름을 입력하세요.");
    return;
  }
  if (members.some((member) => member.name === name)) {
    setInputError(memberName, memberError, "이미 등록한 이름이에요. 구분할 수 있는 이름을 입력하세요.");
    return;
  }

  const member = addMember(name);
  selectedMemberId = member.id;
  memberName.value = "";
  setInputError(memberName, memberError);
  renderMembers();
  renderResults();
  persistMeeting();
  memberName.focus();
  appStatus.textContent = `${name} 님을 추가했습니다.`;
});

memberName.addEventListener("input", () => setInputError(memberName, memberError));

overviewButton.addEventListener("click", () => {
  if (selectedMemberId === null) return;
  selectedMemberId = null;
  updateMemberSelection();
});

calendar.addEventListener("click", (event) => {
  if (ignoreDragClick && event.detail > 0) return;
  const button = event.target.closest(".slot");
  if (!button || button.disabled) return;
  const member = selectedMember();
  if (member) {
    applyAvailability(member, [button], !member.slots.has(button.dataset.slot));
    return;
  }
  const previousSlot = calendar.querySelector(".slot.is-inspected");
  if (previousSlot) previousSlot.classList.remove("is-inspected");
  inspectedSlot = button.dataset.slot;
  button.classList.add("is-inspected");
  renderSlotInspector();
});

calendar.addEventListener("pointerdown", (event) => {
  if (!event.isPrimary || event.button !== 0 || drag || !canEdit()) return;
  ignoreDragClick = false;
  if (event.pointerType === "touch") return;

  const start = event.target.closest(".slot");
  const member = selectedMember();
  if (!start || !member) return;

  const isAvailable = !member.slots.has(start.dataset.slot);
  drag = {
    member, start, isAvailable, pointerId: event.pointerId,
    startX: event.clientX, startY: event.clientY,
    previewClass: isAvailable ? "is-drag-add" : "is-drag-remove",
    buttons: [], frame: 0, active: false,
  };
  start.setPointerCapture(event.pointerId);
});

calendar.addEventListener("pointermove", (event) => {
  if (drag?.pointerId !== event.pointerId) return;
  const { clientX, clientY } = event;
  if (!drag.active && Math.hypot(clientX - drag.startX, clientY - drag.startY) < 5) return;

  drag.active = true;
  drag.clientX = clientX;
  drag.clientY = clientY;
  updateDragPreview(clientX, clientY);
  if (!drag.frame) drag.frame = window.requestAnimationFrame(autoScrollDrag);
});

calendar.addEventListener("pointerup", (event) => {
  if (drag?.pointerId !== event.pointerId) return;
  if (drag.active) {
    updateDragPreview(event.clientX, event.clientY);
    ignoreDragClick = true;
    const { member, buttons, isAvailable } = drag;
    if (buttons.length) applyAvailability(member, buttons, isAvailable);
  }
  cancelDrag();
});

for (const eventName of ["pointercancel", "lostpointercapture"]) {
  calendar.addEventListener(eventName, (event) => {
    if (drag?.pointerId === event.pointerId) cancelDrag();
  });
}

demoButton.addEventListener("click", () => {
  if (!canEdit()) return;
  const name = uniqueMeetingName("팀플 회의 예시");
  const participants = demoMembers.map(({ name, slots }, id) => ({ id, name, slots: new Set(slots) }));
  createMeeting(name, participants);
});

findButton.addEventListener("click", () => {
  hasSearched = true;
  renderResults();
});

const calendarRows = buildCalendar();
window.addEventListener("hashchange", () => renderRoute(true));
renderRoute();
if (sharedMode) {
  const events = SharedMeetingStore.watch(requestSharedRefresh);
  requestSharedRefresh();
  window.setInterval(() => {
    if (!document.hidden && (!events || events.readyState !== EventSource.OPEN || syncFailed)) requestSharedRefresh();
  }, 2000);
  window.addEventListener("focus", requestSharedRefresh);
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) requestSharedRefresh();
  });
}
