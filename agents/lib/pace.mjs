// The persona's pace in a replay (#747). A program goes through the steps in a
// few seconds and never meets a bug that needs time: #971 shows up only when
// the answer about the games, kept for 15 seconds, is already stale. The log
// of the run knows when every action started and ended; here those times
// become the `pause` of the scenario's steps.

/** Longest pause before one step and all pauses of one scenario. */
export const MAX_PAUSE = 60_000;
export const MAX_PAUSES = 5 * 60_000;
/** For a log without times. */
const DEFAULT_PAUSE = 4000;
/** Steps a person does not make: they get a pause only when tied to an action. */
const SILENT = ['deleteCard', 'signIn', 'wait', 'waitFor', 'remember'];

const clamp = (v, min, max) => Math.min(max, Math.max(min, v));

/**
 * Pause for a step with no action to take the time from: how long one action
 * took in the run on average, waiting included. The median pause is too short:
 * in the run of #971 it was 1.6 s, and a scenario keeps one action of several.
 */
export function usualPause(actions) {
  const timed = actions.filter((a) => a.start != null && a.end != null);
  return timed.length > 1 ? clamp((timed.at(-1).end - timed[0].start) / timed.length, 1000, 15_000) : DEFAULT_PAUSE;
}

export const totalPause = (scenario) => scenario.steps.reduce((sum, s) => sum + (s.pause ?? 0), 0);

/**
 * The same scenario at the persona's pace. A step with `from`, the number of
 * the action in steps.md, starts as long after the previous such step as it did
 * in the run, with the actions left out in between counted in. Any other step
 * gets the usual pause.
 */
export function withPauses(scenario, actions) {
  const usual = usualPause(actions);
  const byNumber = new Map(actions.filter((a) => a.start != null && a.end != null).map((a) => [a.n, a]));
  const first = scenario.steps.findIndex((s) => !['deleteCard', 'signIn'].includes(s.do));
  let anchor = null;
  // Planned time since the anchor.
  let spent = 0;
  const wanted = scenario.steps.map((s, i) => {
    const action = byNumber.get(s.from);
    let pause = SILENT.includes(s.do) ? 0 : usual;
    if (i <= first) pause = 0;
    // One action of the run may have become several steps.
    else if (action && anchor && action.n === anchor.n) pause = 0;
    else if (action && anchor && action.start >= anchor.end) pause = Math.max(0, action.start - anchor.end - spent);
    spent += pause + (s.do === 'wait' ? s.ms : 0);
    if (action) {
      anchor = action;
      spent = 0;
    }
    return pause;
  });
  let cap = MAX_PAUSE;
  const steps = () =>
    scenario.steps.map((s, i) => {
      const pause = Math.max(s.pause ?? 0, Math.round(Math.min(wanted[i], cap) / 100) * 100);
      return pause ? { ...s, pause } : s;
    });
  let out = { ...scenario, steps: steps() };
  // The longest pauses give way first.
  while (totalPause(out) > MAX_PAUSES && cap > 500) {
    cap *= 0.8;
    out = { ...scenario, steps: steps() };
  }
  return { ...out, check: { ...scenario.check, settle: Math.max(scenario.check.settle ?? 1500, usual) } };
}
