// B35, 10 Dec: captions fade once their speaker stops (the human's last two lines stayed above the dock for good).
// Pure, so the tests import it: when is the newest caption "settled", and how long each line holds after that.

/** the newest line stays this long after its speaker stops, then fades */
export const CAPTION_HOLD_MS = 5000;
/** the dimmed line above it goes sooner */
export const PREVIOUS_HOLD_MS = 2000;

/** The newest caption's speaker has stopped: the human's final transcript is in and they are not talking, or an agent's
 *  line is complete and no voice is playing (its transcript finishes before its audio does). Not settled: shown. */
export function captionSettled(turn: { who: string; done: boolean } | undefined, o: { human: string; humanTalking: boolean; speaking: boolean }) {
  if (!turn || !turn.done) return false;
  return turn.who === o.human ? !o.humanTalking : !o.speaking;
}

