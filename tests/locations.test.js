import { expect, it } from 'vitest';
import { openSchedules, locationReport } from '../src/core/locations.js';

it('keeps independent site calendars, estimates, attendance and currencies in one project', async () => {
  const getNow = () => new Date('2026-11-30T00:30:00Z');
  const portfolio = await openSchedules(null, { getNow });
  const west = await portfolio.saveLocation({ name: 'West', zone: 'America/Los_Angeles' }, portfolio.sites[0]);
  const tokyo = await portfolio.saveLocation({ name: 'Tokyo', zone: 'Asia/Tokyo', currency: 'JPY' });
  expect([west.store.today(), west.store.timeOfDay()]).toEqual(['2026-11-29', '16:30']);
  expect([tokyo.store.today(), tokyo.store.timeOfDay()]).toEqual(['2026-11-30', '09:30']);

  const westWorker = await west.store.addEmployee({ name: 'West worker', hourlyRate: 20 });
  const tokyoWorker = await tokyo.store.addEmployee({ name: 'Tokyo worker', hourlyRate: 2000 });
  const westShift = await west.store.addShift({
    role: 'Desk', date: west.store.today(), start: '22:00', end: '06:00', breakMinutes: 30, assigneeId: westWorker.id,
  });
  await tokyo.store.addShift({
    role: 'Desk', date: tokyo.store.today(), start: '09:00', end: '13:00', assigneeId: tokyoWorker.id,
  });
  await west.store.recordAttendance(westShift.id, { status: 'late', clockIn: '22:30', clockOut: '06:00' });
  await west.store.publishWeek('2026-11-23');

  const data = JSON.parse(JSON.stringify(portfolio.snapshot()));
  const reopened = await openSchedules(data, { getNow });
  expect(locationReport(reopened.sites, '2026-11-29', '2026-11-30')).toMatchObject([
    { name: 'West', currency: 'USD', cost: 150, pay: 140, scheduled: 450, worked: 420 },
    { name: 'Tokyo', currency: 'JPY', cost: 8000, pay: 8000, scheduled: 240, worked: 0 },
  ]);
  expect(reopened.sites[0].store.state.settings.publications[0].rows[0].employee).toBe('West worker');

  await expect(portfolio.saveLocation({ name: 'TOKYO', zone: 'Asia/Tokyo', currency: 'JPY' })).rejects.toThrow(/already exists/);
  data.locations[0].location.id = data.location.id;
  await expect(openSchedules(data)).rejects.toThrow(/duplicated/);
  data.locations[0].location.id = 'different';
  data.locations[0].location.zone = 'Asia/Fake';
  await expect(openSchedules(data)).rejects.toThrow(/not recognized/);
});
