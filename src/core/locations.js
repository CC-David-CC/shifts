import { uid } from '../lib/id.js';
import { isoToday, nowTime } from '../lib/time.js';
import { createMemoryBackend } from './backend.js';
import { buildBackup, validateBackup } from './backup.js';
import { CURRENCIES } from './payroll.js';
import { buildReport } from './reports.js';
import { createStore } from './store.js';

export function siteClock(zone, getNow = () => new Date()) {
  if (!zone) return { today: () => isoToday(getNow()), timeOfDay: () => nowTime(getNow()) };
  const formatter = new Intl.DateTimeFormat('en-GB', {
    timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  });
  const parts = () => Object.fromEntries(formatter.formatToParts(getNow()).map(({ type, value }) => [type, value]));
  return {
    today() {
      const { year, month, day } = parts();
      return `${year}-${month}-${day}`;
    },
    timeOfDay() {
      const { hour, minute } = parts();
      return `${hour}:${minute}`;
    },
  };
}

function locationDetails({ name, zone }) {
  if (typeof name !== 'string' || !name.trim() || name.length > 80) {
    throw new Error('Enter a location name of up to 80 characters.');
  }
  if (typeof zone !== 'string' || (zone !== 'UTC' && !/^[a-z_]+(?:\/[a-z0-9_+.-]+)+$/i.test(zone))) {
    throw new Error('Enter an IANA time zone, such as Asia/Tokyo or America/Los_Angeles.');
  }
  try { siteClock(zone); }
  catch { throw new Error('That time zone is not recognized.'); }
  return { name: name.trim(), zone };
}

async function schedule(profile, backup, getNow) {
  let clock = siteClock(profile?.zone, getNow);
  const store = createStore(createMemoryBackend(), {
    today: () => clock.today(),
    timeOfDay: () => clock.timeOfDay(),
    timeZone: () => profile?.zone,
  });
  await store.init();
  if (backup) await store.importData(backup);
  return {
    profile, store,
    configure(next) {
      profile = next;
      this.profile = next;
      clock = siteClock(next.zone, getNow);
    },
  };
}

export async function openSchedules(project, { getNow = () => new Date() } = {}) {
  const ids = new Set();
  const names = new Set();
  function readProfile(profile) {
    if (!profile || typeof profile.id !== 'string' || !profile.id || ids.has(profile.id)) {
      throw new Error('A location identifier is missing or duplicated.');
    }
    const details = locationDetails(profile);
    const key = details.name.toLowerCase();
    if (names.has(key)) throw new Error('Location names must be distinct.');
    names.add(key);
    ids.add(profile.id);
    return { id: profile.id, ...details };
  }
  function assertBackup(data) {
    const errors = validateBackup(data);
    if (errors.length) throw new Error(errors[0]);
  }

  let primary = null;
  const additional = project?.locations === undefined ? [] : project.locations;
  if (!Array.isArray(additional) || (additional.length && !project.location)) {
    throw new Error('The project has an invalid location list.');
  }
  if (project) {
    assertBackup(project);
    if (project.location !== undefined) primary = readProfile(project.location);
  }
  const definitions = additional.map((entry) => {
    const profile = readProfile(entry?.location);
    assertBackup(entry.backup);
    if (entry.backup.location !== undefined || entry.backup.locations !== undefined) {
      throw new Error('A location backup cannot contain more locations.');
    }
    return { profile, backup: entry.backup };
  });
  const sites = [await schedule(primary, project, getNow)];
  for (const { profile, backup } of definitions) {
    sites.push(await schedule(profile, backup, getNow));
  }
  return {
    sites,
    async saveLocation(fields, existing) {
      const details = locationDetails(fields);
      if (sites.some((site) => site !== existing &&
          site.profile?.name.toLowerCase() === details.name.toLowerCase())) {
        throw new Error('A location with that name already exists.');
      }
      if (existing) {
        existing.configure({
          id: existing.profile?.id ?? uid('site'),
          name: details.name,
          zone: existing.profile?.zone ?? details.zone,
        });
        return existing;
      }
      if (!sites[0].profile) throw new Error('Name the first schedule before adding a location.');
      if (!CURRENCIES.includes(fields.currency)) throw new Error('Choose a valid currency.');
      const site = await schedule({ id: uid('site'), ...details }, null, getNow);
      await site.store.updateSettings({ currency: fields.currency, onboarded: true });
      sites.push(site);
      return site;
    },
    snapshot() {
      const [first, ...others] = sites;
      return {
        ...buildBackup(first.store.state),
        ...(first.profile ? { location: first.profile } : {}),
        ...(others.length ? { locations: others.map(({ profile, store }) => ({
          location: profile, backup: buildBackup(store.state),
        })) } : {}),
      };
    },
  };
}

export function locationReport(sites, from, to) {
  return sites.map(({ profile, store }) => {
    const { totals, open } = buildReport(store.state, from, to);
    return {
      name: profile?.name ?? 'Default schedule',
      zone: profile?.zone ?? Intl.DateTimeFormat().resolvedOptions().timeZone,
      currency: store.state.settings.currency,
      shifts: totals.shifts,
      open: open.count,
      scheduled: totals.scheduledMinutes,
      worked: totals.workedMinutes,
      cost: totals.cost,
      pay: totals.pay,
    };
  });
}
