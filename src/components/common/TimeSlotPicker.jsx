import React from 'react';
import { parse24hTo12hParts, to24hTimeString } from '../../utils/dateUtils';

const HOUR_OPTIONS = ['09', '10', '11', '12', '01', '02', '03', '04', '05', '06', '07', '08'];
const MINUTE_OPTIONS = Array.from({ length: 60 }, (_, i) => String(i).padStart(2, '0'));

export const TimeSlotPicker = ({ value, onChange, label = 'Time Slot *' }) => {
  const { hour12, minute, period } = parse24hTo12hParts(value);

  return (
    <div>
      <div className="flex items-center justify-between mb-1">
        <label className="block text-[11px] font-semibold text-slate-700">
          {label}
        </label>
        <span className="text-[10px] font-mono font-bold text-blue-700 bg-blue-50 border border-blue-200 px-1.5 py-0.5 rounded">
          {hour12}:{minute} {period}
        </span>
      </div>
      <div className="grid grid-cols-3 gap-1.5">
        <select
          aria-label="Time Hour"
          value={hour12}
          onChange={(e) => onChange(to24hTimeString(e.target.value, minute, period))}
          className="w-full px-2 py-2 text-xs rounded-xl border border-slate-300 bg-white focus:ring-2 focus:ring-blue-500 focus:outline-none font-mono font-semibold"
        >
          {HOUR_OPTIONS.map((h) => (
            <option key={h} value={h}>
              {h} hr
            </option>
          ))}
        </select>
        <select
          aria-label="Time Minute"
          value={minute}
          onChange={(e) => onChange(to24hTimeString(hour12, e.target.value, period))}
          className="w-full px-2 py-2 text-xs rounded-xl border border-slate-300 bg-white focus:ring-2 focus:ring-blue-500 focus:outline-none font-mono font-semibold"
        >
          {MINUTE_OPTIONS.map((m) => (
            <option key={m} value={m}>
              {m} min
            </option>
          ))}
        </select>
        <select
          aria-label="AM or PM"
          value={period}
          onChange={(e) => onChange(to24hTimeString(hour12, minute, e.target.value))}
          className="w-full px-2 py-2 text-xs rounded-xl border border-slate-300 bg-white focus:ring-2 focus:ring-blue-500 focus:outline-none font-bold"
        >
          <option value="AM">AM</option>
          <option value="PM">PM</option>
        </select>
      </div>
    </div>
  );
};
