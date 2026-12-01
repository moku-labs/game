/** biome-ignore-all lint/a11y/useButtonType: a ui `button` tag is an element of the screen, not a DOM button. */
/**
 * @file ui plugin — the mistakes a game makes in its markup, each one a compile error whose
 * message names the tag and the prop. Nothing here runs: `tsc` reads it.
 */
import { component } from "../../../world/ecs/define";
import { defineComponent } from "../../jsx/component";

const Plain = defineComponent("Plain", { view: () => ({ type: "row", props: {}, children: [] }) });

/** A game's own component, standing in for a filter of `effects`. */
const Mark = component("Mark", { level: 0 });

/** A button whose intent is a number, not an intent name. */
export const wrongIntent = (
  <button
    key="a"
    // @ts-expect-error — `intent` is a ButtonIntent, and 5 is a number.
    intent={5}
  />
);

/** A button that both answers the gate and writes local state. */
export const bothAnswers = (
  // @ts-expect-error — `intent` and `local` exclude each other on one button.
  <button key="b" intent="claim" local={{ tab: "audio" }} />
);

/** A button that asks for its press point but writes local state: there is no answer to carry it. */
export const pointWithLocal = (
  // @ts-expect-error — `point` goes with `intent` only; a `local` button answers nothing.
  <button key="p" local={{ tab: "audio" }} point />
);

/** An image with no texture key. */
// @ts-expect-error — `texture` is required on an image.
export const noTexture = <image key="c" />;

/** A row given a prop that belongs to a text. */
export const wrongProp = (
  <row
    key="d"
    // @ts-expect-error — `content` does not exist on a row.
    content="hello"
  />
);

/** A text whose content is neither a string nor a message. */
export const wrongContent = (
  <text
    key="e"
    // @ts-expect-error — `content` is a TextContent: a string or a message.
    content={5}
  />
);

/** A component tag given a prop its view does not take. */
export const wrongComponentProp = (
  <Plain
    key="f"
    // @ts-expect-error — Plain takes no props.
    volume={3}
  />
);

/** A panel given the nine-slice as a prop, which moved into the style in delta 4. */
export const panelNineSlice = (
  <panel
    key="g"
    // @ts-expect-error — `nineSlice` is a style field now: `style={{ nineSlice: "ui.panel" }}`.
    nineSlice="ui.panel"
  />
);

/** An image given a fit the sprite does not know. */
export const wrongFit = (
  <image
    key="h"
    texture="ui.coin"
    // @ts-expect-error — `fit` is "contain", "cover" or "fill".
    fit="stretch"
  />
);

/** A components list with a plain object where a component value belongs. */
export const plainExtra = (
  <button
    key="i"
    intent="claim"
    // @ts-expect-error — each value is an AnyComponentValue, built by calling a component.
    components={[{ level: 2 }]}
  />
);

/** A components list with the component itself, not a value of it. */
export const factoryExtra = (
  <button
    key="j"
    intent="claim"
    // @ts-expect-error — `Mark` is the component, not an AnyComponentValue: write `Mark({ level: 2 })`.
    components={[Mark]}
  />
);

/** A components prop that names a filter instead of listing values. */
export const namedExtra = (
  <button
    key="k"
    intent="claim"
    // @ts-expect-error — `components` is an ElementComponents, not a name.
    components="glow"
  />
);

/** A text field that names no local field. */
// @ts-expect-error — `local` is required: an InputLocal names the local field the text is written to.
export const noLocal = <input key="l" />;

/** A text field whose local field is not a name. */
export const wrongLocal = (
  <input
    key="m"
    // @ts-expect-error — `local` is an InputLocal, the name of a local field.
    local={5}
  />
);

/** A text field with a keyboard the engine does not open. */
export const wrongKind = (
  <input
    key="n"
    local="name"
    // @ts-expect-error — `kind` is a TextInputKind: "text", "number" or "email".
    kind="phone"
  />
);

/** A text bound by a hand-written literal instead of what `bind()` makes. */
export const literalBind = (
  <text
    key="o"
    // @ts-expect-error — `bind` is a TextBind, and only bind(Counter, "value") makes one.
    bind={{ component: "Counter", field: "value", format: "int" }}
  />
);

/** A windowed scroll that names how many rows it has but not how to build one. */
export const rowsWithoutRow = (
  // @ts-expect-error — `rows` needs `row`: a ScrollRow builds the row at an index.
  <scroll key="p" rows={10} rowHeight={80} />
);

/** A windowed scroll whose row height is a string. */
export const stringRowHeight = (
  <scroll
    key="q"
    rows={10}
    // @ts-expect-error — `rowHeight` is a ScrollRowHeight, a number of reference units.
    rowHeight="80"
    row={() => <row />}
  />
);

/** A windowed scroll with children next to its row callback. */
export const rowWithChildren = (
  // @ts-expect-error — a scroll takes `row` or children, not both.
  <scroll key="r" rows={10} rowHeight={80} row={() => <row />}>
    <row key="extra" />
  </scroll>
);

/** An anchor that names nothing to sit on. */
// @ts-expect-error — `to` is required: an anchor takes its rect from its targets.
export const anchorWithoutTo = <anchor key="s" />;

/** An anchor whose target is a bare key, not a projection and a key. */
export const anchorOnKey = (
  <anchor
    key="t"
    // @ts-expect-error — `to` is an AnchorTo: { projection, key } or a list of them.
    to="seat0"
  />
);

/** An anchor padded by a string. */
export const anchorPadString = (
  <anchor
    key="u"
    to={{ projection: "board.strip", key: "seat0" }}
    // @ts-expect-error — `pad` is an AnchorPad, a number of the anchor root's units.
    pad="4"
  />
);

/** An image asking for a copy of a picture with two sizes that does not exist (spec 37). */
export const wrongDetail = (
  <image
    key="detail"
    texture="items.bow"
    // @ts-expect-error — `detail` is "small" or "large".
    detail="medium"
  />
);
