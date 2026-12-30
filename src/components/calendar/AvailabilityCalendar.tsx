'use client';

import { useMemo, useState } from 'react';

export type CalendarSlot = {
  id: string;
  start: string;
  end: string;
  label: string;
  status: 'available' | 'booked' | 'full' | 'mine' | 'closed';
};

type Props = {
  title: string;
  subtitle?: string;
  slots: CalendarSlot[];
  showUpcoming?: boolean;
  onSlotSelect?: (slot: CalendarSlot) => void;
  visibleWeekdays?: number[];
  initialMonth?: string;
  visibleMonth?: string;
  onMonthChange?: (month: string) => void;
  showMonthPicker?: boolean;
  maxVisibleSlotsPerDay?: number;
  formatSlotPillLabel?: (slot: CalendarSlot) => string;
  selectableStatuses?: CalendarSlot['status'][];
  timeZone?: string;
  reservationDays?: string[];
  onDaySelect?: (date: string) => void;
  selectedDay?: string;
};

const statusColor: Record<CalendarSlot['status'], string> = {
  available: '#b084f9',
  booked: '#f39db0',
  full: '#7f7f9b',
  mine: '#5f9df3',
  closed: '#a79fb3',
};

const statusLabel: Record<CalendarSlot['status'], string> = {
  available: 'Available',
  booked: 'Booked',
  full: 'Full',
  mine: 'My booking',
  closed: 'Closed',
};

function ymd(date: Date, timeZone?: string) {
  if (timeZone) {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(date);
    const getPart = (type: string) => parts.find((part) => part.type === type)?.value ?? '';
    return `${getPart('year')}-${getPart('month')}-${getPart('day')}`;
  }
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

function slotTimeKey(iso: string, timeZone?: string) {
  return new Intl.DateTimeFormat('en-US', {
    ...(timeZone ? { timeZone } : {}),
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(new Date(iso));
}

function slotTimeLabel(iso: string, timeZone?: string) {
  return new Intl.DateTimeFormat('en-US', {
    ...(timeZone ? { timeZone } : {}),
    hour: 'numeric',
    minute: '2-digit',
  }).format(new Date(iso)).toLowerCase();
}

function slotDateLabel(iso: string, timeZone?: string) {
  return new Intl.DateTimeFormat('en-US', {
    ...(timeZone ? { timeZone } : {}),
    month: 'numeric',
    day: 'numeric',
    year: 'numeric',
  }).format(new Date(iso));
}

export default function AvailabilityCalendar({
  title,
  subtitle,
  slots,
  showUpcoming = false,
  onSlotSelect,
  visibleWeekdays,
  initialMonth,
  visibleMonth,
  onMonthChange,
  showMonthPicker = false,
  maxVisibleSlotsPerDay = 2,
  formatSlotPillLabel,
  selectableStatuses = ['available'],
  timeZone,
  reservationDays,
  onDaySelect,
  selectedDay,
}: Props) {
  const [localCursor, setCursor] = useState(() => {
    if (initialMonth) {
      const [year, month] = initialMonth.split('-').map(Number);
      if (year && month) return new Date(year, month - 1, 1);
    }
    const [year, month] = ymd(new Date(), timeZone).split('-').map(Number);
    return new Date(year, month - 1, 1);
  });
  const cursor = useMemo(() => visibleMonth ? new Date(Number(visibleMonth.slice(0, 4)), Number(visibleMonth.slice(5, 7)) - 1, 1) : localCursor, [visibleMonth, localCursor]);
  const changeMonth = (next: Date) => {
    setCursor(next);
    onMonthChange?.(`${next.getFullYear()}-${String(next.getMonth() + 1).padStart(2, '0')}`);
  };
  const monthValue = `${cursor.getFullYear()}-${String(cursor.getMonth() + 1).padStart(2, '0')}`;
  // Cursor is a calendar month, not an instant. Format its date parts without
  // converting local midnight into the previous UTC month in eastern time zones.
  const monthLabel = (year: number, month: number, short = false) => new Intl.DateTimeFormat('en-US', {
    month: short ? 'short' : 'long', year: 'numeric', timeZone: 'UTC',
  }).format(new Date(Date.UTC(year, month, 1)));
  const monthOptions = useMemo(() => {
    const [year, month] = ymd(new Date(), timeZone).split('-').map(Number);
    const months = Array.from({ length: 13 }, (_, offset) => {
      const date = new Date(Date.UTC(year, month - 1 + offset, 1));
      return date.toISOString().slice(0, 7);
    });
    return [...new Set([...months, monthValue])].sort();
  }, [monthValue, timeZone]);
  const compact = reservationDays !== undefined;
  const [expandedDayKey, setExpandedDayKey] = useState<string | null>(null);
  const upcoming = useMemo(
    () => [...slots]
      .sort((a, b) => new Date(a.start).getTime() - new Date(b.start).getTime())
      .filter((slot) => new Date(slot.start).getTime() >= Date.now())
      .slice(0, 8),
    [slots]
  );
  const legendEntries = useMemo(
    () => Object.entries(statusLabel).filter(([status]) => status !== 'closed' || slots.some((slot) => slot.status === 'closed')),
    [slots]
  );

  const { dayMap, calendarDays, weekdayLabels } = useMemo(() => {
    const map = new Map<string, CalendarSlot[]>();
    slots.forEach((slot) => {
      const key = ymd(new Date(slot.start), timeZone);
      const existing = map.get(key) ?? [];
      existing.push(slot);
      existing.sort((a, b) => {
        if (a.status === 'mine' && b.status !== 'mine') return -1;
        if (a.status !== 'mine' && b.status === 'mine') return 1;
        return new Date(a.start).getTime() - new Date(b.start).getTime();
      });
      map.set(key, existing);
    });

    const year = cursor.getFullYear();
    const month = cursor.getMonth();
    const first = new Date(year, month, 1);
    const days: Date[] = [];
    const weekdayFilter = visibleWeekdays?.filter((day) => day >= 0 && day <= 6);

    if (weekdayFilter?.length) {
      const firstVisibleWeekday = weekdayFilter[0];
      const start = new Date(first);
      start.setDate(first.getDate() - ((first.getDay() - firstVisibleWeekday + 7) % 7));

      for (let week = 0; week < 6; week += 1) {
        weekdayFilter.forEach((weekday) => {
          const d = new Date(start);
          const offset = week * 7 + ((weekday - firstVisibleWeekday + 7) % 7);
          d.setDate(start.getDate() + offset);
          days.push(d);
        });
      }
    } else {
      const firstWeekDay = first.getDay();
      const start = new Date(first);
      start.setDate(first.getDate() - firstWeekDay);

      for (let i = 0; i < 42; i += 1) {
        const d = new Date(start);
        d.setDate(start.getDate() + i);
        days.push(d);
      }
    }

    const dayNames = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
    const labels = weekdayFilter?.length ? weekdayFilter.map((day) => dayNames[day]) : dayNames;

    return { dayMap: map, calendarDays: days, weekdayLabels: labels };
  }, [slots, cursor, visibleWeekdays, timeZone]);

  return (
    <section
      style={{
        marginTop: 18,
        border: '1px solid #dec7fb',
        borderRadius: 28,
        padding: 16,
        background: 'linear-gradient(180deg,#ffffff,#f8f0ff)',
        boxShadow: '0 16px 30px rgba(125, 93, 183, 0.14)',
      }}
    >
      <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: 12 }}>
        <div style={{ flex: '1 1 220px', minWidth: 0 }}>
          <h3 style={{ margin: 0, color: '#4f3f82', fontSize: 22 }}>🪐 {title}</h3>
          {subtitle && <p style={{ margin: '4px 0 0', color: '#6f628d', fontSize: 13 }}>{subtitle}</p>}
        </div>
        <div style={{ display: 'flex', flex: '1 1 260px', minWidth: 0, justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
          <button
            type="button"
            aria-label="Previous month"
            style={{
              borderRadius: 999,
              border: '1px solid #d4b9fb',
              background: '#fff',
              width: 44,
              height: 44,
              flexShrink: 0,
              touchAction: 'manipulation',
              color: '#5f4698',
              fontWeight: 900,
              fontSize: 18,
              boxShadow: '0 4px 10px rgba(129, 95, 186, 0.16)',
            }}
            onClick={() => changeMonth(new Date(cursor.getFullYear(), cursor.getMonth() - 1, 1))}
          >
            ‹
          </button>
          {showMonthPicker ? <select
            aria-label="Choose calendar month"
            value={monthValue}
            onChange={event => {
              const [year, month] = event.target.value.split('-').map(Number);
              changeMonth(new Date(year, month - 1, 1));
            }}
            style={{ flex: 1, minWidth: 0, minHeight: 44, padding: '8px 10px', border: '1px solid #d4b9fb', borderRadius: 12, background: '#fff', color: '#4f3f82', font: 'inherit', fontSize: 14, fontWeight: 700 }}
          >
            {monthOptions.map(value => {
              const [year, month] = value.split('-').map(Number);
              return <option key={value} value={value}>{monthLabel(year, month - 1, true)}</option>;
            })}
          </select> : <b style={{ color: '#4f3f82' }}>{monthLabel(cursor.getFullYear(), cursor.getMonth())}</b>}
          <button
            type="button"
            aria-label="Next month"
            style={{
              borderRadius: 999,
              border: '1px solid #d4b9fb',
              background: '#fff',
              width: 44,
              height: 44,
              flexShrink: 0,
              touchAction: 'manipulation',
              color: '#5f4698',
              fontWeight: 900,
              fontSize: 18,
              boxShadow: '0 4px 10px rgba(129, 95, 186, 0.16)',
            }}
            onClick={() => changeMonth(new Date(cursor.getFullYear(), cursor.getMonth() + 1, 1))}
          >
            ›
          </button>
        </div>
      </div>

      <div style={{ marginTop: 12 }}>
      <div style={{ display: 'grid', gridTemplateColumns: `repeat(${weekdayLabels.length}, minmax(0, 1fr))`, gap: 4 }}>
        {weekdayLabels.map((d) => (
          <div key={d} style={{ textAlign: 'center', fontWeight: 700, fontSize: 12, color: '#6f628d' }}>
            {d}
          </div>
        ))}
        {calendarDays.map((d) => {
          const key = ymd(d);
          const list = dayMap.get(key) ?? [];
          const displaySlots = Array.from(
            list.reduce((map, slot) => {
              const aggregateKey = `${slot.status}::${slot.label}::${slotTimeKey(slot.start, timeZone)}`;
              const current = map.get(aggregateKey);
              if (!current) {
                map.set(aggregateKey, { ...slot, count: 1 });
              } else {
                current.count += 1;
              }
              return map;
            }, new Map<string, CalendarSlot & { count: number }>())
          ).map(([, value]) => value);
          const inMonth = d.getMonth() === cursor.getMonth();
          return (
            <div
              key={key}
              role={compact ? 'button' : undefined}
              tabIndex={compact ? 0 : undefined}
              aria-label={compact ? `${key}${reservationDays?.includes(key) ? ', has reservations' : ', no reservations'}` : undefined}
              aria-pressed={compact ? selectedDay === key : undefined}
              onClick={compact ? () => onDaySelect?.(key) : undefined}
              onKeyDown={compact ? event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); onDaySelect?.(key); } } : undefined}
              style={{
                minHeight: 88,
                border: '1px solid #efe4ff',
                borderRadius: 12,
                padding: 6,
                background: compact ? reservationDays?.includes(key) ? '#fce8ee' : '#fff' : inMonth ? '#fff' : '#faf7ff',
                outline: compact && selectedDay === key ? '2px solid #a66a84' : undefined,
                cursor: compact ? 'pointer' : undefined,
                opacity: compact || inMonth ? 1 : 0.72,
              }}
            >
              <div style={{ fontSize: 12, fontWeight: 800, color: '#5d4f88' }}>{d.getDate()}</div>
              {!compact && <div style={{ display: 'grid', gap: 4, marginTop: 5 }}>
                {displaySlots.slice(0, maxVisibleSlotsPerDay).map((slot) => {
                  const selectable = selectableStatuses.includes(slot.status) && Boolean(onSlotSelect);
                  const pillLabel = formatSlotPillLabel
                    ? formatSlotPillLabel(slot)
                    : `${slotTimeLabel(slot.start, timeZone)} ${slot.label}${slot.count > 1 ? ` (${slot.count})` : ''}`;
                  const slotStyle = {
                    fontSize: 10,
                    lineHeight: 1.2,
                    borderRadius: 999,
                    padding: '2px 6px',
                    background: `${statusColor[slot.status]}22`,
                    color: statusColor[slot.status],
                    border: `1px solid ${statusColor[slot.status]}66`,
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                    textAlign: 'left' as const,
                    cursor: selectable ? 'pointer' : 'default',
                    boxShadow: 'none',
                  };

                  return selectable ? (
                    <button
                      key={`${slot.status}:${slot.label}:${slot.start}`}
                      title={`${slot.label} (${statusLabel[slot.status]})`}
                      onClick={() => onSlotSelect?.(slot)}
                      style={slotStyle}
                    >
                      {pillLabel}
                    </button>
                  ) : (
                    <div
                    key={`${slot.status}:${slot.label}:${slot.start}`}
                    title={`${slot.label} (${statusLabel[slot.status]})`}
                    style={slotStyle}
                  >
                    {pillLabel}
                  </div>
                  );
                })}
                {displaySlots.length > maxVisibleSlotsPerDay && (
                  <button
                    onClick={() => setExpandedDayKey(key)}
                    style={{ fontSize: 10, color: '#7d709b', border: 'none', background: 'transparent', textAlign: 'left', padding: 0, cursor: 'pointer' }}
                  >
                    +{displaySlots.length - maxVisibleSlotsPerDay} more
                  </button>
                )}
              </div>}
            </div>
          );
        })}
      </div>
      </div>

      {showUpcoming && upcoming.length > 0 && (
        <div style={{ marginTop: 12, border: '1px solid #e7d8fb', borderRadius: 12, padding: 10, background: '#fff' }}>
          <strong style={{ color: '#4f3f82' }}>Upcoming at a glance</strong>
          <div style={{ display: 'grid', gap: 6, marginTop: 8 }}>
            {upcoming.map((slot) => (
              <div key={`upcoming-${slot.id}`} style={{ display: 'flex', justifyContent: 'space-between', gap: 8, fontSize: 13, color: '#5b4a84' }}>
                <span>{slotDateLabel(slot.start, timeZone)} · {slotTimeLabel(slot.start, timeZone)}</span>
                <span style={{ fontWeight: 700, color: statusColor[slot.status] }}>{slot.label}</span>
              </div>
            ))}
          </div>
        </div>
      )}

      {expandedDayKey && (
        <div style={{ marginTop: 12, border: '1px solid #e3d0fb', borderRadius: 12, padding: 10, background: '#fff' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <strong style={{ color: '#4f3f82' }}>All bookings on {expandedDayKey}</strong>
            <button onClick={() => setExpandedDayKey(null)} style={{ border: '1px solid #d5c3f5', borderRadius: 8, background: '#fff', color: '#4f3f82', cursor: 'pointer', width: 28, height: 28, fontWeight: 700 }}>✕</button>
          </div>
          <div style={{ display: 'grid', gap: 6, marginTop: 8 }}>
            {(dayMap.get(expandedDayKey) ?? []).map((slot) => {
              const selectable = selectableStatuses.includes(slot.status) && Boolean(onSlotSelect);
              const label = `${slotTimeLabel(slot.start, timeZone)} · ${slot.label} (${statusLabel[slot.status]})`;
              return selectable ? (
                <button
                  key={slot.id}
                  onClick={() => onSlotSelect?.(slot)}
                  style={{ fontSize: 12, color: '#4f3f82', border: '1px solid #eadfff', background: '#fff', borderRadius: 10, padding: '8px 10px', textAlign: 'left', boxShadow: 'none' }}
                >
                  {label}
                </button>
              ) : (
                <div key={slot.id} style={{ fontSize: 12, color: '#4f3f82' }}>
                  {label}
                </div>
              );
            })}
          </div>
        </div>
      )}

      <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', marginTop: 10 }}>
        {compact ? <span style={{ fontSize: 12 }}>Pink: reservations · White: no reservations</span> : legendEntries.map(([k, v]) => (
          <span key={k} style={{ fontSize: 12, color: '#55417f', fontWeight: 700 }}>
            <span
              style={{
                display: 'inline-block',
                width: 10,
                height: 10,
                borderRadius: 99,
                marginRight: 6,
                background: statusColor[k as CalendarSlot['status']],
              }}
            />
            {v}
          </span>
        ))}
      </div>
    </section>
  );
}
