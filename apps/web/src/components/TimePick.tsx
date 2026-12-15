import { HOURS, MINS, clock12, clock24, pad, repick } from '../meeting';

// A meeting's time, picked and never typed (Sam, 16 Dec): hour, minutes (00, 15, 30, 45), am or pm. The Fact Find's
// Meeting Booked row and the Meeting pop-up both use it. An older time off the quarter hour still shows as it is.
export function TimePick({ value, label, onChange }: { value: string; label: string; onChange: (t: string) => void }) {
  const at = value ? clock12(value) : null;
  return (
    <span className="timepick" role="group" aria-label={label}>
      <select className="tp" aria-label="Hour" value={at?.h ?? ''} onChange={(e) => onChange(repick(value, Number(e.target.value)))}>
        {!at && <option value="" hidden />}
        {HOURS.map((h) => <option key={h} value={h}>{h}</option>)}
      </select>
      {at && <><b aria-hidden="true">:</b>
        <select className="tp" aria-label="Minutes" value={at.m} onChange={(e) => onChange(clock24(at.h, Number(e.target.value), at.pm))}>
          {(MINS.includes(at.m) ? MINS : [...MINS, at.m].sort((a, b) => a - b)).map((m) => <option key={m} value={m}>{pad(m)}</option>)}
        </select>
        <select className="tp" aria-label="am or pm" value={at.pm ? 'pm' : 'am'} onChange={(e) => onChange(clock24(at.h, at.m, e.target.value === 'pm'))}>
          <option>am</option><option>pm</option>
        </select></>}
    </span>
  );
}
