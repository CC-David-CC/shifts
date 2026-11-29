import { el } from '../lib/dom.js';
import { downloadTextFile } from '../lib/download.js';
import { formatDate, formatHours } from '../lib/time.js';
import { shiftNetMinutes } from '../core/shift-time.js';
import { publicationCSV, publicationMatches, publicationRows } from '../core/publication.js';
import { field } from './components.js';
import { openModal } from './modal.js';
import { toast } from './toast.js';

export function openWeekPublications({ store }, week) {
  const rows = publicationRows(store.state, week);
  const history = store.state.settings.publications.filter((entry) => entry.week === week).reverse();
  const latest = history[0];
  const unchanged = publicationMatches(latest, rows);
  const canPublish = !unchanged && (latest || rows.length > 0);
  const note = el('textarea', { class: 'textarea', rows: 2, maxLength: 500 });
  const error = el('p', { role: 'alert' });
  const save = el('button', {
    type: 'button', class: 'btn btn-primary', disabled: !canPublish,
    async onClick() {
      save.disabled = true;
      try {
        const entry = await store.publishWeek(week, note.value);
        close();
        toast(`Week published locally · Revision ${entry.revision}`);
      } catch (err) {
        error.textContent = err.message;
        save.disabled = false;
      }
    },
  }, latest ? 'Publish revision' : 'Publish week');
  const { close } = openModal({
    title: `Published schedules · Week of ${formatDate(week)}`,
    content: [
      el('p', {}, 'Publishing adds a copy of this week to the project. Save the project in My files to keep it.'),
      el('p', {}, unchanged ? 'The schedule matches the latest revision.' :
        `${rows.length} scheduled shifts in the current draft.`),
      canPublish && latest ? field('Change note (required)', note) : null,
      error,
      ...history.map((entry) => {
        const minutes = entry.rows.reduce((total, row) => total + shiftNetMinutes(row), 0);
        return el('div', { class: 'card card-pad' },
          el('h3', {}, `Revision ${entry.revision}`),
          el('p', {}, `${entry.rows.length} shifts · ${formatHours(minutes)} scheduled · ${entry.publishedAt}`),
          entry.reason ? el('p', {}, entry.reason) : null,
          el('ul', {}, entry.rows.slice(0, 10).map((row) =>
            el('li', {}, `${row.date} · ${row.start}–${row.end} · ${row.employee} · ${row.role}`)
          )),
          entry.rows.length > 10 ? el('p', {}, 'The CSV contains the complete roster.') : null,
          el('button', { type: 'button', class: 'btn',
            onClick: () => downloadTextFile(
              `schedule-${week}-revision-${entry.revision}.csv`, publicationCSV(entry), 'text/csv'
            ),
          }, `Download revision ${entry.revision} CSV`)
        );
      }),
    ],
    footer: save,
  });
}
