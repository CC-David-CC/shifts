import { expect, it } from 'vitest';
import { createMemoryBackend } from '../src/core/backend.js';
import { buildBackup, validateBackup } from '../src/core/backup.js';
import { publicationCSV } from '../src/core/publication.js';
import { createStore } from '../src/core/store.js';

it('publishes a preserved overnight roster and records its corrected swap as a new revision', async () => {
  const store = createStore(createMemoryBackend());
  await store.init();
  const first = await store.addEmployee({ name: 'Night supervisor' });
  const next = await store.addEmployee({ name: 'Relief supervisor' });
  const week = '2026-08-03';
  const shift = await store.addShift({
    date: '2026-08-09', start: '22:00', end: '06:00', breakMinutes: 30,
    role: 'Coverage', assigneeId: first.id,
  });
  const original = await store.publishWeek(week);
  await expect(store.publishWeek(week)).rejects.toThrow(/already matches/);

  const swap = await store.requestSwap({ shiftId: shift.id, toEmployeeId: next.id });
  const conflict = await store.addShift({
    date: '2026-08-10', start: '05:00', end: '08:00', role: 'Coverage', assigneeId: next.id,
  });
  await expect(store.approveSwap(swap.id)).rejects.toThrow(/overlapping/);
  expect(store.state.swaps[0].status).toBe('pending');
  await store.deleteShift(conflict.id);
  await store.recordAttendance(shift.id, { status: 'present' });
  await expect(store.approveSwap(swap.id)).rejects.toThrow(/attendance/);
  await store.clearAttendance(shift.id);
  await store.approveSwap(swap.id);

  await expect(store.publishWeek(week)).rejects.toThrow(/change note/);
  const revision = await store.publishWeek(week, 'Assigned relief coverage');
  expect(revision.revision).toBe(2);
  expect(revision.rows[0].employee).toBe(next.name);
  expect(original.rows[0].employee).toBe(first.name);
  expect(publicationCSV(original)).toContain('2026-08-09,22:00,06:00,2026-08-10,Night supervisor,Coverage,30,450');

  const backup = JSON.parse(JSON.stringify(buildBackup(store.state)));
  const reopened = createStore(createMemoryBackend());
  await reopened.init();
  await reopened.importData(backup);
  expect(reopened.state.settings.publications).toEqual([original, revision]);
  backup.settings.publications[1].revision = 4;
  expect(validateBackup(backup)).toContain('The published schedule history is invalid.');
});

it('reopens publications of shifts whose managed role was cleared', async () => {
  const store = createStore(createMemoryBackend());
  await store.init();
  const role = await store.ensureRole('Retired role');
  await store.addShift({ date: '2026-08-03', start: '09:00', end: '17:00', role: role.name });
  await store.deleteRole(role.id, { clearRecords: true });
  const entry = await store.publishWeek('2026-08-03');
  expect(entry.rows[0].role).toBe('');
  expect(validateBackup(buildBackup(store.state))).toEqual([]);
});
