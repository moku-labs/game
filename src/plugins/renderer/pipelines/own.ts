/**
 * @file renderer/pipelines — taking an own-property wrap off a GPU object again, shared by the recorder of the programs
 * (F258, R12) and the monitor's compile count. Both wrap the engine's own device with own properties, one on top of the
 * other in either order: a remover puts back the own property it found (the other one's wrap), and deletes only when
 * there was none, so the prototype's method shows through again.
 */

/**
 * Puts back what a wrap found on an object: the own property it replaced, or nothing.
 *
 * @param target - The wrapped object.
 * @param key - The wrapped method.
 * @param found - The own property the wrap found, `undefined` when there was none.
 */
export function restoreOwn(
  target: object,
  key: string,
  found: PropertyDescriptor | undefined
): void {
  if (found === undefined) Reflect.deleteProperty(target, key);
  else Reflect.defineProperty(target, key, found);
}
