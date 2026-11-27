/**
 * `onKeyDown` for forms: submits on Enter ourselves instead of leaving it to
 * the browser, whose built-in behaviour can be cancelled, for example by an
 * extension.
 */
export function submitOnEnter(event) {
  if (event.key !== 'Enter' || event.nativeEvent.isComposing || event.target.tagName !== 'INPUT') return;
  event.preventDefault(); // the browser must not submit a second time
  if (!event.repeat) event.currentTarget.requestSubmit();
}
