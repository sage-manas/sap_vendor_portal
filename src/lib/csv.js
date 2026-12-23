// A CSV of what is on screen, built in the browser.

const cell = (value) => {
  const text = String(value ?? '');
  // A leading = + @ would run as a formula when the file is opened in Excel.
  const safe = /^[=+@\t\r]/.test(text) ? `'${text}` : text;
  return `"${safe.replace(/"/g, '""')}"`;
};

export const toCsv = (headers, rows) => [headers, ...rows].map((row) => row.map(cell).join(',')).join('\n');

export const downloadCsv = (name, headers, rows) => {
  // The byte-order mark is what makes Excel read the file as UTF-8.
  const blob = new Blob(['﻿', toCsv(headers, rows)], { type: 'text/csv;charset=utf-8;' });
  const url = window.URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${name}-${new Date().toISOString().split('T')[0]}.csv`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.URL.revokeObjectURL(url);
};
