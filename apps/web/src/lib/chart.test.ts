import assert from 'node:assert/strict';
import {test} from 'node:test';
import {axisTicks, countAxis, fillDays} from './chart';

const day = (date: string, requests = 0) => ({date, requests});

test('a period has a bar for each of its days, quiet days as zero', () => {
  const now = new Date('2026-12-06T10:00:00Z');
  const filled = fillDays([day('2026-12-01', 4), day('2026-12-06', 2)], 7, now, date => day(date));
  assert.deepEqual(filled.map(entry => entry.date), ['2026-11-29', '2026-11-30', '2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04', '2026-12-05', '2026-12-06']);
  assert.deepEqual(filled.map(entry => entry.requests), [0, 0, 4, 0, 0, 0, 0, 2]);
  assert.equal(fillDays([], 90, now, date => day(date)).length, 91);
  assert.deepEqual(fillDays([day('2026-12-06', 1)], 1, now, date => day(date)).map(entry => entry.date), ['2026-12-05', '2026-12-06']);
});
test('the axis dates are few, spread out and always include both ends', () => {
  assert.deepEqual(axisTicks(0, 4), []);
  assert.deepEqual(axisTicks(2, 4), [0, 1]);
  assert.deepEqual(axisTicks(8, 4), [0, 3, 7]);
  for (const count of [8, 31, 91]) for (const most of [4, 7]) {
    const ticks = axisTicks(count, most);
    assert.ok(ticks.length <= most, `${count}/${most}: ${ticks}`);
    assert.equal(ticks[0], 0);
    assert.equal(ticks[ticks.length - 1], count - 1);
    const gaps = ticks.slice(1).map((tick, index) => tick - ticks[index]);
    // Neighbouring dates sit at least half an even spacing apart, so they cannot overlap.
    assert.ok(Math.min(...gaps) >= Math.ceil((count - 1) / (most - 1)) / 2, `${count}/${most}: ${ticks}`);
  }
});

test('the count axis reads in round steps, never in quarters of its top', () => {
  assert.deepEqual(countAxis(0), {top: 4, marks: [4, 3, 2, 1, 0]});
  assert.deepEqual(countAxis(3), {top: 4, marks: [4, 3, 2, 1, 0]});
  assert.deepEqual(countAxis(50), {top: 60, marks: [60, 40, 20, 0]});
  assert.deepEqual(countAxis(41), {top: 60, marks: [60, 40, 20, 0]});
  assert.deepEqual(countAxis(23), {top: 30, marks: [30, 20, 10, 0]});
  assert.deepEqual(countAxis(9), {top: 10, marks: [10, 5, 0]});
  assert.deepEqual(countAxis(250), {top: 300, marks: [300, 200, 100, 0]});
  // The highest counts that once read 50, 38, 25, 13 and the like.
  assert.deepEqual(countAxis(13), {top: 15, marks: [15, 10, 5, 0]});
  assert.deepEqual(countAxis(99), {top: 100, marks: [100, 50, 0]});
  assert.deepEqual(countAxis(1234), {top: 1500, marks: [1500, 1000, 500, 0]});
  for (let highest = 0; highest <= 5000; highest += highest < 100 ? 1 : 37) {
    const {top, marks} = countAxis(highest);
    assert.ok(top >= highest, `${highest}: top ${top}`);
    assert.ok(marks.length >= 3 && marks.length <= 5, `${highest}: ${marks}`);
    assert.equal(marks.at(-1), 0);
    const step = marks[0] - marks[1];
    assert.ok(marks.every(mark => Number.isInteger(mark) && mark % step === 0), `${highest}: ${marks}`);
    assert.ok([1, 2, 5].includes(step / 10 ** Math.floor(Math.log10(step))), `${highest}: step ${step}`);
  }
});
