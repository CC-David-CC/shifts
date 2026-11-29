import { addDays, isOvernight, isValidDate, startOfWeek, weekDates } from '../lib/time.js';
import { shiftNetMinutes } from './shift-time.js';
import { validateShift } from './scheduling.js';
import { toCSV } from './timesheet.js';

export function publicationRows(state, week) {
  const days = new Set(weekDates(week));
  const employees = new Map(state.employees.map(({ id, name }) => [id, name]));
  return state.shifts.filter(({ date }) => days.has(date)).map((shift) => ({
    id: shift.id,
    date: shift.date,
    start: shift.start,
    end: shift.end,
    role: shift.role ?? '',
    breakMinutes: shift.breakMinutes ?? 0,
    note: shift.note ?? '',
    assigneeId: shift.assigneeId ?? null,
    employee: shift.assigneeId ? employees.get(shift.assigneeId) ?? 'Former employee' : 'Open',
  })).sort((a, b) =>
    a.date.localeCompare(b.date) || a.start.localeCompare(b.start) || a.id.localeCompare(b.id)
  );
}

export function isPublicationWeek(week) {
  return typeof week === 'string' && isValidDate(week) && startOfWeek(week) === week;
}

export function publicationMatches(entry, rows) {
  return entry?.rows.length === rows.length &&
    rows.every((row, index) => Object.keys(row).every((key) => row[key] === entry.rows[index][key]));
}

export function validPublications(publications) {
  if (!Array.isArray(publications)) return false;
  const sequences = new Map();
  return publications.every((entry) => {
    if (!entry || !isPublicationWeek(entry.week) || !Array.isArray(entry.rows) ||
        typeof entry.publishedAt !== 'string' || !Number.isFinite(Date.parse(entry.publishedAt)) ||
        typeof entry.reason !== 'string' || entry.reason.length > 500) return false;
    const expected = (sequences.get(entry.week) ?? 0) + 1;
    if (entry.revision !== expected || (expected > 1 && !entry.reason.trim())) return false;
    sequences.set(entry.week, expected);
    const ids = new Set();
    const days = new Set(weekDates(entry.week));
    return entry.rows.every((row) => {
      if (!row || typeof row.id !== 'string' || ids.has(row.id) || !days.has(row.date) ||
          !Number.isInteger(row.breakMinutes) || row.breakMinutes < 0 ||
          typeof row.role !== 'string' || typeof row.note !== 'string' || typeof row.employee !== 'string' ||
          (row.assigneeId !== null && typeof row.assigneeId !== 'string') ||
          validateShift(row, { allowUnlabelled: true }).length > 0) return false;
      ids.add(row.id);
      return true;
    });
  });
}

export function publicationCSV(publication) {
  return toCSV(
    ['Week of', 'Revision', 'Published at (UTC)', 'Change note', 'Start date', 'Start time', 'End time',
      'End date', 'Employee', 'Role', 'Unpaid break (min)', 'Scheduled work (min)', 'Shift note'],
    publication.rows.map((row) => [
      publication.week, publication.revision, publication.publishedAt, publication.reason,
      row.date, row.start, row.end,
      isOvernight(row.start, row.end) ? addDays(row.date, 1) : row.date,
      row.employee, row.role, row.breakMinutes, shiftNetMinutes(row), row.note,
    ])
  );
}
