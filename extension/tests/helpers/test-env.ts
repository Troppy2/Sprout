// Runs before every test file. The gate waits up to 30 s for the user in real
// Chrome; tests that expect needs_grant should not sit through that.
(globalThis as { __SPROUT_ANSWER_WAIT_MS?: number }).__SPROUT_ANSWER_WAIT_MS = 60;
// Actions watch 300 ms for a navigation they started; the fake never navigates on a click.
(globalThis as { __SPROUT_SETTLE_MS?: number }).__SPROUT_SETTLE_MS = 0;
