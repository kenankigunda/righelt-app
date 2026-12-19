/** Shared live-response limits, separate from the frozen model encoding. */
export const FAST_COMPUTER_RESPONSE_POLICY = 'fast500-v1' as const;
export const COMPUTER_RESPONSE_LIMITS = Object.freeze({
  responseMilliseconds: 15_000,
  laterRushSearchMilliseconds: 500,
  finalizationReserveMilliseconds: 50,
  rushCompletionReserveMilliseconds: 500,
});

/** Convert the host's remaining duration into this worker's monotonic clock. */
export function computerSearchDeadline({remainingMilliseconds, localIndex, rush, now}: {remainingMilliseconds: number; localIndex: number; rush: boolean; now: number}) {
  if (!Number.isFinite(remainingMilliseconds) || remainingMilliseconds <= 0 || remainingMilliseconds > COMPUTER_RESPONSE_LIMITS.responseMilliseconds || !Number.isSafeInteger(localIndex) || localIndex < 0 || !Number.isFinite(now)) throw new Error('computer_response_budget');
  const responseDeadline = now + remainingMilliseconds;
  const searchDeadline = localIndex > 0 && rush
    ? Math.min(responseDeadline - COMPUTER_RESPONSE_LIMITS.finalizationReserveMilliseconds, now + COMPUTER_RESPONSE_LIMITS.laterRushSearchMilliseconds)
    : responseDeadline;
  return {responseDeadline, searchDeadline};
}

/** Optional local cutoff cannot cancel a still-live prepared completion. */
export function computerResponseAbortDelay(responseDeadline:number,now:number):number {
  if(!Number.isFinite(responseDeadline)||!Number.isFinite(now))throw new Error('computer_response_budget');
  return Math.max(1,responseDeadline-now);
}
