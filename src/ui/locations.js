import { locationReport } from '../core/locations.js';
import { CURRENCIES, formatMoney } from '../core/payroll.js';
import { toCSV } from '../core/timesheet.js';
import { el } from '../lib/dom.js';
import { downloadTextFile } from '../lib/download.js';
import { addDays, formatHours, isValidDate, startOfWeek } from '../lib/time.js';
import { field } from './components.js';
import { openModal } from './modal.js';

export function locationBar(portfolio, active, { switchTo, changed }) {
  const named = active.profile;
  const picker = el('select', {
    class: 'select',
    'aria-label': 'Schedule location',
    onChange: (event) => switchTo(portfolio.sites[Number(event.target.value)]),
  }, portfolio.sites.map((site, index) =>
    el('option', { value: String(index), selected: site === active }, site.profile?.name ?? 'Default schedule')
  ));
  return el('div', { class: 'location-bar print-hidden', 'aria-label': 'Schedule locations' },
    picker,
    named ? el('span', { class: 'location-zone' }, named.zone) : null,
    el('button', { class: 'btn btn-sm', onClick: () =>
      editLocation(portfolio, active, switchTo, changed) }, named ? 'Rename location' : 'Name location'),
    portfolio.sites[0].profile ? el('button', { class: 'btn btn-sm', onClick: () =>
      editLocation(portfolio, null, switchTo, changed) }, 'Add location') : null,
    portfolio.sites.length > 1 ? el('button', { class: 'btn btn-sm', onClick: () =>
      openLocationReport(portfolio, active.store.today()) }, 'Location report') : null,
  );
}

function editLocation(portfolio, existing, switchTo, changed) {
  const profile = existing?.profile;
  const localZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const name = el('input', { class: 'input', type: 'text', maxLength: 80, value: profile?.name ?? '' });
  const zone = el('input', {
    class: 'input', type: 'text', value: profile?.zone ?? localZone, readOnly: Boolean(profile),
    placeholder: 'Asia/Tokyo',
  });
  const currency = el('select', { class: 'select' }, CURRENCIES.map((code) =>
    el('option', { value: code, selected: code === portfolio.sites[0].store.state.settings.currency }, code)
  ));
  const error = el('p', { role: 'alert' });
  const save = el('button', {
    type: 'submit', class: 'btn btn-primary', form: 'shift-location-form',
  }, 'Save location');
  const form = el('form', {
    id: 'shift-location-form',
    async onSubmit(event) {
      event.preventDefault();
      save.disabled = true;
      try {
        const site = await portfolio.saveLocation({ name: name.value, zone: zone.value, currency: currency.value }, existing);
        close();
        changed();
        switchTo(site);
      } catch (err) {
        error.textContent = err.message;
        save.disabled = false;
      }
    },
  },
  field('Location name', name),
  field('Time zone', zone),
  existing ? null : field('Currency', currency),
  profile ? null : el('p', {}, 'Enter an IANA time zone. Dates and clock-in times will follow this location.'),
  error);
  const { close } = openModal({
    title: profile ? 'Rename location' : existing ? 'Name the default schedule' : 'Add location',
    content: form, footer: save,
  });
}

function openLocationReport(portfolio, today) {
  const monday = startOfWeek(today);
  const from = el('input', { class: 'input', type: 'date', value: monday });
  const to = el('input', { class: 'input', type: 'date', value: today });
  const output = el('div');
  const exportButton = el('button', { class: 'btn btn-primary', type: 'button' }, 'Download location CSV');
  let rows = [];
  const columns = ['Location', 'Time zone', 'Currency', 'Assigned shifts', 'Open shifts',
    'Scheduled minutes', 'Worked minutes', 'Estimated labor', 'Estimated pay'];
  const columnsOnScreen = [...columns.slice(0, 5), 'Scheduled', 'Worked', ...columns.slice(7)];

  function render() {
    const valid = isValidDate(from.value) && isValidDate(to.value) &&
      to.value >= from.value && to.value <= addDays(from.value, 365);
    exportButton.disabled = !valid;
    if (!valid) {
      output.textContent = 'Pick a date range of up to 366 days.';
      return;
    }
    rows = locationReport(portfolio.sites, from.value, to.value);
    const body = rows.map((site) => [
      site.name, site.zone, site.currency, site.shifts, site.open,
      formatHours(site.scheduled), formatHours(site.worked),
      formatMoney(site.cost, site.currency), formatMoney(site.pay, site.currency),
    ]);
    output.replaceChildren(el('div', { class: 'report-scroll' },
      el('table', { class: 'report-table' },
        el('thead', {}, el('tr', {}, columnsOnScreen.map((label) => el('th', { scope: 'col' }, label)))),
        el('tbody', {}, body.map((row) => el('tr', {}, row.map((value) => el('td', {}, String(value)))))),
      )
    ));
  }
  from.addEventListener('change', render);
  to.addEventListener('change', render);
  exportButton.addEventListener('click', () => downloadTextFile(
    `locations-${from.value}_${to.value}.csv`,
    toCSV(['From', 'Until', ...columns], rows.map((site) => [
      from.value, to.value, site.name, site.zone, site.currency, site.shifts, site.open, site.scheduled, site.worked,
      currencyDecimal(site.cost, site.currency), currencyDecimal(site.pay, site.currency),
    ])), 'text/csv'
  ));
  render();
  openModal({
    title: 'Location report',
    content: [
      el('p', {}, 'The selected dates apply in each location’s time zone. Each cost and pay figure uses that location’s currency. Estimated pay uses scheduled time when a complete clock record is missing.'),
      el('div', { class: 'form-grid keep-2col' }, field('From', from), field('Until', to)),
      output,
    ],
    footer: exportButton,
  });
}

function currencyDecimal(amount, currency) {
  const precision = new Intl.NumberFormat('en', { style: 'currency', currency })
    .resolvedOptions().maximumFractionDigits;
  return amount.toFixed(precision);
}
