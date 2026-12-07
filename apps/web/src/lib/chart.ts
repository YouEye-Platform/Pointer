const DAY = 86_400_000;
const isoDay = (time: number) => new Date(time).toISOString().slice(0, 10);

/** Every day of a usage period, from the day the period starts to today (UTC dates, as the server groups
 *  them), so bars stand where their day is. Days without requests come from `empty`. */
export function fillDays<T extends { date: string }>(daily: T[], days: number, now: Date, empty: (date: string) => T): T[] {
  const byDate = new Map(daily.map(day => [day.date, day]));
  const dates = daily.map(day => day.date).sort();
  let first = isoDay(now.getTime() - days * DAY);
  let last = isoDay(now.getTime());
  if (dates.length && dates[0] < first) first = dates[0];
  if (dates.length && dates[dates.length - 1] > last) last = dates[dates.length - 1];
  const filled: T[] = [];
  for (let time = Date.parse(`${first}T00:00:00Z`); isoDay(time) <= last; time += DAY) {
    const date = isoDay(time);
    filled.push(byDate.get(date) ?? empty(date));
  }
  return filled;
}

/** Which bars get a date under the axis: at most `most`, evenly spread, always the first and the last bar,
 *  and never two so close that their dates would run into each other. */
export function axisTicks(count: number, most: number): number[] {
  if (count <= 0) return [];
  if (count <= most) return Array.from({ length: count }, (_, index) => index);
  const step = Math.ceil((count - 1) / (most - 1));
  const ticks: number[] = [];
  for (let index = 0; index < count - 1; index += step) ticks.push(index);
  if (count - 1 - ticks[ticks.length - 1] < step / 2) ticks.pop();
  ticks.push(count - 1);
  return ticks;
}

/** A count axis in round steps: the step is 1, 2 or 5 times a power of ten, the top the first step at or above
 *  the highest value, and the marks every step from the top down to 0 (three to five of them, all whole
 *  numbers, never quarters of the top such as 50, 38, 25, 13). */
export function countAxis(highest: number): { top: number; marks: number[] } {
  const value = Math.max(0, highest);
  let step = 1;
  if (value > 4) {
    const rough = value / 4;
    const power = 10 ** Math.floor(Math.log10(rough));
    step = ([1, 2, 5, 10].find(factor => factor * power >= rough) ?? 10) * power;
  }
  const top = Math.max(value <= 4 ? 4 : step * 2, Math.ceil(value / step) * step);
  const marks: number[] = [];
  for (let mark = top; mark >= 0; mark -= step) marks.push(mark);
  return { top, marks };
}
