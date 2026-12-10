/**
 * Whether an office window takes keys and clicks. Normally only while it has the OS focus. An isolated test run with
 * `PIXEL_OFFICE_ASSUME_FOCUS=1` also counts it while no window of the app has the OS focus and it was the app's window
 * last focused, or asked to focus: a terminal or another program in front then no longer drops the keys a test sends,
 * and another window of the app taking the focus still takes it away (12/10 優化第 3 點).
 */
export const takesInput = ({ own, appFocused, last }: { own: boolean; appFocused: boolean; last: boolean }, assume: boolean): boolean =>
  own || (assume && !appFocused && last);

/** `PIXEL_OFFICE_ASSUME_FOCUS=1`, honoured only in isolated mode (`PIXEL_OFFICE_DATA_DIR`). */
export const assumesFocus = (isolated: boolean, env: Readonly<Record<string, string | undefined>>): boolean => isolated && env.PIXEL_OFFICE_ASSUME_FOCUS === '1';
