import dayjs from 'dayjs';
import utc from 'dayjs/plugin/utc.js';
import timezone from 'dayjs/plugin/timezone.js';
import quarterOfYear from 'dayjs/plugin/quarterOfYear.js';

dayjs.extend(utc);
dayjs.extend(timezone);
dayjs.extend(quarterOfYear);

export const resolveDateRange = (params = {}) => {
  const { preset, range, dateRange, startDate, endDate, timezone: zone = 'UTC' } = params;
  const key = preset || range || dateRange || '28days';
  const now = dayjs().tz(zone);

  if (startDate && endDate) {
    return {
      start: dayjs.tz(startDate, zone).startOf('day').toDate(),
      end: dayjs.tz(endDate, zone).endOf('day').toDate(),
      label: 'custom',
    };
  }

  switch (key) {
    case 'today':
      return {
        start: now.startOf('day').toDate(),
        end: now.endOf('day').toDate(),
        label: 'today',
      };
    case 'yesterday':
      return {
        start: now.subtract(1, 'day').startOf('day').toDate(),
        end: now.subtract(1, 'day').endOf('day').toDate(),
        label: 'yesterday',
      };
    case 'this_week_sun':
      return {
        start: now.startOf('week').toDate(),
        end: now.endOf('day').toDate(),
        label: 'this_week_sun',
      };
    case 'this_week_mon':
      return {
        start: now.startOf('week').add(1, 'day').toDate(),
        end: now.endOf('day').toDate(),
        label: 'this_week_mon',
      };
    case '7days':
    case 'last_7d':
      return {
        start: now.subtract(6, 'day').startOf('day').toDate(),
        end: now.endOf('day').toDate(),
        label: '7days',
      };
    case 'last_week_sun':
      return {
        start: now.subtract(1, 'week').startOf('week').toDate(),
        end: now.subtract(1, 'week').endOf('week').toDate(),
        label: 'last_week_sun',
      };
    case 'last_week_mon':
      return {
        start: now.subtract(1, 'week').startOf('week').add(1, 'day').toDate(),
        end: now.subtract(1, 'week').endOf('week').add(1, 'day').toDate(),
        label: 'last_week_mon',
      };
    case '28days':
    case 'last_28d':
      return {
        start: now.subtract(27, 'day').startOf('day').toDate(),
        end: now.endOf('day').toDate(),
        label: '28days',
      };
    case '30days':
    case 'last_30d':
      return {
        start: now.subtract(29, 'day').startOf('day').toDate(),
        end: now.endOf('day').toDate(),
        label: '30days',
      };
    case 'this_month':
      return {
        start: now.startOf('month').toDate(),
        end: now.endOf('day').toDate(),
        label: 'this_month',
      };
    case 'last_month':
      return {
        start: now.subtract(1, 'month').startOf('month').toDate(),
        end: now.subtract(1, 'month').endOf('month').toDate(),
        label: 'last_month',
      };
    case '90days':
    case 'last_90d':
      return {
        start: now.subtract(89, 'day').startOf('day').toDate(),
        end: now.endOf('day').toDate(),
        label: '90days',
      };
    case 'quarter_to_date':
      return {
        start: now.startOf('quarter').toDate(),
        end: now.endOf('day').toDate(),
        label: 'quarter_to_date',
      };
    case 'year_to_date':
      return {
        start: now.startOf('year').toDate(),
        end: now.endOf('day').toDate(),
        label: 'year_to_date',
      };
    default:
      return {
        start: now.subtract(27, 'day').startOf('day').toDate(),
        end: now.endOf('day').toDate(),
        label: '28days',
      };
  }
};

export const resolvePreviousDateRange = (params = {}, currentRange = {}) => {
  // If first param is just { start, end } legacy object
  const start = params.start || currentRange.start;
  const end = params.end || currentRange.end;
  const mode = params.compareMode || params.compare_mode || 'previous_period_match_dow';
  const zone = params.timezone || 'UTC';
  const customStart = params.compareStartDate;
  const customEnd = params.compareEndDate;

  if (mode === 'custom' && customStart && customEnd) {
    return {
      start: dayjs.tz(customStart, zone).startOf('day').toDate(),
      end: dayjs.tz(customEnd, zone).endOf('day').toDate(),
    };
  }

  const startUtc = dayjs(start).tz(zone);
  const endUtc = dayjs(end).tz(zone);
  const durationDays = Math.max(endUtc.diff(startUtc, 'day'), 0) + 1;

  if (mode === 'previous_year') {
    return {
      start: startUtc.subtract(1, 'year').startOf('day').toDate(),
      end: endUtc.subtract(1, 'year').endOf('day').toDate(),
    };
  }

  if (mode === 'previous_year_match_dow') {
    return {
      start: startUtc.subtract(52, 'week').startOf('day').toDate(),
      end: endUtc.subtract(52, 'week').endOf('day').toDate(),
    };
  }

  if (mode === 'previous_period') {
    return {
      start: startUtc.subtract(durationDays, 'day').startOf('day').toDate(),
      end: startUtc.subtract(1, 'day').endOf('day').toDate(),
    };
  }

  // Default: previous_period_match_dow (Shift by multiple of 7 days to align day of week)
  const weeksToShift = Math.max(1, Math.ceil(durationDays / 7));
  const daysToShift = weeksToShift * 7;

  return {
    start: startUtc.subtract(daysToShift, 'day').startOf('day').toDate(),
    end: endUtc.subtract(daysToShift, 'day').endOf('day').toDate(),
  };
};

export const listDateLabels = ({ start, end }, granularity = 'day', zone = 'UTC') => {
  const labels = [];
  let cursor = dayjs(start).tz(zone).startOf('day');
  const final = dayjs(end).tz(zone).startOf('day');

  if (granularity === 'month') cursor = cursor.startOf('month');
  if (granularity === 'week') {
    const weekStart = cursor.startOf('week').add(1, 'day');
    cursor = weekStart.isAfter(cursor) ? weekStart.subtract(7, 'day') : weekStart;
  }

  while (cursor.isBefore(final) || cursor.isSame(final)) {
    labels.push(granularity === 'month' ? cursor.format('YYYY-MM') : cursor.format('YYYY-MM-DD'));
    cursor = cursor.add(
      1,
      granularity === 'month' ? 'month' : granularity === 'week' ? 'week' : 'day'
    );
  }

  return labels;
};

export const resolveRealtimeRange = (preset = 'realtime_30min') => {
  const now = dayjs.utc();
  const minutesByPreset = {
    realtime_30min: 30,
    realtime_1hour: 60,
    realtime_2hours: 120,
    realtime_4hours: 240,
  };
  const minutes = minutesByPreset[preset] || 30;
  return {
    start: now.subtract(minutes, 'minute').toDate(),
    end: now.toDate(),
    label: minutesByPreset[preset] ? preset : 'realtime_30min',
    minutes,
  };
};
