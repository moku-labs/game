import type { PixiModule } from "../types";

type FilterSystemClass = PixiModule["FilterSystem"];

export function createOffTargetFilterSystem(pixi: PixiModule): FilterSystemClass {
  class OffTargetFilterSystem extends pixi.FilterSystem {
    public static override readonly extension = pixi.FilterSystem.extension;
  }

  return OffTargetFilterSystem;
}

export function installOffTargetFilterSystem(pixi: PixiModule): () => void {
  const system = createOffTargetFilterSystem(pixi);

  pixi.extensions.remove(pixi.FilterSystem);
  pixi.extensions.add(system);

  return (): void => {
    pixi.extensions.remove(system);
    pixi.extensions.add(pixi.FilterSystem);
  };
}
