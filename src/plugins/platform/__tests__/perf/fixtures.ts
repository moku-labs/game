import { haptic } from "../../../anim/timeline/steps";
import { createMockPlatform } from "../unit/mock-platform";

/**
 * The call of one `haptic` effect on a started plugin whose `haptics` answers `false`: the tick
 * the player silenced. The descriptor and the run context are built once, so the call measures
 * the handler alone.
 *
 * @returns A function that runs one silenced tick.
 */
export function silencedTick(): () => void {
  const mock = createMockPlatform({
    config: { haptics: player => (player as { vibration: boolean }).vibration }
  });
  const descriptor = haptic("success");
  const run = { signal: new AbortController().signal, mode: "live" } as const;

  mock.model.player = { vibration: false };
  mock.start();

  const entry = mock.flow.registered.find(registration => registration.kind === "haptic");

  if (entry === undefined) throw new Error('no handler was registered for "haptic"');

  return () => {
    entry.run(descriptor, run);
  };
}
