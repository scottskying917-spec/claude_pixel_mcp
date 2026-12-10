import { describe, expect, it } from 'vitest';
import { assumesFocus, takesInput } from './window-focus.ts';

describe('takesInput', () => {
  it('normally follows the OS focus alone', () => {
    expect(takesInput({ own: true, appFocused: true, last: true }, false)).toBe(true);
    expect(takesInput({ own: false, appFocused: false, last: true }, false)).toBe(false);
  });

  it('assumed: the last window of the app still takes input while another program is in front', () => {
    expect(takesInput({ own: false, appFocused: false, last: true }, true)).toBe(true);
    expect(takesInput({ own: false, appFocused: false, last: false }, true)).toBe(false);
  });

  it('assumed: another window of the app with the focus still takes it away', () => {
    expect(takesInput({ own: false, appFocused: true, last: true }, true)).toBe(false);
  });
});

describe('assumesFocus', () => {
  it('only in isolated mode, and only for exactly 1', () => {
    expect(assumesFocus(true, { PIXEL_OFFICE_ASSUME_FOCUS: '1' })).toBe(true);
    expect(assumesFocus(false, { PIXEL_OFFICE_ASSUME_FOCUS: '1' })).toBe(false);
    for (const value of [undefined, '', '0', 'true']) expect(assumesFocus(true, { PIXEL_OFFICE_ASSUME_FOCUS: value }), String(value)).toBe(false);
  });
});
