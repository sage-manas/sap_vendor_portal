// The "Raised: last 30 days" style filters over a list of documents.

export const DATE_WINDOWS = [
  { value: 'all', label: 'Any time' },
  { value: '30', label: 'Last 30 days' },
  { value: '90', label: 'Last 90 days' },
  { value: 'year', label: 'This year' },
];

/**
 * Whether a document date falls in the window. A document with no date only
 * matches "Any time": there is nothing to place it by.
 */
export const inDateWindow = (value, range, now) => {
  if (range === 'all') return true;
  const date = value ? new Date(value) : null;
  if (!date || Number.isNaN(date.getTime())) return false;
  if (range === 'year') return date.getFullYear() === new Date(now).getFullYear();
  return date.getTime() >= now - Number(range) * 86400000;
};
